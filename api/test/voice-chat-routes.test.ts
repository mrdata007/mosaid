// "Parler à Said" routes, server level (plan 2026-11-21-voice-chat-gemini-live.md §5 "Bridge (S3)"):
// real Fastify listening on loopback, real database (PGlite), a real `ws` client as the browser, and a
// FAKE Gemini (no network, no key used, no cost). Checks: flag off -> 404; the socket handshake (Origin,
// cookie, ticket: single use, 30 s, bound to the session) closes before Google is ever opened; mic frames
// reach the fake and its audio reaches the browser; interrupted forwarded; oversize / too fast closes;
// the cap warns then ends; every end path books exactly one ai_usage row; upstream drop -> no
// reconnect; logout mid-talk -> ends at the next tool call; shutdown ends the conversation; the key
// and the tickets never appear in a log or a frame.
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket, type RawData } from 'ws';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { makePinHasher } from '../src/auth/pin.js';
import type { DbPool } from '../src/db.js';
import { buildServer } from '../src/server.js';
import { fakeLiveClient, type FakeScriptStep, type LiveClient } from '../src/voice-chat/live.js';
import { codeFor, countingHasher, ownerPhone, PEPPER, post, type Phone } from './auth-helpers.js';
import { poolFor, testConfig } from './helpers.js';
import { Browser, ORIGIN } from './mcp-helpers.js';

const KEY = 'AIzaFAKE-voice-chat-key-should-never-leak-0123';
const PIN = '483920';
const MAX_SECONDS = 60;

let t: TestDb;
let C: InvoicingCo;
let pool: DbPool;
let app: FastifyInstance;
let port = 0;
let owner: Phone;
let web: Browser;
let other: Browser;
const logs: string[] = [];
const frames: string[] = [];
const tickets: string[] = [];
let clockOffset = 0;
/** Every socket and every started conversation of the current test, closed in afterEach. */
const sockets: WebSocket[] = [];
const started: string[] = [];

/** The fake Gemini of the current test, behind one client given to the server. */
let fake = fakeLiveClient();
let opens = 0;
const live: LiveClient = {
  open(setup, h, signal) {
    opens++;
    return fake.open(setup, h, signal);
  },
};
const useFake = (o: Parameters<typeof fakeLiveClient>[0] = {}) => {
  fake = fakeLiveClient(o);
  return fake;
};

const pins = countingHasher(makePinHasher(PEPPER, { cost: 1024 }));

async function webLogin(): Promise<Browser> {
  const code = await codeFor(app, owner.token!, C.co.userIds.owner);
  const b = new Browser(() => app);
  expect((await b.post('/v1/web/enrol', { code })).status).toBe(200);
  expect((await b.post('/v1/web/login', { pin: PIN })).status).toBe(200);
  return b;
}
const cookieOf = (b: Browser) => [...b.jar].map(([k, v]) => `${k}=${v}`).join('; ');

async function start(b: Browser = web): Promise<{ sessionId: string; ticket: string; maxSeconds: number }> {
  const r = await b.post('/v1/voice-chat/start', {});
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const body = r.body as { sessionId: string; ticket: string; maxSeconds: number };
  tickets.push(body.ticket);
  started.push(body.sessionId);
  return body;
}

interface Client {
  ws: WebSocket;
  json: Record<string, unknown>[];
  audio: Buffer[];
  closed: Promise<{ code: number; httpStatus: number | null }>;
  waitFor(type: string, ms?: number): Promise<Record<string, unknown>>;
}

function connect(headers: Record<string, string>): Client {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/voice-chat/ws`, { headers });
  sockets.push(ws);
  const json: Record<string, unknown>[] = [];
  const audio: Buffer[] = [];
  const waiters: (() => void)[] = [];
  const closed = new Promise<{ code: number; httpStatus: number | null }>((resolve) => {
    ws.on('close', (code: number) => resolve({ code, httpStatus: null }));
    ws.on('unexpected-response', (_req, res) => {
      resolve({ code: 0, httpStatus: res.statusCode ?? 0 });
      ws.terminate();
    });
    ws.on('error', () => {});
  });
  ws.on('message', (data: RawData, isBinary: boolean) => {
    const buf = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
    if (isBinary) audio.push(buf);
    else {
      frames.push(buf.toString('utf8'));
      json.push(JSON.parse(buf.toString('utf8')) as Record<string, unknown>);
    }
    for (const w of waiters.splice(0)) w();
  });
  const waitFor = (type: string, ms = 5000) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no ${type}; got ${JSON.stringify(json)}`)), ms);
      const check = () => {
        const m = json.find((x) => x.type === type);
        if (m) {
          clearTimeout(timer);
          resolve(m);
        } else waiters.push(check);
      };
      check();
    });
  return { ws, json, audio, closed, waitFor };
}

const goodHeaders = (b: Browser = web) => ({ origin: ORIGIN, cookie: cookieOf(b) });
const opened = (ws: WebSocket) => new Promise<void>((resolve, reject) => {
  ws.once('open', () => resolve());
  ws.once('unexpected-response', (_q, res) => reject(new Error(`refused ${res.statusCode}`)));
  ws.once('close', (code: number) => reject(new Error(`closed ${code}`)));
});

/** A connected, ready conversation. */
async function talkTo(b: Browser = web) {
  const s = await start(b);
  const c = connect(goodHeaders(b));
  await opened(c.ws);
  c.ws.send(JSON.stringify({ type: 'start', ticket: s.ticket }));
  const ready = await c.waitFor('ready');
  expect(ready.maxSeconds).toBe(s.maxSeconds);
  return { ...s, c };
}

/** `n` bytes of loud 16 kHz PCM in frames of 1280 bytes (40 ms). */
function mic(c: Client, n: number): void {
  for (let sent = 0; sent < n; sent += 1280) {
    const f = Buffer.alloc(Math.min(1280, n - sent));
    for (let i = 0; i + 1 < f.length; i += 2) f.writeInt16LE(i % 4 ? 3000 : -3000, i);
    c.ws.send(f);
  }
}

async function until<T>(fn: () => Promise<T | null | undefined | false>, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 25));
  }
}

const sessionRow = (id: string) =>
  t.asAdmin((q) => q<{ ended_at: Date | null; end_reason: string | null; seconds: number | null; text_in: string; audio_in: string }>('SELECT ended_at, end_reason, seconds, text_in_tokens::text AS text_in, audio_in_tokens::text AS audio_in FROM voice_chat_sessions WHERE id = $1', [id]));
const usageRows = (id: string) => t.asAdmin((q) => q<{ task: string; input_tokens: number; output_tokens: number }>('SELECT task, input_tokens, output_tokens FROM ai_usage WHERE voice_session_id = $1', [id]));
/** Waits for the conversation to be closed; exactly one ai_usage row. */
async function closedOnce(id: string): Promise<{ reason: string; seconds: number }> {
  const r = await until(async () => {
    const row = (await sessionRow(id))[0];
    return row?.ended_at ? row : null;
  });
  const u = await usageRows(id);
  expect(u).toHaveLength(1);
  expect(u[0]!.task).toBe('voice_chat');
  return { reason: r.end_reason!, seconds: Number(r.seconds) };
}

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Atlas Voix');
  pool = poolFor(t, 6);
  app = buildServer({
    db: pool,
    config: testConfig({ logLevel: 'info', pinPepper: PEPPER, voiceChat: 'fake', geminiApiKey: KEY, voiceChatSessionSeconds: MAX_SECONDS }),
    pins,
    logStream: new Writable({
      write: (c, _e, cb) => {
        logs.push(String(c));
        cb();
      },
    }),
    liveClient: live,
    voiceChatTimings: { ticketMs: 1500, firstFrameMs: 700, clock: () => Date.now() + clockOffset },
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  port = (app.server.address() as { port: number }).port;
  owner = await ownerPhone(t, app, C.co.companyId, C.co.userIds.owner, PIN);
  expect((await post(app, '/v1/auth/step-up', { pin: PIN }, owner.token!)).status).toBe(200);
  web = await webLogin();
  other = await webLogin();
  await t.asUser(C.as('owner'), (q) => q(`SELECT app.create_cash_register('Caisse vocale')`));
  expect((await post(app, '/v1/op/company.enable_voice_chat', { noticeVersion: '2026-11-21' }, owner.token!)).status).toBe(200);
});

// One failed test must not leave its conversation live: the next test's start would get 409
// voice_chat_busy. Drop every socket still open, then wait (best effort) for its conversation to end.
afterEach(async () => {
  for (const ws of sockets.splice(0)) if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
  for (const id of started.splice(0)) {
    await until(async () => Boolean((await sessionRow(id))[0]?.ended_at), 5000).catch(() => {});
  }
  clockOffset = 0;
});

afterAll(async () => {
  await app?.close().catch(() => {}); // already closed by the shutdown test
  await pool?.end();
  await t?.db.close();
});

describe('flag off', () => {
  it('every /v1/voice-chat/* answers 404 and voice_chat.status says available false', async () => {
    const off = buildServer({ db: pool, config: testConfig(), logStream: new Writable({ write: (_c, _e, cb) => cb() }) });
    await off.ready();
    try {
      for (const [method, url] of [['POST', '/v1/voice-chat/start'], ['GET', '/v1/voice-chat/ws']] as const) {
        const r = await off.inject({ method, url, headers: { origin: ORIGIN, 'x-mosaid-web': '1', cookie: cookieOf(web) } });
        expect(r.statusCode, url).toBe(404);
      }
      const s = await off.inject({ method: 'POST', url: '/v1/op/voice_chat.status', headers: { authorization: `Bearer ${owner.token}` }, payload: {} });
      expect(s.json().data.available).toBe(false);
    } finally {
      await off.close();
    }
  });

  it('on (fake): voice_chat.status says available true; gemini without a client refuses to build', async () => {
    const s = await post(app, '/v1/op/voice_chat.status', {}, owner.token!);
    expect(s.body.data).toMatchObject({ available: true, on: true, isOwner: true });
    expect(() => buildServer({ db: pool, config: testConfig({ voiceChat: 'gemini', geminiApiKey: KEY }) })).toThrow(/voice_chat_no_live_client/);
  });
});

describe('POST /v1/voice-chat/start', () => {
  it('a guarded web POST: no header or foreign Origin -> 403; a Bearer -> 401; no cookie -> 401', async () => {
    expect((await web.post('/v1/voice-chat/start', {}, { header: false })).status).toBe(403);
    expect((await web.post('/v1/voice-chat/start', {}, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await web.post('/v1/voice-chat/start', {}, { bearer: owner.token! })).status).toBe(401);
    expect((await new Browser(() => app).post('/v1/voice-chat/start', {})).status).toBe(401);
    expect(opens).toBe(0);
  });
});

describe('the socket handshake: closed 1008, Google never contacted', () => {
  const refused = async (c: Client) => {
    const r = await c.closed;
    expect(r.code).toBe(1008);
    expect(opens).toBe(0);
  };

  it('no Origin', async () => {
    await refused(connect({ cookie: cookieOf(web) }));
  });

  it('a foreign Origin or a cross-site fetch: refused by the web guard (403) before any upgrade', async () => {
    for (const h of [{ origin: 'https://evil.example', cookie: cookieOf(web) }, { ...goodHeaders(), 'sec-fetch-site': 'cross-site' }]) {
      const r = await connect(h).closed;
      expect(r.httpStatus).toBe(403);
    }
    // the refused upgrade's socket is destroyed, not left open (it would also hold up a shutdown)
    await until(async () => (await new Promise<number>((res) => app.server.getConnections((_e, n) => res(n)))) === 0);
    // without the cookie the guard lets it through, and the handler refuses the foreign Origin itself
    await refused(connect({ origin: 'https://evil.example' }));
    expect(opens).toBe(0);
  });

  it('no cookie', async () => {
    const s = await start();
    const c = connect({ origin: ORIGIN });
    await refused(c);
    // the ticket is still good for its own session (then the conversation is stopped)
    const ok = connect(goodHeaders());
    await opened(ok.ws);
    ok.ws.send(JSON.stringify({ type: 'start', ticket: s.ticket }));
    await ok.waitFor('ready');
    opens = 0;
    ok.ws.send(JSON.stringify({ type: 'stop' }));
    expect((await closedOnce(s.sessionId)).reason).toBe('user_stop');
  });

  it('no ticket (nothing sent in time, a start without ticket, audio first)', async () => {
    await refused(connect(goodHeaders())); // nothing within firstFrameMs
    const a = connect(goodHeaders());
    await opened(a.ws);
    a.ws.send(JSON.stringify({ type: 'start' }));
    await refused(a);
    const b = connect(goodHeaders());
    await opened(b.ws);
    b.ws.send(Buffer.alloc(1280));
    await refused(b);
  });

  it("another session's ticket (left usable for its own), then a used ticket", async () => {
    const s = await start(web);
    const c = connect(goodHeaders(other));
    await opened(c.ws);
    c.ws.send(JSON.stringify({ type: 'start', ticket: s.ticket }));
    await refused(c);
    const ok = connect(goodHeaders(web));
    await opened(ok.ws);
    ok.ws.send(JSON.stringify({ type: 'start', ticket: s.ticket }));
    await ok.waitFor('ready');
    expect(opens).toBe(1);
    opens = 0;
    // used: a second socket with the same ticket
    const again = connect(goodHeaders(web));
    await opened(again.ws);
    again.ws.send(JSON.stringify({ type: 'start', ticket: s.ticket }));
    await refused(again);
    ok.ws.close();
    expect((await closedOnce(s.sessionId)).reason).toBe('browser_closed');
  });

  it('an expired ticket: refused, and the reservation is freed (finish with zero tokens, setup_failed)', async () => {
    const s = await start();
    await new Promise((r) => setTimeout(r, 1700));
    const c = connect(goodHeaders());
    await opened(c.ws);
    c.ws.send(JSON.stringify({ type: 'start', ticket: s.ticket }));
    await refused(c);
    const end = await closedOnce(s.sessionId);
    expect(end).toEqual({ reason: 'setup_failed', seconds: 0 });
    expect((await usageRows(s.sessionId))[0]).toMatchObject({ input_tokens: 0, output_tokens: 0 });
  });
});

describe('reply language (round 3b): the fake Gemini receives the owner app language as the default', () => {
  it('sends both spoken identities for either saved language and follows the language of each reply', async () => {
    const setLang = (l: string | null) =>
      t.asAdmin((q) => q(`UPDATE memberships SET voice_language = $3 WHERE company_id = $1 AND user_id = $2`, [C.co.companyId, C.co.userIds.owner, l]));
    const before = (
      await t.asAdmin((q) => q<{ l: string | null }>(`SELECT voice_language AS l FROM memberships WHERE company_id = $1 AND user_id = $2`, [C.co.companyId, C.co.userIds.owner]))
    )[0]!.l;
    try {
      for (const [lang, want, not] of [
        ['ary', 'parle-lui en darija marocaine', 'parle-lui en français'],
        ['fr', 'parle-lui en français', 'parle-lui en darija marocaine'],
      ] as const) {
        await setLang(lang);
        const f = useFake({ script: [] });
        const { c, sessionId } = await talkTo();
        const sys = f.opened[0]!.systemText;
        expect(sys).toContain(want);
        expect(sys).not.toContain(not);
        expect(sys).toContain("Réponds dans la langue qu'il a PARLÉE");
        expect(sys).toContain('une transcription, un nom propre');
        expect(sys).toContain('« Mosaid IA » en français');
        expect(sys).toContain('« مساعدك الذكي » en arabe standard comme en darija marocaine');
        expect(sys).toContain('même quand le patron change de langue en cours de conversation');
        c.ws.send(JSON.stringify({ type: 'stop' }));
        await closedOnce(sessionId);
      }
    } finally {
      await setLang(before);
    }
  });
});

describe('a conversation (fake Gemini)', () => {
  it('happy path: start -> socket -> tool call -> answer -> stop; one ai_usage row, the session closed, the tool logged', async () => {
    const f = useFake({ tool: { name: 'caisses', args: {} } });
    opens = 0;
    const { c, sessionId } = await talkTo();
    // setup: the company's voice (badr -> Orus), Said's prompt, the 9 read tools
    expect(f.opened).toHaveLength(1);
    expect(f.opened[0]!.voiceName).toBe('Orus');
    expect(f.opened[0]!.model).toBe('gemini-3.8-live');
    expect(f.opened[0]!.systemText).toContain('Atlas Voix');
    expect(f.opened[0]!.systemText).toContain('darija');
    expect(f.opened[0]!.tools.map((x) => x.name)).toHaveLength(9);
    mic(c, 32_000);
    await c.waitFor('thinking');
    await c.waitFor('turn_complete');
    // the fake completes its turn without waiting for the tool: on a slow database the answer comes after
    await until(async () => f.toolAnswers.length > 0, 10_000);
    // mic frames reached the fake untouched; its 600 ms of 24 kHz audio reached the browser
    expect(f.mic).toBe(32_000);
    expect(c.audio.reduce((s, b) => s + b.length, 0)).toBe(Math.round(24_000 * 0.6) * 2);
    // the tool ran on the real database through the voice audit
    expect(JSON.stringify(f.toolAnswers)).toContain('Caisse vocale');
    const calls = await until(async () => {
      const r = await t.asAdmin((q) => q<{ tool: string; result: string; vendor: string }>('SELECT tool, result, vendor FROM ai_tool_calls WHERE voice_session_id = $1', [sessionId]));
      return r.length > 0 ? r : null;
    });
    expect(calls).toEqual([{ tool: 'caisses', result: 'ok', vendor: 'mosaid_voice' }]);
    c.ws.send(JSON.stringify({ type: 'stop' }));
    expect(await c.waitFor('end')).toEqual({ type: 'end', reason: 'user_stop' });
    expect((await c.closed).code).toBe(1000);
    expect((await closedOnce(sessionId)).reason).toBe('user_stop');
    const row = (await sessionRow(sessionId))[0]!;
    expect(row.text_in).toBe('1200'); // the usage the fake reported, not an estimate
    expect(opens).toBe(1);
  });

  it('interrupted is forwarded to the browser', async () => {
    useFake({ script: [{ afterMicBytes: 1280, interrupted: true }] });
    const { c, sessionId } = await talkTo();
    mic(c, 1280);
    await c.waitFor('interrupted');
    c.ws.send(JSON.stringify({ type: 'stop' }));
    expect((await closedOnce(sessionId)).reason).toBe('user_stop');
  });

  it('an oversize frame closes the socket (ws maxPayload 8 KB); one cost row', async () => {
    useFake({ script: [] });
    const { c, sessionId } = await talkTo();
    c.ws.send(Buffer.alloc(9000));
    expect((await c.closed).code).toBe(1009);
    expect((await closedOnce(sessionId)).reason).toBe('browser_closed');
  });

  it('frames faster than 1.5x real time end the conversation (protocol, 1008); one cost row', async () => {
    useFake({ script: [] });
    const { c, sessionId } = await talkTo();
    mic(c, 60_000);
    expect(await c.waitFor('end')).toEqual({ type: 'end', reason: 'protocol' });
    expect((await c.closed).code).toBe(1008);
    expect((await closedOnce(sessionId)).reason).toBe('protocol');
  });

  it('the cap: `ending` first, then the end at maxSeconds (the server clock)', async () => {
    useFake({ script: [] });
    clockOffset = 0;
    const { c, sessionId } = await talkTo();
    try {
      clockOffset = (MAX_SECONDS - 15) * 1000;
      mic(c, 1280); // speech now: not idle
      const ending = await c.waitFor('ending', 3000);
      expect(ending.secondsLeft).toBeLessThanOrEqual(20);
      expect(c.json.find((m) => m.type === 'end')).toBeUndefined();
      clockOffset = (MAX_SECONDS + 1) * 1000;
      mic(c, 1280);
      expect(await c.waitFor('end', 3000)).toEqual({ type: 'end', reason: 'cap' });
      const types = c.json.map((m) => m.type);
      expect(types.indexOf('ending')).toBeLessThan(types.indexOf('end'));
      expect(await closedOnce(sessionId)).toEqual({ reason: 'cap', seconds: MAX_SECONDS });
    } finally {
      clockOffset = 0;
    }
  });

  it('upstream drop -> end, no reconnect; the reported usage is booked once', async () => {
    useFake({ script: [{ afterMicBytes: 1280, usage: { textIn: 900, audioIn: 10, textOut: 5, audioOut: 7 }, drop: true }] });
    opens = 0;
    const { c, sessionId } = await talkTo();
    mic(c, 1280);
    expect(await c.waitFor('end')).toEqual({ type: 'end', reason: 'upstream_closed' });
    expect((await closedOnce(sessionId)).reason).toBe('upstream_closed');
    expect((await sessionRow(sessionId))[0]!.text_in).toBe('900');
    await new Promise((r) => setTimeout(r, 200));
    expect(opens).toBe(1);
  });

  it('Google refuses the setup -> end setup_failed, zero tokens booked once', async () => {
    useFake({ failSetup: true });
    const s = await start();
    const c = connect(goodHeaders());
    await opened(c.ws);
    c.ws.send(JSON.stringify({ type: 'start', ticket: s.ticket }));
    expect(await c.waitFor('end')).toEqual({ type: 'end', reason: 'setup_failed' });
    expect((await closedOnce(s.sessionId)).reason).toBe('setup_failed');
    expect((await usageRows(s.sessionId))[0]).toMatchObject({ input_tokens: 0, output_tokens: 0 });
  });

  it('the browser drops mid-talk -> browser_closed, booked once', async () => {
    useFake({ script: [] });
    const { c, sessionId } = await talkTo();
    c.ws.terminate();
    expect((await closedOnce(sessionId)).reason).toBe('browser_closed');
  });

  it('logout mid-talk -> the conversation ends AT ONCE (session_invalid), before any further audio', async () => {
    const f = useFake({ tool: { name: 'caisses', args: {} } });
    const b = await webLogin();
    const { c, sessionId } = await talkTo(b);
    expect((await b.post('/v1/web/logout', {})).status).toBe(200);
    expect(await c.waitFor('end')).toEqual({ type: 'end', reason: 'session_invalid' });
    mic(c, 32_000); // too late: nothing reaches Google
    expect(f.toolAnswers).toEqual([]); // no figure went back to Google
    // 0226: the server books by the (revoked) session's token hash: the real usage, once, at once;
    // never the worst case later, and the company is not left "busy".
    const row = await closedOnce(sessionId);
    expect(row.reason).toBe('session_invalid');
    expect(logs.some((l) => l.includes('voice_chat_finish_failed'))).toBe(false);
  });

  it('the owner turns the switch off mid-talk -> every live conversation of the company ends at once (voice_chat_off)', async () => {
    useFake({ script: [] });
    const { c, sessionId } = await talkTo();
    expect((await post(app, '/v1/op/company.disable_voice_chat', {}, owner.token!)).status).toBe(200);
    try {
      expect(await c.waitFor('end')).toEqual({ type: 'end', reason: 'voice_chat_off' });
      expect((await closedOnce(sessionId)).reason).toBe('voice_chat_off');
    } finally {
      await t.asAdmin((q) => q(`UPDATE companies SET voice_chat = true WHERE id = $1`, [C.co.companyId]));
    }
  });

  it('a change the server did not see (switch off in the database, role dropped) ends the talk at the next 10 s check', async () => {
    useFake({ script: [] });
    const { c, sessionId } = await talkTo();
    await t.asAdmin((q) => q(`UPDATE companies SET voice_chat = false WHERE id = $1`, [C.co.companyId]));
    try {
      mic(c, 3200); // keeps the talk from going idle
      clockOffset = 11_000; // the bridge clock passes the 10 s re-check
      expect(await c.waitFor('end')).toEqual({ type: 'end', reason: 'voice_chat_off' });
      expect((await closedOnce(sessionId)).reason).toBe('voice_chat_off');
    } finally {
      clockOffset = 0;
      await t.asAdmin((q) => q(`UPDATE companies SET voice_chat = true WHERE id = $1`, [C.co.companyId]));
    }
  });

  it('the key and the tickets never appear in a log or a frame', () => {
    const all = logs.join('\n') + '\n' + frames.join('\n');
    expect(logs.length).toBeGreaterThan(0);
    expect(all).not.toContain(KEY);
    expect(tickets.length).toBeGreaterThan(3);
    for (const tk of tickets) expect(all).not.toContain(tk);
  });

  it('server shutdown ends the live conversation (shutdown), booked once', async () => {
    useFake({ script: [] });
    const { sessionId } = await talkTo();
    await app.close();
    expect((await closedOnce(sessionId)).reason).toBe('shutdown');
  });
});

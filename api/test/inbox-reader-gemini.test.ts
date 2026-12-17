// 0219: the inbox reader on Gemini 4 Neon first, Claude Opus as backup. FAKE fetch and FAKE SDK
// `messages` (no network, no key, no cost):
//   - the Gemini request (system text, pages, schema, store false, output cap) and its answer mapping;
//   - Gemini reads: one ai_usage row priced at Gemini's price, no Opus call;
//   - Gemini fails (HTTP error, unusable answer, timeout): Opus reads under its own reservation; each
//     billed call is one usage row; both down: back-off, nothing billed;
//   - Gemini's worst case (120k in + 16k out) is what the budget reserves;
//   - budget left for Gemini but not for the backup: not_read ai_budget after Gemini's row;
//   - config needs both keys; the server flag accepts 'gemini'; no key or page text in a log.
import Anthropic from '@anthropic-ai/sdk';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { anthropicModelClient, type MessagesApi } from '../src/ai/anthropic.js';
import { ModelCallError } from '../src/ai/client.js';
import { buildGeminiBody, geminiModelClient, GEMINI_URL, type GeminiFetch } from '../src/ai/gemini.js';
import { loadConfig } from '../src/config.js';
import type { DbPool } from '../src/db.js';
import { parseMasterKey, type MasterKey } from '../src/files/crypto.js';
import { diskStore } from '../src/files/store.js';
import { buildReaderRequest, ModelDocReader, READER_GEMINI_MAX_OUTPUT_TOKENS, READER_GEMINI_MODEL, READER_SCHEMA, READER_SYSTEM } from '../src/inbox/model-reader.js';
import { runInboxOnce } from '../src/inbox/worker.js';
import { buildServer } from '../src/server.js';
import { reportServerFlags } from '../src/server-flags.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let C: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let dir: string;
let master: MasterKey;

const ROLES_USED: Role[] = ['owner', 'chef_chantier'];
const tok = (r: Role) => `C-${r}`;
const SECRET_TEXT = 'CONFIDENTIEL-PAGE-G';
const GEMINI_KEY = 'AQ.test-gemini-NEVER-SHOWN-0000';
const OPUS = 'claude-opus-5-5';
const NEON = READER_GEMINI_MODEL;
const GEMINI_WORST = 120_000 * 3 + 16_000 * 15;

const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`${SECRET_TEXT}-${randomUUID()}\n`)]);
const pdf = (pages: number) => Buffer.from(`%PDF-1.4\n% ${SECRET_TEXT}-${randomUUID()}\n${'1 0 obj << /Type /Page >> endobj\n'.repeat(pages)}%%EOF\n`);
// A different amount each time: the same supplier + amount would be held as a possible duplicate.
const answer = (ref: string, ttc = 1000 + Math.floor(Math.random() * 90_000)) => ({
  doc_type: 'facture',
  supplier_name: 'Fournisseur 1 SARL',
  supplier_ice: '000000000000003',
  doc_number: ref,
  date: '2026-11-02',
  total_ttc: ttc,
  total_tva: null,
  due_date: null,
  confidence: { doc_number: 0.98, date: 0.97, total_ttc: 0.99 },
  lines: [{ description: 'Ciment CPJ 45', qty: 40, total_ttc: ttc }],
});

// --- fake Gemini (fetch) -------------------------------------------------------------------------
type GeminiReply = { status: number; body?: unknown } | 'network' | 'hang';
const interaction = (text: string, over: object = {}) => ({
  model: NEON,
  status: 'completed',
  steps: [{ type: 'thought' }, { type: 'model_output', content: [{ type: 'text', text }] }],
  usage: { total_input_tokens: 2000, total_output_tokens: 300, total_thought_tokens: 700 },
  ...over,
});
function fakeGemini(reply: () => GeminiReply) {
  const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const fetchFn: GeminiFetch = (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) as Record<string, unknown> });
    const r = reply();
    if (r === 'network') return Promise.reject(new Error(`down ${GEMINI_KEY}`));
    if (r === 'hang') return new Promise((_res, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))));
    return Promise.resolve({
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      json: async () => {
        if (r.body === 'BAD_JSON') throw new SyntaxError('not json');
        return r.body;
      },
    });
  };
  return { fetchFn, calls };
}

// --- fake Claude (SDK messages) -------------------------------------------------------------------
const USAGE = { input_tokens: 3000, output_tokens: 400, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
const message = (text: string) => ({ model: OPUS, stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: USAGE });
function fakeClaude(result: () => Promise<unknown>) {
  const calls: unknown[] = [];
  const api = {
    messages: {
      stream: (params: unknown) => {
        calls.push(params);
        return { on: () => undefined, finalMessage: result };
      },
    },
  } as unknown as MessagesApi;
  return { api, calls };
}

const logs: string[] = [];
const log = { info: (o: object, m: string) => logs.push(JSON.stringify([o, m])), error: (o: object, m: string) => logs.push(JSON.stringify([o, m])) };
const reader = (g: GeminiFetch, c: MessagesApi, timeoutMs?: number) =>
  new ModelDocReader(geminiModelClient(g, GEMINI_KEY), {
    model: NEON,
    ...(timeoutMs ? { timeoutMs } : {}),
    backup: new ModelDocReader(anthropicModelClient(c)),
  });
const run = (g: GeminiFetch, c: MessagesApi, timeoutMs?: number) =>
  runInboxOnce({ pool, files: diskStore(dir), masterKey: master, reader: reader(g, c, timeoutMs), log, batch: 20 });

async function send(role: Role, bodies: Buffer[]): Promise<string> {
  const ids: string[] = [];
  for (const body of bodies) {
    const id = randomUUID();
    const res = await app.inject({
      method: 'POST',
      url: `/v1/files?id=${id}&kind=inbox`,
      headers: { ...bearer(tok(role)), 'content-type': 'application/octet-stream' },
      payload: body,
    });
    expect(res.statusCode, res.body).toBe(200);
    ids.push(id);
  }
  const res = await app.inject({ method: 'POST', url: '/v1/op/inbox.upload', headers: bearer(tok(role)), payload: { clientEventId: randomUUID(), fileIds: ids } });
  expect(res.statusCode, res.body).toBe(200);
  const itemId = (res.json() as { data: { id: string } }).data.id;
  // 1222 (W5-5b): image-only JPEG without local OCR fails closed to 'unknown'; confirm via real human op.
  const conf = await app.inject({ method: 'POST', url: '/v1/op/inbox.confirm_not_hr', headers: bearer(tok('owner')), payload: { id: itemId } });
  expect(conf.statusCode, conf.body).toBe(200);
  return itemId;
}
const row = async (id: string) => (await t.asAdmin((q) => q<Record<string, unknown>>(`SELECT * FROM inbox_items WHERE id = $1`, [id])))[0]!;
const usageRows = () =>
  t.asAdmin((q) =>
    q<{ model: string; input_tokens: number; output_tokens: number; cost: string; outcome: string }>(
      `SELECT model, input_tokens, output_tokens, cost_micro_usd::text AS cost, outcome
         FROM ai_usage WHERE company_id = $1 AND task = 'inbox_read' ORDER BY created_at, id`,
      [C.co.companyId],
    ),
  );
const setLimit = (micro: number | null) => t.asAdmin((q) => q(`SELECT app.admin_set_ai_budget($1, $2)`, [C.co.companyId, micro]));
const committed = async () => Number((await t.asAdmin((q) => q<{ c: string }>(`SELECT app._ai_committed($1)::text AS c`, [C.co.companyId])))[0]!.c);
const done = (id: string) =>
  t.asAdmin((q) => q(`UPDATE inbox_items SET status = 'rejected', decided_by = sender_user_id, decided_at = now(), next_attempt_at = NULL WHERE id = $1`, [id]));

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Inbox Reader Gemini');
  // Multiple concurrent worst-case reservations exceed the entire trial allowance.
  await t.asAdmin(q => q("UPDATE companies SET plan_state='active', plan_tier='pro' WHERE id=$1", [C.co.companyId]));
  dir = mkdtempSync(join(tmpdir(), 'erp-inbox-gemini-'));
  master = parseMasterKey(randomBytes(32).toString('base64'), 't1')!;
  pool = poolFor(t, 4);
  const map: Record<string, { userId: string; companyId: string; deviceId: string }> = {};
  for (const r of ROLES_USED) map[tok(r)] = { userId: C.co.userIds[r], companyId: C.co.companyId, deviceId: C.co.deviceId };
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir, filesMasterKey: master }), sessions: fakeSessions(map) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(dir, { recursive: true, force: true });
  expect(logs.join('\n')).not.toContain(SECRET_TEXT);
  expect(logs.join('\n')).not.toContain(GEMINI_KEY);
});

describe('Gemini client (no network)', () => {
  it('request: fixed host, key only in the header, system text, image + PDF pages, schema, store false, output cap', async () => {
    const { fetchFn, calls } = fakeGemini(() => ({ status: 200, body: interaction('{}') }));
    const req = buildReaderRequest(
      [
        { mime: 'image/png', bytes: Buffer.from('png'), sha256: 'a' },
        { mime: 'application/pdf', bytes: Buffer.from('%PDF-'), sha256: 'b' },
      ],
      undefined,
      NEON,
    );
    expect(req.maxOutputTokens).toBe(READER_GEMINI_MAX_OUTPUT_TOKENS);
    await geminiModelClient(fetchFn, GEMINI_KEY).complete(req, new AbortController().signal);
    expect(calls).toHaveLength(1);
    const c = calls[0]!;
    expect(c.url).toBe(GEMINI_URL);
    expect(c.headers['x-goog-api-key']).toBe(GEMINI_KEY);
    expect(JSON.stringify(c.body)).not.toContain(GEMINI_KEY);
    expect(c.body).toMatchObject({
      model: NEON,
      store: false,
      system_instruction: READER_SYSTEM,
      response_format: { type: 'text', mime_type: 'application/json', schema: READER_SCHEMA },
      generation_config: { max_output_tokens: 16_000, thinking_level: 'high' },
    });
    const input = c.body.input as { type: string; mime_type?: string; data?: string }[];
    expect(input.map((i) => [i.type, i.mime_type ?? null])).toEqual([
      ['text', null],
      ['image', 'image/png'],
      ['document', 'application/pdf'],
      ['text', null],
    ]);
    expect(input[1]!.data).toBe(Buffer.from('png').toString('base64'));
    expect(buildGeminiBody({ ...req, system: '', jsonSchema: undefined })).not.toHaveProperty('system_instruction');
  });

  it('answer: text of the model_output steps; thinking counted as output; incomplete = cut', async () => {
    const ok = fakeGemini(() => ({ status: 200, body: interaction('{"a":1}') }));
    const req = buildReaderRequest([{ mime: 'image/jpeg', bytes: jpeg(), sha256: 'x' }], undefined, NEON);
    const a = await geminiModelClient(ok.fetchFn, GEMINI_KEY).complete(req, new AbortController().signal);
    expect(a).toEqual({ text: '{"a":1}', stopReason: 'end_turn', model: NEON, usage: { inputTokens: 2000, outputTokens: 1000, cacheWriteTokens: 0, cacheReadTokens: 0 } });
    const cut = fakeGemini(() => ({ status: 200, body: interaction('{"a":', { status: 'incomplete' }) }));
    expect((await geminiModelClient(cut.fetchFn, GEMINI_KEY).complete(req, new AbortController().signal)).stopReason).toBe('max_tokens');
  });

  it('errors: HTTP error / network = model_error, nothing billed; failed status keeps its tokens; abort = model_timeout', async () => {
    const req = buildReaderRequest([{ mime: 'image/jpeg', bytes: jpeg(), sha256: 'x' }], undefined, NEON);
    const sig = () => new AbortController().signal;
    for (const r of [{ status: 429, body: {} }, { status: 500, body: {} }, 'network' as const]) {
      const e = await geminiModelClient(fakeGemini(() => r).fetchFn, GEMINI_KEY).complete(req, sig()).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ModelCallError);
      expect(e).toMatchObject({ code: 'model_error', usage: { inputTokens: 0, outputTokens: 0 } });
      expect(String((e as Error).message)).not.toContain(GEMINI_KEY);
    }
    const failed = await geminiModelClient(fakeGemini(() => ({ status: 200, body: interaction('', { status: 'failed' }) })).fetchFn, GEMINI_KEY)
      .complete(req, sig())
      .catch((x: unknown) => x);
    expect(failed).toMatchObject({ code: 'model_error', usage: { inputTokens: 2000, outputTokens: 1000 } });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 10);
    const slow = await geminiModelClient(fakeGemini(() => 'hang').fetchFn, GEMINI_KEY).complete(req, ac.signal).catch((x: unknown) => x);
    expect(slow).toMatchObject({ code: 'model_timeout' });
  });

  it('an unpriced reader model is refused at start', () => {
    expect(() => new ModelDocReader(geminiModelClient(fakeGemini(() => 'network').fetchFn, GEMINI_KEY), { model: 'gemini-9-unknown' })).toThrow(
      'reader_model_not_priced',
    );
  });
});

describe('Gemini first, Opus as backup (worker)', () => {
  it('Gemini reads: one Gemini call, no Opus call, one usage row at Gemini price, draft made', async () => {
    const item = await send('chef_chantier', [jpeg(), pdf(2)]);
    const n = (await usageRows()).length;
    const g = fakeGemini(() => ({ status: 200, body: interaction(JSON.stringify(answer(`G-${randomUUID().slice(0, 6)}`))) }));
    const c = fakeClaude(async () => message('{}'));
    expect((await run(g.fetchFn, c.api))[item]).toBe('drafted');
    expect(g.calls).toHaveLength(1);
    expect(c.calls).toHaveLength(0);
    expect((await usageRows()).slice(n)).toEqual([{ model: NEON, input_tokens: 2000, output_tokens: 1000, cost: String(2000 * 3 + 1000 * 15), outcome: 'ok' }]);
    const r = await row(item);
    const ai = await t.asAdmin((q) => q<{ model: string; cost: string }>(`SELECT model, cost_micro_usd::text AS cost FROM ai_proposals WHERE id = $1`, [r.ai_proposal_id]));
    expect(ai[0]).toEqual({ model: NEON, cost: String(21_000) });
  });

  it('Gemini HTTP error (not billed): Opus reads; only the Opus call is counted', async () => {
    const item = await send('chef_chantier', [jpeg()]);
    const n = (await usageRows()).length;
    const g = fakeGemini(() => ({ status: 429, body: { error: 'quota' } }));
    const c = fakeClaude(async () => message(JSON.stringify(answer(`O-${randomUUID().slice(0, 6)}`))));
    expect((await run(g.fetchFn, c.api))[item]).toBe('drafted');
    expect([g.calls.length, c.calls.length]).toEqual([1, 1]);
    expect((await usageRows()).slice(n)).toEqual([{ model: OPUS, input_tokens: 3000, output_tokens: 400, cost: String(20_000), outcome: 'ok' }]);
    expect(await row(item)).toMatchObject({ status: 'drafted', ai_reserved_at: null, ai_reserved_model: null });
    expect(logs.some((l) => l.includes('inbox_reader_backup'))).toBe(true);
  });

  it('Gemini unusable answer (billed): its row is echec, then Opus reads under a new reservation', async () => {
    const item = await send('chef_chantier', [jpeg()]);
    const n = (await usageRows()).length;
    const g = fakeGemini(() => ({ status: 200, body: interaction('pas du JSON') }));
    const c = fakeClaude(async () => message(JSON.stringify(answer(`O-${randomUUID().slice(0, 6)}`))));
    expect((await run(g.fetchFn, c.api))[item]).toBe('drafted');
    expect((await usageRows()).slice(n)).toEqual([
      { model: NEON, input_tokens: 2000, output_tokens: 1000, cost: String(21_000), outcome: 'echec' },
      { model: OPUS, input_tokens: 3000, output_tokens: 400, cost: String(20_000), outcome: 'ok' },
    ]);
  });

  it('Gemini timeout with no tokens: booked at its estimate (16k out cap), then Opus reads', async () => {
    const item = await send('chef_chantier', [jpeg()]);
    const n = (await usageRows()).length;
    const g = fakeGemini(() => 'hang');
    const c = fakeClaude(async () => message(JSON.stringify(answer(`O-${randomUUID().slice(0, 6)}`))));
    expect((await run(g.fetchFn, c.api, 30))[item]).toBe('drafted');
    const rows = (await usageRows()).slice(n);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ model: NEON, output_tokens: 16_000, outcome: 'echec' });
    expect(rows[1]).toMatchObject({ model: OPUS, outcome: 'ok' });
  });

  it('both down: back-off (model_error), nothing billed, no reservation left', async () => {
    const item = await send('chef_chantier', [jpeg()]);
    const n = (await usageRows()).length;
    const g = fakeGemini(() => ({ status: 503, body: {} }));
    const c = fakeClaude(async () => {
      throw new Anthropic.APIConnectionError({ message: 'down' });
    });
    expect((await run(g.fetchFn, c.api))[item]).toBe('model_error');
    expect([g.calls.length, c.calls.length]).toEqual([1, 1]);
    expect(await row(item)).toMatchObject({ status: 'received', attempts: 1, ai_reserved_at: null });
    expect((await usageRows()).length).toBe(n);
    await done(item);
  });

  it('Gemini unusable answer (billed) then Opus down: not_read bad_answer, the next rounds pay nobody again', async () => {
    const item = await send('chef_chantier', [jpeg()]);
    const n = (await usageRows()).length;
    const g = fakeGemini(() => ({ status: 200, body: interaction('pas du JSON') }));
    const c = fakeClaude(async () => {
      throw new Anthropic.APIConnectionError({ message: 'down' });
    });
    expect((await run(g.fetchFn, c.api))[item]).toBe('not_read');
    expect(await row(item)).toMatchObject({ status: 'not_read', check_reason: 'bad_answer', ai_reserved_at: null });
    expect((await usageRows()).slice(n)).toMatchObject([{ model: NEON, outcome: 'echec' }]);
    await run(g.fetchFn, c.api);
    expect([g.calls.length, c.calls.length]).toEqual([1, 1]);
  });

  it('odd Gemini answers (200 with no JSON body, no output step, unknown status) go to Opus', async () => {
    const bodies: GeminiReply[] = [
      { status: 200, body: 'BAD_JSON' },
      { status: 200, body: { status: 'completed', steps: [], usage: { total_input_tokens: 2000 } } },
      { status: 200, body: { status: 'requires_action', steps: [] } },
    ];
    for (const b of bodies) {
      const item = await send('chef_chantier', [jpeg()]);
      const g = fakeGemini(() => b);
      const c = fakeClaude(async () => message(JSON.stringify(answer(`O-${randomUUID().slice(0, 6)}`))));
      expect((await run(g.fetchFn, c.api))[item]).toBe('drafted');
      expect(c.calls).toHaveLength(1);
    }
  });

  it("Gemini's worst case is what the budget reserves: one micro-dollar short = no call at all", async () => {
    const item = await send('chef_chantier', [jpeg()]);
    const n = (await usageRows()).length;
    await setLimit((await committed()) + GEMINI_WORST - 1);
    const g = fakeGemini(() => ({ status: 200, body: interaction('{}') }));
    const c = fakeClaude(async () => message('{}'));
    const out = await run(g.fetchFn, c.api);
    await setLimit(null);
    expect(out[item]).toBe('ai_budget');
    expect([g.calls.length, c.calls.length]).toEqual([0, 0]);
    expect(await row(item)).toMatchObject({ status: 'not_read', check_reason: 'ai_budget' });
    expect((await usageRows()).length).toBe(n);
  });

  it('budget enough for Gemini but not for the backup: Gemini row kept, no Opus call, not_read ai_budget', async () => {
    const item = await send('chef_chantier', [jpeg()]);
    const n = (await usageRows()).length;
    // Room for Gemini's worst case; after its real 75 000 is booked, 525 000 is left: under Opus's 560 000.
    await setLimit((await committed()) + GEMINI_WORST);
    const big = { total_input_tokens: 10_000, total_output_tokens: 1_000, total_thought_tokens: 2_000 };
    const g = fakeGemini(() => ({ status: 200, body: interaction('pas du JSON', { usage: big }) }));
    const c = fakeClaude(async () => message('{}'));
    const out = await run(g.fetchFn, c.api);
    await setLimit(null);
    expect(out[item]).toBe('ai_budget');
    expect(c.calls).toHaveLength(0);
    expect((await usageRows()).slice(n)).toMatchObject([{ model: NEON, outcome: 'echec' }]);
    expect(await row(item)).toMatchObject({ status: 'not_read', check_reason: 'ai_budget', ai_reserved_at: null });
  });

  it('a dead Gemini reservation is booked at its worst case (120k in + 16k out)', async () => {
    const item = await send('chef_chantier', [jpeg()]);
    const n = (await usageRows()).length;
    const real = reader(fakeGemini(() => 'network').fetchFn, fakeClaude(async () => message('{}')).api);
    const buggy = { billing: real.billing, read: async () => Promise.reject(new TypeError('bug')) };
    await runInboxOnce({ pool, files: diskStore(dir), masterKey: master, reader: buggy, log, batch: 20 });
    expect(await row(item)).toMatchObject({ ai_reserved_model: NEON });
    await runInboxOnce({ pool, files: diskStore(dir), masterKey: master, reader: buggy, log, batch: 20 });
    expect((await usageRows()).slice(n)).toMatchObject([{ model: NEON, input_tokens: 120_000, output_tokens: 16_000, outcome: 'echec', cost: String(GEMINI_WORST) }]);
    await done(item);
  });
});

describe('config and server flag', () => {
  it('INBOX_READER=gemini needs GEMINI_API_KEY and ANTHROPIC_API_KEY; the error names the variable, never a key', () => {
    const base = { DATABASE_URL: 'postgres://x/y', PIN_PEPPER: 'p'.repeat(40), FILES_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'), WEB_ORIGINS: 'https://app.mosaid.ma' };
    expect(() => loadConfig({ ...base, INBOX_READER: 'gemini' })).toThrow(/INBOX_READER/);
    expect(() => loadConfig({ ...base, INBOX_READER: 'gemini', GEMINI_API_KEY: GEMINI_KEY })).toThrow(/INBOX_READER/);
    expect(() => loadConfig({ ...base, INBOX_READER: 'gemini', ANTHROPIC_API_KEY: 'sk-x' })).toThrow(/INBOX_READER/);
    try {
      loadConfig({ ...base, INBOX_READER: 'gemini', GEMINI_API_KEY: GEMINI_KEY });
    } catch (e) {
      expect(String(e)).not.toContain(GEMINI_KEY);
    }
    const ok = loadConfig({ ...base, INBOX_READER: 'gemini', GEMINI_API_KEY: ` ${GEMINI_KEY} `, ANTHROPIC_API_KEY: 'sk-x' });
    expect(ok).toMatchObject({ inboxReader: 'gemini', geminiApiKey: GEMINI_KEY });
  });

  it("the server flag accepts 'gemini' (stored as yes)", async () => {
    await reportServerFlags(pool, { sms: false, email: false, aiClient: true, inboxReader: 'gemini' });
    const r = await t.asAdmin((q) => q<{ value: string }>(`SELECT value FROM staff.server_flags WHERE key = 'inbox_reader'`));
    expect(r[0]?.value).toBe('yes');
  });
});

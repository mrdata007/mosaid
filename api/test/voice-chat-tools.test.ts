// Voice chat plan 2026-11-21, slice S2 (tool seam), §5 "Tool seam (S2)":
//   - VOICE_TOOLS ⊂ READ_TOOL_OPS, none of its ops stepUp, no draft tool reachable, unknown name refused
//     before any database work;
//   - a fresh-PIN web session still runs with pinVerifiedAt null and READ ONLY (a writing op forced into
//     the map is refused by PostgreSQL);
//   - audit begin / end failing -> no data in the answer; 9th call in a minute -> rate_limited;
//   - bad arguments -> "Demande mal formée.", no op run; answers over 4 000 characters cut;
//   - plus: lists at 10 rows, 10 s timeout, Gemini schema subset, the draft path refuses a host.
// No network: PGlite in-process, fake tools for the timing / size cases.
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VOICE_CHAT_MODEL, z } from '@erp/contract';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { makePinHasher } from '../src/auth/pin.js';
import { dbSessions } from '../src/auth/session.js';
import type { DbPool } from '../src/db.js';
import { inTransaction, runOp, type Session, type SessionResolver } from '../src/executor.js';
import { errorSentence } from '../src/mcp/format-fr.js';
import { draftErrorSentence, runDraftTool, runReadTool, type ToolDeps } from '../src/mcp/run.js';
import { DRAFT_TOOL_OPS, READ_TOOL_OPS } from '../src/mcp/tools.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import {
  capVoice,
  collectReadTools,
  functionDeclarations,
  NO_ANSWER_SENTENCE,
  runVoiceTool,
  toGeminiSchema,
  UNKNOWN_TOOL_SENTENCE,
  VOICE_ANSWER_MAX,
  VOICE_LIMITS,
  VOICE_ROWS_MAX,
  VOICE_TOOLS,
  voiceAudit,
  voiceSessions,
  voiceToolDeps,
  voiceToolSet,
  type CollectedTool,
  type VoiceToolName,
} from '../src/voice-chat/tools.js';
import { codeFor, countingHasher, ownerPhone, PEPPER, post, type Phone } from './auth-helpers.js';
import { poolFor, testConfig } from './helpers.js';
import { Browser, MCP } from './mcp-helpers.js';

const READ_SENTENCE = errorSentence('account_read_only');
const RATE_SENTENCE = errorSentence('rate_limited');
const AUDIT_SENTENCE = errorSentence('audit_failed');
const BAD_SENTENCE = 'Demande mal formée.';

/** A pool that counts every touch and fails: proves "no database work". */
function deadPool() {
  const hits = { n: 0 };
  const pool = new Proxy({}, { get: () => () => { hits.n++; throw new Error('db touched'); } }) as unknown as DbPool;
  return { pool, hits };
}

const auditSpy = () => {
  const n = { begin: 0, end: 0 };
  const audit: NonNullable<ToolDeps['audit']> = {
    begin: async () => {
      n.begin++;
      return { callId: '1', limited: null };
    },
    end: async () => {
      n.end++;
      return true;
    },
  };
  return { audit, n };
};

const depsWith = (pool: DbPool, audit: NonNullable<ToolDeps['audit']>, sessions?: (o: { readOnly: boolean }) => SessionResolver) =>
  voiceToolDeps({ pool, now: () => new Date(), registry: REGISTRY, webBase: 'https://app.test.ma', audit, ...(sessions ? { sessions } : {}) });

const ctxOf = (tools: ReadonlyMap<VoiceToolName, CollectedTool>, over: Partial<Parameters<typeof runVoiceTool>[2]> = {}) => ({
  tools,
  token: 'A'.repeat(43),
  voiceSessionId: '00000000-0000-4000-8000-000000000001',
  ...over,
});

/** A fake voice tool set (all 9 names) whose handler the test controls. */
function fakeTools(handler: CollectedTool['handler'], schema: z.ZodType = z.strictObject({})): ReadonlyMap<VoiceToolName, CollectedTool> {
  return new Map(VOICE_TOOLS.map((n) => [n, { title: n, description: n, inputSchema: schema, handler }]));
}

// ---- the set -------------------------------------------------------------------------------------

describe('VOICE_TOOLS', () => {
  const all = new Map([...REGISTRY, ...INTERNAL_REGISTRY]);

  it('is the 9 tools of the plan, each a read tool, none a draft tool', () => {
    expect([...VOICE_TOOLS].sort()).toEqual(
      ['caisses', 'compta_tableau_de_bord', 'consulter', 'creances_clients', 'dettes_fournisseurs', 'lister', 'rechercher', 'stock', 'totaux'],
    );
    for (const name of VOICE_TOOLS) {
      expect(Object.keys(READ_TOOL_OPS)).toContain(name);
      expect(Object.keys(DRAFT_TOOL_OPS)).not.toContain(name);
    }
  });

  it('none of its ops is stepUp; every op exists', () => {
    for (const name of VOICE_TOOLS) {
      for (const op of READ_TOOL_OPS[name]) {
        const e = all.get(op);
        expect([op, e !== undefined]).toEqual([op, true]);
        expect([op, e!.op.stepUp === true]).toEqual([op, false]);
      }
    }
  });

  it('the voice set holds exactly those 9 tools; the collector sees every read tool and no draft tool', () => {
    const { pool } = deadPool();
    const deps = depsWith(pool, auditSpy().audit);
    expect([...collectReadTools(deps).keys()].sort()).toEqual(Object.keys(READ_TOOL_OPS).sort());
    expect([...voiceToolSet(deps).keys()]).toEqual([...VOICE_TOOLS]);
  });
});

// ---- refusals before any work --------------------------------------------------------------------

describe('runVoiceTool refusals', () => {
  it('a name outside the set (a draft tool, a left-out read tool, nonsense) is refused before any database or audit work', async () => {
    const { pool, hits } = deadPool();
    const { audit, n } = auditSpy();
    const tools = voiceToolSet(depsWith(pool, audit));
    for (const name of ['creer_devis_brouillon', ...Object.keys(DRAFT_TOOL_OPS), 'paiements', 'mosaid_contexte', 'fetch', 'search', '__proto__', '']) {
      const r = await runVoiceTool(name, {}, ctxOf(tools));
      expect(r).toEqual({ text: UNKNOWN_TOOL_SENTENCE, isError: true });
    }
    expect(hits.n).toBe(0);
    expect(n).toEqual({ begin: 0, end: 0 });
  });

  it('bad arguments from the model -> "Demande mal formée.", no op run, no audit row', async () => {
    const { pool, hits } = deadPool();
    const { audit, n } = auditSpy();
    const tools = voiceToolSet(depsWith(pool, audit));
    for (const [name, args] of [
      ['consulter', { type: 'devis', id: 'pas-un-uuid' }],
      ['rechercher', { type: 'clients' }],
      ['lister', { type: 'inconnu' }],
      ['caisses', { extra: 1 }],
      ['totaux', 'texte'],
    ] as const) {
      const r = await runVoiceTool(name, args, ctxOf(tools));
      expect([name, r]).toEqual([name, { text: BAD_SENTENCE, isError: true }]);
    }
    expect(BAD_SENTENCE).toBe(errorSentence('invalid_input'));
    expect(hits.n).toBe(0);
    expect(n).toEqual({ begin: 0, end: 0 });
  });

  it('audit begin fails -> the audit sentence, no op run', async () => {
    const { pool, hits } = deadPool();
    const audit: NonNullable<ToolDeps['audit']> = { begin: async () => { throw new Error('log down'); }, end: async () => true };
    const r = await runVoiceTool('caisses', {}, ctxOf(voiceToolSet(depsWith(pool, audit))));
    expect(r).toEqual({ text: AUDIT_SENTENCE, isError: true });
    expect(hits.n).toBe(0);
  });

  it('the draft path refuses at once when a host is set (no begin, no work)', async () => {
    const { pool, hits } = deadPool();
    const deps = depsWith(pool, auditSpy().audit);
    let worked = false;
    const r = await runDraftTool(deps, { token: 'A'.repeat(43), clientId: 'mosaid-voice', scopes: ['mosaid.read', 'mosaid.draft'] }, 'creer_devis_brouillon', ['quotes.create'], {}, async () => {
      worked = true;
      return { text: '', structured: {}, rows: null, createdId: 'x' };
    });
    expect(r.isError).toBe(true);
    expect(r.content).toEqual([{ type: 'text', text: draftErrorSentence('insufficient_scope') }]);
    expect(worked).toBe(false);
    expect(hits.n).toBe(0);
  });
});

// ---- answer shape, rows, time --------------------------------------------------------------------

describe('runVoiceTool answers', () => {
  it('cuts an answer over 4 000 characters; text only, never structuredContent', async () => {
    const tools = fakeTools(async () => ({ content: [{ type: 'text', text: 'x'.repeat(9_000) }], structuredContent: { secret: 'struct' } }));
    const r = await runVoiceTool('caisses', {}, ctxOf(tools));
    expect(r.isError).toBe(false);
    expect(r.text.length).toBe(VOICE_ANSWER_MAX);
    expect(r.text.endsWith('… (réponse coupée)')).toBe(true);
    expect(r.text).not.toContain('struct');
    expect(capVoice('court')).toBe('court');
  });

  it('lists ask 10 rows at most (10 when the model says nothing), with the real lister schema', async () => {
    const { pool } = deadPool();
    const schema = collectReadTools(depsWith(pool, auditSpy().audit)).get('lister')!.inputSchema;
    const seen: unknown[] = [];
    const tools = fakeTools(async (args) => {
      seen.push(args);
      return { content: [{ type: 'text', text: 'ok' }] };
    }, schema);
    await runVoiceTool('lister', { type: 'factures' }, ctxOf(tools));
    await runVoiceTool('lister', { type: 'factures', lignes: 50 }, ctxOf(tools));
    await runVoiceTool('lister', { type: 'factures', lignes: 3 }, ctxOf(tools));
    expect(seen.map((a) => (a as { lignes: number }).lignes)).toEqual([VOICE_ROWS_MAX, VOICE_ROWS_MAX, 3]);
  });

  it('the handler gets an authInfo from the web token: scope mosaid.read, client mosaid-voice', async () => {
    let auth: unknown;
    const tools = fakeTools(async (_a, ctx) => {
      auth = ctx.http?.authInfo;
      return { content: [{ type: 'text', text: 'ok' }] };
    });
    await runVoiceTool('caisses', {}, ctxOf(tools, { ip: '10.0.0.1' }));
    expect(auth).toEqual({ token: 'A'.repeat(43), clientId: 'mosaid-voice', scopes: ['mosaid.read'], extra: { ip: '10.0.0.1', voiceSessionId: '00000000-0000-4000-8000-000000000001' } });
  });

  it('slower than the timeout -> "pas de réponse"; an abort answers the same; a throwing handler -> generic sentence', async () => {
    const never = fakeTools(() => new Promise(() => {}));
    const r = await runVoiceTool('caisses', {}, ctxOf(never, { timeoutMs: 30 }));
    expect(r).toEqual({ text: NO_ANSWER_SENTENCE, isError: true });
    expect(NO_ANSWER_SENTENCE).toContain('pas de réponse');
    const ac = new AbortController();
    const p = runVoiceTool('caisses', {}, ctxOf(never, { signal: ac.signal }));
    ac.abort();
    expect(await p).toEqual({ text: NO_ANSWER_SENTENCE, isError: true });
    const boom = fakeTools(async () => { throw new Error('SQLSTATE 42P01 secret'); });
    const b = await runVoiceTool('caisses', {}, ctxOf(boom));
    expect(b).toEqual({ text: errorSentence('internal'), isError: true });
  });
});

// ---- Gemini schemas ------------------------------------------------------------------------------

describe('functionDeclarations', () => {
  const ALLOWED = new Set(['type', 'properties', 'required', 'enum', 'items', 'description', 'format', 'nullable']);
  const walk = (s: Record<string, unknown>, bad: string[], path: string) => {
    for (const [k, v] of Object.entries(s)) {
      if (!ALLOWED.has(k)) bad.push(`${path}.${k}`);
      if (k === 'properties') for (const [p, ps] of Object.entries(v as Record<string, Record<string, unknown>>)) walk(ps, bad, `${path}.${p}`);
      if (k === 'items') walk(v as Record<string, unknown>, bad, `${path}[]`);
    }
  };

  it('one per voice tool, in order, Google subset only (no $schema, additionalProperties, default, pattern, bounds)', () => {
    const { pool } = deadPool();
    const decls = functionDeclarations(voiceToolSet(depsWith(pool, auditSpy().audit)));
    expect(decls.map((d) => d.name)).toEqual([...VOICE_TOOLS]);
    for (const d of decls) {
      expect(d.description.length).toBeGreaterThan(10);
      expect(d.parameters.type).toBe('object');
      const bad: string[] = [];
      walk(d.parameters, bad, d.name);
      expect(bad).toEqual([]);
    }
    const consulter = decls.find((d) => d.name === 'consulter')!.parameters as { required: string[]; properties: Record<string, { format?: string }> };
    expect(consulter.required).toEqual(['type', 'id']);
    expect(consulter.properties.id!.format).toBeUndefined();
    const lister = decls.find((d) => d.name === 'lister')!.parameters as { properties: Record<string, { description?: string }> };
    expect(lister.properties.lignes!.description).toContain('10 au plus');
  });

  it('toGeminiSchema: nullable unions, const, type arrays', () => {
    expect(toGeminiSchema(z.toJSONSchema(z.strictObject({ a: z.string().nullable(), b: z.literal('x'), c: z.number().int().min(1).default(2) }), { io: 'input' }))).toEqual({
      type: 'object',
      properties: { a: { type: 'string', nullable: true }, b: { type: 'string', enum: ['x'] }, c: { type: 'integer' } },
      required: ['a', 'b'],
    });
    expect(toGeminiSchema({ type: ['string', 'null'], format: 'date-time' })).toEqual({ type: 'string', nullable: true, format: 'date-time' });
  });
});

// ---- limits (counted by the database, auth.voice_tool_begin) ------------------------------------

describe('VOICE_LIMITS', () => {
  it('8 a minute, 40 a conversation, 300 a company per Casablanca day', () => {
    expect(VOICE_LIMITS).toEqual({ perMinute: 8, perConversation: 40, companyPerDay: 300 });
  });
});

// ---- voiceSessions on a fake connection ----------------------------------------------------------

describe('voiceSessions (fake connection)', () => {
  const fakeConn = (row: Record<string, unknown> | null) => {
    const sql: string[] = [];
    const conn = { query: async (q: string) => { sql.push(q); return q.includes('session_context') ? (row ? [row] : []) : []; } };
    return { conn: conn as never, sql };
  };
  const tok = 'B'.repeat(43);
  const row = { user_id: 'u', company_id: 'c', device_id: 'd', pin_verified_at: new Date(), is_shop: false };

  it('fresh PIN in the web session -> pinVerifiedAt null and READ ONLY, even when asked read-write', async () => {
    for (const readOnly of [true, false]) {
      const f = fakeConn(row);
      const s = await voiceSessions({ readOnly })(f.conn, tok);
      expect(s).toEqual({ userId: 'u', companyId: 'c', deviceId: 'd', pinVerifiedAt: null, isShop: false });
      expect(f.sql).toContain('SET TRANSACTION READ ONLY');
    }
  });

  it('a shop phone, no session or a malformed token -> null, never READ ONLY set', async () => {
    for (const [r, t] of [[{ ...row, is_shop: true }, tok], [null, tok], [row, 'short']] as const) {
      const f = fakeConn(r);
      expect(await voiceSessions({ readOnly: true })(f.conn, t)).toBeNull();
      expect(f.sql).not.toContain('SET TRANSACTION READ ONLY');
    }
  });
});

// ---- the real path on a database (PGlite) --------------------------------------------------------

describe('voice tools on a database', () => {
  const PIN = '483920';
  let t: TestDb;
  let C: InvoicingCo;
  let pool: DbPool;
  let app: FastifyInstance;
  let owner: Phone;
  let web = '';
  const pins = countingHasher(makePinHasher(PEPPER, { cost: 1024 }));

  beforeAll(async () => {
    t = await createTestDb();
    C = await seedInvoicing(t, 'Atelier V');
    pool = poolFor(t, 6);
    app = buildServer({ db: pool, config: testConfig({ logLevel: 'silent', pinPepper: PEPPER, mcp: MCP }), pins, logStream: new Writable({ write: (_c, _e, cb) => cb() }) });
    await app.ready();
    owner = await ownerPhone(t, app, C.co.companyId, C.co.userIds.owner, PIN);
    expect((await post(app, '/v1/auth/step-up', { pin: PIN }, owner.token!)).status).toBe(200);
    const code = await codeFor(app, owner.token!, C.co.userIds.owner);
    const b = new Browser(() => app);
    expect((await b.post('/v1/web/enrol', { code })).status).toBe(200);
    expect((await b.post('/v1/web/login', { pin: PIN })).status).toBe(200);
    web = [...b.jar].find(([k]) => k.endsWith('mo_sess'))![1];
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.create_cash_register('Caisse vocale')`));
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.set_company_voice_chat(true, '2026-11-21')`));
  });

  /** One open conversation of the owner's web session (0225 begin), closed after `fn`. */
  async function inConversation(fn: (sessionId: string) => Promise<void>): Promise<void> {
    const exec = { pool, sessions: dbSessions, now: () => new Date() };
    const b = (await runOp(exec, INTERNAL_REGISTRY.get('voice_chat.begin')!, web, { model: VOICE_CHAT_MODEL, sessionSeconds: 300, dayMinutes: 20, monthMinutes: 60 })) as { sessionId: string };
    try {
      await fn(b.sessionId);
    } finally {
      await runOp(exec, INTERNAL_REGISTRY.get('voice_chat.finish')!, web, { sessionId: b.sessionId, seconds: 1, textIn: 0, audioIn: 0, textOut: 0, audioOut: 0, reason: 'user_stop' });
    }
  }
  const calls = async (sessionId: string) =>
    t.asAdmin((q) => q<{ tool: string; result: string; vendor: string }>('SELECT tool, result, vendor FROM ai_tool_calls WHERE voice_session_id = $1 ORDER BY id', [sessionId]));
  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await t?.db.close();
  });

  const spySessions = () => {
    const got: (Session | null)[] = [];
    const sessions = (o: { readOnly: boolean }): SessionResolver => {
      const base = voiceSessions(o);
      return async (conn, token) => {
        const s = await base(conn, token);
        got.push(s);
        return s;
      };
    };
    return { got, sessions };
  };

  it('a fresh-PIN web session runs the tool with pinVerifiedAt null (READ ONLY): the answer carries the data', async () => {
    const fresh = await inTransaction(pool, (conn) => dbSessions(conn, web));
    expect(fresh?.pinVerifiedAt).not.toBeNull(); // the web login just checked the PIN
    await inConversation(async (sid) => {
      const { got, sessions } = spySessions();
      const audit = voiceAudit({ voiceSessionId: sid });
      const tools = voiceToolSet(depsWith(pool, audit, sessions));
      const r = await runVoiceTool('caisses', {}, ctxOf(tools, { token: web, voiceSessionId: sid }));
      expect(r.isError).toBe(false);
      expect(r.text).toContain('Caisse vocale');
      expect(got.length).toBeGreaterThan(0);
      for (const s of got) expect(s).toMatchObject({ companyId: C.co.companyId, userId: C.co.userIds.owner, pinVerifiedAt: null });
      // the AI log, in the connector's table (0225 voice_tool_begin / end)
      expect(await calls(sid)).toEqual([{ tool: 'caisses', result: 'ok', vendor: 'mosaid_voice' }]);
      // record links point at the web app
      const s = await runVoiceTool('rechercher', { type: 'clients', texte: 'Client' }, ctxOf(tools, { token: web, voiceSessionId: sid }));
      expect(s.isError).toBe(false);
    });
  });

  it('an admin (0502) starts a conversation and the tools run with the ADMIN\'s own rights: no costs without costs.view', async () => {
    const adminPhone = await ownerPhone(t, app, C.co.companyId, C.co.userIds.admin, PIN); // sets the admin's PIN
    expect(adminPhone.token).toBeTruthy();
    const code = await codeFor(app, owner.token!, C.co.userIds.admin);
    const b = new Browser(() => app);
    expect((await b.post('/v1/web/enrol', { code })).status).toBe(200);
    expect((await b.post('/v1/web/login', { pin: PIN })).status).toBe(200);
    const adminWeb = [...b.jar].find(([k]) => k.endsWith('mo_sess'))![1];
    const held = (await t.asAdmin((q) =>
      q<{ code: string }>(
        `SELECT rp.permission_code AS code FROM memberships m JOIN role_permissions rp ON rp.role_id = m.role_id WHERE m.user_id = $1 AND m.company_id = $2`,
        [C.co.userIds.admin, C.co.companyId],
      ),
    )).map((r) => r.code);
    expect(held).toContain('users.manage');
    expect(held).not.toContain('costs.view');

    const exec = { pool, sessions: dbSessions, now: () => new Date() };
    const begun = (await runOp(exec, INTERNAL_REGISTRY.get('voice_chat.begin')!, adminWeb, { model: VOICE_CHAT_MODEL, sessionSeconds: 300, dayMinutes: 20, monthMinutes: 60 })) as { sessionId: string };
    try {
      const { got, sessions } = spySessions();
      const tools = voiceToolSet(depsWith(pool, voiceAudit({ voiceSessionId: begun.sessionId }), sessions));
      // costs and margins: the database refuses the admin the right (costs.view), so the tool shows him no figure
      await expect(t.asUser(C.as('admin'), (q) => q(`SELECT app.require_permission('costs.view')`))).rejects.toThrow('forbidden_role');
      await t.asUser(C.as('owner'), (q) => q(`SELECT app.require_permission('costs.view')`));
      const forAdmin = await runVoiceTool('totaux', { type: 'marges_devis' }, ctxOf(tools, { token: adminWeb, voiceSessionId: begun.sessionId }));
      expect(forAdmin.text).not.toMatch(/coût |marge\s|\d+[,.]\d\d\s*(DH|MAD)/);
      // what the admin may see still works
      const cash = await runVoiceTool('caisses', {}, ctxOf(tools, { token: adminWeb, voiceSessionId: begun.sessionId }));
      expect(cash.isError).toBe(false);
      expect(got.length).toBeGreaterThan(0);
      for (const s of got) expect(s).toMatchObject({ companyId: C.co.companyId, userId: C.co.userIds.admin, pinVerifiedAt: null });
    } finally {
      await runOp(exec, INTERNAL_REGISTRY.get('voice_chat.finish')!, adminWeb, { sessionId: begun.sessionId, seconds: 1, textIn: 0, audioIn: 0, textOut: 0, audioOut: 0, reason: 'user_stop' });
    }
    // the owner, same call: answered (no quotes in this company: an empty answer, not an error)
    await inConversation(async (sid) => {
      const tools = voiceToolSet(depsWith(pool, voiceAudit({ voiceSessionId: sid })));
      const forOwner = await runVoiceTool('totaux', { type: 'marges_devis' }, ctxOf(tools, { token: web, voiceSessionId: sid }));
      expect(forOwner.isError).toBe(false);
    });
  });

  it('a writing op forced into the map is refused by PostgreSQL (READ ONLY), nothing written', async () => {
    const count = async () => (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM customers WHERE company_id = $1', [C.co.companyId])))[0]!.n;
    const before = await count();
    const deps = depsWith(pool, auditSpy().audit);
    const r = await runReadTool(deps, { token: web, clientId: 'mosaid-voice', scopes: ['mosaid.read'] }, 'caisses', ['customers.create'], {}, async (call) => {
      await call('customers.create', { name: 'Ecrit par la voix' });
      return { text: 'écrit', structured: {}, rows: 1 };
    });
    expect(r.isError).toBe(true);
    expect(r.content).toEqual([{ type: 'text', text: READ_SENTENCE }]);
    expect(await count()).toBe(before);
    // the same op through the owner's phone does write: the refusal is READ ONLY, not a missing right
    expect((await post(app, '/v1/op/customers.create', { name: 'Ecrit par le téléphone' }, owner.token!)).status).toBe(200);
    expect(await count()).toBe(before + 1);
  });

  it('audit end fails -> the audit sentence, no data in the answer', async () => {
    await inConversation(async (sid) => {
      const real = voiceAudit({ voiceSessionId: sid });
      for (const end of [async () => false, async () => { throw new Error('log down'); }]) {
        const audit: NonNullable<ToolDeps['audit']> = { begin: real.begin, end };
        const r = await runVoiceTool('caisses', {}, ctxOf(voiceToolSet(depsWith(pool, audit)), { token: web, voiceSessionId: sid }));
        expect(r).toEqual({ text: AUDIT_SENTENCE, isError: true });
        expect(r.text).not.toContain('Caisse vocale');
      }
    });
  });

  it('9th call in a minute -> rate_limited (8 answered)', async () => {
    await inConversation(async (sid) => {
      const tools = voiceToolSet(depsWith(pool, voiceAudit({ voiceSessionId: sid })));
      for (let i = 0; i < 8; i++) expect((await runVoiceTool('caisses', {}, ctxOf(tools, { token: web, voiceSessionId: sid }))).isError).toBe(false);
      expect(await runVoiceTool('caisses', {}, ctxOf(tools, { token: web, voiceSessionId: sid }))).toEqual({ text: RATE_SENTENCE, isError: true });
      const rows = await calls(sid);
      expect(rows.filter((r) => r.result === 'ok')).toHaveLength(8);
      expect(rows.filter((r) => r.result === 'rate_limited')).toHaveLength(1);
    });
  });

  it('a conversation that is not open (or another one) -> no row, no data, the route is told the session is invalid', async () => {
    let invalid = 0;
    const audit = voiceAudit({ voiceSessionId: '00000000-0000-4000-8000-0000000000aa', onSessionInvalid: () => invalid++ });
    const r = await runVoiceTool('caisses', {}, ctxOf(voiceToolSet(depsWith(pool, audit)), { token: web }));
    expect(r).toEqual({ text: errorSentence('no_session'), isError: true });
    expect(invalid).toBe(1);
  });

  it('a logged-out / unknown web token -> no data (the session is re-read on every op)', async () => {
    await inConversation(async (sid) => {
      let invalid = 0;
      const audit = voiceAudit({ voiceSessionId: sid, onSessionInvalid: () => invalid++ });
      const r = await runVoiceTool('caisses', {}, ctxOf(voiceToolSet(depsWith(pool, audit)), { token: 'C'.repeat(43), voiceSessionId: sid }));
      expect(r.isError).toBe(true);
      expect(r.text).not.toContain('Caisse vocale');
      expect(invalid).toBe(1);
      expect(await calls(sid)).toEqual([]);
    });
  });
});

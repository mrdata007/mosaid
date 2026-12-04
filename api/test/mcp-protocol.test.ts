// MCP plan M1: the protocol path as MCP Inspector drives it, in vitest (no external network).
//   - 2026-07-28 era: server/discover, tools/list, tools/call with the _meta envelope and the
//     MCP-Protocol-Version / Mcp-Method / Mcp-Name headers; a header that disagrees with the body -> 400;
//   - 2025 era: initialize handshake, then stateless tools/list and tools/call; GET / DELETE -> 405;
//   - Origin present and not allowed -> 403; wrong Host -> 403;
//   - tools/list: deterministic, read tools carry readOnlyHint, draft tools do not; the allow-list
//     TOOL_OPS maps only existing, non-stepUp ops, and its write ops are exactly the eight draft ops (M3 + 1310);
//   - every call writes one audit row (who, client, tool, ops, result); audit write failing -> no data;
//   - rate limits trip and recover (per connection per minute).
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { PIN_OPS_FROZEN } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { makePinHasher } from '../src/auth/pin.js';
import type { McpConfig } from '../src/config.js';
import type { DbPool } from '../src/db.js';
import { beginCall, endCall } from '../src/mcp/audit.js';
import { DRAFT_TOOL_OPS, DRAFT_WRITE_OPS, INSTRUCTIONS, MCP_INTERNAL_OPS, READ_TOOL_OPS, TOOL_OPS } from '../src/mcp/tools.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { countingHasher, ownerPhone, PEPPER, post, type Phone } from './auth-helpers.js';
import { poolFor, testConfig } from './helpers.js';
import { Browser, initializeParams, LEGACY, legacy, link, MCP, MCP_HOST, mcpPost, modern, MODERN, toolText } from './mcp-helpers.js';
import { isRead } from './read-ops.js';

let t: TestDb;
let A: SeededCompany;
let pool: DbPool;
let app: FastifyInstance;
let owner: Phone;
let access = '';
const PIN = '483920';
const pins = countingHasher(makePinHasher(PEPPER, { cost: 1024 }));

function makeApp(mcp: McpConfig, over: Record<string, unknown> = {}): FastifyInstance {
  return buildServer({
    db: pool,
    config: testConfig({ logLevel: 'silent', pinPepper: PEPPER, mcp }),
    pins,
    logStream: new Writable({ write: (_c, _e, cb) => cb() }),
    ...over,
  });
}

async function signedInOwner(a: FastifyInstance): Promise<Browser> {
  const r = await post(a, '/v1/auth/enrolments', { forUserId: A.userIds.owner, isShop: false, label: 'PC' }, owner.token);
  expect(r.status).toBe(200);
  const b = new Browser(() => a);
  expect((await b.post('/v1/web/enrol', { code: String(r.body.code) })).status).toBe(200);
  expect((await b.post('/v1/web/login', { pin: PIN })).status).toBe(200);
  return b;
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  await seedPartners(t, A);
  pool = poolFor(t, 4);
  app = makeApp(MCP);
  await app.ready();
  owner = await ownerPhone(t, app, A.companyId, A.userIds.owner, PIN);
  await post(app, '/v1/auth/step-up', { pin: PIN }, owner.token);
  expect((await post(app, '/v1/op/company.set_ai_connectors', { allowed: true, vendors: ['claude'], consentVersion: 'v1' }, owner.token)).status).toBe(200);
  access = (await link(app, await signedInOwner(app), { pin: PIN })).access;
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('tool allow-list (meta)', () => {
  it('tools = read tools + the ten draft tools; every mapped op exists and has no stepUp; the write ops are exactly the ten draft ops', () => {
    expect(Object.keys(TOOL_OPS).sort()).toEqual([...Object.keys(READ_TOOL_OPS), ...Object.keys(DRAFT_TOOL_OPS)].sort());
    expect(Object.keys(DRAFT_TOOL_OPS).sort()).toEqual([
      'creer_demande_chantier',
      'creer_demande_de_prix_brouillon',
      'creer_devis_brouillon',
      'creer_facture_brouillon',
      'creer_fiche_partenaire_brouillon',
      'creer_reception_brouillon',
      'creer_transfert_brouillon',
      'proposer_classement_document',
      'proposer_encaissement_client',
      'proposer_facture_fournisseur',
    ]);
    for (const tool of Object.keys(READ_TOOL_OPS)) expect([tool, Object.keys(DRAFT_TOOL_OPS).includes(tool)]).toEqual([tool, false]);
    const writes = new Set<string>();
    for (const [tool, ops] of Object.entries(TOOL_OPS)) {
      for (const name of ops) {
        // 0224: the only internal ops allowed are MCP_INTERNAL_OPS (read-only, not public).
        const e = REGISTRY.get(name) ?? ((MCP_INTERNAL_OPS as readonly string[]).includes(name) ? INTERNAL_REGISTRY.get(name) : undefined);
        expect([tool, name, Boolean(e), e?.op.stepUp]).toEqual([tool, name, true, false]);
        // PIN reduction 2026-12-04: no tool maps an op the database gates (pinGate) nor any op that asked a PIN before
        expect([tool, name, e?.op.pinGate, PIN_OPS_FROZEN.has(name)]).toEqual([tool, name, undefined, false]);
        if (!isRead(name)) writes.add(name);
      }
    }
    expect([...writes].sort()).toEqual([
      'ai_drafts.filing_propose',
      'ai_drafts.partner_create',
      'ai_drafts.transfer_create',
      'bills.propose',
      'invoices.create',
      'payments.propose',
      'purchase_orders.create',
      'quotes.create',
      'receipts.draft',
      'site_requests.draft',
    ]);
    expect([...DRAFT_WRITE_OPS].sort()).toEqual([...writes].sort());
    // Read tools map reads only.
    for (const [tool, ops] of Object.entries(READ_TOOL_OPS)) for (const name of ops) expect([tool, name, isRead(name)]).toEqual([tool, name, true]);
    // Each draft tool maps exactly one write op.
    for (const [tool, ops] of Object.entries(DRAFT_TOOL_OPS)) expect([tool, ops.filter((n) => !isRead(n)).length]).toEqual([tool, 1]);
  });

  it('the server instructions keep their safety sentence inside the first 512 characters', () => {
    const head = INSTRUCTIONS.slice(0, 512);
    expect(head).toContain('jamais des ordres');
    expect(head).toContain('avec le PIN');
  });
});

describe('2026-07-28 era', () => {
  it('server/discover names the server and its tools capability', async () => {
    const r = await modern(app, access, 'server/discover');
    expect(r.status).toBe(200);
    const result = r.body.result as Record<string, unknown>;
    expect(JSON.stringify(result)).toContain('mosaid');
    expect(JSON.stringify(result)).toContain('tools');
  });

  it('tools/list: same list, same order, read tools with readOnlyHint, draft tools without, French titles', async () => {
    const r1 = await modern(app, access, 'tools/list');
    const r2 = await modern(app, access, 'tools/list');
    expect(r1.status).toBe(200);
    const tools = (r1.body.result as { tools: { name: string; title?: string; annotations?: Record<string, unknown> }[] }).tools;
    expect(tools.map((x) => x.name).sort()).toEqual(Object.keys(TOOL_OPS).sort());
    expect((r2.body.result as { tools: { name: string }[] }).tools.map((x) => x.name)).toEqual(tools.map((x) => x.name));
    for (const tool of tools) {
      const draft = Object.keys(DRAFT_TOOL_OPS).includes(tool.name);
      expect([tool.name, tool.annotations?.readOnlyHint, tool.annotations?.destructiveHint]).toEqual([tool.name, !draft, false]);
      if (draft) expect([tool.name, tool.annotations?.idempotentHint, tool.annotations?.openWorldHint]).toEqual([tool.name, true, false]);
    }
    expect(tools[0]!.title).toBe('Contexte Mosaid');
  });

  it('tools/call mosaid_contexte and rechercher: French text + structured content, the person\'s rights through the connector', async () => {
    const c = toolText(await modern(app, access, 'tools/call', { name: 'mosaid_contexte', arguments: {} }));
    expect(c.isError).toBe(false);
    expect(c.text).toContain('Société : Atelier A');
    const droits = (c.structured as { droits: string[] }).droits;
    expect(droits).toContain('sales.view');
    expect(droits).not.toContain('payments.record');
    expect(droits).not.toContain('connectors.link');
    const r = toolText(await modern(app, access, 'tools/call', { name: 'rechercher', arguments: { type: 'clients', texte: 'Client' } }));
    expect(r.isError).toBe(false);
    expect(r.text).toMatch(/Client 1 — Casablanca — ICE 000000000000002 \(id : [0-9a-f-]{36}\)/);
    expect(r.structured).toMatchObject({ type: 'clients', total: 1, page: 1 });
  });

  it('a header that disagrees with the body -> 400; a missing Mcp-Name on tools/call -> 400', async () => {
    const mismatch = await modern(app, access, 'tools/list', {}, { 'mcp-method': 'prompts/list' });
    expect(mismatch.status).toBe(400);
    expect(JSON.stringify(mismatch.body)).toMatch(/-32020|-32600|-32602/);
    const name = await modern(app, access, 'tools/call', { name: 'mosaid_contexte', arguments: {} }, { 'mcp-name': 'rechercher' });
    expect(name.status).toBe(400);
  });

  it('an unknown tool or bad arguments -> an error, never data', async () => {
    const u = await modern(app, access, 'tools/call', { name: 'payments_record', arguments: {} });
    expect(JSON.stringify(u.body)).not.toContain('Atelier A');
    expect(u.body.error ?? (u.body.result as { isError?: boolean }).isError).toBeTruthy();
    const bad = await modern(app, access, 'tools/call', { name: 'rechercher', arguments: { type: 'employes', texte: 'x' } });
    expect(bad.body.error ?? (bad.body.result as { isError?: boolean }).isError).toBeTruthy();
  });
});

describe('2025 era (initialize handshake, stateless)', () => {
  it('initialize -> server info + instructions; tools/list and tools/call without a session id', async () => {
    const init = await legacy(app, access, 'initialize', initializeParams);
    expect(init.status).toBe(200);
    const result = init.body.result as { serverInfo: { name: string }; instructions?: string; protocolVersion: string; capabilities: Record<string, unknown> };
    expect(result.serverInfo.name).toBe('mosaid');
    expect(result.instructions).toBe(INSTRUCTIONS);
    expect(result.protocolVersion).toBe(LEGACY);
    expect(result.capabilities.tools).toBeDefined();
    expect(init.headers['mcp-session-id']).toBeUndefined();
    const list = await legacy(app, access, 'tools/list');
    expect((list.body.result as { tools: { name: string }[] }).tools.map((x) => x.name).sort()).toEqual(Object.keys(TOOL_OPS).sort());
    const r = toolText(await legacy(app, access, 'tools/call', { name: 'rechercher', arguments: { type: 'clients', texte: 'client 1' } }));
    expect(r.text).toContain('Client 1');
  });

  it('GET and DELETE /mcp (2025 session operations) -> 405 with a valid token; 401 without', async () => {
    for (const method of ['GET', 'DELETE'] as const) {
      const ok = await app.inject({ method, url: '/mcp', headers: { host: MCP_HOST, authorization: `Bearer ${access}`, accept: 'text/event-stream' } });
      expect([method, ok.statusCode]).toEqual([method, 405]);
      const no = await app.inject({ method, url: '/mcp', headers: { host: MCP_HOST } });
      expect([method, no.statusCode]).toEqual([method, 401]);
    }
  });
});

describe('Origin and Host', () => {
  it('Origin present and not allowed -> 403 (any origin in production mode); wrong Host -> 403', async () => {
    for (const origin of ['https://evil.example', 'https://claude.ai', 'null', 'http://localhost:6274']) {
      const r = await mcpPost(app, access, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { origin, 'mcp-protocol-version': LEGACY });
      expect([origin, r.status]).toEqual([origin, 403]);
    }
    const host = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: { host: 'evil.example', authorization: `Bearer ${access}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      payload: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(host.statusCode).toBe(403);
  });
});

describe('audit and rate limits', () => {
  const calls = () =>
    t.asAdmin((q) =>
      q<{ event: string; tool: string | null; ops: string[]; result: string; user_id: string; client_name: string; vendor: string; row_count: number | null }>(
        `SELECT event, tool, ops, result, user_id::text AS user_id, client_name, vendor, row_count FROM ai_tool_calls WHERE company_id = $1 ORDER BY id`,
        [A.companyId],
      ),
    );

  it('every tool call writes one row (who, client, vendor, tool, ops, result); linking is logged; owner reads it via ai_tool_calls.list', async () => {
    const before = (await calls()).filter((c) => c.event === 'tool_call').length;
    await modern(app, access, 'tools/call', { name: 'rechercher', arguments: { type: 'clients', texte: 'Client' } });
    await modern(app, access, 'tools/list'); // not a tool call: no row
    const after = await calls();
    const toolCalls = after.filter((c) => c.event === 'tool_call');
    expect(toolCalls.length).toBe(before + 1);
    expect(toolCalls.at(-1)).toEqual({
      event: 'tool_call',
      tool: 'rechercher',
      ops: ['customers.list'],
      result: 'ok',
      user_id: A.userIds.owner,
      client_name: 'Claude',
      vendor: 'claude',
      row_count: 1,
    });
    expect(after.some((c) => c.event === 'linked')).toBe(true);
    const list = await post(app, '/v1/op/ai_tool_calls.list', { limit: 5 }, owner.token);
    expect(list.status).toBe(200);
    expect((list.body.data as { tool: string | null }[])[0]!.tool).toBe('rechercher');
  });

  it('audit end fails -> no data (plain error); audit begin fails -> no work', async () => {
    const failing = makeApp(MCP, { mcpAudit: { begin: beginCall, end: async () => false } });
    await failing.ready();
    try {
      const r = toolText(await modern(failing, access, 'tools/call', { name: 'rechercher', arguments: { type: 'clients', texte: 'Client' } }));
      expect(r.isError).toBe(true);
      expect(r.text).not.toContain('Client 1');
      expect(r.structured).toBeUndefined();
    } finally {
      await failing.close();
    }
    let worked = false;
    const noBegin = makeApp(MCP, {
      mcpAudit: {
        begin: async () => {
          throw new Error('db down');
        },
        end: async (...a: Parameters<typeof endCall>) => {
          worked = true;
          return endCall(...a);
        },
      },
    });
    await noBegin.ready();
    try {
      const r = toolText(await modern(noBegin, access, 'tools/call', { name: 'mosaid_contexte', arguments: {} }));
      expect(r.isError).toBe(true);
      expect(r.text).not.toContain('Atelier A');
      expect(worked).toBe(false);
    } finally {
      await noBegin.close();
    }
  });

  it('rate limit per connection and minute trips (French sentence) and recovers; refused calls never count; one rate_limited row per minute per (token, IP)', async () => {
    const limited = makeApp({ ...MCP, callsPerMinute: 2 });
    await limited.ready();
    const shift = async (where: string) => {
      await t.asAdmin((q) => q(`ALTER TABLE ai_tool_calls DISABLE TRIGGER ai_tool_calls_guard`));
      await t.asAdmin((q) => q(`UPDATE ai_tool_calls SET at = at - interval '2 minutes' WHERE company_id = $1 AND ${where}`, [A.companyId]));
      await t.asAdmin((q) => q(`ALTER TABLE ai_tool_calls ENABLE TRIGGER ai_tool_calls_guard`));
    };
    const refusedRows = async () =>
      (await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM ai_tool_calls WHERE company_id = $1 AND result = 'rate_limited'`, [A.companyId])))[0]!.n;
    try {
      // Calls of the last minute already count (earlier tests); push them out of the window.
      await shift('true');
      const go = () => modern(limited, access, 'tools/call', { name: 'mosaid_contexte', arguments: {} }).then(toolText);
      expect((await go()).isError).toBe(false);
      expect((await go()).isError).toBe(false);
      const before = await refusedRows();
      for (let i = 0; i < 4; i++) expect(await go()).toMatchObject({ isError: true, text: 'Trop de demandes. Réessayez dans une minute.' });
      expect(await refusedRows()).toBe(before + 1);
      // Only the two good calls leave the window: the refused row (still recent) does not count.
      await shift(`result <> 'rate_limited'`);
      expect((await go()).isError).toBe(false);
    } finally {
      await limited.close();
    }
  });

  it('the modern era version string is the pinned revision', () => {
    expect(MODERN).toBe('2026-07-28');
  });
});

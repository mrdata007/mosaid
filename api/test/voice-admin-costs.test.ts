// Independent review: an admin (users.manage, no costs.view / stock_value.view) in a live conversation must get
// no cost, margin or stock value through any of the 9 voice tools. A quote with a cost estimate is seeded.
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VOICE_CHAT_MODEL } from '@erp/contract';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { makePinHasher } from '../src/auth/pin.js';
import { dbSessions } from '../src/auth/session.js';
import type { DbPool } from '../src/db.js';
import { runOp } from '../src/executor.js';
import { INTERNAL_REGISTRY, REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { runVoiceTool, voiceAudit, voiceToolDeps, voiceToolSet, VOICE_TOOLS } from '../src/voice-chat/tools.js';
import { codeFor, countingHasher, ownerPhone, PEPPER } from './auth-helpers.js';
import { poolFor, testConfig } from './helpers.js';
import { Browser, MCP } from './mcp-helpers.js';

const PIN = '483920';
const COST = 987_654; // 9 876,54 DH: distinctive
const STOCK_VALUE = 765_432; // 7 654,32 DH

describe('admin without costs.view through the 9 voice tools', () => {
  let t: TestDb;
  let C: InvoicingCo;
  let pool: DbPool;
  let app: FastifyInstance;
  let adminWeb = '';
  let ownerWeb = '';
  let quoteId = '';
  const pins = countingHasher(makePinHasher(PEPPER, { cost: 1024 }));

  const web = async (userId: string, deviceOwner: string, ownerToken: string) => {
    void deviceOwner;
    const code = await codeFor(app, ownerToken, userId);
    const b = new Browser(() => app);
    expect((await b.post('/v1/web/enrol', { code })).status).toBe(200);
    expect((await b.post('/v1/web/login', { pin: PIN })).status).toBe(200);
    return [...b.jar].find(([k]) => k.endsWith('mo_sess'))![1];
  };

  beforeAll(async () => {
    t = await createTestDb();
    C = await seedInvoicing(t, 'Atelier Rev');
    pool = poolFor(t, 6);
    app = buildServer({ db: pool, config: testConfig({ logLevel: 'silent', pinPepper: PEPPER, mcp: MCP }), pins, logStream: new Writable({ write: (_c, _e, cb) => cb() }) });
    await app.ready();
    const owner = await ownerPhone(t, app, C.co.companyId, C.co.userIds.owner, PIN);
    await ownerPhone(t, app, C.co.companyId, C.co.userIds.admin, PIN);
    ownerWeb = await web(C.co.userIds.owner, '', owner.token!);
    adminWeb = await web(C.co.userIds.admin, '', owner.token!);
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.set_company_voice_chat(true, '2026-11-21')`));
    quoteId = (
      await t.asUser(C.as('owner'), (q) =>
        q<{ v: string }>(`SELECT app.create_quote($1, $2::jsonb)::text AS v`, [C.p.customer, JSON.stringify([{ description: 'Pose', qty: 1, unit_price_centimes: 1_500_000, vat_rate_bp: 2000 }])]),
      )
    )[0]!.v;
    await t.asAdmin(async (q) => {
      await q(`UPDATE quotes SET estimate_cost_centimes = $2, margin_bp = 3333 WHERE id = $1`, [quoteId, COST]);
      await q(`INSERT INTO item_costs (company_id, item_id, total_qty_base, total_value_centimes) VALUES ($1, (SELECT id FROM items WHERE company_id = $1 AND code = 'SCREW'), 5, $2::bigint) ON CONFLICT (item_id) DO UPDATE SET total_value_centimes = $2::bigint`, [C.co.companyId, STOCK_VALUE]);
    });
  });
  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await t?.db.close();
  });

  const exec = () => ({ pool, sessions: dbSessions, now: () => new Date() });
  const begin = async (token: string) =>
    ((await runOp(exec(), INTERNAL_REGISTRY.get('voice_chat.begin')!, token, { model: VOICE_CHAT_MODEL, sessionSeconds: 300, dayMinutes: 20, monthMinutes: 60 })) as { sessionId: string }).sessionId;
  const finish = (token: string, sessionId: string) =>
    runOp(exec(), INTERNAL_REGISTRY.get('voice_chat.finish')!, token, { sessionId, seconds: 1, textIn: 0, audioIn: 0, textOut: 0, audioOut: 0, reason: 'user_stop' });

  const CALLS: [(typeof VOICE_TOOLS)[number], Record<string, unknown>][] = [
    ['compta_tableau_de_bord', {}],
    ['caisses', {}],
    ['creances_clients', {}],
    ['dettes_fournisseurs', {}],
    ['totaux', { type: 'marges_devis' }],
    ['totaux', { type: 'marges_devis', par: 'client' }],
    ['totaux', { type: 'devis', par: 'mois' }],
    ['stock', { vue: 'articles' }],
    ['stock', { vue: 'disponible' }],
    ['stock', { vue: 'mouvements' }],
    ['rechercher', { type: 'devis', texte: 'D' }],
    ['lister', { type: 'devis' }],
    ['lister', { type: 'articles' }],
  ];

  async function runAll(token: string) {
    const out: { call: string; text: string; err: boolean }[] = [];
    const todo: [string, Record<string, unknown>][] = [...CALLS, ['consulter', { type: 'devis', id: quoteId }]];
    // 8 calls a minute per conversation: one conversation per batch of 6.
    for (let i = 0; i < todo.length; i += 6) {
      const sid = await begin(token);
      try {
        const tools = voiceToolSet(voiceToolDeps({ pool, now: () => new Date(), registry: REGISTRY, webBase: 'https://app.test.ma', audit: voiceAudit({ voiceSessionId: sid }) }));
        for (const [name, args] of todo.slice(i, i + 6)) {
          const r = await runVoiceTool(name as (typeof VOICE_TOOLS)[number], args, { tools, token, voiceSessionId: sid });
          out.push({ call: `${name} ${JSON.stringify(args)}`, text: r.text, err: r.isError });
        }
      } finally {
        await finish(token, sid);
      }
    }
    return out;
  }
  const LEAK = /9[\s  .]?876|987654|9876,54|7[\s  .]?654|765432|7654,32|3333|33,33|coût|marge/i;
  // The answers print ids, and a random UUID can hold 3333 or 7654: only whole UUIDs are left out of the check.
  const leaks = (text: string) => LEAK.test(text.replace(/(?<![0-9a-f])[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}(?![0-9a-f])/gi, ''));

  it('the check itself: digits inside a UUID are no leak, a figure beside one still is', () => {
    const id = '33337654-9876-4333-8333-987654765432';
    expect(LEAK.test(id)).toBe(true);
    expect(leaks(`Chaise (id : ${id})`)).toBe(false);
    for (const figure of ['9876,54', '9 876,54', '33,33', '7654,32', '765432', 'coût']) {
      expect(leaks(`Chaise (id : ${id}) ${figure}`), figure).toBe(true);
      expect(leaks(`${figure} (id : ${id})`), figure).toBe(true);
    }
    expect(leaks('33337654-9876-4333-8333')).toBe(true); // not a whole UUID
  });

  it('owner (control): no cost, margin or stock value either (R2-T17: nobody gets them by voice)', async () => {
    const out = await runAll(ownerWeb);
    for (const o of out) expect([o.call, leaks(o.text)]).toEqual([o.call, false]);
    // normal data is still served; marges_devis is no longer a valid argument (refused), nothing else may fail
    expect(out.find((o) => o.call.startsWith('caisses'))!.err).toBe(false);
    for (const o of out.filter((x) => x.err)) expect(o.call).toMatch(/marges_devis/);
  });

  it('admin: no cost, margin or stock value in any of the 9 tools', async () => {
    {
      const out = await runAll(adminWeb);
      for (const o of out) expect([o.call, leaks(o.text)]).toEqual([o.call, false]);
      // and the admin is still served normal data
      expect(out.find((o) => o.call.startsWith('caisses'))!.err).toBe(false);
      // the only refusals allowed are the permission ones: no rate limit or other failure may hide a leak
      for (const o of out.filter((x) => x.err)) {
        if (/marges_devis/.test(o.call)) expect(o.text).toMatch(/mal formée|ne permet pas/);
        else expect(o.text).toMatch(/ne permet pas/);
      }
    }
  });
});

// Sales draft tools through /mcp (api/src/mcp/tools-draft-sales.ts, migrations 1300-1301):
//   - creer_facture_brouillon: a DRAFT customer invoice (no number, no ledger entry, no stock move);
//   - proposer_encaissement_client: a PROPOSED customer payment (no payment, no ledger entry) that a person
//     confirms with the PIN (payments.confirm_proposal posts through payments.record) or rejects (nothing moves);
//   - idempotent by reference (3 identical calls = one draft; another reference = a second one);
//   - "Brouillons autorisés" off -> 403 insufficient_scope; a role without the code -> French refusal;
//   - the draft session never confirms (stepUp -> pin_required); the database's draft tool list = DRAFT_TOOL_OPS.
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedPartners, seedCompany, type SeededCompany, type SeededPartners } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { dbTodayAwayFromMidnight } from '../../db/test/fixtures/db-day.js';
import { makePinHasher } from '../src/auth/pin.js';
import type { McpConfig } from '../src/config.js';
import type { DbPool } from '../src/db.js';
import { ApiError, mapDbError } from '../src/errors.js';
import { runOp } from '../src/executor.js';
import { draftSessions } from '../src/mcp/run.js';
import { DRAFT_TOOL_OPS } from '../src/mcp/tools.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { countingHasher, ownerPhone, PEPPER, post, type Phone } from './auth-helpers.js';
import { poolFor, testConfig } from './helpers.js';
import { Browser, link, MCP, modern, ORIGIN, toolText, type RpcRes } from './mcp-helpers.js';

let t: TestDb;
let A: SeededCompany;
let P: SeededPartners;
let pool: DbPool;
let app: FastifyInstance;
let owner: Phone;
let draftToken = '';
let achatsToken = '';
let today = '';
const PIN = '483920';
const ACHATS_PIN = '615283';
const pins = countingHasher(makePinHasher(PEPPER, { cost: 1024 }));

function makeApp(mcp: McpConfig): FastifyInstance {
  return buildServer({ db: pool, config: testConfig({ logLevel: 'silent', pinPepper: PEPPER, mcp }), pins, logStream: new Writable({ write: (_c, _e, cb) => cb() }) });
}

async function signedIn(a: FastifyInstance, userId: string, pin: string, choose: boolean): Promise<Browser> {
  const r = await post(a, '/v1/auth/enrolments', { forUserId: userId, isShop: false, label: 'PC' }, owner.token);
  expect(r.status).toBe(200);
  const b = new Browser(() => a);
  expect((await b.post('/v1/web/enrol', { code: String(r.body.code) })).status).toBe(200);
  if (choose) expect((await b.post('/v1/web/pin', { pin })).status).toBe(200);
  expect((await b.post('/v1/web/login', { pin })).status).toBe(200);
  return b;
}

const ownerOp = (name: string, payload: object) => post(app, `/v1/op/${name}`, payload, owner.token);
const stepUp = async () => expect((await post(app, '/v1/auth/step-up', { pin: PIN }, owner.token)).status).toBe(200);
const setDrafts = async (allowed: boolean) => {
  await stepUp();
  expect((await ownerOp('company.set_ai_drafts', { allowed })).status).toBe(200);
};
const n = async (table: string, where = 'true') =>
  (await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE company_id = $1 AND ${where}`, [A.companyId])))[0]!.n;
const books = async () => ({
  invoices: await n('invoices'),
  proposals: await n('customer_payment_proposals'),
  payments: await n('payments'),
  entries: await n('ledger_entries'),
  stock: await n('stock_movements'),
});
const auditOf = async (tool: string) =>
  t.asAdmin((q) =>
    q<{ result: string; created_id: string | null; ops: string[] }>(
      `SELECT result, created_id::text AS created_id, ops FROM ai_tool_calls WHERE company_id = $1 AND tool = $2 ORDER BY id`,
      [A.companyId, tool],
    ),
  );
const call = (token: string, name: string, args: Record<string, unknown>) => modern(app, token, 'tools/call', { name, arguments: args });
const idOf = (r: RpcRes): string => String((toolText(r).structured as { id: string }).id);

const invoiceArgs = (ref: string) => ({
  clientId: P.customer,
  lignes: [{ description: 'Pose de carrelage', quantite: 2, prixUnitaireCentimes: 60_000, tauxTvaBp: 2000 }],
  reference: ref,
});
const paymentArgs = (ref: string, extra: object = {}) => ({ clientId: P.customer, montantCentimes: 50_000, date: today, moyen: 'virement', note: 'Reçu par virement', reference: ref, ...extra });

beforeAll(async () => {
  t = await createTestDb();
  today = await dbTodayAwayFromMidnight(t);
  A = await seedCompany(t, 'Atelier A');
  P = await seedPartners(t, A);
  pool = poolFor(t, 4);
  app = makeApp(MCP);
  await app.ready();
  owner = await ownerPhone(t, app, A.companyId, A.userIds.owner, PIN);
  await stepUp();
  expect((await ownerOp('company.set_ai_connectors', { allowed: true, vendors: ['claude'], consentVersion: 'v1' })).status).toBe(200);
  await setDrafts(true);
  draftToken = (await link(app, await signedIn(app, A.userIds.owner, PIN, false), { pin: PIN, drafts: true })).access;
  await t.asAdmin((q) =>
    q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'connectors.link') ON CONFLICT DO NOTHING`, [A.companyId, A.roleIds.achats]),
  );
  achatsToken = (await link(app, await signedIn(app, A.userIds.achats, ACHATS_PIN, true), { pin: ACHATS_PIN, drafts: true })).access;
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('wiring', () => {
  it("the database's draft tool list (auth.connector_draft_tools, 1301) = the API's DRAFT_TOOL_OPS", async () => {
    const rows = await t.asAdmin((q) => q<{ tool: string }>('SELECT tool FROM auth.connector_draft_tools ORDER BY tool'));
    expect(rows.map((r) => r.tool)).toEqual(Object.keys(DRAFT_TOOL_OPS).sort());
  });
});

describe('creer_facture_brouillon', () => {
  it('a draft invoice: no number, no ledger entry, no stock move; French answer with the link; audit row with created_id', async () => {
    const before = await books();
    const r = await call(draftToken, 'creer_facture_brouillon', invoiceArgs('inv-1'));
    const out = toolText(r);
    expect(out.isError, out.text).toBe(false);
    const id = idOf(r);
    expect(out.text).toContain('Facture client brouillon créée pour « Client 1 »');
    expect(out.text).toContain(`${ORIGIN}/a/comptabilite/factures/${id}`);
    const inv = (await ownerOp('invoices.get', { invoiceId: id })).body.data as { status: string; number: number | null; displayNumber: string | null };
    expect(inv).toMatchObject({ status: 'draft', number: null, displayNumber: null });
    const after = await books();
    expect(after).toEqual({ ...before, invoices: before.invoices + 1 });
    expect((await auditOf('creer_facture_brouillon')).at(-1)).toEqual({ result: 'ok', created_id: id, ops: ['invoices.create', 'invoices.get'] });
  });

  it('idempotent by reference: 3 identical calls = one draft; another reference = a second draft', async () => {
    const before = await n('invoices');
    const ids = new Set<string>();
    for (let i = 0; i < 3; i++) {
      const r = await call(draftToken, 'creer_facture_brouillon', invoiceArgs('inv-retry'));
      ids.add(idOf(r));
      if (i > 0) expect(toolText(r).text).toContain('existe déjà');
    }
    expect(ids.size).toBe(1);
    expect(await n('invoices')).toBe(before + 1);
    const other = idOf(await call(draftToken, 'creer_facture_brouillon', invoiceArgs('inv-retry-B')));
    expect(ids.has(other)).toBe(false);
    expect(await n('invoices')).toBe(before + 2);
  });
});

describe('proposer_encaissement_client', () => {
  it('a proposal only: no payment, no ledger entry; idempotent by reference', async () => {
    const before = await books();
    const ids = new Set<string>();
    for (let i = 0; i < 3; i++) {
      const r = await call(draftToken, 'proposer_encaissement_client', paymentArgs('pay-1'));
      const out = toolText(r);
      expect(out.isError, out.text).toBe(false);
      expect(out.text).toContain("Rien n'est enregistré");
      expect(out.text).toContain(`${ORIGIN}/a/comptabilite/paiements-proposes`);
      ids.add(idOf(r));
    }
    expect(ids.size).toBe(1);
    const [id] = [...ids];
    expect(await books()).toEqual({ ...before, proposals: before.proposals + 1 });
    const p = (await ownerOp('payments.proposal_get', { proposalId: id })).body.data as { status: string; amountCentimes: number; method: string; paymentId: string | null };
    expect(p).toMatchObject({ status: 'proposed', amountCentimes: 50_000, method: 'transfer', paymentId: null });
    expect((await auditOf('proposer_encaissement_client')).at(-1)).toEqual({ result: 'ok', created_id: id, ops: ['payments.propose', 'payments.proposal_get'] });
  });

  it('the human path: confirm needs the PIN and then posts one payment; reject leaves nothing', async () => {
    const toConfirm = idOf(await call(draftToken, 'proposer_encaissement_client', paymentArgs('pay-confirm', { montantCentimes: 40_000 })));
    const toReject = idOf(await call(draftToken, 'proposer_encaissement_client', paymentArgs('pay-reject', { montantCentimes: 30_000 })));
    // The draft session never holds the PIN, and since the 2026-12-04 PIN reduction confirm asks none: it is refused by
    // its right (payments.record is not connector-safe: forbidden_role) and by the frozen PIN list (no tool, run.ts).
    const viaDraft = await runOp({ pool, sessions: draftSessions(MCP), now: () => new Date() }, REGISTRY.get('payments.confirm_proposal')!, draftToken, {
      clientEventId: randomUUID(),
      proposalId: toConfirm,
    }).catch((x: unknown) => x);
    expect(viaDraft instanceof ApiError ? viaDraft.code : mapDbError(viaDraft)?.code).toBe('forbidden_role');
    // Rejecting (no PIN) through the connector: payments.record is not connector-safe -> forbidden_role, nothing changes.
    const rejectViaDraft = await runOp({ pool, sessions: draftSessions(MCP), now: () => new Date() }, REGISTRY.get('payments.reject_proposal')!, draftToken, {
      proposalId: toReject,
    }).catch((x: unknown) => x);
    expect(rejectViaDraft instanceof ApiError ? rejectViaDraft.code : mapDbError(rejectViaDraft)?.code).toBe('forbidden_role');
    expect(((await ownerOp('payments.proposal_get', { proposalId: toReject })).body.data as { status: string }).status).toBe('proposed');
    const before = await books();
    await stepUp();
    const ev = randomUUID();
    const r = await ownerOp('payments.confirm_proposal', { clientEventId: ev, proposalId: toConfirm });
    expect(r.status).toBe(200);
    const paymentId = (r.body.data as { id: string }).id;
    expect(((await ownerOp('payments.confirm_proposal', { clientEventId: ev, proposalId: toConfirm })).body.data as { id: string }).id).toBe(paymentId);
    expect(((await ownerOp('payments.get', { paymentId })).body.data as { amountCentimes: number }).amountCentimes).toBe(40_000);
    expect(await n('payments')).toBe(before.payments + 1);
    const mid = await books();
    expect((await ownerOp('payments.reject_proposal', { proposalId: toReject })).status).toBe(200);
    expect(await books()).toEqual(mid);
    expect(((await ownerOp('payments.proposal_get', { proposalId: toReject })).body.data as { status: string }).status).toBe('rejected');
  });
});

describe('switch and rights', () => {
  it('"Brouillons autorisés" off -> 403 insufficient_scope for both tools, nothing created', async () => {
    await setDrafts(false);
    try {
      const before = await books();
      for (const [tool, args] of [['creer_facture_brouillon', invoiceArgs('off')], ['proposer_encaissement_client', paymentArgs('off')]] as const) {
        const r = await call(draftToken, tool, args);
        expect([tool, r.status]).toEqual([tool, 403]);
        expect(String(r.headers['www-authenticate'])).toContain('error="insufficient_scope"');
      }
      expect(await books()).toEqual(before);
    } finally {
      await setDrafts(true);
    }
  });

  it('a role without the code (achats: no sales.manage, no payments.propose) -> French refusal, nothing created', async () => {
    const before = await books();
    for (const [tool, args] of [['creer_facture_brouillon', invoiceArgs('achats')], ['proposer_encaissement_client', paymentArgs('achats')]] as const) {
      const out = toolText(await call(achatsToken, tool, args));
      expect([tool, out]).toMatchObject([tool, { isError: true, text: 'Votre rôle dans Mosaid ne permet pas de préparer ce brouillon.' }]);
      expect((await auditOf(tool)).at(-1)).toMatchObject({ result: 'forbidden_role', created_id: null });
    }
    expect(await books()).toEqual(before);
  });
});

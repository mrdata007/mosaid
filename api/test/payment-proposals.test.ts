// 1300 proposed customer payments through the API (REVIEW STOP: money):
//   - payments.propose: a proposal only (no payment, no allocation, no ledger entry, no client_events
//     customer_payment); replay-safe by clientEventId; checks (posted invoice of that customer, over_allocated,
//     cheque number); payments.propose right (checker refused); company wall;
//   - payments.confirm_proposal: PIN (stepUp), payments.record; posts through the payments.record path (payment,
//     allocation, ledger entry when the ledger is on, the invoice is paid); replay = the same payment;
//   - payments.reject_proposal: nothing moves; a rejected / confirmed proposal cannot be decided again;
//   - payments.proposals / proposal_get: payments.view; another company's id -> null.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useSeedCostBasis, type Role } from '../../db/src/seed.js';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { dbTodayAwayFromMidnight } from '../../db/test/fixtures/db-day.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

useSeedCostBasis('ttc');

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let today = '';

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) } : null;
};
const tok = (c: InvoicingCo, role: Role, fresh = true) => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh });
  return k;
};
type Body = { data?: Record<string, unknown> & { id?: string }; code?: string };
async function op(name: string, token: string, payload: object = {}): Promise<{ status: number; body: Body }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Body };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const n = async (sql: string, p: unknown[]) => (await t.asAdmin((q) => q<{ n: number }>(sql, p)))[0]!.n;
const books = async (c: InvoicingCo) => ({
  payments: await n(`SELECT count(*)::int AS n FROM payments WHERE company_id = $1`, [c.co.companyId]),
  allocations: await n(`SELECT count(*)::int AS n FROM payment_allocations WHERE company_id = $1`, [c.co.companyId]),
  entries: await n(`SELECT count(*)::int AS n FROM ledger_entries WHERE company_id = $1`, [c.co.companyId]),
  cash: await n(`SELECT count(*)::int AS n FROM cash_movements WHERE company_id = $1`, [c.co.companyId]),
});

const LINE = { description: 'Pose', qty: 2, unitPriceCentimes: 50000, vatRateBp: 2000 };
async function postedInvoice(c: InvoicingCo): Promise<string> {
  const ventes = tok(c, 'ventes');
  const { id } = await data<{ id: string }>('invoices.create', ventes, { clientEventId: randomUUID(), customerId: c.p.customer, lines: [LINE] });
  const { checkId } = await data<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: id });
  await data('checks.decide', tok(c, 'checker'), { checkId, approve: true });
  await data('invoices.post', ventes, { invoiceId: id });
  return id;
}
const proposal = (c: InvoicingCo, extra: object = {}) => ({
  clientEventId: randomUUID(),
  customerId: c.p.customer,
  method: 'transfer',
  amountCentimes: 120000,
  paidOn: today,
  ...extra,
});

beforeAll(async () => {
  t = await createTestDb();
  today = await dbTodayAwayFromMidnight(t);
  L = await seedInvoicing(t, 'Atelier L', { live: true });
  B = await seedInvoicing(t, 'Atelier B', { live: true });
  for (const c of [L, B]) await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  await ledgerOn(t, L.co.companyId);
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig({ filesMasterKey: { id: 'test-bank', key: Buffer.alloc(32, 11) } }), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('payments.propose', () => {
  it('a proposal touches nothing in the books; replay -> same id; other content -> invalid_event', async () => {
    const inv = await postedInvoice(L);
    const before = await books(L);
    const body = proposal(L, { allocations: [{ documentId: inv, amountCentimes: 120000 }], note: 'Virement reçu ce matin' });
    const a = await data<{ id: string }>('payments.propose', tok(L, 'ventes'), body);
    expect((await data<{ id: string }>('payments.propose', tok(L, 'ventes'), body)).id).toBe(a.id);
    expect(await op('payments.propose', tok(L, 'ventes'), { ...body, amountCentimes: 1000 })).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    expect(await books(L)).toEqual(before);
    expect(await n(`SELECT count(*)::int AS n FROM customer_payment_proposals WHERE company_id = $1 AND client_event_id = $2`, [L.co.companyId, body.clientEventId])).toBe(1);
    const p = await data<{ status: string; amountCentimes: number; allocations: { documentId: string; displayNumber: string | null; amountCentimes: number }[]; paymentId: string | null; note: string }>(
      'payments.proposal_get',
      tok(L, 'finance'),
      { proposalId: a.id },
    );
    expect(p).toMatchObject({ status: 'proposed', amountCentimes: 120000, paymentId: null, note: 'Virement reçu ce matin' });
    expect(p.allocations).toEqual([{ documentId: inv, displayNumber: expect.any(String), amountCentimes: 120000 }]);
    const list = await data<{ id: string }[]>('payments.proposals', tok(L, 'finance'), {});
    expect(list.map((x) => x.id)).toContain(a.id);
  });

  it('checks: draft or other customer invoice -> not_found; over the amount -> over_allocated; cheque needs a number; future date refused', async () => {
    const ventes = tok(L, 'ventes');
    const draft = await data<{ id: string }>('invoices.create', ventes, { clientEventId: randomUUID(), customerId: L.p.customer, lines: [LINE] });
    expect(await op('payments.propose', ventes, proposal(L, { allocations: [{ documentId: draft.id, amountCentimes: 100 }] }))).toMatchObject({ status: 404 });
    const inv = await postedInvoice(L);
    expect(await op('payments.propose', ventes, proposal(L, { amountCentimes: 100, allocations: [{ documentId: inv, amountCentimes: 200 }] }))).toMatchObject({
      status: 400,
      body: { code: 'over_allocated' },
    });
    expect(await op('payments.propose', ventes, proposal(L, { method: 'cheque' }))).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    expect((await op('payments.propose', ventes, proposal(L, { paidOn: '2999-01-01' }))).status).toBe(400);
  });

  it('rights and wall: checker (no payments.propose) -> 403; another company customer / invoice -> 404, nothing written', async () => {
    const before = await n(`SELECT count(*)::int AS n FROM customer_payment_proposals`, []);
    expect(await op('payments.propose', tok(L, 'checker'), proposal(L))).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect((await op('payments.propose', tok(B, 'ventes'), proposal(L))).status).toBe(404);
    const invL = await postedInvoice(L);
    expect((await op('payments.propose', tok(B, 'ventes'), proposal(B, { allocations: [{ documentId: invL, amountCentimes: 100 }] }))).status).toBe(404);
    expect(await n(`SELECT count(*)::int AS n FROM customer_payment_proposals`, [])).toBe(before);
  });
});

describe('payments.confirm_proposal / reject_proposal', () => {
  it('confirm: PIN required; then the payments.record path posts (payment, allocation, ledger entry, invoice paid); replay -> same payment', async () => {
    const inv = await postedInvoice(L);
    const { id } = await data<{ id: string }>('payments.propose', tok(L, 'ventes'), proposal(L, { allocations: [{ documentId: inv, amountCentimes: 120000 }] }));
    const before = await books(L);
    const ev = randomUUID();
    const body = { clientEventId: ev, proposalId: id };
    expect(await op('payments.confirm_proposal', tok(L, 'finance', false), body)).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    expect(await op('payments.confirm_proposal', tok(L, 'checker'), body)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect((await op('payments.confirm_proposal', tok(B, 'finance'), body)).status).toBe(404);
    expect(await books(L)).toEqual(before);
    const pay = await data<{ id: string }>('payments.confirm_proposal', tok(L, 'finance'), body);
    expect((await data<{ id: string }>('payments.confirm_proposal', tok(L, 'finance'), body)).id).toBe(pay.id);
    const after = await books(L);
    expect(after.payments - before.payments).toBe(1);
    expect(after.allocations - before.allocations).toBe(1);
    expect(after.entries).toBeGreaterThan(before.entries);
    const payment = await data<{ amountCentimes: number; method: string; allocations: { documentId: string; amountCentimes: number }[] }>('payments.get', tok(L, 'finance'), { paymentId: pay.id });
    expect(payment).toMatchObject({ amountCentimes: 120000, method: 'transfer', allocations: [{ documentId: inv, amountCentimes: 120000 }] });
    const i = await data<{ openCentimes: number; paymentState: string }>('invoices.get', tok(L, 'finance'), { invoiceId: inv });
    expect(i.openCentimes).toBe(0);
    expect(await data('payments.proposal_get', tok(L, 'finance'), { proposalId: id })).toMatchObject({ status: 'confirmed', paymentId: pay.id });
    // decided: a new confirm or a reject -> already_decided
    expect(await op('payments.confirm_proposal', tok(L, 'finance'), { clientEventId: randomUUID(), proposalId: id })).toMatchObject({ status: 409, body: { code: 'already_decided' } });
    expect(await op('payments.reject_proposal', tok(L, 'finance'), { proposalId: id })).toMatchObject({ status: 409, body: { code: 'already_decided' } });
    await expectLedgerClean(t, L.as('owner'));
  });

  it('an event already used is refused (invalid_event): two identical proposals, same event -> the second gets nothing and stays proposed', async () => {
    const same = { amountCentimes: 4321, paidOn: today };
    const a = (await data<{ id: string }>('payments.propose', tok(L, 'ventes'), proposal(L, same))).id;
    const b = (await data<{ id: string }>('payments.propose', tok(L, 'ventes'), proposal(L, same))).id;
    const ev = randomUUID();
    const pay = (await data<{ id: string }>('payments.confirm_proposal', tok(L, 'finance'), { clientEventId: ev, proposalId: a })).id;
    const before = await books(L);
    expect(await op('payments.confirm_proposal', tok(L, 'finance'), { clientEventId: ev, proposalId: b })).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    expect(await books(L)).toEqual(before);
    expect(await data('payments.proposal_get', tok(L, 'finance'), { proposalId: b })).toMatchObject({ status: 'proposed', paymentId: null });
    // an event of a plain payments.record is refused too
    const recEv = randomUUID();
    await data('payments.record', tok(L, 'finance'), { clientEventId: recEv, customerId: L.p.customer, method: 'transfer', amountCentimes: 4321, paidOn: today });
    const before2 = await books(L);
    expect(await op('payments.confirm_proposal', tok(L, 'finance'), { clientEventId: recEv, proposalId: b })).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    expect(await books(L)).toEqual(before2);
    // the database also keeps one proposal per payment
    await expect(
      t.asAdmin((q) => q(`UPDATE customer_payment_proposals SET status = 'confirmed', payment_id = $2, confirm_event_id = gen_random_uuid(), decided_by = proposed_by, decided_at = now() WHERE id = $1`, [b, pay])),
    ).rejects.toThrow(/customer_payment_proposals_payment_uq/);
  });

  it('confirm after the invoice was paid meanwhile -> over_allocated, nothing written, the proposal stays proposed', async () => {
    const inv = await postedInvoice(L);
    const { id } = await data<{ id: string }>('payments.propose', tok(L, 'ventes'), proposal(L, { allocations: [{ documentId: inv, amountCentimes: 120000 }] }));
    await data('payments.record', tok(L, 'finance'), {
      clientEventId: randomUUID(), customerId: L.p.customer, method: 'transfer', amountCentimes: 120000, paidOn: today, allocations: [{ documentId: inv, amountCentimes: 120000 }],
    });
    const before = await books(L);
    expect(await op('payments.confirm_proposal', tok(L, 'finance'), { clientEventId: randomUUID(), proposalId: id })).toMatchObject({ status: 400, body: { code: 'over_allocated' } });
    expect(await books(L)).toEqual(before);
    expect(await data('payments.proposal_get', tok(L, 'finance'), { proposalId: id })).toMatchObject({ status: 'proposed', paymentId: null });
  });

  it('confirm of a cash proposal goes to the default register', async () => {
    const { id } = await data<{ id: string }>('payments.propose', tok(L, 'ventes'), proposal(L, { method: 'cash', amountCentimes: 5000 }));
    const before = await books(L);
    await data('payments.confirm_proposal', tok(L, 'finance'), { clientEventId: randomUUID(), proposalId: id });
    const after = await books(L);
    expect([after.payments - before.payments, after.cash - before.cash]).toEqual([1, 1]);
  });

  it('confirm books the CHOSEN bank account (transfer) and the CHOSEN register (cash), not the defaults', async () => {
    const owner = tok(L, 'owner');
    const rib = '0123 4567 8901 2345 6789 0123';
    // Two accounts: the first becomes the default; the proposal is confirmed on the OTHER one.
    const bank1 = (await data<{ id: string }>('bank_accounts.add', owner, { clientEventId: randomUUID(), label: 'Compte 1', bankName: 'Banque fictive', rib })).id;
    const bank2 = (await data<{ id: string }>('bank_accounts.add', owner, { clientEventId: randomUUID(), label: 'Compte 2', bankName: 'Banque fictive', rib })).id;
    expect(await n(`SELECT count(*)::int AS n FROM bank_accounts WHERE company_id = $1 AND id = $2 AND is_default`, [L.co.companyId, bank2])).toBe(0);
    expect(bank1).not.toBe(bank2);
    const reg2 = (await data<{ id: string }>('cash.create_register', owner, { clientEventId: randomUUID(), name: 'Caisse 2' })).id;
    const transfer = (await data<{ id: string }>('payments.propose', tok(L, 'ventes'), proposal(L, { amountCentimes: 11000 }))).id;
    const cash = (await data<{ id: string }>('payments.propose', tok(L, 'ventes'), proposal(L, { method: 'cash', amountCentimes: 2200 }))).id;
    // a register on a transfer / a bank account on cash -> refused, nothing written
    expect(await op('payments.confirm_proposal', tok(L, 'finance'), { clientEventId: randomUUID(), proposalId: transfer, cashRegisterId: reg2 })).toMatchObject({ status: 400 });
    expect(await op('payments.confirm_proposal', tok(L, 'finance'), { clientEventId: randomUUID(), proposalId: cash, bankAccountId: bank2 })).toMatchObject({ status: 400 });
    const pT = (await data<{ id: string }>('payments.confirm_proposal', tok(L, 'finance'), { clientEventId: randomUUID(), proposalId: transfer, bankAccountId: bank2 })).id;
    const pC = (await data<{ id: string }>('payments.confirm_proposal', tok(L, 'finance'), { clientEventId: randomUUID(), proposalId: cash, cashRegisterId: reg2 })).id;
    const rows = await t.asAdmin((q) =>
      q<{ id: string; bank: string | null; reg: string | null }>(
        `SELECT id::text, bank_account_id::text AS bank, cash_register_id::text AS reg FROM payments WHERE id = ANY($1::uuid[])`,
        [[pT, pC]],
      ),
    );
    expect(rows.find((r) => r.id === pT)).toMatchObject({ bank: bank2, reg: null });
    expect(rows.find((r) => r.id === pC)).toMatchObject({ bank: null, reg: reg2 });
    expect(await n(`SELECT count(*)::int AS n FROM cash_movements WHERE company_id = $1 AND register_id = $2`, [L.co.companyId, reg2])).toBe(1);
    // The ledger entry of the transfer sits in the chosen account's bank journal.
    expect(
      await n(
        `SELECT count(*)::int AS n FROM ledger_entries e JOIN ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
          WHERE e.company_id = $1 AND e.source_id = $2 AND j.bank_account_id = $3`,
        [L.co.companyId, pT, bank2],
      ),
    ).toBeGreaterThanOrEqual(1);
    await expectLedgerClean(t, L.as('owner'));
  });

  it('reject: nothing moves; it cannot be confirmed afterwards; checker (no payments.record) -> 403', async () => {
    const { id } = await data<{ id: string }>('payments.propose', tok(L, 'ventes'), proposal(L, { amountCentimes: 7000 }));
    const before = await books(L);
    expect(await op('payments.reject_proposal', tok(L, 'checker'), { proposalId: id })).toMatchObject({ status: 403 });
    expect((await op('payments.reject_proposal', tok(B, 'finance'), { proposalId: id })).status).toBe(404);
    await data('payments.reject_proposal', tok(L, 'finance'), { proposalId: id });
    expect(await books(L)).toEqual(before);
    expect(await data('payments.proposal_get', tok(L, 'finance'), { proposalId: id })).toMatchObject({ status: 'rejected', paymentId: null });
    expect(await op('payments.confirm_proposal', tok(L, 'finance'), { clientEventId: randomUUID(), proposalId: id })).toMatchObject({ status: 409, body: { code: 'already_decided' } });
    expect(await books(L)).toEqual(before);
    const pending = await data<{ id: string }[]>('payments.proposals', tok(L, 'finance'), {});
    expect(pending.map((x) => x.id)).not.toContain(id);
  });

  it('reads: another company sees nothing (get -> null, list without it)', async () => {
    const { id } = await data<{ id: string }>('payments.propose', tok(L, 'ventes'), proposal(L, { amountCentimes: 3000 }));
    expect(await data('payments.proposal_get', tok(B, 'finance'), { proposalId: id })).toBeNull();
    expect((await data<{ id: string }[]>('payments.proposals', tok(B, 'finance'), { status: null })).map((x) => x.id)).not.toContain(id);
  });
});

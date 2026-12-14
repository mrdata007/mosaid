// Step A3 through the API (REVIEW STOP: money; migrations 0074 / 0075):
//   - invoices.create / invoices.create_from_deliveries replay-safe (same / other content)
//   - invoices.list / invoices.get / bills.list / bills.get: openCentimes, paymentState, overdueDays,
//     payments; filters unpaid / paid / overdue / without_file; null fields without payments.view
//   - payments.allocate / release_allocation (+ supplier twins): PIN, roles, replay, company wall,
//     open amounts to the centime
//   - payments.set_status widened: deposited, cancelled (a cash cancel posts the reversal)
//   - bills.propose without a file -> Checker -> confirm; attach the file later; bills.update
//   - me.company isOwner / invoiceNumberFormat; owner switches (owner only, PIN)
//   - plan gate: read-only refuses the new writes, reads still answer; blocked refuses all
// Invoice: 2 x 50000 HT + 20 % VAT = 120000 TTC (prices typed without VAT; test values only).
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useSeedCostBasis, type Role } from '../../db/src/seed.js';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { dbTodayAwayFromMidnight } from '../../db/test/fixtures/db-day.js';

// S4: new companies are 'ht' (0727). The 0727 tests below read a seeded company as an outside-VAT one (basis ttc, the VAT
// warning on sales), and the pinned money numbers include the VAT: this suite seeds 'ttc' explicitly.
useSeedCostBasis('ttc');

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let today = ''; // the database's day (set in beforeAll), not the machine clock's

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
const count = async (sql: string, p: unknown[]) => (await t.asAdmin((q) => q<{ n: number }>(sql, p)))[0]!.n;

const LINE = { description: 'Pose', qty: 2, unitPriceCentimes: 50000, vatRateBp: 2000 };
async function postedInvoice(c: InvoicingCo, due: string | null = null): Promise<string> {
  const ventes = tok(c, 'ventes');
  const { id } = await data<{ id: string }>('invoices.create', ventes, { clientEventId: randomUUID(), customerId: c.p.customer, lines: [LINE], dueDate: due });
  const { checkId } = await data<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: id });
  await data('checks.decide', tok(c, 'checker'), { checkId, approve: true });
  await data('invoices.post', ventes, { invoiceId: id });
  return id;
}
const pay = (c: InvoicingCo, amount: number, method = 'transfer', extra: object = {}) =>
  data<{ id: string }>('payments.record', tok(c, 'finance'), {
    clientEventId: randomUUID(),
    customerId: c.p.customer,
    method,
    amountCentimes: amount,
    paidOn: today,
    ...extra,
  }).then((r) => r.id);
type Inv = { openCentimes: number | null; paymentState: string | null; overdueDays: number | null; creditCentimes: number | null; payments: { allocationId: string; amountCentimes: number; released: boolean; status: string }[] };
const getInv = (id: string, role: Role = 'finance', c: InvoicingCo = L) => data<Inv>('invoices.get', tok(c, role), { invoiceId: id });

async function registerFile(c: InvoicingCo, kind = 'document'): Promise<string> {
  const id = randomUUID();
  await t.asUser(c.as('owner'), (q) => q('SELECT app.register_file($1, $2, $3, 1000, $4)', [id, kind, 'image/jpeg', createHash('sha256').update(id).digest('hex')]));
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  today = await dbTodayAwayFromMidnight(t);
  L = await seedInvoicing(t, 'Atelier L', { live: true });
  B = await seedInvoicing(t, 'Atelier B', { live: true });
  for (const c of [L, B]) await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('invoices.create / create_from_deliveries: replay-safe', () => {
  it('double click: same clientEventId + same content -> the same draft, one row; other content -> 400 invalid_event', async () => {
    const before = await count(`SELECT count(*)::int AS n FROM invoices WHERE company_id = $1`, [L.co.companyId]);
    const ev = randomUUID();
    const body = { clientEventId: ev, customerId: L.p.customer, lines: [LINE] };
    const [a, b] = await Promise.all([op('invoices.create', tok(L, 'ventes'), body), op('invoices.create', tok(L, 'ventes'), body)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.data!.id).toBe(b.body.data!.id);
    expect(await op('invoices.create', tok(L, 'ventes'), { ...body, lines: [{ ...LINE, qty: 3 }] })).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    expect(await count(`SELECT count(*)::int AS n FROM invoices WHERE company_id = $1`, [L.co.companyId])).toBe(before + 1);
    expect(await op('invoices.create', tok(L, 'ventes'), { customerId: L.p.customer, lines: [LINE] })).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    expect(await op('invoices.create', tok(L, 'checker'), { ...body, clientEventId: randomUUID() })).toMatchObject({ status: 403 });
    expect((await op('invoices.create', tok(B, 'ventes'), { ...body, clientEventId: randomUUID() })).status).toBe(404);
  });

  it('from delivery notes: replay -> same draft; other date -> invalid_event; the notes on a new event -> document_linked', async () => {
    const k = tok(L, 'ventes');
    await t.asUser(L.as('owner'), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 5, 190000, 'test', NULL)`, [L.chair, L.cat.warehouse]));
    const order = await t.asUser(L.as('owner'), (q) =>
      q<{ id: string }>('SELECT app.create_sales_order($1, $2::jsonb)::text AS id', [L.p.customer, JSON.stringify([{ item_id: L.chair, qty: 1, unit_price_centimes: 40000, vat_rate_bp: 2000 }])]),
    );
    const dn = (await data<{ id: string }>('deliveries.create', k, { customerId: L.p.customer, salesOrderId: order[0]!.id, lines: [{ itemId: L.chair, qty: 1 }], locationId: L.cat.warehouse })).id;
    await data('deliveries.post', k, { deliveryNoteId: dn });
    const ev = randomUUID();
    const a = await data<{ id: string }>('invoices.create_from_deliveries', k, { clientEventId: ev, deliveryNoteIds: [dn] });
    expect((await data<{ id: string }>('invoices.create_from_deliveries', k, { clientEventId: ev, deliveryNoteIds: [dn] })).id).toBe(a.id);
    expect(await op('invoices.create_from_deliveries', k, { clientEventId: ev, deliveryNoteIds: [dn], invoiceDate: '2026-01-02' })).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    expect(await op('invoices.create_from_deliveries', k, { clientEventId: randomUUID(), deliveryNoteIds: [dn] })).toMatchObject({ status: 409, body: { code: 'document_linked' } });
  });
});

describe('open amounts, allocate, release, status', () => {
  let inv = '';
  let free = '';

  beforeAll(async () => {
    inv = await postedInvoice(L);
    free = await pay(L, 50000);
  });

  it('a posted invoice: open 120000, not_paid, no payment; checker (no payments.view) sees nulls; a draft has nulls', async () => {
    expect(await getInv(inv)).toMatchObject({ openCentimes: 120000, paymentState: 'not_paid', overdueDays: null, creditCentimes: 0, payments: [] });
    expect(await getInv(inv, 'checker')).toMatchObject({ openCentimes: null, paymentState: null, overdueDays: null, payments: [] });
    const draft = (await data<{ id: string }>('invoices.create', tok(L, 'ventes'), { clientEventId: randomUUID(), customerId: L.p.customer, lines: [LINE] })).id;
    expect(await getInv(draft)).toMatchObject({ openCentimes: null, paymentState: null });
  });

  it('payments.allocate 33333: PIN, role, replay, other content, company wall; open 86667 to the centime', async () => {
    const body = { clientEventId: randomUUID(), paymentId: free, documentId: inv, amountCentimes: 33333 };
    expect(await op('payments.allocate', tok(L, 'achats'), body)).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect((await op('payments.allocate', tok(B, 'finance'), body)).status).toBe(404);
    // PIN reduction 2026-12-04: matching asks no PIN: a 61-minute-old PIN allocates
    const a = await data<{ id: string }>('payments.allocate', tok(L, 'finance', false), body);
    expect((await data<{ id: string }>('payments.allocate', tok(L, 'finance'), body)).id).toBe(a.id);
    expect(await op('payments.allocate', tok(L, 'finance'), { ...body, amountCentimes: 33334 })).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    expect(await op('supplier_payments.allocate', tok(L, 'finance'), { ...body, clientEventId: randomUUID() })).toMatchObject({ status: 404 });
    expect(await op('payments.allocate', tok(L, 'finance'), { ...body, clientEventId: randomUUID(), amountCentimes: 16668 })).toMatchObject({ status: 400, body: { code: 'over_allocated' } });
    expect(await count('SELECT count(*)::int AS n FROM payment_allocations WHERE payment_id = $1', [free])).toBe(1);
    const g = await getInv(inv);
    expect(g).toMatchObject({ openCentimes: 86667, paymentState: 'partial' });
    expect(g.payments).toEqual([expect.objectContaining({ allocationId: a.id, amountCentimes: 33333, released: false, status: 'cleared' })]);
    const p = await data<{ allocatedCentimes: number }>('payments.get', tok(L, 'finance'), { paymentId: free });
    expect(p.allocatedCentimes).toBe(33333);
  });

  it('payments.release_allocation: replay -> same id; again with another event -> 409 already_decided; owed 120000 again', async () => {
    const allocationId = (await getInv(inv)).payments[0]!.allocationId;
    const body = { clientEventId: randomUUID(), allocationId };
    expect(await op('payments.release_allocation', tok(L, 'checker'), body)).toMatchObject({ status: 403 });
    expect((await op('payments.release_allocation', tok(B, 'finance'), body)).status).toBe(404);
    expect(await op('supplier_payments.release_allocation', tok(L, 'finance'), body)).toMatchObject({ status: 404 });
    // PIN reduction 2026-12-04: undoing a match asks no PIN: a 61-minute-old PIN releases
    expect((await data<{ id: string }>('payments.release_allocation', tok(L, 'finance', false), body)).id).toBe(allocationId);
    expect((await data<{ id: string }>('payments.release_allocation', tok(L, 'finance'), body)).id).toBe(allocationId);
    expect(await op('payments.release_allocation', tok(L, 'finance'), { ...body, clientEventId: randomUUID() })).toMatchObject({ status: 409, body: { code: 'already_decided' } });
    const g = await getInv(inv);
    expect(g).toMatchObject({ openCentimes: 120000, paymentState: 'not_paid' });
    expect(g.payments).toEqual([expect.objectContaining({ allocationId, released: true })]);
  });

  it('cheque: deposited -> in_payment; transfer cannot be deposited (409 invalid_transition)', async () => {
    const chq = await pay(L, 120000, 'cheque', { instrument: { instrumentNumber: 'CHQ-A3' }, allocations: [{ documentId: inv, amountCentimes: 120000 }] });
    expect(await getInv(inv)).toMatchObject({ openCentimes: 0, paymentState: 'in_payment' });
    const ev = randomUUID();
    expect((await data<{ id: string }>('payments.set_status', tok(L, 'finance'), { clientEventId: ev, paymentId: chq, status: 'deposited', statusOn: today })).id).toBe(chq);
    expect((await data<{ id: string }>('payments.set_status', tok(L, 'finance'), { clientEventId: ev, paymentId: chq, status: 'deposited', statusOn: today })).id).toBe(chq);
    expect(await getInv(inv)).toMatchObject({ openCentimes: 0, paymentState: 'in_payment' });
    await data('payments.set_status', tok(L, 'finance'), { clientEventId: randomUUID(), paymentId: chq, status: 'cleared', statusOn: today });
    expect(await getInv(inv)).toMatchObject({ openCentimes: 0, paymentState: 'paid' });
    expect(await op('payments.set_status', tok(L, 'finance'), { clientEventId: randomUUID(), paymentId: free, status: 'deposited', statusOn: today })).toMatchObject({
      status: 409,
      body: { code: 'invalid_transition' },
    });
  });

  it('cash cancelled: the allocation is released, the register gets a reversal of exactly -amount, the invoice is owed again', async () => {
    const inv2 = await postedInvoice(L);
    const reg = (await t.asUser(L.as('owner'), (q) => q<{ v: string }>(`SELECT app.create_cash_register('Caisse A3')::text AS v`)))[0]!.v;
    const balance = async () => (await data<{ id: string; balanceCentimes: number }[]>('cash.registers', tok(L, 'finance'))).find((r) => r.id === reg)!.balanceCentimes;
    const cash = await pay(L, 45678, 'cash', { cashRegisterId: reg, allocations: [{ documentId: inv2, amountCentimes: 45678 }] });
    expect(await balance()).toBe(45678);
    expect(await getInv(inv2)).toMatchObject({ openCentimes: 74322, paymentState: 'partial' });
    // PIN reduction 2026-12-04: cancelling a 456,78 DH customer payment is under the 5 000 DH threshold: no PIN
    const ev = randomUUID();
    await data('payments.set_status', tok(L, 'finance', false), { clientEventId: ev, paymentId: cash, status: 'cancelled', statusOn: today });
    await data('payments.set_status', tok(L, 'finance'), { clientEventId: ev, paymentId: cash, status: 'cancelled', statusOn: today });
    const moves = await t.asAdmin((q) =>
      q<{ kind: string; amount: string }>('SELECT kind, amount_centimes::text AS amount FROM cash_movements WHERE register_id = $1 ORDER BY seq', [reg]),
    );
    expect(moves).toEqual([
      { kind: 'payment_in', amount: '45678' },
      { kind: 'reversal', amount: '-45678' },
    ]);
    expect(await balance()).toBe(0);
    expect(await getInv(inv2)).toMatchObject({ openCentimes: 120000, paymentState: 'not_paid' });
  });

  it('invoices.list: fields and the unpaid / paid / overdue filters; without payments.view the payment filters match nothing', async () => {
    // An opening item (an unpaid invoice from before the system) dated and due in the past: the
    // only posted customer document that can be dated back (a new invoice cannot: backdated).
    const overdue = (await t.asUser(L.as('ventes'), (q) =>
      q<{ v: string }>(`SELECT app.set_customer_opening_balance($1, 120000, '2026-01-10', '2026-01-31')::text AS v`, [L.p.customer]),
    ))[0]!.v;
    type Page = { rows: { id: string; ttcCentimes: number; openCentimes: number | null; paymentState: string | null; overdueDays: number | null }[]; total: number };
    const list = (filters: string[], role: Role = 'finance') => data<Page>('invoices.list', tok(L, role), { filters });
    const all = await list([]);
    const row = all.rows.find((r) => r.id === overdue)!;
    const days = Math.round((Date.parse(today) - Date.parse('2026-01-31')) / 86_400_000);
    expect(row).toMatchObject({ openCentimes: 120000, paymentState: 'not_paid', overdueDays: days > 0 ? days : null });
    expect((await list(['paid'])).rows.map((r) => r.id)).toContain(inv);
    expect((await list(['paid'])).rows.map((r) => r.id)).not.toContain(overdue);
    expect((await list(['unpaid'])).rows.map((r) => r.id)).toContain(overdue);
    expect((await list(['unpaid'])).rows.every((r) => (r.openCentimes ?? 0) > 0)).toBe(true);
    if (days > 0) expect((await list(['overdue'])).rows.map((r) => r.id)).toContain(overdue);
    expect((await list(['overdue'])).rows.every((r) => (r.overdueDays ?? 0) > 0)).toBe(true);
    // Totals: the whole filtered set (not the page), equal to the database's own sums.
    type Tot = Page & { totals: { count: number; htCentimes: number; ttcCentimes: number } };
    const t0 = await data<Tot>('invoices.list', tok(L, 'finance'), {});
    const sums = (await t.asAdmin((q) => q<{ n: number; ht: string; ttc: string; op: string }>(
      "SELECT count(*)::int AS n, sum(ht_centimes) FILTER (WHERE kind <> 'opening' AND status = 'posted')::text AS ht, sum(ttc_centimes) FILTER (WHERE status = 'posted')::text AS ttc, coalesce(sum(ttc_centimes) FILTER (WHERE kind = 'opening' AND status = 'posted'), 0)::text AS op FROM invoices WHERE company_id = $1", [L.co.companyId])))[0]!;
    // BTP-007 / FIN-04: TTC = the posted rows shown (openings included); HT leaves openings out (VAT not split); drafts out; count and openCentimes keep them.
    // 0076: openCentimes = the sum of the documents' open amounts (checked page by page below).
    expect(t0.totals).toEqual({ count: sums.n, htCentimes: Number(sums.ht), ttcCentimes: Number(sums.ttc), openingCentimes: Number(sums.op), openCentimes: expect.any(Number) });
    const full = await data<Tot>('invoices.list', tok(L, 'finance'), { filters: ['unpaid'] });
    let seen = 0;
    let ttc = 0; // posted rows (openings included), as the footer
    let open = 0;
    for (let off = 0; off < full.total; off += 2) {
      const pg = await data<Tot & { rows: { ttcCentimes: number; openCentimes: number | null }[] }>('invoices.list', tok(L, 'finance'), { filters: ['unpaid'], offset: off, limit: 2 });
      expect(pg.totals).toEqual(full.totals);
      expect(pg.rows.every((r) => (r.openCentimes ?? 0) > 0)).toBe(true);
      seen += pg.rows.length;
      ttc += pg.rows.reduce((s, r) => s + ((r as { status?: string }).status === 'posted' ? r.ttcCentimes : 0), 0);
      open += pg.rows.reduce((s, r) => s + (r.openCentimes ?? 0), 0);
    }
    expect([seen, ttc, open]).toEqual([full.total, full.totals.ttcCentimes, (full.totals as { openCentimes?: number }).openCentimes]);
    expect((await list(['unpaid'], 'checker')).total).toBe(0);
    expect((await list([], 'checker')).rows.every((r) => r.openCentimes === null && r.paymentState === null)).toBe(true);
  });
});

describe('vendor bills without a file (sans pièce)', () => {
  const header = (ref: string) => ({ supplierId: L.p.supplier, supplierRef: ref, invoiceDate: today, totalCentimes: 12000, vatCentimes: 2000 });
  const lines = [{ description: 'Transport', lineTotalCentimes: 12000, vatCentimes: 2000, vatRateBp: 2000 }];
  type Bill = { id: string; withoutFile: boolean; status: string; photoPath: string | null; openCentimes: number | null; paymentState: string | null; payments: unknown[] };

  it('posts a supplier discount to its original asset and refuses it until the invoice has been linked', async () => {
    const c = await seedInvoicing(t, 'Atelier remise sur immobilisation');
    const owner = tok(c, 'owner');
    const buyer = tok(c, 'achats');
    await t.asUser(c.as('owner'), async (q) => {
      await q('SELECT app.set_company_prices_include_vat(false)');
      await q("SELECT app.set_company_cost_basis('ht')");
    });
    await ledgerOn(t, c.co.companyId);
    const sourceFields = { ...header('IMM-ORIGINAL'), supplierId: c.p.supplier };
    const sourceLine = { ...lines[0], description: 'Équipement' };
    const { id: original } = await data<{ id: string }>('bills.propose', buyer, {
      clientEventId: randomUUID(), fileId: await registerFile(c), header: sourceFields, lines: [sourceLine],
    });
    const { lines: [assetLine] } = await data<{ lines: { id: string }[] }>('bills.get', buyer, { billId: original });
    const accountId = (await t.asAdmin((q) => q<{ id: string }>(
      "SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = '2355'", [c.co.companyId],
    )))[0]!.id;
    await data('ledger.bill_line_account_set', owner, { clientEventId: randomUUID(), lineId: assetLine!.id, accountId });
    await data('bills.confirm', buyer, { clientEventId: randomUUID(), billId: original });

    const { id: discount } = await data<{ id: string }>('bills.propose', buyer, {
      clientEventId: randomUUID(), fileId: await registerFile(c), kind: 'credit_note',
      header: { ...sourceFields, supplierRef: 'IMM-REMISE', totalCentimes: 1200, vatCentimes: 200 },
      lines: [{ ...sourceLine, lineTotalCentimes: 1200, vatCentimes: 200 }],
    });
    await data('ledger.document_option_set', owner, {
      clientEventId: randomUUID(), targetType: 'supplier_invoice', targetId: discount, option: 'credit_note_reason', value: 'discount',
    });
    const confirm = { clientEventId: randomUUID(), billId: discount };
    expect(await op('bills.confirm', buyer, confirm))
      .toMatchObject({ status: 409, body: { code: 'supplier_discount_original_required' } });
    await data('bills.update', buyer, { billId: discount, header: { correctsId: original } });
    await data('bills.confirm', buyer, confirm);
    const posting = await t.asAdmin((q) => q<{ code: string; net: string }>(
      `SELECT a.code, sum(l.debit_centimes - l.credit_centimes)::text AS net
         FROM ledger_entries e JOIN ledger_lines l ON (l.company_id, l.entry_id) = (e.company_id, e.id)
         JOIN ledger_accounts a ON (a.company_id, a.id) = (l.company_id, l.account_id)
        WHERE e.company_id = $1 AND e.source_type = 'supplier_invoice' AND e.source_id = $2
        GROUP BY a.code ORDER BY a.code`, [c.co.companyId, discount],
    ));
    expect(posting).toEqual([{ code: '2355', net: '-1000' }, { code: '34551', net: '-200' }, { code: '4411', net: '1200' }]);
    await expectLedgerClean(t, c.as('owner'));
  });

  it('requires a fresh Checker approval each time the credit reason changes', async () => {
    const buyer = tok(L, 'achats');
    const { id: original } = await data<{ id: string }>('bills.propose', buyer, {
      clientEventId: randomUUID(), fileId: await registerFile(L), header: header('REASON-ORIGINAL'), lines,
    });
    const { lines: [originalLine] } = await data<{ lines: { id: string }[] }>('bills.get', buyer, { billId: original });
    const accountId = (await t.asAdmin((q) => q<{ id: string }>(
      "SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = '6142'", [L.co.companyId],
    )))[0]!.id;
    await data('ledger.bill_line_account_set', tok(L, 'owner'), { clientEventId: randomUUID(), lineId: originalLine!.id, accountId });
    await data('bills.confirm', buyer, { clientEventId: randomUUID(), billId: original });
    const { id: credit } = await data<{ id: string }>('bills.propose', buyer, {
      clientEventId: randomUUID(), kind: 'credit_note', header: { ...header('REASON-CREDIT'), correctsId: original }, lines,
    });
    const approve = async (reason: string) => {
      const { checkId } = await data<{ checkId: string }>('bills.request_check', buyer, { billId: credit });
      const checker = tok(L, 'checker');
      expect(await data('checks.waiting', checker)).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: checkId, bill: expect.objectContaining({ creditNoteReason: reason }) }),
      ]));
      expect(await data('checks.get', checker, { checkId })).toMatchObject({
        bill: { creditNoteReason: reason, requestedCreditNoteReason: reason },
      });
      await data('checks.decide', checker, { checkId, approve: true });
    };
    const { checkId: legacyCheck } = await data<{ checkId: string }>('bills.request_check', buyer, { billId: credit });
    // This is the shape of a stored snapshot created before reasons were captured.
    await t.asAdmin((q) => q("UPDATE text_checks SET snapshot = snapshot - 'credit_note_reason' WHERE id = $1", [legacyCheck]));
    const checker = tok(L, 'checker');
    const waiting = await data<{ id: string; bill: unknown }[]>('checks.waiting', checker);
    expect(waiting.find((item) => item.id === legacyCheck)?.bill).toMatchObject({ supplierRef: 'REASON-CREDIT' });
    expect(waiting.find((item) => item.id === legacyCheck)?.bill).not.toHaveProperty('creditNoteReason');
    const legacyDetail = await data<{ bill: unknown }>('checks.get', checker, { checkId: legacyCheck });
    expect(legacyDetail.bill).toMatchObject({ creditNoteReason: 'return' });
    expect(legacyDetail.bill).not.toHaveProperty('requestedCreditNoteReason');
    await t.asAdmin((q) => q("UPDATE text_checks SET snapshot = snapshot || jsonb_build_object('credit_note_reason', 'return') WHERE id = $1", [legacyCheck]));
    for (const reason of ['discount', 'return']) {
      await approve(reason === 'discount' ? 'return' : 'discount');
      await data('ledger.document_option_set', buyer, {
        clientEventId: randomUUID(), targetType: 'supplier_invoice', targetId: credit, option: 'credit_note_reason', value: reason,
      });
      expect(await data('bills.get', buyer, { billId: credit })).toMatchObject({
        creditNoteReason: reason, fileCheck: { matchesCurrent: false },
      });
      expect(await op('bills.confirm', buyer, { clientEventId: randomUUID(), billId: credit }))
        .toMatchObject({ status: 409, body: { code: 'check_required' } });
    }
    await approve('return');
    await data('bills.confirm', buyer, { clientEventId: randomUUID(), billId: credit });
  });

  it('links an ambiguous supplier return through bills.update and requires a fresh Checker approval', async () => {
    const buyer = tok(L, 'achats');
    const { id: original } = await data<{ id: string }>('bills.propose', buyer, {
      clientEventId: randomUUID(), fileId: await registerFile(L),
      header: { ...header('RETURN-ORIGINAL'), totalCentimes: 24000, vatCentimes: 4000 },
      lines: [lines[0], lines[0]],
    });
    await data('bills.confirm', buyer, { clientEventId: randomUUID(), billId: original });
    const { id: credit } = await data<{ id: string }>('bills.propose', buyer, {
      clientEventId: randomUUID(), kind: 'credit_note', header: { ...header('RETURN-CREDIT'), correctsId: original }, lines,
    });
    const approve = async () => {
      const { checkId } = await data<{ checkId: string }>('bills.request_check', buyer, { billId: credit });
      await data('checks.decide', tok(L, 'checker'), { checkId, approve: true });
    };
    await approve();
    const confirmCredit = () => op('bills.confirm', buyer, { clientEventId: randomUUID(), billId: credit });
    expect(await confirmCredit()).toMatchObject({ status: 409, body: { code: 'supplier_return_link_required' } });

    type BillLinks = { correctsId: string | null; lines: { id: string; originalLineId: string | null }[] };
    const source = await data<BillLinks>('bills.get', buyer, { billId: original });
    const draft = await data<BillLinks>('bills.get', buyer, { billId: credit });
    expect(draft.correctsId).toBe(original);
    await data('bills.update', buyer, { billId: credit, originalLineLinks: [{ lineId: draft.lines[0]!.id, originalLineId: source.lines[1]!.id }] });
    expect(await data('bills.get', buyer, { billId: credit })).toMatchObject({
      lines: [{ id: draft.lines[0]!.id, originalLineId: source.lines[1]!.id }],
      fileCheck: { matchesCurrent: false },
    });
    expect(await confirmCredit()).toMatchObject({ status: 409, body: { code: 'check_required' } });
    await approve();
    expect(await confirmCredit()).toMatchObject({ status: 200 });
  });

  it('propose without a file -> withoutFile; replay same / other content; confirm -> 409 check_required until the Checker approves', async () => {
    const ev = randomUUID();
    const body = { clientEventId: ev, header: header('SP-1'), lines };
    const { id } = await data<{ id: string }>('bills.propose', tok(L, 'achats'), body);
    expect((await data<{ id: string }>('bills.propose', tok(L, 'achats'), body)).id).toBe(id);
    expect(await op('bills.propose', tok(L, 'achats'), { ...body, header: { ...header('SP-1'), totalCentimes: 12001 } })).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    expect(await op('bills.propose', tok(L, 'ventes'), { ...body, clientEventId: randomUUID() })).toMatchObject({ status: 403 });
    let g = await data<Bill>('bills.get', tok(L, 'achats'), { billId: id });
    expect(g).toMatchObject({ withoutFile: true, status: 'proposed', photoPath: null, openCentimes: null });
    const listed = await data<{ rows: { id: string; withoutFile: boolean }[] }>('bills.list', tok(L, 'achats'), { filters: ['without_file'] });
    expect(listed.rows.map((r) => r.id)).toContain(id);
    expect(listed.rows.every((r) => r.withoutFile)).toBe(true);

    expect(await op('bills.confirm', tok(L, 'achats'), { clientEventId: randomUUID(), billId: id })).toMatchObject({ status: 409, body: { code: 'check_required' } });
    expect(await op('bills.request_check', tok(L, 'magasin'), { billId: id })).toMatchObject({ status: 403 });
    const { checkId } = await data<{ checkId: string }>('bills.request_check', tok(L, 'achats'), { billId: id });
    const waiting = await data<{ id: string; subjectType: string; subjectId: string }[]>('checks.waiting', tok(L, 'checker'));
    expect(waiting).toContainEqual(
      expect.objectContaining({
        id: checkId,
        subjectType: 'supplier_invoice',
        subjectId: id,
        requestedBy: L.co.userIds.achats,
        bill: {
          supplierName: 'Fournisseur 1',
          supplierRef: 'SP-1',
          invoiceDate: today,
          totalCentimes: 12000,
          vatCentimes: 2000,
          fileAttached: false,
          lines: [{ description: 'Transport', qty: null, unitPriceCentimes: null, vatCentimes: 2000, vatRateBp: 2000, lineTotalCentimes: 12000 }],
        },
      }),
    );
    const ordinaryDetail = await data<{ bill: unknown }>('checks.get', tok(L, 'checker'), { checkId });
    expect(ordinaryDetail.bill).toMatchObject({ kind: 'invoice' });
    expect(ordinaryDetail.bill).not.toHaveProperty('creditNoteReason');
    expect(ordinaryDetail.bill).not.toHaveProperty('requestedCreditNoteReason');
    expect(waiting.filter((w) => w.subjectType !== 'supplier_invoice').every((w) => (w as unknown as { bill: unknown }).bill === null)).toBe(true);
    await data('checks.decide', tok(L, 'checker'), { checkId, approve: true });
    expect((await data<{ fileCheck: unknown; madeWithoutFile: boolean }>('bills.get', tok(L, 'achats'), { billId: id }))).toMatchObject({
      madeWithoutFile: true,
      fileCheck: { checkId, status: 'approved', requestedBy: L.co.userIds.achats, decidedBy: L.co.userIds.checker, selfApproved: false, matchesCurrent: true },
    });
    await data('bills.confirm', tok(L, 'achats'), { clientEventId: randomUUID(), billId: id });
    g = await data<Bill>('bills.get', tok(L, 'achats'), { billId: id });
    expect(g).toMatchObject({ status: 'confirmed', withoutFile: true, openCentimes: 12000, paymentState: 'not_paid' });

    // The scan arrives later: attached once, the flag goes away; another file -> already_decided.
    const f = await registerFile(L);
    expect(await op('bills.attach_file', tok(L, 'magasin'), { billId: id, fileId: f })).toMatchObject({ status: 403 });
    expect((await op('bills.attach_file', tok(B, 'owner'), { billId: id, fileId: f })).status).toBe(404);
    expect((await data<{ id: string }>('bills.attach_file', tok(L, 'achats'), { billId: id, fileId: f })).id).toBe(id);
    expect((await data<{ id: string }>('bills.attach_file', tok(L, 'achats'), { billId: id, fileId: f })).id).toBe(id);
    expect(await op('bills.attach_file', tok(L, 'achats'), { billId: id, fileId: await registerFile(L) })).toMatchObject({ status: 409, body: { code: 'already_decided' } });
    expect(await data<Bill>('bills.get', tok(L, 'achats'), { billId: id })).toMatchObject({ withoutFile: false, photoPath: `file:${f}` });
    // The same file on another bill -> 409 file_in_use.
    const other = (await data<{ id: string }>('bills.propose', tok(L, 'achats'), { clientEventId: randomUUID(), header: header('SP-9'), lines })).id;
    expect(await op('bills.attach_file', tok(L, 'achats'), { billId: other, fileId: f })).toMatchObject({ status: 409, body: { code: 'file_in_use' } });
    expect(await op('bills.propose', tok(L, 'achats'), { clientEventId: randomUUID(), fileId: f, header: header('SP-10'), lines })).toMatchObject({
      status: 409,
      body: { code: 'file_in_use' },
    });
  });

  it('bills.update after the approval needs a new check; supplier payment allocate / release to the centime', async () => {
    const { id } = await data<{ id: string }>('bills.propose', tok(L, 'achats'), { clientEventId: randomUUID(), header: header('SP-2'), lines });
    const c1 = (await data<{ checkId: string }>('bills.request_check', tok(L, 'achats'), { billId: id })).checkId;
    await data('checks.decide', tok(L, 'checker'), { checkId: c1, approve: true });
    await data('bills.update', tok(L, 'achats'), { billId: id, header: { totalCentimes: 11999, vatCentimes: 1999 }, lines: [{ ...lines[0], lineTotalCentimes: 11999, vatCentimes: 1999 }] });
    expect(await op('bills.update', tok(L, 'magasin'), { billId: id, header: {} })).toMatchObject({ status: 403 });
    expect(await op('bills.confirm', tok(L, 'achats'), { clientEventId: randomUUID(), billId: id })).toMatchObject({ status: 409, body: { code: 'check_required' } });
    const c2 = (await data<{ checkId: string }>('bills.request_check', tok(L, 'achats'), { billId: id })).checkId;
    expect(c2).not.toBe(c1);
    await data('checks.decide', tok(L, 'checker'), { checkId: c2, approve: true });
    await data('bills.confirm', tok(L, 'achats'), { clientEventId: randomUUID(), billId: id });
    expect(await op('bills.update', tok(L, 'achats'), { billId: id, header: { supplierRef: 'Z' } })).toMatchObject({ status: 409, body: { code: 'already_decided' } });

    const out = (await data<{ id: string }>('supplier_payments.record', tok(L, 'finance'), {
      clientEventId: randomUUID(), supplierId: L.p.supplier, method: 'transfer', amountCentimes: 5000, paidOn: today,
    })).id;
    const body = { clientEventId: randomUUID(), paymentId: out, documentId: id, amountCentimes: 4321 };
    expect(await op('supplier_payments.allocate', tok(L, 'ventes'), body)).toMatchObject({ status: 403 });
    expect(await op('payments.allocate', tok(L, 'finance'), body)).toMatchObject({ status: 404 });
    const a = await data<{ id: string }>('supplier_payments.allocate', tok(L, 'achats'), body);
    expect((await data<{ id: string }>('supplier_payments.allocate', tok(L, 'achats'), body)).id).toBe(a.id);
    let g = await data<Bill>('bills.get', tok(L, 'achats'), { billId: id });
    expect(g).toMatchObject({ openCentimes: 7678, paymentState: 'partial' });
    expect(g.payments).toEqual([expect.objectContaining({ allocationId: a.id, amountCentimes: 4321, released: false })]);
    const unpaid = await data<{ rows: { id: string }[] }>('bills.list', tok(L, 'achats'), { filters: ['unpaid'] });
    expect(unpaid.rows.map((r) => r.id)).toContain(id);
    await data('supplier_payments.release_allocation', tok(L, 'achats'), { clientEventId: randomUUID(), allocationId: a.id });
    g = await data<Bill>('bills.get', tok(L, 'achats'), { billId: id });
    expect(g).toMatchObject({ openCentimes: 11999, paymentState: 'not_paid' });
    // ventes has no purchases.view: bills are not visible at all (null), as before.
    expect((await op('bills.get', tok(L, 'ventes'), { billId: id })).status).toBe(403);
  });
});

describe('me.company and the owner switches', () => {
  it('isOwner true only for the owner; the number format is read', async () => {
    const o = await data<{ isOwner: boolean; invoiceNumberFormat: string }>('me.company', tok(L, 'owner'));
    expect(o).toMatchObject({ isOwner: true, invoiceNumberFormat: '{kind_prefix}-{year}-{number:0000}' });
    expect((await data<{ isOwner: boolean }>('me.company', tok(L, 'admin'))).isOwner).toBe(false);
    expect((await data<{ isOwner: boolean }>('me.company', tok(L, 'worker'))).isOwner).toBe(false);
  });

  it('company.set_invoicing_live: admin -> 403 (the database), stale PIN -> 401; on with unverified mentions -> 409; off -> ok', async () => {
    expect(await op('company.set_invoicing_live', tok(L, 'admin'), { on: false })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('company.set_invoicing_live', tok(L, 'owner', false), { on: false })).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    const n = await fresh();
    await t.asAdmin((q) => q("UPDATE invoice_mention_rules SET verified = false WHERE key = 'seller.ice'"));
    expect(await op('company.set_invoicing_live', tok(n, 'owner'), { on: true })).toMatchObject({ status: 409, body: { code: 'mentions_unverified' } });
    expect((await data<{ invoicingLive: boolean }>('me.company', tok(n, 'owner'))).invoicingLive).toBe(false);
    await t.asAdmin((q) => q('UPDATE invoice_mention_rules SET verified = true'));
    try {
      await data('company.set_invoicing_live', tok(n, 'owner'), { on: true });
      expect((await data<{ invoicingLive: boolean }>('me.company', tok(n, 'owner'))).invoicingLive).toBe(true);
      await data('company.set_invoicing_live', tok(n, 'owner'), { on: false });
    } finally {
      await t.asAdmin((q) => q('UPDATE invoice_mention_rules SET verified = required'));
    }
    expect((await data<{ invoicingLive: boolean }>('me.company', tok(n, 'owner'))).invoicingLive).toBe(false);
  });

  it('company.set_invoice_number_format: owner only, PIN; bad format -> 400; set before go-live; locked once live -> 409', async () => {
    const n = await fresh();
    expect(await op('company.set_invoice_number_format', tok(n, 'admin'), { format: '{kind_prefix}/{year}/{number:00000}' })).toMatchObject({ status: 403 });
    expect(await op('company.set_invoice_number_format', tok(n, 'owner', false), { format: '{kind_prefix}/{year}/{number:00000}' })).toMatchObject({ status: 401 });
    expect(await op('company.set_invoice_number_format', tok(n, 'owner'), { format: 'FA-{number}' })).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    await data('company.set_invoice_number_format', tok(n, 'owner'), { format: '{kind_prefix}/{year}/{number:00000}' });
    expect((await data<{ invoiceNumberFormat: string }>('me.company', tok(n, 'admin'))).invoiceNumberFormat).toBe('{kind_prefix}/{year}/{number:00000}');
    expect(await op('company.set_invoice_number_format', tok(L, 'owner'), { format: '{kind_prefix}/{year}/{number:00000}' })).toMatchObject({ status: 409, body: { code: 'format_locked' } });
  });
});

// 0727 (GA-01 phase 1): the basis on me.company for every member, and the owner's answer company.set_cost_basis.
describe('0727: me.company cost basis and company.set_cost_basis', () => {
  it('every member reads the basis and its status (a seeded company is on ttc, nothing moved, no VAT invoice)', async () => {
    const n = await fresh();
    for (const role of ['owner', 'worker', 'ventes'] as const) {
      expect(await data('me.company', tok(n, role))).toMatchObject({
        costBasis: 'ttc',
        costBasisStatus: { locked: false, vatOnSales: false, ledgerLive: false, vatProrataBp: 10000 },
      });
    }
  });

  it('owner only (admin -> 403), fresh PIN (stale -> 401); Oui -> ht with a replay-safe id; after a stock movement -> 409 basis_locked', async () => {
    const n = await fresh();
    const event = randomUUID();
    expect(await op('company.set_cost_basis', tok(n, 'admin'), { clientEventId: event, basis: 'ht' })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('company.set_cost_basis', tok(n, 'owner', false), { clientEventId: event, basis: 'ht' })).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    expect(await op('company.set_cost_basis', tok(n, 'owner'), { clientEventId: event, basis: 'HT' })).toMatchObject({ status: 400 });
    expect(await data('company.set_cost_basis', tok(n, 'owner'), { clientEventId: event, basis: 'ht' })).toEqual({ id: n.co.companyId });
    expect(await data('company.set_cost_basis', tok(n, 'owner'), { clientEventId: event, basis: 'ht' })).toEqual({ id: n.co.companyId });
    expect(await data('me.company', tok(n, 'worker'))).toMatchObject({ costBasis: 'ht', costBasisStatus: { locked: false } });
    await t.asUser(n.as('office'), (q) =>
      q(
        `SELECT app.post_stock_movement($1, $2, NULL, 'receipt'::app.movement_type, 10::numeric, 120000::bigint, 'test', NULL, NULL, now(), 20000::bigint)`,
        [n.cat.wood, n.cat.warehouse],
      ),
    );
    expect(await data('me.company', tok(n, 'worker'))).toMatchObject({ costBasis: 'ht', costBasisStatus: { locked: true } });
    expect(await op('company.set_cost_basis', tok(n, 'owner'), { clientEventId: randomUUID(), basis: 'ttc' })).toMatchObject({ status: 409, body: { code: 'basis_locked' } });
  });

  it('a ledger switched on once (paused: an activation row) -> 409 ledger_live_basis; ledgerLive for the owner only', async () => {
    const n = await fresh();
    await t.asAdmin((q) =>
      q(`INSERT INTO ledger_activations (company_id, books_start, recovers_vat, result, by) VALUES ($1, '2026-01-01', true, '{}'::jsonb, $2)`, [
        n.co.companyId,
        n.co.userIds.owner,
      ]),
    );
    expect(await data('me.company', tok(n, 'owner'))).toMatchObject({ costBasisStatus: { ledgerLive: true } });
    expect(await data('me.company', tok(n, 'worker'))).toMatchObject({ costBasisStatus: { ledgerLive: false } });
    expect(await op('company.set_cost_basis', tok(n, 'owner'), { clientEventId: randomUUID(), basis: 'ht' })).toMatchObject({ status: 409, body: { code: 'ledger_live_basis' } });
  });

  it('a ttc company that posted an invoice with VAT: vatOnSales (the owner warning)', async () => {
    const n = await fresh();
    await t.asAdmin((q) => q('UPDATE companies SET invoicing_live = true WHERE id = $1', [n.co.companyId]));
    expect(await data('me.company', tok(n, 'owner'))).toMatchObject({ costBasis: 'ttc', costBasisStatus: { vatOnSales: false } });
    await postedInvoice(n);
    expect(await data('me.company', tok(n, 'owner'))).toMatchObject({ costBasis: 'ttc', costBasisStatus: { vatOnSales: true } });
  });
});

let nFresh = 0;
async function fresh(): Promise<InvoicingCo> {
  nFresh += 1;
  return seedInvoicing(t, `Atelier N${nFresh}`, { live: false });
}

describe('plan gate', () => {
  it('read-only: the new writes answer 403 account_read_only and write nothing; the reads still answer; blocked: 403 account_blocked', async () => {
    const R = await seedInvoicing(t, 'Atelier R', { live: true });
    await t.asUser(R.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
    const inv = await postedInvoice(R);
    const p = await pay(R, 1000);
    await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) - 5 WHERE id = $1`, [R.co.companyId]));
    const allocs = () => count('SELECT count(*)::int AS n FROM payment_allocations WHERE payment_id = $1', [p]);
    const writes: [string, Role, object][] = [
      ['payments.allocate', 'finance', { clientEventId: randomUUID(), paymentId: p, documentId: inv, amountCentimes: 1000 }],
      ['invoices.create', 'ventes', { clientEventId: randomUUID(), customerId: R.p.customer, lines: [LINE] }],
      ['bills.propose', 'achats', { clientEventId: randomUUID(), header: { supplierId: R.p.supplier } }],
      ['company.set_invoicing_live', 'owner', { on: false }],
    ];
    for (const [name, role, body] of writes) {
      expect(await op(name, tok(R, role), body), name).toMatchObject({ status: 403, body: { code: 'account_read_only' } });
    }
    expect(await allocs()).toBe(0);
    expect(await getInv(inv, 'finance', R)).toMatchObject({ openCentimes: 120000, paymentState: 'not_paid' });
    expect((await op('bills.list', tok(R, 'achats'), { filters: ['unpaid'] })).status).toBe(200);
    await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'locked' WHERE id = $1`, [R.co.companyId]));
    for (const [name, role, body] of writes) {
      expect(await op(name, tok(R, role), body), name).toMatchObject({ status: 403, body: { code: 'account_blocked' } });
    }
    expect(await op('invoices.get', tok(R, 'finance'), { invoiceId: inv })).toMatchObject({ status: 403, body: { code: 'account_blocked' } });
  });
});

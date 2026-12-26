// T4 / 0199 (REVIEW STOP: money): customer_open_items.add and supplier_open_items.add through the API,
// as different template roles (ventes adds customer items, achats supplier items, finance reads the
// reports and records the payments). Ali Q3: an opening item is an OPENING BALANCE: it counts in the
// aging, the open amounts (invoices.get / invoices.list "unpaid", the dashboard) and the supplier
// balance, a payment can be allocated to it; the VAT summary (by document and settled), the sales
// analysis (invoices.aggregate) and the purchase analysis (purchase_orders.aggregate / kpis) do not move.
// Test data only: invented companies, references and amounts.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { TOOL_OPS } from '../src/mcp/tools.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let today = '';
let year = 0;
let month = 0;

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
async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  expect(r.status, `${name}: ${JSON.stringify(r.body)}`).toBe(200);
  return r.body.data as T;
}
const count = async (sql: string, p: unknown[]) => (await t.asAdmin((q) => q<{ n: number }>(sql, p)))[0]!.n;
const openings = (c: InvoicingCo) =>
  count(`SELECT count(*)::int AS n FROM invoices WHERE company_id = $1 AND kind = 'opening'`, [c.co.companyId]);
const supplierOpenings = (c: InvoicingCo) =>
  count(`SELECT count(*)::int AS n FROM supplier_invoices WHERE company_id = $1 AND kind = 'opening'`, [c.co.companyId]);

async function postedInvoice(c: InvoicingCo, price: number): Promise<string> {
  const ventes = tok(c, 'ventes');
  const id = (await data<{ id: string }>('invoices.create', ventes, {
    clientEventId: randomUUID(),
    customerId: c.p.customer,
    lines: [{ description: 'Pose', qty: 2, unitPriceCentimes: price, vatRateBp: 2000 }],
  })).id;
  const check = await data<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: id });
  await data('checks.decide', tok(c, 'checker'), { checkId: check.checkId, approve: true });
  await data('invoices.post', ventes, { invoiceId: id });
  return id;
}

const custItem = (over: object = {}) => ({
  clientEventId: randomUUID(),
  customerId: L.p.customer,
  reference: `FA-ODOO-${randomUUID().slice(0, 8)}`,
  amountCentimes: 250_000,
  date: today,
  ...over,
});
const supItem = (over: object = {}) => ({
  clientEventId: randomUUID(),
  supplierId: L.p.supplier,
  reference: `FF-ODOO-${randomUUID().slice(0, 8)}`,
  supplierRef: null,
  amountCentimes: 180_000,
  date: today,
  ...over,
});

type Aging = { partnerId: string; totalOpenCentimes: number }[];
const agingOf = (rows: Aging, partner: string) => rows.find((r) => r.partnerId === partner)?.totalOpenCentimes ?? 0;

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier Ouverture L', { live: true });
  B = await seedInvoicing(t, 'Atelier Ouverture B', { live: true });
  for (const c of [L, B]) await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  today = (await t.asUser(L.as('owner'), (q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
  year = Number(today.slice(0, 4));
  month = Number(today.slice(5, 7));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  await postedInvoice(L, 50_000); // a real invoice this month: TTC 120 000, VAT 20 000
}, 120_000);
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('opening items are an opening balance (Ali Q3)', () => {
  it('VAT, sales and purchase analysis do not move; aging, open amounts, dashboard and supplier balance do; payments allocate to them', async () => {
    const fin = tok(L, 'finance');
    const ventes = tok(L, 'ventes');
    const achats = tok(L, 'achats');
    const owner = tok(L, 'owner');
    type VatSummary = {
      lines: unknown[];
      settled: unknown[];
      openingSettled?: { side: 'collected' | 'deductible'; count: number; totalCentimes: number }[];
    };
    const vat = () => data<VatSummary>('vat.summary', fin, { year, month });
    const salesAgg = () => data('invoices.aggregate', ventes, { rows: 'month', cols: 'status' });
    const poAgg = () => data('purchase_orders.aggregate', achats, { rows: 'supplier', cols: 'status' });
    const poKpis = () => data('purchase_orders.kpis', achats, {});
    const recv = async () => agingOf(await data<Aging>('receivables.aging', fin, {}), L.p.customer);
    const pay = async () => agingOf(await data<Aging>('payables.aging', fin, {}), L.p.supplier);
    type Dash = { sales: { unpaid: { count: number; centimes: number } }; bills: { unpaid: { count: number; centimes: number } } };
    const dash = () => data<Dash>('accounting.dashboard', owner, {});

    const before = { vat: await vat(), sales: await salesAgg(), po: await poAgg(), kpis: await poKpis(), recv: await recv(), pay: await pay(), dash: await dash() };
    expect(before.recv).toBe(120_000);

    const c1Ref = 'OLD-INV-2025-001';
    const c2Ref = 'OLD-INV-2025-002';
    const c1 = await data<{ id: string }>('customer_open_items.add', ventes, custItem({ reference: c1Ref, amountCentimes: 250_000 }));
    const c2 = await data<{ id: string }>('customer_open_items.add', ventes, custItem({ reference: c2Ref, amountCentimes: 70_000, dueDate: today }));
    const supplierOpeningRef = 'TEST-F-01';
    const s1 = await data<{ id: string }>('supplier_open_items.add', achats, supItem({ amountCentimes: 180_000, supplierRef: 'F-77', reference: supplierOpeningRef }));

    // Not revenue, not VAT, not purchase analysis.
    expect(await vat()).toEqual(before.vat);
    expect(await salesAgg()).toEqual(before.sales);
    expect(await poAgg()).toEqual(before.po);
    expect(await poKpis()).toEqual(before.kpis);
    // The customer card opens the posted invoice list, including its two openings.
    const cust = await data<{ invoiceCount: number }>('customers.get', ventes, { customerId: L.p.customer });
    expect(cust.invoiceCount).toBe(3);
    const sup = await data<{ billCount: number }>('suppliers.get', achats, { supplierId: L.p.supplier });
    expect(sup.billCount).toBe(0);

    // Owed: aging, dashboard, open amount per document, the customer's unpaid list.
    expect(await recv()).toBe(before.recv + 320_000);
    expect(await pay()).toBe(before.pay + 180_000);
    const d1 = await dash();
    expect(d1.sales.unpaid).toEqual({ count: before.dash.sales.unpaid.count + 2, centimes: before.dash.sales.unpaid.centimes + 320_000 });
    expect(d1.bills.unpaid).toEqual({ count: before.dash.bills.unpaid.count + 1, centimes: before.dash.bills.unpaid.centimes + 180_000 });
    const g = await data<{ kind: string; status: string; openCentimes: number; vatCentimes: number; displayNumber: string | null; openingRef: string | null }>(
      'invoices.get', fin, { invoiceId: c1.id },
    );
    expect(g).toMatchObject({ kind: 'opening', status: 'posted', openCentimes: 250_000, vatCentimes: 0, displayNumber: null, openingRef: c1Ref });
    // Factures clients (implicit filter 'invoices') and Affecter / Nouveau paiement (posted + invoices + unpaid) must see opening items with openingRef.
    const facturesPage = await data<{ rows: { id: string; kind: string; openingRef: string | null; openCentimes: number }[] }>('invoices.list', fin, {
      filters: ['invoices'], limit: 50,
    });
    expect(facturesPage.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: c1.id, kind: 'opening', openingRef: c1Ref, openCentimes: 250_000 }),
      expect.objectContaining({ id: c2.id, kind: 'opening', openingRef: c2Ref, openCentimes: 70_000 }),
    ]));
    const openForPay = await data<{ rows: { id: string; openingRef: string | null }[] }>('invoices.list', fin, {
      filters: ['posted', 'invoices', 'unpaid'], limit: 50,
    });
    expect(openForPay.rows.map((r) => r.id)).toEqual(expect.arrayContaining([c1.id, c2.id]));
    const byNumber = await data<{ rows: { id: string }[] }>('invoices.list', fin, {
      filters: ['invoices'], search: { field: 'number', text: c1Ref }, limit: 50,
    });
    expect(byNumber.rows.map((r) => r.id)).toEqual([c1.id]);

    // Grouped by Statut, the openings are their own group (their rows say "Solde d'ouverture"): counts, sums and the
    // rows of an opened group match. An older web (no withOpening) keeps its groups.
    type Grouped = { total: number; rows: { id: string; kind: string }[]; groups: { key: string | null; count: number; htCentimes: number | null; ttcCentimes: number | null }[] };
    const byStatus = { filters: ['invoices'], groupBy: 'status', limit: 50 };
    const grouped = await data<Grouped>('invoices.list', fin, { ...byStatus, withOpening: true });
    expect(grouped.groups.map((x) => [x.key, x.count, x.htCentimes, x.ttcCentimes])).toEqual([['opening', 2, null, 320_000], ['posted', 1, 100_000, 120_000]]);
    for (const group of grouped.groups) {
      const open = await data<Grouped>('invoices.list', fin, { ...byStatus, withOpening: true, groupKey: { value: group.key } });
      expect(open.rows).toHaveLength(group.count);
      expect(open.rows.every((r) => (r.kind === 'opening') === (group.key === 'opening'))).toBe(true);
    }
    const older = await data<Grouped>('invoices.list', fin, byStatus);
    expect(older.groups.map((x) => [x.key, x.count])).toEqual([['posted', 3]]);

    // Relevé client must show the original invoice number (opening_ref) on imported opening items.
    const stmt = await data<{ lines: { documentId: string; kind: string; number: string | null }[] }>('customers.statement', fin, {
      customerId: L.p.customer, from: '2025-01-01', to: today,
    });
    expect(stmt.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ documentId: c1.id, kind: 'opening', number: c1Ref }),
      expect.objectContaining({ documentId: c2.id, kind: 'opening', number: c2Ref }),
    ]));

    const unpaid = await data<{ rows: { id: string; openCentimes: number }[] }>('invoices.list', fin, {
      filters: ['unpaid'], limit: 50,
    });
    expect(unpaid.rows.map((r) => r.id)).toEqual(expect.arrayContaining([c1.id, c2.id]));
    const bill = await data<{ kind: string; openCentimes: number; supplierRef: string }>('bills.get', fin, { billId: s1.id });
    expect(bill).toMatchObject({ kind: 'opening', openCentimes: 180_000, supplierRef: 'F-77' });
    expect(bill).toMatchObject({ kind: 'opening', openingRef: supplierOpeningRef, vatCentimes: 0 });
    const imports = await data<{ rows: unknown[] }>('bills.list', fin, { filters: ['invoices'], search: { field: 'reference', text: ' test-f-01 ' } });
    expect(imports.rows).toMatchObject([{ id: s1.id, kind: 'opening', supplierRef: 'F-77', openingRef: supplierOpeningRef, vatCentimes: 0, totalCentimes: 180_000 }]);

    // A payment allocated to an opening item (customer side and supplier side); VAT settled unchanged.
    const vatBeforePay = await vat();
    const p1 = await data<{ id: string }>('payments.record', fin, {
      clientEventId: randomUUID(), customerId: L.p.customer, method: 'transfer', amountCentimes: 100_000, paidOn: today,
      allocations: [{ documentId: c1.id, amountCentimes: 100_000 }],
    });
    const p1Detail = await data<{ allocations: { documentId: string; displayNumber: string | null; amountCentimes: number }[] }>('payments.get', fin, { paymentId: p1.id });
    expect(p1Detail.allocations).toEqual(expect.arrayContaining([
      expect.objectContaining({ documentId: c1.id, displayNumber: c1Ref, amountCentimes: 100_000 }),
    ]));
    await data('supplier_payments.record', fin, {
      clientEventId: randomUUID(), supplierId: L.p.supplier, method: 'transfer', amountCentimes: 180_000, paidOn: today,
      allocations: [{ documentId: s1.id, amountCentimes: 180_000 }],
    });
    // A later allocation (payments.allocate) on the second item too.
    const free = await data<{ id: string }>('payments.record', fin, {
      clientEventId: randomUUID(), customerId: L.p.customer, method: 'transfer', amountCentimes: 70_000, paidOn: today,
    });
    await data('payments.allocate', fin, { clientEventId: randomUUID(), paymentId: free.id, documentId: c2.id, amountCentimes: 70_000 });

    expect((await data<{ openCentimes: number; paymentState: string }>('invoices.get', fin, { invoiceId: c1.id }))).toMatchObject({
      openCentimes: 150_000, paymentState: 'partial',
    });
    expect((await data<{ openCentimes: number; paymentState: string }>('invoices.get', fin, { invoiceId: c2.id }))).toMatchObject({
      openCentimes: 0, paymentState: 'paid',
    });
    expect((await data<{ openCentimes: number; paymentState: string }>('bills.get', fin, { billId: s1.id }))).toMatchObject({
      openCentimes: 0, paymentState: 'paid',
    });
    // Paying opening invoices lowers "On vous doit" on dashboard (sales.unpaid) and aging.
    const d2 = await dash();
    expect(d2.sales.unpaid).toEqual({ count: before.dash.sales.unpaid.count + 1, centimes: before.dash.sales.unpaid.centimes + 150_000 });
    expect(await recv()).toBe(before.recv + 150_000);
    expect(await pay()).toBe(before.pay);
    // D4: VAT lines and settled amounts stay unchanged; openingSettled reports the opening payments for the accountant note.
    const vatAfterPay = await vat();
    expect(vatAfterPay.lines).toEqual(vatBeforePay.lines);
    expect(vatAfterPay.settled).toEqual(vatBeforePay.settled);
    expect(vatAfterPay.openingSettled).toEqual([
      { side: 'collected', count: 2, totalCentimes: 170_000 },
      { side: 'deductible', count: 1, totalCentimes: 180_000 },
    ]);
    expect(await salesAgg()).toEqual(before.sales);
  });
});

describe('guards and replay', () => {
  it('replay of the same request -> one item, the same id; other content with that event id -> invalid_event', async () => {
    const ventes = tok(L, 'ventes');
    const achats = tok(L, 'achats');
    const body = custItem();
    const n = await openings(L);
    const a = await data<{ id: string }>('customer_open_items.add', ventes, body);
    expect(await data<{ id: string }>('customer_open_items.add', ventes, body)).toEqual(a);
    expect(await op('customer_open_items.add', ventes, { ...body, amountCentimes: 1 })).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    expect(await openings(L)).toBe(n + 1);

    const sb = supItem();
    const ns = await supplierOpenings(L);
    const s = await data<{ id: string }>('supplier_open_items.add', achats, sb);
    expect(await data<{ id: string }>('supplier_open_items.add', achats, sb)).toEqual(s);
    expect(await supplierOpenings(L)).toBe(ns + 1);
    // The same event id for the other kind of write -> invalid_event.
    expect(await op('supplier_open_items.add', tok(L, 'owner'), { ...supItem(), clientEventId: body.clientEventId })).toMatchObject({
      status: 400, body: { code: 'invalid_event' },
    });
  });

  it('same reference twice (another event id) -> duplicate_document, no second row', async () => {
    const ventes = tok(L, 'ventes');
    const achats = tok(L, 'achats');
    const ref = `FA-DUP-${randomUUID().slice(0, 6)}`;
    await data('customer_open_items.add', ventes, custItem({ reference: ref }));
    expect(await op('customer_open_items.add', ventes, custItem({ reference: ref, amountCentimes: 999 }))).toMatchObject({
      status: 409, body: { code: 'duplicate_document' },
    });
    // Spaces around the reference: the same reference (trimmed) -> refused too.
    expect(await op('customer_open_items.add', ventes, custItem({ reference: ` ${ref} `, customerId: L.p.customer }))).toMatchObject({
      status: 409, body: { code: 'duplicate_document' },
    });
    expect(await count('SELECT count(*)::int AS n FROM invoices WHERE company_id = $1 AND opening_ref = $2', [L.co.companyId, ref])).toBe(1);

    const sref = `FF-DUP-${randomUUID().slice(0, 6)}`;
    await data('supplier_open_items.add', achats, supItem({ reference: sref }));
    expect(await op('supplier_open_items.add', achats, supItem({ reference: sref }))).toMatchObject({ status: 409, body: { code: 'duplicate_document' } });
    expect(await count('SELECT count(*)::int AS n FROM supplier_invoices WHERE company_id = $1 AND opening_ref = $2', [L.co.companyId, sref])).toBe(1);
    // Another company may use the same reference (unique per company).
    expect((await op('customer_open_items.add', tok(B, 'ventes'), custItem({ reference: ref, customerId: B.p.customer }))).status).toBe(200);
  });

  it('ONCE (2026-12-04): without the person\'s 7-day grant, a PIN check 6 minutes old -> 401 pin_required, nothing written', async () => {
    await t.asAdmin((q) => q('DELETE FROM public.pin_grants WHERE company_id = $1', [L.co.companyId]));
    const n = await openings(L);
    const ns = await supplierOpenings(L);
    expect(await op('customer_open_items.add', tok(L, 'ventes', false), custItem())).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    expect(await op('supplier_open_items.add', tok(L, 'achats', false), supItem())).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    expect(await op('customer_open_items.add', tok(L, 'owner', false), custItem())).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    expect(await openings(L)).toBe(n);
    expect(await supplierOpenings(L)).toBe(ns);
  });

  it('without sales.post / purchases.post -> 403 forbidden_role, nothing written', async () => {
    const n = await openings(L);
    const ns = await supplierOpenings(L);
    for (const r of ['finance', 'achats', 'checker', 'worker'] as const) {
      expect(await op('customer_open_items.add', tok(L, r), custItem()), r).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    }
    for (const r of ['finance', 'ventes', 'checker', 'worker'] as const) {
      expect(await op('supplier_open_items.add', tok(L, r), supItem()), r).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    }
    expect(await openings(L)).toBe(n);
    expect(await supplierOpenings(L)).toBe(ns);
  });

  it("another company's customer / supplier -> 404 not_found, nothing written", async () => {
    const n = await openings(B);
    const ns = await supplierOpenings(B);
    expect(await op('customer_open_items.add', tok(L, 'ventes'), custItem({ customerId: B.p.customer }))).toMatchObject({ status: 404, body: { code: 'not_found' } });
    expect(await op('supplier_open_items.add', tok(L, 'achats'), supItem({ supplierId: B.p.supplier }))).toMatchObject({ status: 404, body: { code: 'not_found' } });
    expect(await op('customer_open_items.add', tok(L, 'owner'), custItem({ customerId: randomUUID() }))).toMatchObject({ status: 404, body: { code: 'not_found' } });
    expect(await openings(B)).toBe(n);
    expect(await supplierOpenings(B)).toBe(ns);
  });

  it('a partner holding a lump opening balance -> 409 already_decided', async () => {
    const owner = L.as('owner');
    const cust = (await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_customer('Client Forfait', 'placeholder:t', '{}'::jsonb)::text AS id`)))[0]!.id;
    const sup = (await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_supplier('Fournisseur Forfait', 'placeholder:t', '{}'::jsonb)::text AS id`)))[0]!.id;
    await t.asUser(owner, (q) => q('SELECT app.set_customer_opening_balance($1, 5000, $2::date)', [cust, today]));
    await t.asUser(owner, (q) => q('SELECT app.set_supplier_opening_balance($1, 5000, $2::date)', [sup, today]));
    expect(await op('customer_open_items.add', tok(L, 'ventes'), custItem({ customerId: cust }))).toMatchObject({ status: 409, body: { code: 'already_decided' } });
    expect(await op('supplier_open_items.add', tok(L, 'achats'), supItem({ supplierId: sup }))).toMatchObject({ status: 409, body: { code: 'already_decided' } });
  });

  it('input and date rules: future date, due before date, zero amount, blank reference', async () => {
    const ventes = tok(L, 'ventes');
    const achats = tok(L, 'achats');
    expect(await op('customer_open_items.add', ventes, custItem({ date: '2099-01-01' }))).toMatchObject({ status: 400, body: { code: 'invalid_date' } });
    expect(await op('customer_open_items.add', ventes, custItem({ date: '2025-06-10', dueDate: '2025-06-01' }))).toMatchObject({ status: 400, body: { code: 'invalid_date' } });
    expect(await op('supplier_open_items.add', achats, supItem({ date: '2025-06-10', dueDate: '2025-06-01' }))).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    expect(await op('customer_open_items.add', ventes, custItem({ amountCentimes: 0 }))).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    expect(await op('customer_open_items.add', ventes, custItem({ reference: '   ' }))).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
  });

  it('date lower bound: before 1990-01-01 -> invalid_input (date and due date), 1990-01-01 accepted', async () => {
    const ventes = tok(L, 'ventes');
    const achats = tok(L, 'achats');
    const n = await openings(L);
    expect(await op('customer_open_items.add', ventes, custItem({ date: '1989-12-31' }))).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    expect(await op('customer_open_items.add', ventes, custItem({ date: '0202-03-01' }))).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    expect(await op('supplier_open_items.add', achats, supItem({ date: '1920-05-05' }))).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    expect(await op('supplier_open_items.add', achats, supItem({ dueDate: '1989-01-01' }))).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    expect(await openings(L)).toBe(n);
    expect((await op('customer_open_items.add', ventes, custItem({ date: '1990-01-01' }))).status).toBe(200);
  });

  it('race: parallel calls with the same event -> one id, one row (customer and supplier)', async () => {
    const body = custItem();
    const n = await openings(L);
    const rs = await Promise.all([1, 2, 3, 4].map(() => op('customer_open_items.add', tok(L, 'ventes'), body)));
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(new Set(rs.map((r) => JSON.stringify(r.body.data))).size).toBe(1);
    expect(await openings(L)).toBe(n + 1);
    const sb = supItem();
    const ns = await supplierOpenings(L);
    const rs2 = await Promise.all([1, 2, 3].map(() => op('supplier_open_items.add', tok(L, 'achats'), sb)));
    expect(rs2.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(new Set(rs2.map((r) => JSON.stringify(r.body.data))).size).toBe(1);
    expect(await supplierOpenings(L)).toBe(ns + 1);
  });

  it('race: the same reference with different events in parallel -> exactly one 200, the rest 409 duplicate_document', async () => {
    const ref = `RACE-${randomUUID().slice(0, 6)}`;
    const rs = await Promise.all([1, 2, 3].map(() => op('customer_open_items.add', tok(L, 'ventes'), custItem({ reference: ref }))));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409 && r.body.code === 'duplicate_document')).toHaveLength(2);
    expect(await count('SELECT count(*)::int AS n FROM invoices WHERE company_id = $1 AND opening_ref = $2', [L.co.companyId, ref])).toBe(1);
    const sref = `RACEF-${randomUUID().slice(0, 6)}`;
    const rs2 = await Promise.all([1, 2, 3].map(() => op('supplier_open_items.add', tok(L, 'achats'), supItem({ reference: sref }))));
    expect(rs2.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs2.filter((r) => r.status === 409 && r.body.code === 'duplicate_document')).toHaveLength(2);
    expect(await count('SELECT count(*)::int AS n FROM supplier_invoices WHERE company_id = $1 AND opening_ref = $2', [L.co.companyId, sref])).toBe(1);
  });

  it('not a shop op (shop session -> 403, nothing written) and not an MCP tool', async () => {
    for (const name of ['customer_open_items.add', 'supplier_open_items.add']) {
      const e = REGISTRY.get(name)!;
      expect([name, e.op.shop, e.op.stepUp, e.op.pinGate]).toEqual([name, false, false, 'once']);
      expect(Object.values(TOOL_OPS).flat()).not.toContain(name);
    }
    // A shop phone on a role that holds sales.post / purchases.post in the database: the API alone refuses.
    contexts.set('shop-owner', { ctx: { userId: L.co.userIds.owner, companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: true }, fresh: true });
    const n = await openings(L);
    const ns = await supplierOpenings(L);
    expect(await op('customer_open_items.add', 'shop-owner', custItem())).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await op('supplier_open_items.add', 'shop-owner', supItem())).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await openings(L)).toBe(n);
    expect(await supplierOpenings(L)).toBe(ns);
  });
});

describe('list footers: the TTC sum is the rows shown, openings out of HT (BTP-007, was the T4 QA fix)', () => {
  it('invoices.list and bills.list: TTC totals and groups include openings (their Total cell); HT = real documents only (null when only openings); count and openCentimes include openings', async () => {
    const C = await seedInvoicing(t, 'Atelier Pied L', { live: true });
    await t.asUser(C.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
    await postedInvoice(C, 50_000); // HT 100 000, TTC 120 000
    await data('customer_open_items.add', tok(C, 'ventes'), { ...custItem(), customerId: C.p.customer, amountCentimes: 300_000 });
    const bill = await t.asUser(C.as('owner'), (q) =>
      q<{ v: string }>(`SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice')::text AS v`, [
        randomUUID(),
        JSON.stringify({ supplier_id: C.p.supplier, supplier_ref: 'F-PIED', invoice_date: today, total_centimes: 1200, vat_centimes: 200 }),
        JSON.stringify([{ description: 'Service', line_total_centimes: 1200, vat_centimes: 200 }]),
      ]),
    );
    await data('bills.confirm', tok(C, 'owner'), { clientEventId: randomUUID(), billId: bill[0]!.v });
    await data('supplier_open_items.add', tok(C, 'achats'), { ...supItem(), supplierId: C.p.supplier, amountCentimes: 50_000 });

    const fin = tok(C, 'finance');
    type Page = { totals: { count: number; htCentimes: number | null; ttcCentimes: number; openCentimes: number };
                  groups: { key: string; count: number; htCentimes: number | null; ttcCentimes: number; openCentimes: number }[] };
    const inv = await data<Page>('invoices.list', fin, { groupBy: 'customer', limit: 50, withOpening: true });
    expect(inv.totals).toEqual({ count: 2, htCentimes: 100_000, ttcCentimes: 420_000, openingCentimes: 300_000, openCentimes: 420_000 });
    // without withOpening (a tab on an older bundle): exactly the old totals shape
    expect((await data<Page>('invoices.list', fin, { groupBy: 'customer', limit: 50 })).totals).toEqual({ count: 2, htCentimes: 100_000, ttcCentimes: 420_000, openCentimes: 420_000 });
    expect(inv.groups).toHaveLength(1);
    expect(inv.groups[0]).toMatchObject({ key: C.p.customer, count: 2, htCentimes: 100_000, ttcCentimes: 420_000, openCentimes: 420_000 });

    const bills = await data<Page>('bills.list', fin, { groupBy: 'supplier', limit: 50, withOpening: true });
    expect(bills.totals).toEqual({ count: 2, htCentimes: 1000, ttcCentimes: 51_200, openingCentimes: 50_000, openCentimes: 51_200 });
    expect((await data<Page>('bills.list', fin, { groupBy: 'supplier', limit: 50 })).totals).toEqual({ count: 2, htCentimes: 1000, ttcCentimes: 51_200, openCentimes: 51_200 });
    expect(bills.groups).toHaveLength(1);
    expect(bills.groups[0]).toMatchObject({ key: C.p.supplier, count: 2, htCentimes: 1000, ttcCentimes: 51_200, openCentimes: 51_200 });
    // A group holding only openings: no HT (blank, not 0), its TTC is the openings' amount (customer and supplier side).
    const owner = C.as('owner');
    const c2 = (await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_customer('Client Ouverture Seule', 'placeholder:t', '{}'::jsonb)::text AS id`)))[0]!.id;
    const s2 = (await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_supplier('Fournisseur Ouverture Seule', 'placeholder:t', '{}'::jsonb)::text AS id`)))[0]!.id;
    await data('customer_open_items.add', tok(C, 'ventes'), { ...custItem(), customerId: c2, amountCentimes: 7000 });
    await data('supplier_open_items.add', tok(C, 'achats'), { ...supItem(), supplierId: s2, amountCentimes: 8000 });
    const inv2 = await data<Page>('invoices.list', fin, { groupBy: 'customer', limit: 50, withOpening: true });
    expect(inv2.groups.find((g) => g.key === c2)).toMatchObject({ count: 1, htCentimes: null, ttcCentimes: 7000, openCentimes: 7000 });
    expect(inv2.totals).toMatchObject({ count: 3, htCentimes: 100_000, ttcCentimes: 427_000, openingCentimes: 307_000, openCentimes: 427_000 });
    const bills2 = await data<Page>('bills.list', fin, { groupBy: 'supplier', limit: 50, withOpening: true });
    expect(bills2.groups.find((g) => g.key === s2)).toMatchObject({ count: 1, htCentimes: null, ttcCentimes: 8000, openCentimes: 8000 });
    expect(bills2.totals).toMatchObject({ count: 3, htCentimes: 1000, ttcCentimes: 59_200, openingCentimes: 58_000, openCentimes: 59_200 });
  });
});

describe('summary bar: HT / TVA / TTC over the same invoices, opening balances apart (tester 2026-12-14)', () => {
  it('invoices.list and bills.list: openingCentimes = the openings inside ttcCentimes, exact centimes, following the filters', async () => {
    const C = await seedInvoicing(t, 'Atelier Barre', { live: true });
    await t.asUser(C.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
    // one real invoice: 2 x 74,50 = HT 149,00, TVA 29,80, TTC 178,80 (the tester's "Total HT 149,00 DH")
    await postedInvoice(C, 7450);
    // two imported opening balances: 311 025,00 DH together (one amount each, no HT / VAT split)
    await data('customer_open_items.add', tok(C, 'ventes'), { ...custItem(), customerId: C.p.customer, amountCentimes: 31_000_001 });
    await data('customer_open_items.add', tok(C, 'ventes'), { ...custItem(), customerId: C.p.customer, amountCentimes: 102_499 });
    const fin = tok(C, 'finance');
    type Totals = { count: number; htCentimes: number | null; ttcCentimes: number; openingCentimes: number; openCentimes: number | null };
    const inv = await data<{ totals: Totals }>('invoices.list', fin, { filters: ['invoices'], limit: 80, withOpening: true });
    expect(inv.totals).toEqual({ count: 3, htCentimes: 14_900, ttcCentimes: 31_120_380, openingCentimes: 31_102_500, openCentimes: 31_120_380 });
    // TTC of the invoices (the same set as the HT) = 178,80; + openings = the Total column
    expect(inv.totals.ttcCentimes - inv.totals.openingCentimes).toBe(17_880);
    // the database's own sums, nothing stored changed
    const db = (await t.asAdmin((q) => q<{ ht: string; vat: string; ttc: string; op: string }>(
      `SELECT sum(ht_centimes) FILTER (WHERE kind <> 'opening')::text AS ht, sum(vat_centimes) FILTER (WHERE kind <> 'opening')::text AS vat,
              sum(ttc_centimes) FILTER (WHERE kind <> 'opening')::text AS ttc, sum(ttc_centimes) FILTER (WHERE kind = 'opening')::text AS op
         FROM invoices WHERE company_id = $1 AND status = 'posted'`, [C.co.companyId])))[0]!;
    expect([db.ht, db.vat, db.ttc, db.op]).toEqual(['14900', '2980', '17880', '31102500']);
    // filters are followed: searching one opening by its reference keeps only it
    const one = await data<{ rows: { openingRef: string | null }[]; totals: Totals }>('invoices.list', fin, { filters: ['invoices'], limit: 80 });
    const ref = one.rows.find((r) => r.openingRef)!.openingRef!;
    const only = await data<{ totals: Totals }>('invoices.list', fin, { filters: ['invoices'], search: { field: 'number', text: ref }, limit: 80, withOpening: true });
    expect(only.totals.count).toBe(1);
    expect(only.totals.htCentimes).toBeNull();
    expect(only.totals.openingCentimes).toBe(only.totals.ttcCentimes);
    // no opening in the set: 0, TTC unchanged
    const drafts = await data<{ totals: Totals }>('invoices.list', fin, { filters: ['invoices', 'draft'], limit: 80, withOpening: true });
    expect(drafts.totals).toMatchObject({ count: 0, htCentimes: 0, ttcCentimes: 0, openingCentimes: 0 });

    // supplier side: one confirmed bill 12,00 TTC (HT 10,00) + one opening bill 4 200,36
    const bill = await t.asUser(C.as('owner'), (q) =>
      q<{ v: string }>(`SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice')::text AS v`, [
        randomUUID(),
        JSON.stringify({ supplier_id: C.p.supplier, supplier_ref: 'F-BARRE', invoice_date: today, total_centimes: 1200, vat_centimes: 200 }),
        JSON.stringify([{ description: 'Service', line_total_centimes: 1200, vat_centimes: 200 }]),
      ]),
    );
    await data('bills.confirm', tok(C, 'owner'), { clientEventId: randomUUID(), billId: bill[0]!.v });
    await data('supplier_open_items.add', tok(C, 'achats'), { ...supItem(), supplierId: C.p.supplier, amountCentimes: 420_036 });
    const bills = await data<{ totals: Totals }>('bills.list', fin, { filters: ['invoices'], limit: 80, withOpening: true });
    expect(bills.totals).toEqual({ count: 2, htCentimes: 1000, ttcCentimes: 421_236, openingCentimes: 420_036, openCentimes: 421_236 });
    // the same lists without the flag: the old shape, and the old contract (strict ListTotals) still parses it
    const oldInv = await data<{ totals: Totals }>('invoices.list', fin, { filters: ['invoices'], limit: 80 });
    expect(oldInv.totals).toEqual({ count: 3, htCentimes: 14_900, ttcCentimes: 31_120_380, openCentimes: 31_120_380 });
    expect(Object.keys(oldInv.totals)).not.toContain('openingCentimes');
    const oldBills = await data<{ totals: Totals }>('bills.list', fin, { filters: ['invoices'], limit: 80 });
    expect(oldBills.totals).toEqual({ count: 2, htCentimes: 1000, ttcCentimes: 421_236, openCentimes: 421_236 });
    expect(bills.totals.ttcCentimes - bills.totals.openingCentimes).toBe(1200);
  });
});

describe('BTP-003: Factures fournisseurs lists the opening bills the dashboard counts', () => {
  it('3 overdue opening bills (14 001,20 + 15 578,80 + 12 423,60 = 42 003,60 DH) + 1 real bill: list, filters and counts = accounting.dashboard', async () => {
    const C = await seedInvoicing(t, 'BTP Souss Test', { live: true });
    await t.asUser(C.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
    const past = (await t.asUser(C.as('owner'), (q) => q<{ a: string; b: string }>(
      "SELECT (app.today() - 90)::text AS a, (app.today() - 30)::text AS b")))[0]!;
    for (const amount of [1_400_120, 1_557_880, 1_242_360]) {
      await data('supplier_open_items.add', tok(C, 'achats'), { ...supItem(), supplierId: C.p.supplier, amountCentimes: amount, date: past.a, dueDate: past.b });
    }
    // a real confirmed bill, not yet due
    const bill = await t.asUser(C.as('owner'), (q) =>
      q<{ v: string }>(`SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice')::text AS v`, [
        randomUUID(),
        JSON.stringify({ supplier_id: C.p.supplier, supplier_ref: 'F-BTP-1', invoice_date: today, total_centimes: 1200, vat_centimes: 200 }),
        JSON.stringify([{ description: 'Ciment', line_total_centimes: 1200, vat_centimes: 200 }]),
      ]),
    );
    await data('bills.confirm', tok(C, 'owner'), { clientEventId: randomUUID(), billId: bill[0]!.v });

    const fin = tok(C, 'finance');
    type Sum = { count: number; centimes: number };
    const dash = await data<{ bills: { unpaid: Sum; overdue: Sum } }>('accounting.dashboard', fin);
    expect(dash.bills.unpaid).toEqual({ count: 4, centimes: 4_201_560 });
    expect(dash.bills.overdue).toEqual({ count: 3, centimes: 4_200_360 });

    type Page = { total: number; rows: { kind: string; openCentimes: number | null; overdueDays: number | null }[];
                  totals: { count: number; ttcCentimes: number; openCentimes: number } };
    // the screen's implicit filter is 'invoices' (Factures fournisseurs), plus the dashboard's link filter
    const all = await data<Page>('bills.list', fin, { filters: ['invoices'], limit: 80 });
    expect(all.total).toBe(4);
    expect(all.rows.filter((r) => r.kind === 'opening')).toHaveLength(3);
    const unpaid = await data<Page>('bills.list', fin, { filters: ['invoices', 'unpaid'], limit: 80 });
    expect([unpaid.total, unpaid.totals.openCentimes]).toEqual([dash.bills.unpaid.count, dash.bills.unpaid.centimes]);
    const overdue = await data<Page>('bills.list', fin, { filters: ['invoices', 'overdue'], limit: 80 });
    expect([overdue.total, overdue.totals.openCentimes]).toEqual([dash.bills.overdue.count, dash.bills.overdue.centimes]);
    expect(overdue.rows.every((r) => r.kind === 'opening' && (r.overdueDays ?? 0) > 0)).toBe(true);
    // footer: the Total column of the rows shown
    expect(overdue.totals.ttcCentimes).toBe(4_200_360);
    // credit notes stay on Remboursements
    expect((await data<Page>('bills.list', fin, { filters: ['credit_notes'], limit: 80 })).total).toBe(0);
  });
});

it('matches the customer card to both pages of 81 openings and refuses to issue a PDF', async () => {
  const token = tok(B, 'owner');
  const customerId = (await data<{ id: string }>('customers.create', token, { name: 'Atlas Nord' })).id;
  const other = (await data<{ id: string }>('customers.create', token, { name: 'Atlas Nord Services' })).id;
  await t.asUser(B.as('owner'), async (q) => {
    await q("SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, 'REPRISE-' || n, 100, current_date - 1, current_date + n) FROM generate_series(1,81) n", [customerId]);
    await q("SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, 'AUTRE', 100, current_date - 1, current_date)", [other]);
  });
  expect(await data('customers.get', token, { customerId })).toMatchObject({ invoiceCount: 81 });
  const page = (offset: number) => data<{ total: number; rows: { id: string; openingRef: string }[] }>('invoices.list', token, {
    filters: ['posted', 'invoices', 'unpaid'], search: { field: 'customerId', text: customerId }, sort: { field: 'due', dir: 'asc' }, offset, limit: 80,
  });
  const [first, second] = await Promise.all([page(0), page(80)]);
  expect(first.total).toBe(81);
  expect(first.rows).toHaveLength(80);
  expect(second.rows).toEqual([expect.objectContaining({ openingRef: 'REPRISE-81' })]);
  const pdf = await app.inject({ method: 'POST', url: '/v1/documents/invoice/' + second.rows[0]!.id + '/pdf', headers: bearer(token) });
  expect(pdf.statusCode).toBe(409);
  expect(pdf.json()).toMatchObject({ code: 'opening_not_issued', message: expect.stringContaining('solde d’ouverture') });
});

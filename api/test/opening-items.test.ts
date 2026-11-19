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
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig } from './helpers.js';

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
  return c ? { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 6 * 60_000)) } : null;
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
  app = buildServer({ db: pool, config: testConfig(), sessions });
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
    const vat = () => data('vat.summary', fin, { year, month });
    const salesAgg = () => data('invoices.aggregate', ventes, { rows: 'month', cols: 'status' });
    const poAgg = () => data('purchase_orders.aggregate', achats, { rows: 'supplier', cols: 'status' });
    const poKpis = () => data('purchase_orders.kpis', achats, {});
    const recv = async () => agingOf(await data<Aging>('receivables.aging', fin, {}), L.p.customer);
    const pay = async () => agingOf(await data<Aging>('payables.aging', fin, {}), L.p.supplier);
    type Dash = { sales: { unpaid: { count: number; centimes: number } }; bills: { unpaid: { count: number; centimes: number } } };
    const dash = () => data<Dash>('accounting.dashboard', owner, {});

    const before = { vat: await vat(), sales: await salesAgg(), po: await poAgg(), kpis: await poKpis(), recv: await recv(), pay: await pay(), dash: await dash() };
    expect(before.recv).toBe(120_000);

    const c1 = await data<{ id: string }>('customer_open_items.add', ventes, custItem({ amountCentimes: 250_000 }));
    const c2 = await data<{ id: string }>('customer_open_items.add', ventes, custItem({ amountCentimes: 70_000, dueDate: today }));
    const s1 = await data<{ id: string }>('supplier_open_items.add', achats, supItem({ amountCentimes: 180_000, supplierRef: 'F-77' }));

    // Not revenue, not VAT, not purchase analysis.
    expect(await vat()).toEqual(before.vat);
    expect(await salesAgg()).toEqual(before.sales);
    expect(await poAgg()).toEqual(before.po);
    expect(await poKpis()).toEqual(before.kpis);
    // Customers' / suppliers' invoice counters stay on real invoices.
    const cust = await data<{ invoiceCount: number }>('customers.get', ventes, { customerId: L.p.customer });
    expect(cust.invoiceCount).toBe(1);
    const sup = await data<{ billCount: number }>('suppliers.get', achats, { supplierId: L.p.supplier });
    expect(sup.billCount).toBe(0);

    // Owed: aging, dashboard, open amount per document, the customer's unpaid list.
    expect(await recv()).toBe(before.recv + 320_000);
    expect(await pay()).toBe(before.pay + 180_000);
    const d1 = await dash();
    expect(d1.sales.unpaid).toEqual({ count: before.dash.sales.unpaid.count + 2, centimes: before.dash.sales.unpaid.centimes + 320_000 });
    expect(d1.bills.unpaid).toEqual({ count: before.dash.bills.unpaid.count + 1, centimes: before.dash.bills.unpaid.centimes + 180_000 });
    const g = await data<{ kind: string; status: string; openCentimes: number; vatCentimes: number; displayNumber: string | null }>(
      'invoices.get', fin, { invoiceId: c1.id },
    );
    expect(g).toMatchObject({ kind: 'opening', status: 'posted', openCentimes: 250_000, vatCentimes: 0, displayNumber: null });
    const unpaid = await data<{ rows: { id: string; openCentimes: number }[] }>('invoices.list', fin, {
      filters: ['unpaid'], limit: 50,
    });
    expect(unpaid.rows.map((r) => r.id)).toEqual(expect.arrayContaining([c1.id, c2.id]));
    const bill = await data<{ kind: string; openCentimes: number; supplierRef: string }>('bills.get', fin, { billId: s1.id });
    expect(bill).toMatchObject({ kind: 'opening', openCentimes: 180_000, supplierRef: 'F-77' });

    // A payment allocated to an opening item (customer side and supplier side); VAT settled unchanged.
    const vatBeforePay = await vat();
    await data('payments.record', fin, {
      clientEventId: randomUUID(), customerId: L.p.customer, method: 'transfer', amountCentimes: 100_000, paidOn: today,
      allocations: [{ documentId: c1.id, amountCentimes: 100_000 }],
    });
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
    expect(await recv()).toBe(before.recv + 150_000);
    expect(await pay()).toBe(before.pay);
    expect(await vat()).toEqual(vatBeforePay);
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

  it('a PIN check 6 minutes old -> 401 pin_required, nothing written', async () => {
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
});

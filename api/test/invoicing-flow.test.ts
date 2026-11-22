// Plan 4b S2 + aggregates (V3 / V5 / V7) through the API.
//   - order -> delivery note -> post (step-up, stock out) -> "à facturer" -> invoice from the notes
//     -> check_required -> Checker -> posted with its printed number; not live -> not_live
//   - an invoice from an order (invoices.create with salesOrderId)
//   - aggregates: every number equals the same total made by plain SQL on the fixture; margin only
//     with costs.view
//   - another company's ids -> null / 404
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
let A: InvoicingCo; // not live
let L: InvoicingCo; // live
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_conn, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  return { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) };
};
const tok = (c: InvoicingCo, role: Role, fresh = true): string => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh });
  return k;
};
async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: never; code?: string } };
}
const data = async <T = Record<string, unknown>>(name: string, token: string, payload: object = {}): Promise<T> => {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
};

/** A sent-then-accepted quote on the stocked item -> its order id. */
async function order(c: InvoicingCo, qty: number, price: number): Promise<string> {
  const owner = tok(c, 'owner');
  const { id } = await data<{ id: string }>('quotes.create', owner, {
    customerId: c.p.customer,
    lines: [{ itemId: c.cat.wood, qty, unitPriceCentimes: price, vatRateBp: 2000 }],
  });
  await data('quotes.send', owner, { quoteId: id });
  return (await data<{ orderId: string }>('quotes.accept', owner, { quoteId: id })).orderId;
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Atelier A', { live: false });
  L = await seedInvoicing(t, 'Atelier L', { live: true });
  for (const c of [A, L]) {
    await t.asUser(c.as('owner'), async (q) => {
      await q('SELECT app.set_company_prices_include_vat(false)');
      await q(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 1000, 1000000, 'test', NULL)`, [c.cat.wood, c.cat.warehouse]);
      // 0077: this flow is "invoice what is delivered" (the default is now 'order').
      await q('SELECT app.save_item($1::jsonb)', [JSON.stringify({ id: c.cat.wood, invoice_policy: 'delivery' })]);
    });
  }
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

it('preserves the specific CGI reference when a sales user creates and edits an exempt invoice line', async () => {
  const token = tok(A, 'owner');
  const line = {itemId:A.cat.wood,qty:1,unitPriceCentimes:12500,vatRateBp:0};
  const create = {clientEventId:randomUUID(),customerId:A.p.customer};
  const {id} = await data<{id:string}>('invoices.create',token,{...create,
    lines:[{...line,cgiExemption:{article:'92',reference:'EX-102'}}]});
  const read = () => data('invoices.get',token,{invoiceId:id});
  expect(await read()).toMatchObject({lines:[{vatExemptionNote:'CGI art. 92 — EX-102'}]});
  await data('invoices.update',token,{invoiceId:id,lines:[{...line,vatExemptionNote:'CGI art. 92 — EX-102',qty:2}]});
  expect(await read()).toMatchObject({htCentimes:25000,lines:[{vatExemptionNote:'CGI art. 92 — EX-102'}]});
  expect((await op('invoices.update',token,{invoiceId:id,lines:[{...line,vatRateBp:2000,cgiExemption:{article:'92',reference:'EX-102'}}]})).status).toBe(400);
});

describe('À facturer: order -> delivery note -> invoice', () => {
  it('live company: note posted with a fresh PIN, listed "to invoice", invoiced from the note, Checker, posted with its printed number', async () => {
    const ventes = tok(L, 'ventes');
    const orderId = await order(L, 2, 150000);
    const { id: dn } = await data<{ id: string }>('deliveries.create', ventes, {
      customerId: L.p.customer,
      lines: [{ itemId: L.cat.wood, qty: 2 }],
      salesOrderId: orderId,
      locationId: L.cat.warehouse,
    });
    const orderRow = async () =>
      (await data<{ rows: { id: string; invoiceStatus: string; toInvoiceQty: string; toInvoiceHtCentimes: number }[] }>('orders.list', ventes, {})).rows.find(
        (r) => r.id === orderId,
      );
    const ordersToInvoice = async () =>
      (await data<{ rows: { id: string }[] }>('orders.list', ventes, { filters: ['to_invoice'] })).rows.map((r) => r.id);
    // Goods not delivered yet: nothing to invoice.
    expect(await orderRow()).toMatchObject({ invoiceStatus: 'nothing_to_invoice', toInvoiceQty: '0.000', toInvoiceHtCentimes: 0 });
    expect(await ordersToInvoice()).not.toContain(orderId);
    const toInvoice = async () =>
      (await data<{ rows: { id: string }[] }>('deliveries.list', ventes, { filters: ['to_invoice'] })).rows.map((r) => r.id);
    expect(await toInvoice()).not.toContain(dn); // a draft is not to invoice
    expect(await op('deliveries.post', tok(L, 'ventes', false), { deliveryNoteId: dn })).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    const posted = await data<{ number: number }>('deliveries.post', ventes, { deliveryNoteId: dn });
    expect(posted.number).toBe(1);
    expect(await data('deliveries.get', ventes, { deliveryNoteId: dn })).toMatchObject({
      status: 'posted',
      number: 1,
      toInvoice: true,
      salesOrderId: orderId,
      salesOrderDisplayNumber: expect.stringMatching(/^BC-\d{4}-\d{4,}$/),
      invoices: [],
      lines: [expect.objectContaining({ itemId: L.cat.wood, qty: '2.000' })],
    });
    expect(await toInvoice()).toContain(dn);
    // Delivered, not invoiced: the order is "à facturer" for 2 units, HT 300000.
    expect(await orderRow()).toMatchObject({ invoiceStatus: 'to_invoice', toInvoiceQty: '2.000', toInvoiceHtCentimes: 300000 });
    expect(await ordersToInvoice()).toContain(orderId);
    const agg = await data<{ totals: { toInvoiceHtCentimes: number } }>('orders.aggregate', ventes, { rows: 'status', filters: ['to_invoice'] });
    const sqlLeft = await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT count(*)::int AS n FROM sales_orders WHERE company_id = $1 AND status <> 'cancelled'`, [L.co.companyId]),
    );
    expect(sqlLeft[0]!.n).toBeGreaterThanOrEqual(1);
    expect(agg.totals.toInvoiceHtCentimes).toBe(300000);

    const { id: inv } = await data<{ id: string }>('invoices.create_from_deliveries', ventes, { clientEventId: randomUUID(), deliveryNoteIds: [dn] });
    expect(await toInvoice()).not.toContain(dn);
    // 0220: the note names its live invoice (a draft: no printed number yet), on get and on the list row.
    const noteInvoices = async () => (await data<{ invoices: unknown[] }>('deliveries.get', ventes, { deliveryNoteId: dn })).invoices;
    expect(await noteInvoices()).toEqual([{ id: inv, displayNumber: null, status: 'draft' }]);
    const listed = await data<{ rows: { id: string; invoices: unknown[] }[] }>('deliveries.list', ventes, { filters: ['posted'] });
    expect(listed.rows.find((r) => r.id === dn)?.invoices).toEqual([{ id: inv, displayNumber: null, status: 'draft' }]);
    // A draft invoice already counts (Fable, W12a review): the order is no longer "à facturer".
    expect(await orderRow()).toMatchObject({ invoiceStatus: 'fully_invoiced', toInvoiceHtCentimes: 0 });
    expect(await ordersToInvoice()).not.toContain(orderId);
    expect(await data('invoices.get', ventes, { invoiceId: inv })).toMatchObject({
      status: 'draft',
      displayNumber: null,
      salesOrderId: orderId,
      htCentimes: 300000,
      vatCentimes: 60000,
      ttcCentimes: 360000,
    });
    expect(await op('invoices.post', ventes, { invoiceId: inv })).toMatchObject({ status: 409, body: { code: 'check_required' } });
    const { checkId } = await data<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: inv });
    await data('checks.decide', tok(L, 'checker'), { checkId, approve: true });
    expect(await data('invoices.post', ventes, { invoiceId: inv })).toEqual({ number: 1 });
    expect(await orderRow()).toMatchObject({ invoiceStatus: 'fully_invoiced', toInvoiceQty: '0.000', toInvoiceHtCentimes: 0 });
    expect(await ordersToInvoice()).not.toContain(orderId);
    const got = await data<{ displayNumber: string; status: string }>('invoices.get', ventes, { invoiceId: inv });
    expect(got.status).toBe('posted');
    const sqlNumber = await t.asAdmin((q) => q<{ n: string }>('SELECT display_number AS n FROM invoices WHERE id = $1', [inv]));
    expect(got.displayNumber).toBe(sqlNumber[0]!.n);
    const found = await data<{ rows: { id: string }[]; total: number }>('invoices.list', ventes, {
      filters: ['posted', 'invoices'],
      search: { field: 'number', text: got.displayNumber },
    });
    expect(found).toMatchObject({ total: 1, rows: [{ id: inv }] });
    expect(await noteInvoices()).toEqual([{ id: inv, displayNumber: got.displayNumber, status: 'posted' }]);
    // A posted note that is invoiced cannot be cancelled.
    const cancel = await op('deliveries.cancel', ventes, { deliveryNoteId: dn, reason: 'erreur' });
    expect(cancel.status).toBe(409);
  });

  it('not live: an invoice from an order -> draft with the order; post -> 409 not_live, nothing numbered; cancel the draft', async () => {
    const ventes = tok(A, 'ventes');
    const orderId = await order(A, 1, 40000);
    const { id } = await data<{ id: string }>('invoices.create', ventes, { clientEventId: randomUUID(),
      customerId: A.p.customer,
      salesOrderId: orderId,
      lines: [{ itemId: A.cat.wood, qty: 1, unitPriceCentimes: 40000, vatRateBp: 2000 }],
    });
    expect(await data('invoices.get', ventes, { invoiceId: id })).toMatchObject({ salesOrderId: orderId, htCentimes: 40000 });
    expect(await op('invoices.post', ventes, { invoiceId: id, deliverLocationId: A.cat.warehouse })).toMatchObject({
      status: 409,
      body: { code: 'not_live' },
    });
    expect((await t.asAdmin((q) => q<{ n: number | null }>('SELECT number AS n FROM invoices WHERE id = $1', [id])))[0]!.n).toBeNull();
    expect((await op('invoices.cancel_draft', ventes, { invoiceId: id })).status).toBe(200);
    expect(await data('invoices.get', ventes, { invoiceId: id })).toMatchObject({ status: 'cancelled' });
  });

  it("company L with company A's ids: deliveries.get / invoices.get -> null; post / cancel / invoice -> 404", async () => {
    const aDn = (
      await data<{ id: string }>('deliveries.create', tok(A, 'owner'), {
        customerId: A.p.customer,
        lines: [{ itemId: A.cat.wood, qty: 1 }],
        locationId: A.cat.warehouse,
      })
    ).id;
    const aInv = (
      await data<{ id: string }>('invoices.create', tok(A, 'owner'), { clientEventId: randomUUID(),
        customerId: A.p.customer,
        lines: [{ description: 'Pose', qty: 1, unitPriceCentimes: 1000, vatRateBp: 2000 }],
      })
    ).id;
    const l = tok(L, 'owner');
    expect(await data('deliveries.get', l, { deliveryNoteId: aDn })).toBeNull();
    expect(await data('invoices.get', l, { invoiceId: aInv })).toBeNull();
    for (const [name, body] of [
      ['deliveries.post', { deliveryNoteId: aDn }],
      ['deliveries.cancel', { deliveryNoteId: aDn, reason: 'x' }],
      ['invoices.cancel_draft', { invoiceId: aInv }],
    ] as const) {
      expect(await op(name, l, body), name).toMatchObject({ status: 404, body: { code: 'not_found' } });
    }
    const cross = await op('invoices.create_from_deliveries', l, { clientEventId: randomUUID(), deliveryNoteIds: [aDn] });
    expect([403, 404, 409], JSON.stringify(cross)).toContain(cross.status);
    const st = await t.asAdmin((q) => q<{ s: string }>('SELECT status::text AS s FROM delivery_notes WHERE id = $1', [aDn]));
    expect(st[0]!.s).toBe('draft');
  });
});

describe('aggregates equal the SQL totals', () => {
  beforeAll(async () => {
    // A few more quotes in company A in various states.
    const owner = tok(A, 'owner');
    for (const [qty, price, send] of [[1, 1000, false], [3, 2500, true], [2, 7000, true], [5, 100, false]] as const) {
      const { id } = await data<{ id: string }>('quotes.create', owner, {
        customerId: A.p.customer,
        lines: [{ description: 'Pose', qty, unitPriceCentimes: price, vatRateBp: 2000 }],
      });
      if (send) await data('quotes.send', owner, { quoteId: id });
    }
  });

  it('quotes.aggregate by status (and status x month): cells and totals = SQL', async () => {
    const sql = await t.asAdmin((q) =>
      q<{ status: string; n: number; ht: string; vat: string; ttc: string }>(
        `SELECT status::text AS status, count(*)::int AS n, sum(ht_centimes)::text AS ht, sum(vat_centimes)::text AS vat, sum(ttc_centimes)::text AS ttc
           FROM quotes WHERE company_id = $1 GROUP BY 1 ORDER BY 1`,
        [A.co.companyId],
      ),
    );
    const agg = await data<{ cells: { rowKey: string; count: number; htCentimes: number; vatCentimes: number; ttcCentimes: number }[]; truncated: boolean; totals: { count: number; ttcCentimes: number } }>(
      'quotes.aggregate',
      tok(A, 'ventes'),
      { rows: 'status' },
    );
    expect(agg.truncated).toBe(false);
    expect(agg.cells.map((c) => ({ status: c.rowKey, n: c.count, ht: String(c.htCentimes), vat: String(c.vatCentimes), ttc: String(c.ttcCentimes) }))).toEqual(sql);
    expect(agg.totals.count).toBe(sql.reduce((n, r) => n + r.n, 0));
    expect(String(agg.totals.ttcCentimes)).toBe(String(sql.reduce((n, r) => n + Number(r.ttc), 0)));
    const two = await data<{ cells: { count: number; colKey: string }[] }>('quotes.aggregate', tok(A, 'ventes'), { rows: 'status', cols: 'month' });
    expect(two.cells.reduce((n, c) => n + c.count, 0)).toBe(agg.totals.count);
    expect(two.cells.every((c) => /^\d{4}-\d{2}$/.test(c.colKey))).toBe(true);
    // Filters: sent only.
    const sent = await data<{ totals: { count: number } }>('quotes.aggregate', tok(A, 'ventes'), { rows: 'customer', filters: ['sent'] });
    expect(sent.totals.count).toBe(sql.find((r) => r.status === 'sent')?.n ?? 0);
  });

  it('orders.aggregate by customer = SQL; a period with nothing in it -> no cells', async () => {
    const sql = await t.asAdmin((q) =>
      q<{ n: number; ttc: string }>('SELECT count(*)::int AS n, sum(ttc_centimes)::text AS ttc FROM sales_orders WHERE company_id = $1', [A.co.companyId]),
    );
    const agg = await data<{ cells: { rowLabel: string; count: number; ttcCentimes: number }[] }>('orders.aggregate', tok(A, 'finance'), { rows: 'customer' });
    expect(agg.cells).toHaveLength(1);
    expect(agg.cells[0]).toMatchObject({ count: sql[0]!.n, ttcCentimes: Number(sql[0]!.ttc) });
    const empty = await data<{ cells: unknown[]; totals: { count: number } }>('orders.aggregate', tok(A, 'finance'), {
      rows: 'month',
      dateFrom: '2001-01-01',
      dateTo: '2001-12-31',
    });
    expect(empty).toMatchObject({ cells: [], totals: { count: 0 } });
  });

  it('quotes.calendar: the quotes of the period = SQL; more than 92 days or reversed -> 400', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const cal = await data<{ rows: { id: string }[]; truncated: boolean }>('quotes.calendar', tok(A, 'ventes'), { dateFrom: today, dateTo: today });
    const sql = await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT count(*)::int AS n FROM quotes WHERE company_id = $1 AND coalesce(quote_date, created_at::date) = $2::date`, [A.co.companyId, today]),
    );
    expect(cal.rows).toHaveLength(sql[0]!.n);
    expect(await op('quotes.calendar', tok(A, 'ventes'), { dateFrom: '2026-01-01', dateTo: '2026-06-01' })).toMatchObject({ status: 400 });
    expect(await op('quotes.calendar', tok(A, 'ventes'), { dateFrom: '2026-02-01', dateTo: '2026-01-01' })).toMatchObject({ status: 400 });
    expect(await op('quotes.aggregate', tok(A, 'ventes'), { rows: 'status', cols: 'status' })).toMatchObject({ status: 400 });
    expect(await op('quotes.aggregate', tok(A, 'ventes'), { rows: 'created_by' })).toMatchObject({ status: 400 });
  });

  it('quotes.margin_analysis: costs.view only (ventes / admin -> 403); owner and finance get HT, cost and margin = SQL', async () => {
    // A quote that carries an estimate cost (as create_quote_from_estimate leaves it), set by the admin.
    const owner = tok(A, 'owner');
    const { id } = await data<{ id: string }>('quotes.create', owner, {
      customerId: A.p.customer,
      lines: [{ description: 'Table', qty: 1, unitPriceCentimes: 100000, vatRateBp: 2000 }],
    });
    await t.asAdmin((q) => q('UPDATE quotes SET estimate_cost_centimes = 60000, margin_bp = 4000 WHERE id = $1', [id]));
    for (const r of ['ventes', 'admin', 'checker'] as const) {
      expect(await op('quotes.margin_analysis', tok(A, r), { rows: 'status' }), r).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    }
    for (const r of ['owner', 'finance'] as const) {
      const m = await data<{ cells: { rowKey: string; count: number; htCentimes: number; costCentimes: number; marginCentimes: number }[] }>(
        'quotes.margin_analysis',
        tok(A, r),
        { rows: 'status' },
      );
      expect(m.cells).toEqual([{ rowKey: 'draft', rowLabel: 'draft', count: 1, htCentimes: 100000, costCentimes: 60000, marginCentimes: 40000 }]);
    }
    // The plain aggregate never carries a cost.
    const agg = await data<{ cells: Record<string, unknown>[] }>('quotes.aggregate', tok(A, 'owner'), { rows: 'status' });
    expect(Object.keys(agg.cells[0]!)).not.toContain('costCentimes');
  });
});

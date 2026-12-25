// W10c-3: displayNumber on quotes.list / quotes.get / quotes.calendar, orders.list, deliveries.list /
// deliveries.get (null for a draft), and the number search ('DV-2026-0211', '2026-211', '211', '0211').
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { dbToday, dbYearMonth } from '../../db/test/fixtures/db-day.js';

let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tokOf = (c: InvoicingCo, role: Role) => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};
const tok = (role: Role) => tokOf(L, role);
async function op<T = Record<string, unknown>>(name: string, payload: object = {}): Promise<T> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(tok('owner')), payload });
  expect([name, res.statusCode]).toEqual([name, 200]);
  return (res.json() as { data: T }).data;
}
type Page = { rows: { id: string; number: number | null; displayNumber: string | null }[] };
const LINE = { description: 'Pose', qty: 1, unitPriceCentimes: 1000, vatRateBp: 2000 };
let year = 0; // the database's year (set in beforeAll), not the machine clock's

let draft = '';
let sent = '';
let sentNumber = 0;
let order = '';

beforeAll(async () => {
  t = await createTestDb();
  year = (await dbYearMonth(t)).y;
  L = await seedInvoicing(t, 'Atelier D');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  draft = (await op<{ id: string }>('quotes.create', { customerId: L.p.customer, lines: [LINE] })).id;
  for (let i = 0; i < 11; i++) {
    const q = (await op<{ id: string }>('quotes.create', { customerId: L.p.customer, lines: [LINE] })).id;
    sentNumber = (await op<{ number: number }>('quotes.send', { quoteId: q })).number;
    sent = q;
  }
  order = (await op<{ orderId: string }>('quotes.accept', { quoteId: sent })).orderId;
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('displayNumber', () => {
  it('quotes.get / quotes.list / quotes.calendar: DV-YYYY-NNNN, a draft null', async () => {
    expect(sentNumber).toBe(11);
    const dv = `DV-${year}-0011`;
    expect((await op<{ displayNumber: string | null }>('quotes.get', { quoteId: sent })).displayNumber).toBe(dv);
    expect((await op<{ displayNumber: string | null }>('quotes.get', { quoteId: draft })).displayNumber).toBeNull();
    const list = await op<Page>('quotes.list', {});
    expect(list.rows.find((r) => r.id === sent)?.displayNumber).toBe(dv);
    expect(list.rows.find((r) => r.id === draft)?.displayNumber).toBeNull();
    const today = await dbToday(t);
    const cal = await op<{ rows: { id: string; displayNumber: string | null }[] }>('quotes.calendar', { dateFrom: today, dateTo: today });
    expect(cal.rows.find((r) => r.id === sent)?.displayNumber).toBe(dv);
  });

  it('orders.list: BC-YYYY-NNNN', async () => {
    const list = await op<Page>('orders.list', {});
    expect(list.rows.find((r) => r.id === order)?.displayNumber).toBe(`BC-${year}-0001`);
  });

  it('deliveries.get / deliveries.list: BL-YYYY-NNNN once posted, null as a draft', async () => {
    await t.asUser(L.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 100, 100000, 'test', NULL)`, [L.cat.wood, L.cat.warehouse]));
    const { id } = await op<{ id: string }>('deliveries.create', { customerId: L.p.customer, lines: [{ itemId: L.cat.wood, qty: 1 }], locationId: L.cat.warehouse });
    expect((await op<{ displayNumber: string | null }>('deliveries.get', { deliveryNoteId: id })).displayNumber).toBeNull();
    await op('deliveries.post', { deliveryNoteId: id });
    expect((await op<{ displayNumber: string | null }>('deliveries.get', { deliveryNoteId: id })).displayNumber).toBe(`BL-${year}-0001`);
    const hit = await op<Page>('deliveries.list', { search: { field: 'number', text: `BL-${year}-0001` } });
    expect(hit.rows.map((r) => r.id)).toEqual([id]);
    expect((await op<Page>('deliveries.list', { search: { field: 'number', text: `DV-${year}-0001` } })).rows).toEqual([]);
  });

  it("number search: 'DV-YYYY-0011', 'YYYY-11', '11', '0011' find quote 11 only; another prefix or year finds nothing", async () => {
    for (const text of [`DV-${year}-0011`, `dv-${year}-11`, `${year}-11`, `${year}-0011`, '11', '0011']) {
      const r = await op<Page>('quotes.list', { search: { field: 'number', text } });
      expect([text, r.rows.map((x) => x.id)]).toEqual([text, [sent]]);
    }
    for (const text of [`BC-${year}-0011`, `DV-${year - 1}-0011`, 'x11']) {
      expect([text, (await op<Page>('quotes.list', { search: { field: 'number', text } })).rows]).toEqual([text, []]);
    }
    const o = await op<Page>('orders.list', { search: { field: 'number', text: `BC-${year}-0001` } });
    expect(o.rows.map((x) => x.id)).toEqual([order]);
  });
});

describe('orders.get', () => {
  it('quotes.get gives the order and its BC number; orders.get gives the quote number, lines, progress, deliveries and invoices', async () => {
    const q = await op<{ orderId: string; orderDisplayNumber: string | null }>('quotes.get', { quoteId: sent });
    expect(q).toMatchObject({ orderId: order, orderDisplayNumber: `BC-${year}-0001` });
    expect((await op<{ orderDisplayNumber: string | null }>('quotes.get', { quoteId: draft })).orderDisplayNumber).toBeNull();
    const svc = await op<Record<string, unknown>>('orders.get', { orderId: order });
    expect(svc).toMatchObject({ displayNumber: `BC-${year}-0001`, quoteId: sent, quoteDisplayNumber: `DV-${year}-0011`, invoiceStatus: 'to_invoice', deliveries: [], invoices: [] });
    expect((svc.lines as unknown[])[0]).toMatchObject({ orderedQty: '1.000', deliveredQty: null, invoicedQty: '0.000', toInvoiceQty: '1.000' });

    // An order of 5 wood: 3 delivered (posted), 2 of them invoiced. 0077: wood invoiced on delivered quantities.
    await t.asUser(L.as('owner'), (x) => x('SELECT app.save_item($1::jsonb)', [JSON.stringify({ id: L.cat.wood, invoice_policy: 'delivery' })]));
    const wood = JSON.stringify([{ item_id: L.cat.wood, qty: 5, unit_price_centimes: 1000, vat_rate_bp: 2000 }]);
    const o2 = (await t.asUser(L.as('owner'), (x) => x<{ id: string }>('SELECT app.create_sales_order($1, $2::jsonb)::text AS id', [L.p.customer, wood])))[0]!.id;
    const line = (await t.asAdmin((x) => x<{ id: string }>('SELECT id::text AS id FROM sales_order_lines WHERE sales_order_id = $1', [o2])))[0]!.id;
    const dn = (await op<{ id: string }>('deliveries.create', {
      customerId: L.p.customer, salesOrderId: o2, lines: [{ itemId: L.cat.wood, qty: 3, salesOrderLineId: line }], locationId: L.cat.warehouse,
    })).id;
    await op('deliveries.post', { deliveryNoteId: dn });
    let g = await op<Record<string, unknown>>('orders.get', { orderId: o2 });
    expect(g).toMatchObject({ displayNumber: `BC-${year}-0002`, quoteId: null, quoteDisplayNumber: null, invoiceStatus: 'to_invoice', toInvoiceQty: '3.000' });
    expect((g.lines as unknown[])[0]).toMatchObject({ orderedQty: '5.000', deliveredQty: '3.000', invoicedQty: '0.000', toInvoiceQty: '3.000' });
    expect(g.deliveries).toEqual([{ id: dn, displayNumber: expect.stringMatching(/^BL-\d{4}-\d{4}$/), status: 'posted' }]);
    const inv = (await op<{ id: string }>('invoices.create_from_deliveries', { clientEventId: randomUUID(), deliveryNoteIds: [dn] })).id;
    g = await op<Record<string, unknown>>('orders.get', { orderId: o2 });
    expect((g.lines as unknown[])[0]).toMatchObject({ deliveredQty: '3.000', invoicedQty: '3.000', toInvoiceQty: '0.000' });
    expect(g).toMatchObject({ invoiceStatus: 'nothing_to_invoice', invoices: [{ id: inv, kind: 'invoice', displayNumber: null, status: 'draft' }] });
  });

  it('another company or an unknown id -> null; a role without sales.view -> 403', async () => {
    const other = await seedInvoicing(t, 'Atelier E');
    const res = await app.inject({ method: 'POST', url: '/v1/op/orders.get', headers: bearer(tokOf(other, 'owner')), payload: { orderId: order } });
    expect(res.json()).toEqual({ data: null });
    const w = await app.inject({ method: 'POST', url: '/v1/op/orders.get', headers: bearer(tok('worker')), payload: { orderId: order } });
    expect([w.statusCode, (w.json() as { code: string }).code]).toEqual([403, 'forbidden_role']);
  });
});

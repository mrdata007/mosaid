// 1604 through the API (REVIEW STOP: stock + money), F18: a product of type "Service" is not stocked goods.
//   Sales: orders.get / list / aggregate / calendar never show it "to deliver" and let it be invoiced at once, whatever its
//     policy; deliveries.post is not refused because of it; the lines of a service carry isService, the others answer as before.
//   Purchases: received and billed as the rest of the order (receipt and billing status), without a stock movement.
// Prices typed without VAT (company switched to HT), test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let pose: string;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (role: Role) => {
  const k = `${L.co.companyId}.${role}`;
  contexts.set(k, { userId: L.co.userIds[role], companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: false });
  return k;
};
async function data<T>(name: string, role: Role, payload: object = {}): Promise<T> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(tok(role)), payload });
  if (res.statusCode !== 200) throw new Error(`${name}: ${res.statusCode} ${res.body}`);
  return (res.json() as { data: T }).data;
}
const one = async <T>(role: Role, text: string, params: unknown[] = []) => (await t.asUser(L.as(role), (q) => q<{ v: T }>(text, params)))[0]!.v;

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Meubles et pose API', { live: true });
  await t.asUser(L.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  await t.asUser(L.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 50, 1900000, 'test', NULL)`, [L.chair, L.cat.warehouse]));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  pose = (await data<{ id: string }>('items.save', 'owner', { name: 'Pose', baseUnitId: L.cat.piece, itemType: 'service', invoicePolicy: 'delivery' })).id;
}, 600_000);
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

type Line = { itemId: string; isService?: boolean };
type OrderGet = {
  invoiceStatus: string;
  toInvoiceHtCentimes: number;
  lines: { orderLineId: string; itemId: string; invoicePolicy: string | null; deliveredQty: string | null; deliveredLineQty: string | null; availableLineQty: string | null; toInvoiceLineQty: string }[];
};
type Totals = { totals: { toInvoiceHtCentimes: number; notInvoicedHtCentimes: number } };

describe('selling 4 chairs (400 DH) with their installation (300 DH, "invoice what is delivered")', () => {
  let order: string;
  const get = () => data<OrderGet>('orders.get', 'ventes', { orderId: order });
  const totals = async () => (await data<Totals>('orders.aggregate', 'owner', { rows: 'month' })).totals;
  const listed = async () =>
    (await data<{ rows: { id: string; invoiceStatus: string; toInvoiceHtCentimes: number }[] }>('orders.list', 'ventes', {})).rows.find((r) => r.id === order)!;
  const flags = (lines: Line[]) => lines.map((l) => ({ item: l.itemId, isService: 'isService' in l ? l.isService : 'not sent' }));

  beforeAll(async () => {
    order = await one<string>('ventes', 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
      L.p.customer,
      JSON.stringify([
        { item_id: L.chair, qty: 4, unit_price_centimes: 40000, vat_rate_bp: 2000 },
        { item_id: pose, qty: 1, unit_price_centimes: 30000, vat_rate_bp: 2000 },
      ]),
    ]);
  });

  it('confirmed: the chairs are to deliver, the installation is not; both are to invoice (get, list and totals agree)', async () => {
    const o = await get();
    expect(o.lines.map((l) => [l.itemId, l.invoicePolicy, l.deliveredQty, l.deliveredLineQty, l.availableLineQty, l.toInvoiceLineQty])).toEqual([
      [L.chair, 'order', '0.000', '0.000', '4.000', '4.000'],
      [pose, null, null, null, null, '1.000'],
    ]);
    expect(o).toMatchObject({ invoiceStatus: 'to_invoice', toInvoiceHtCentimes: 190000 });
    expect(await listed()).toMatchObject({ invoiceStatus: 'to_invoice', toInvoiceHtCentimes: 190000 });
    expect(await totals()).toMatchObject({ toInvoiceHtCentimes: 190000, notInvoicedHtCentimes: 190000 });
  });

  it('a delivery note that lists both is validated; only the line of the service says isService', async () => {
    const lines = (await get()).lines;
    const { id } = await data<{ id: string }>('deliveries.create', 'ventes', {
      clientEventId: randomUUID(), customerId: L.p.customer, salesOrderId: order, projectId: null, locationId: null,
      lines: [{ itemId: L.chair, qty: 4, salesOrderLineId: lines[0]!.orderLineId }, { itemId: pose, qty: 1, salesOrderLineId: lines[1]!.orderLineId }],
    });
    await data('deliveries.post', 'ventes', { deliveryNoteId: id });
    const note = await data<{ status: string; lines: Line[] }>('deliveries.get', 'ventes', { deliveryNoteId: id });
    expect(note.status).toBe('posted');
    expect(flags(note.lines)).toEqual([{ item: L.chair, isService: 'not sent' }, { item: pose, isService: true }]);
    expect((await get()).lines.map((l) => [l.deliveredQty, l.toInvoiceLineQty])).toEqual([['4.000', '4.000'], [null, '1.000']]);
    const item = await data<{ qtyBase: string; movesIn: number; movesOut: number }>('items.get', 'owner', { itemId: pose });
    expect(item).toMatchObject({ qtyBase: '0.000', movesIn: 0, movesOut: 0 });
  });

  it('invoiced from the order, confirmed without a delivery place: nothing is left to invoice anywhere', async () => {
    const lines = (await get()).lines;
    const { id } = await data<{ id: string }>('invoices.create', 'ventes', {
      clientEventId: randomUUID(), customerId: L.p.customer, salesOrderId: order,
      lines: [
        { itemId: L.chair, qty: 4, unitPriceCentimes: 40000, vatRateBp: 2000, salesOrderLineId: lines[0]!.orderLineId },
        { itemId: pose, qty: 1, unitPriceCentimes: 30000, vatRateBp: 2000, salesOrderLineId: lines[1]!.orderLineId },
      ],
    });
    await approveInvoiceText(t, L, id);
    await data('invoices.post', 'office', { invoiceId: id });
    const invoice = await data<{ status: string; lines: Line[] }>('invoices.get', 'ventes', { invoiceId: id });
    expect(invoice.status).toBe('posted');
    expect(flags(invoice.lines)).toEqual([{ item: L.chair, isService: 'not sent' }, { item: pose, isService: true }]);
    expect(await get()).toMatchObject({ invoiceStatus: 'fully_invoiced', toInvoiceHtCentimes: 0 });
    expect(await listed()).toMatchObject({ invoiceStatus: 'fully_invoiced', toInvoiceHtCentimes: 0 });
    expect(await totals()).toMatchObject({ toInvoiceHtCentimes: 0, notInvoicedHtCentimes: 0 });
  });
});

describe('buying wood with its transport on one order', () => {
  it('received, billed and closed like the rest; the bill line of the service says isService; nothing in stock', async () => {
    const transport = (await data<{ id: string }>('items.save', 'owner', { name: 'Transport', baseUnitId: L.cat.piece, itemType: 'service' })).id;
    const po = await one<string>('achats', 'SELECT app.create_purchase_order_once($1, $2, $3::jsonb, NULL, NULL)::text AS v', [
      randomUUID(), L.p.supplier, JSON.stringify([
        { item_id: L.cat.wood, unit_id: L.cat.piece, qty: 5, unit_price_centimes: 18_000, vat_rate_bp: 2000 },
        { item_id: transport, unit_id: L.cat.piece, qty: 1, unit_price_centimes: 50_000, vat_rate_bp: 2000 },
      ]),
    ]);
    await one('achats', 'SELECT app.send_purchase_order($1) AS v', [po]);
    type Po = { receiptStatus: string; billingStatus: string };
    const status = async () => {
      const g = await data<Po>('purchase_orders.get', 'achats', { purchaseOrderId: po });
      const l = (await data<{ rows: (Po & { id: string })[] }>('purchase_orders.list', 'achats', {})).rows.find((r) => r.id === po)!;
      expect([l.receiptStatus, l.billingStatus]).toEqual([g.receiptStatus, g.billingStatus]);
      return [g.receiptStatus, g.billingStatus];
    };
    expect(await status()).toEqual(['nothing', 'nothing_to_bill']);

    const pl = await t.asAdmin((q) => q<{ id: string; item_id: string; qty: string }>('SELECT id::text, item_id::text, qty::text FROM purchase_order_lines WHERE purchase_order_id = $1 ORDER BY position', [po]));
    const receive = async (lines: typeof pl) => {
      const r = await one<string>('magasin', 'SELECT app.draft_receipt($1, $2, $3, NULL, $4::jsonb, $5)::text AS v', [
        randomUUID(), L.p.supplier, `test/bl-${randomUUID()}.jpg`,
        JSON.stringify(lines.map((l) => ({ item_id: l.item_id, unit_id: L.cat.piece, qty: Number(l.qty), po_line_id: l.id }))), po]);
      await t.asUser(L.as('admin'), (q) => q('SELECT app.post_receipt($1)', [r]));
    };
    await receive([pl[0]!]);
    expect(await status()).toEqual(['partial', 'to_bill']);
    await receive([pl[1]!]);
    expect(await status()).toEqual(['full', 'to_bill']);

    // a scanned bill (a 'document' file), so the confirmation needs no Checker
    const fileId = randomUUID();
    await t.asAdmin((q) => q(`INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES ($1, $2, 'document', 'application/pdf', 1, $3, $4)`,
      [fileId, L.co.companyId, randomUUID().replace(/-/g, '').padEnd(64, '0'), L.co.userIds.achats]));
    const bill = await data<{ id: string }>('bills.propose', 'achats', {
      clientEventId: randomUUID(), purchaseOrderId: po, fileId, kind: 'invoice',
      header: { supplierId: L.p.supplier, supplierRef: 'FA-F18', invoiceDate: '2026-01-15', dueDate: null, totalCentimes: null, vatCentimes: null, correctsId: null },
      lines: [],
    });
    await t.asUser(L.as('admin'), (q) => q('SELECT app.confirm_supplier_invoice($1)', [bill.id]));
    expect(await status()).toEqual(['full', 'fully_billed']);
    const got = await data<{ status: string; lines: Line[] }>('bills.get', 'achats', { billId: bill.id });
    expect(got.status).toBe('confirmed');
    expect(got.lines.map((l) => ({ item: l.itemId, isService: 'isService' in l ? l.isService : 'not sent' }))).toEqual([
      { item: L.cat.wood, isService: 'not sent' }, { item: transport, isService: true }]);
    const item = await data<{ qtyBase: string; movesIn: number; movesOut: number }>('items.get', 'owner', { itemId: transport });
    expect(item).toMatchObject({ qtyBase: '0.000', movesIn: 0, movesOut: 0 });
  });
});

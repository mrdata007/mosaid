// 1604 (REVIEW STOP: stock + money), F18: a product of type "Service" (installation, transport) is not stocked goods.
//   Sales: it never moves stock and needs none; "delivered" does not apply to it (NULL), so it never holds a delivery back
//     and never keeps an order to deliver; it is invoiced from its order up to the ordered quantity, whatever its policy.
//   Purchases: it is received and billed (quantity, amounts) without entering stock.
//   Project cost: received in a site store, or on an order that has a project, it is written in and out at once.
//   Undoing (cancelled note / receipt, return, credit note) never puts a service into stock.
//   Stock a service got before 1604 is not touched.
// Amounts are test values only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { expectStockInvariants } from './stock-count-invariants.js';

let t: TestDb;

const uuid = () => crypto.randomUUID();
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const run = (who: UserCtx, sql: string, params: unknown[] = []) => t.asUser(who, (q) => q(sql, params));
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));

/** A company with 100 chairs in stock (38 000 c each) and two services: Pose (policy "delivered") and Transport ("ordered"). */
interface Co extends InvoicingCo {
  pose: string;
  transport: string;
  approved: boolean;
}
const saveItem = (c: InvoicingCo, p: object) => val<string>(c.as('owner'), 'SELECT app.save_item($1::jsonb)::text AS v', [JSON.stringify(p)]);
/** Old data: the type of a used item changed before 1606 refused it. */
const oldTypeChange = (item: string, type: 'service' | 'stockable') => t.asAdmin(async (q) => {
  await q('ALTER TABLE items DISABLE TRIGGER items_service_switch_with_history');
  await q('UPDATE items SET item_type = $2 WHERE id = $1', [item, type]);
  await q('ALTER TABLE items ENABLE TRIGGER items_service_switch_with_history');
});
async function company(name: string, opts: { ledger?: boolean } = {}): Promise<Co> {
  const c = await seedInvoicing(t, name);
  if (opts.ledger) await ledgerOn(t, c.co.companyId); // before the opening stock, so that every row is in the books
  const pose = await saveItem(c, { name: 'Pose', base_unit_id: c.cat.piece, item_type: 'service', invoice_policy: 'delivery' });
  const transport = await saveItem(c, { name: 'Transport', base_unit_id: c.cat.piece, item_type: 'service', invoice_policy: 'order' });
  await run(c.as('owner'), `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 100, 3800000, 'test', NULL)`, [c.chair, c.cat.warehouse]);
  return { ...c, pose, transport, approved: false };
}

// ---- reads
const qtyOf = async (item: string) =>
  (await admin<{ v: string }>('SELECT coalesce(sum(qty_base), 0)::numeric(14,3)::text AS v FROM stock_levels WHERE item_id = $1', [item]))[0]!.v;
/** Movements of an item, oldest first: [type, quantity, value]. */
const movesOf = async (item: string) =>
  (await admin<{ type: string; qty: string; value: string }>(
    `SELECT movement_type::text AS type, qty_base::numeric(14,3)::text AS qty, value_centimes::text AS value
       FROM stock_movements WHERE item_id = $1 ORDER BY seq`, [item])).map((m) => [m.type, m.qty, m.value]);
/** A service never has a movement, a level or a quantity / value in stock. */
async function expectNoStock(...items: string[]): Promise<void> {
  for (const item of items) {
    expect(await movesOf(item)).toEqual([]);
    expect(await admin('SELECT 1 FROM stock_levels WHERE item_id = $1', [item])).toEqual([]);
    expect(await admin('SELECT 1 FROM item_costs WHERE item_id = $1 AND (total_qty_base <> 0 OR total_value_centimes <> 0)', [item])).toEqual([]);
  }
}

// ---- sales
const sale = (item: string, qty: number, price: number, orderLine?: string) => ({
  item_id: item, qty, unit_price_centimes: price, vat_rate_bp: 2000, ...(orderLine ? { sales_order_line_id: orderLine } : {}),
});
async function order(c: Co, lines: object[]): Promise<{ id: string; lines: string[] }> {
  const id = await val<string>(c.as('ventes'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify(lines)]);
  const rows = await admin<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position', [id]);
  return { id, lines: rows.map((r) => r.id) };
}
type NoteLine = { item_id: string; qty: number; sales_order_line_id?: string };
const draftNote = (c: Co, orderId: string | null, lines: NoteLine[]) =>
  val<string>(c.as('ventes'), 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
    c.p.customer, JSON.stringify(lines), orderId, c.cat.warehouse]);
const postNote = (c: Co, dn: string) => run(c.as('ventes'), 'SELECT app.post_delivery_note($1)', [dn]);
const noteLines = async (dn: string) =>
  (await admin<{ id: string }>('SELECT id::text FROM delivery_note_lines WHERE delivery_note_id = $1 ORDER BY position', [dn])).map((r) => r.id);
type Fig = { policy: string | null; delivered: string | null; invoiced: string; basis: string; to_invoice: string };
const figures = async (c: Co, line: string): Promise<Fig> =>
  (await t.asUser(c.as('ventes'), (q) =>
    q<Fig>(
      `SELECT invoice_policy AS policy, delivered::numeric(14,3)::text AS delivered, invoiced::numeric(14,3)::text AS invoiced,
              basis::numeric(14,3)::text AS basis, to_invoice::numeric(14,3)::text AS to_invoice
         FROM app.order_line_invoicing(ARRAY[$1::uuid])`, [line])))[0]!;
const draftInvoice = (c: Co, orderId: string | null, lines: object[]) =>
  val<string>(c.as('ventes'), 'SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)::text AS v', [c.p.customer, JSON.stringify(lines), orderId]);
async function postInvoice(c: Co, inv: string, store: string | null = null): Promise<void> {
  if (!c.approved) {
    await approveInvoiceText(t, c, inv);
    c.approved = true;
  }
  await run(c.as('office'), 'SELECT app.post_invoice($1, $2)', [inv, store]);
}
const postCreditNote = (c: Co, cn: string) => run(c.as('office'), 'SELECT app.post_credit_note_once($1, $2)', [uuid(), cn]);
const invoiceLines = (inv: string) =>
  admin<{ id: string; item_id: string; qty: string; return_to: string | null }>(
    'SELECT id::text, item_id::text, qty::numeric(14,3)::text AS qty, return_to FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [inv]);

// ---- purchases
const buy = (c: Co, item: string, qty: number, ttc: number, vat: number, extra: object = {}) => ({
  item_id: item, unit_id: c.cat.piece, qty, line_total_centimes: ttc, vat_centimes: vat, ...extra,
});
async function purchaseOrder(c: Co, lines: object[], project: string | null = null): Promise<{ id: string; lines: string[] }> {
  const id = await val<string>(c.as('admin'), 'SELECT app.create_purchase_order($1, $2::jsonb)::text AS v', [c.p.supplier, JSON.stringify(lines)]);
  // The calculator (app.purchase_orders_create_from_calc) writes the project on the orders it makes.
  if (project) await admin('UPDATE purchase_orders SET project_id = $2 WHERE id = $1', [id, project]);
  await run(c.as('admin'), 'SELECT app.send_purchase_order($1)', [id]);
  const rows = await admin<{ id: string }>('SELECT id::text FROM purchase_order_lines WHERE purchase_order_id = $1 ORDER BY position', [id]);
  return { id, lines: rows.map((r) => r.id) };
}
/** A draft receipt with typed lines into `store`; posted by `post`. */
async function draftReceipt(c: Co, lines: object[], store = c.cat.warehouse, po: string | null = null): Promise<string> {
  const id = await val<string>(c.as('admin'), `SELECT app.draft_receipt($1, $2, 'test/bl.jpg', NULL, $3::jsonb, $4)::text AS v`, [
    uuid(), c.p.supplier, JSON.stringify(lines.map((l) => {
      const { item_id, unit_id, qty, po_line_id } = l as Record<string, unknown>;
      return { item_id, unit_id, qty, ...(po_line_id ? { po_line_id } : {}) };
    })), po]);
  await run(c.as('admin'), 'SELECT app.update_receipt_draft($1, $2::jsonb, $3::jsonb)', [id, JSON.stringify({ location_id: store }), JSON.stringify(lines)]);
  return id;
}
const postReceipt = (c: Co, id: string) => run(c.as('admin'), 'SELECT app.post_receipt($1)', [id]);
async function received(c: Co, lines: object[], store = c.cat.warehouse, po: string | null = null): Promise<{ id: string; lines: string[] }> {
  const id = await draftReceipt(c, lines, store, po);
  await postReceipt(c, id);
  return { id, lines: await receiptLines(id) };
}
const receiptLines = async (id: string) =>
  (await admin<{ id: string }>('SELECT id::text FROM receipt_lines WHERE receipt_id = $1 ORDER BY position', [id])).map((r) => r.id);
const cancelReceipt = (c: Co, id: string) => run(c.as('admin'), `SELECT app.cancel_receipt_once($1, $2, 'erreur')`, [uuid(), id]);
const openQty = (c: Co, line: string) => val<string | null>(c.as('admin'), 'SELECT app.receipt_line_open_qty($1)::numeric(14,3)::text AS v', [line]);
let ref = 0;
const DATE = async (c: Co) => val<string>(c.as('owner'), 'SELECT app.today()::text AS v');
/** Received and not billed: the information row of the books, and the year-end accrual as of today. */
const waitingForBill = async (c: Co) =>
  Number(await val<string>(c.as('owner'), `SELECT actual_centimes::text AS v FROM app.ledger_checks() WHERE code = 'received_not_billed'`));
const accrualOf = async (c: Co) =>
  (await admin<{ v: string | null }>(
    `SELECT (SELECT sum((x ->> 'credit')::bigint)::text FROM jsonb_array_elements(app._ledger_unbilled_lines($1, $2::date)) x) AS v`, [c.co.companyId, await DATE(c)]))[0]!.v;
async function bill(c: Co, lines: { line_total_centimes: number; vat_centimes: number }[], kind: 'invoice' | 'credit_note' = 'invoice', corrects: string | null = null): Promise<string> {
  ref += 1;
  const header = {
    supplier_id: c.p.supplier, supplier_ref: `F-${ref}`, invoice_date: await DATE(c),
    total_centimes: lines.reduce((s, l) => s + l.line_total_centimes, 0), vat_centimes: lines.reduce((s, l) => s + l.vat_centimes, 0),
    ...(corrects ? { corrects_id: corrects } : {}),
  };
  return val<string>(c.as('admin'), `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, $4::app.payable_kind)::text AS v`, [
    uuid(), JSON.stringify(header), JSON.stringify(lines), kind]);
}
/** The bill the office makes from the order in one click; without a file, so a second person checks it. */
async function billFromOrder(c: Co, po: string): Promise<string> {
  ref += 1;
  const id = await val<string>(c.as('achats'), `SELECT app.propose_supplier_bill_once($1, NULL, 'invoice', $2::jsonb, '[]'::jsonb, $3)::text AS v`, [
    uuid(), JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: `F-${ref}`, invoice_date: await DATE(c) }), po]);
  const check = await val<string>(c.as('achats'), 'SELECT app.request_supplier_invoice_check($1)::text AS v', [id]);
  await run(c.as('checker'), 'SELECT app.decide_text_check($1, true)', [check]);
  return id;
}
const confirmBill = (c: Co, id: string, store: string | null = null) => run(c.as('admin'), 'SELECT app.confirm_supplier_invoice($1, $2)', [id, store]);
const billLines = (id: string) =>
  admin<{ item_id: string; matched: string | null; move: string | null; diff: string | null; receipt_line: string | null }>(
    `SELECT item_id::text, matched_qty_base::numeric(14,3)::text AS matched, stock_movement_id::text AS move, price_diff_centimes::text AS diff,
            receipt_line_id::text AS receipt_line
       FROM supplier_invoice_lines WHERE supplier_invoice_id = $1 ORDER BY position`, [id]);

// ---- projects
const site = async (c: Co, name: string, mode: 'suivi' | 'direct'): Promise<{ project: string; store: string }> => {
  const project = await val<string>(c.as('owner'), `SELECT app.create_chantier_once($1, NULL, $2, NULL, '{}'::jsonb, $3, NULL)::text AS v`, [uuid(), name, mode]);
  const store = (await admin<{ id: string }>('SELECT site_location_id::text AS id FROM chantiers WHERE project_id = $1', [project]))[0]!.id;
  return { project, store };
};
const materials = async (c: Co, project: string) => Number(await val<string>(c.as('owner'), 'SELECT (app.project_actuals($1)).materials_centimes::text AS v', [project]));

beforeAll(async () => {
  t = await createTestDb();
}, 600_000);
afterAll(async () => {
  await t.db.close();
});

describe('selling: chairs + Pose (invoice what is delivered) + Transport on one order', () => {
  let c: Co;
  beforeAll(async () => {
    c = await company('Vente avec pose');
  });

  it('a service has no delivered quantity and no policy: to invoice = ordered, from the start', async () => {
    const o = await order(c, [sale(c.chair, 5, 40000), sale(c.pose, 2, 30000), sale(c.transport, 1, 10000)]);
    expect(await figures(c, o.lines[0]!)).toEqual({ policy: 'order', delivered: '0.000', invoiced: '0.000', basis: '5.000', to_invoice: '5.000' });
    expect(await figures(c, o.lines[1]!)).toEqual({ policy: null, delivered: null, invoiced: '0.000', basis: '2.000', to_invoice: '2.000' });
    expect(await figures(c, o.lines[2]!)).toEqual({ policy: null, delivered: null, invoiced: '0.000', basis: '1.000', to_invoice: '1.000' });
  });

  it('a delivery that lists a service is posted: the chairs leave, the service moves nothing and needs no stock', async () => {
    const before = Number(await qtyOf(c.chair));
    const o = await order(c, [sale(c.chair, 5, 40000), sale(c.pose, 2, 30000)]);
    const dn = await draftNote(c, o.id, [
      { item_id: c.pose, qty: 2, sales_order_line_id: o.lines[1]! },
      { item_id: c.chair, qty: 5, sales_order_line_id: o.lines[0]! },
    ]);
    await postNote(c, dn);
    expect(Number(await qtyOf(c.chair))).toBe(before - 5);
    await expectNoStock(c.pose);
    expect(await figures(c, o.lines[0]!)).toMatchObject({ delivered: '5.000' });
    expect(await figures(c, o.lines[1]!)).toMatchObject({ delivered: null, basis: '2.000', to_invoice: '2.000' });

    // Cancelling the note brings back the chairs only.
    await run(c.as('ventes'), `SELECT app.cancel_delivery_note_once($1, $2, 'erreur')`, [uuid(), dn]);
    expect(Number(await qtyOf(c.chair))).toBe(before);
    await expectNoStock(c.pose);
    await expectStockInvariants(t, c.co.companyId);
  });

  it('goods still need stock and still stop at the ordered quantity, with a service on the same note', async () => {
    const o = await order(c, [sale(c.chair, 500, 40000), sale(c.pose, 1, 30000)]);
    const tooMany = await draftNote(c, o.id, [
      { item_id: c.chair, qty: 500, sales_order_line_id: o.lines[0]! }, { item_id: c.pose, qty: 1, sales_order_line_id: o.lines[1]! }]);
    await expect(postNote(c, tooMany)).rejects.toThrow('insufficient_stock');
    const small = await order(c, [sale(c.chair, 1, 40000), sale(c.pose, 1, 30000)]);
    const over = await draftNote(c, small.id, [
      { item_id: c.chair, qty: 1, sales_order_line_id: small.lines[0]! }, { item_id: c.pose, qty: 1, sales_order_line_id: small.lines[1]! }]);
    const second = await draftNote(c, small.id, [{ item_id: c.chair, qty: 1, sales_order_line_id: small.lines[0]! }]);
    await postNote(c, over);
    await expect(postNote(c, second)).rejects.toThrow('over_delivered');
  });

  it('"invoice what is delivered": the service is invoiced from its order with nothing delivered, never above the order', async () => {
    const o = await order(c, [sale(c.chair, 2, 40000), sale(c.pose, 2, 30000)]);
    await expect(draftInvoice(c, o.id, [sale(c.pose, 3, 30000, o.lines[1])])).rejects.toThrow('over_invoiced');
    const inv = await draftInvoice(c, o.id, [sale(c.pose, 2, 30000, o.lines[1])]);
    await postInvoice(c, inv);
    expect(await figures(c, o.lines[1]!)).toEqual({ policy: null, delivered: null, invoiced: '2.000', basis: '2.000', to_invoice: '0.000' });
    await expect(draftInvoice(c, o.id, [sale(c.pose, 1, 30000, o.lines[1])])).rejects.toThrow('over_invoiced');
    await expectNoStock(c.pose);
  });

  it('a closed order: the goods stop at what was delivered, the service can still be invoiced', async () => {
    const o = await order(c, [sale(c.chair, 2, 40000), sale(c.pose, 1, 30000)]);
    await run(c.as('owner'), 'SELECT app.close_sales_order($1)', [o.id]);
    expect(await figures(c, o.lines[0]!)).toMatchObject({ basis: '0.000', to_invoice: '0.000' });
    expect(await figures(c, o.lines[1]!)).toMatchObject({ basis: '1.000', to_invoice: '1.000' });
    await postInvoice(c, await draftInvoice(c, o.id, [sale(c.pose, 1, 30000, o.lines[1])]));
    expect(await figures(c, o.lines[1]!)).toMatchObject({ to_invoice: '0.000' });
  });

  it('invoicing a posted note takes its service too, once', async () => {
    const o = await order(c, [sale(c.chair, 3, 40000), sale(c.pose, 1, 30000)]);
    const dn = await draftNote(c, o.id, [
      { item_id: c.chair, qty: 3, sales_order_line_id: o.lines[0]! }, { item_id: c.pose, qty: 1, sales_order_line_id: o.lines[1]! }]);
    await postNote(c, dn);
    const inv = await val<string>(c.as('ventes'), 'SELECT app.create_invoice_from_delivery_notes(ARRAY[$1::uuid])::text AS v', [dn]);
    expect((await invoiceLines(inv)).map((l) => [l.item_id, l.qty])).toEqual([[c.chair, '3.000'], [c.pose, '1.000']]);
    await postInvoice(c, inv);
    expect(await figures(c, o.lines[1]!)).toMatchObject({ invoiced: '1.000', to_invoice: '0.000' });
    await expect(draftInvoice(c, o.id, [sale(c.pose, 1, 30000, o.lines[1])])).rejects.toThrow('over_invoiced');
  });

  it('a return note with a service: the chairs come back, the service does not enter stock and is no longer to invoice', async () => {
    const before = Number(await qtyOf(c.chair));
    const o = await order(c, [sale(c.chair, 4, 40000), sale(c.pose, 1, 30000)]);
    const dn = await draftNote(c, o.id, [
      { item_id: c.chair, qty: 4, sales_order_line_id: o.lines[0]! }, { item_id: c.pose, qty: 1, sales_order_line_id: o.lines[1]! }]);
    await postNote(c, dn);
    const [chairLine, poseLine] = await noteLines(dn);
    const br = await val<string>(c.as('ventes'), `SELECT app.create_delivery_return($1, $2::jsonb, 'refus')::text AS v`, [
      dn, JSON.stringify([{ delivery_note_line_id: chairLine, qty: 1 }, { delivery_note_line_id: poseLine, qty: 1 }])]);
    await run(c.as('ventes'), 'SELECT app.post_delivery_return($1)', [br]);
    expect(Number(await qtyOf(c.chair))).toBe(before - 3);
    await expectNoStock(c.pose);
    expect(await figures(c, o.lines[1]!)).toMatchObject({ basis: '0.000', to_invoice: '0.000' });
    await expectStockInvariants(t, c.co.companyId);
  });

  it('a direct invoice of services needs no delivery; with goods on it, only the goods leave the store', async () => {
    await postInvoice(c, await draftInvoice(c, null, [sale(c.pose, 1, 30000), sale(c.transport, 1, 10000)]));
    await expectNoStock(c.pose, c.transport);
    const before = Number(await qtyOf(c.chair));
    const mixed = await draftInvoice(c, null, [sale(c.pose, 1, 30000), sale(c.chair, 2, 40000)]);
    await expect(postInvoice(c, mixed)).rejects.toThrow('delivery_required');
    await postInvoice(c, mixed, c.cat.warehouse);
    expect(Number(await qtyOf(c.chair))).toBe(before - 2);
    await expectNoStock(c.pose);
    await expectStockInvariants(t, c.co.companyId);
  });

  it('a whole credit note "back to stock": the chairs come back, the service is credited only', async () => {
    const o = await order(c, [sale(c.chair, 2, 40000), sale(c.pose, 1, 30000)]);
    const dn = await draftNote(c, o.id, [{ item_id: c.chair, qty: 2, sales_order_line_id: o.lines[0]! }]);
    await postNote(c, dn);
    const inv = await draftInvoice(c, o.id, [sale(c.chair, 2, 40000, o.lines[0]), sale(c.pose, 1, 30000, o.lines[1])]);
    await postInvoice(c, inv);
    const before = Number(await qtyOf(c.chair));
    const lines = await invoiceLines(inv);
    const cn = await val<string>(c.as('office'), 'SELECT app.create_credit_note($1, $2::jsonb, NULL)::text AS v', [
      inv, JSON.stringify(lines.map((l) => ({ invoice_line_id: l.id, qty: Number(l.qty), return_to: 'stock' })))]);
    expect((await invoiceLines(cn)).map((l) => [l.item_id, l.return_to])).toEqual([[c.chair, 'stock'], [c.pose, null]]);
    await postCreditNote(c, cn);
    expect(Number(await qtyOf(c.chair))).toBe(before + 2);
    await expectNoStock(c.pose);
    // As a free line without an item: credited, so it can be invoiced again.
    expect(await figures(c, o.lines[1]!)).toMatchObject({ invoiced: '0.000', to_invoice: '1.000' });

    // A draft made before 1604 may still name a return place for the service: it posts, the service moves nothing.
    const again = await draftInvoice(c, o.id, [sale(c.pose, 1, 30000, o.lines[1])]);
    await postInvoice(c, again);
    const old = await val<string>(c.as('office'), 'SELECT app.create_credit_note($1, $2::jsonb, NULL)::text AS v', [
      again, JSON.stringify([{ invoice_line_id: (await invoiceLines(again))[0]!.id, qty: 1 }])]);
    await admin(`UPDATE invoice_lines SET return_to = 'damaged' WHERE invoice_id = $1`, [old]);
    await postCreditNote(c, old);
    await expectNoStock(c.pose);
    // Nothing came back: the note no longer says so, and the order can be invoiced again, as after a note made now.
    expect((await invoiceLines(old)).map((l) => l.return_to)).toEqual([null]);
    expect(await figures(c, o.lines[1]!)).toMatchObject({ invoiced: '0.000', to_invoice: '1.000' });
    await expectStockInvariants(t, c.co.companyId);
  });

  it('customer credit: an invoiced service moves from the open orders to the invoices (it is not counted twice)', async () => {
    const credit = async () =>
      (await t.asUser(c.as('owner'), (q) =>
        q<{ orders: number; invoices: number }>(
          'SELECT open_orders_centimes::int AS orders, invoices_open_centimes::int AS invoices FROM app.customer_exposure($1)', [c.p.customer])))[0]!;
    const was = await credit();
    const o = await order(c, [sale(c.pose, 2, 30000)]);
    const ttc = Number((await admin<{ v: string }>('SELECT ttc_centimes::text AS v FROM sales_order_lines WHERE id = $1', [o.lines[0]!]))[0]!.v);
    expect(ttc).toBeGreaterThan(0);
    expect(await credit()).toEqual({ orders: was.orders + ttc, invoices: was.invoices });
    await postInvoice(c, await draftInvoice(c, o.id, [sale(c.pose, 2, 30000, o.lines[0])]));
    expect(await credit()).toEqual({ orders: was.orders, invoices: was.invoices + ttc });
  });
});

describe('buying: a service is received and billed without entering stock', () => {
  let c: Co;
  beforeAll(async () => {
    c = await company('Achat de services', { ledger: true });
  });

  it('receipt of an order: wood enters stock, the transport is received only; the bill made from the order takes both', async () => {
    const po = await purchaseOrder(c, [buy(c, c.cat.wood, 10, 120000, 20000), buy(c, c.transport, 2, 24000, 4000)]);
    const r = await received(c, [
      buy(c, c.cat.wood, 10, 120000, 20000, { po_line_id: po.lines[0] }), buy(c, c.transport, 1, 12000, 2000, { po_line_id: po.lines[1] })], c.cat.warehouse, po.id);
    expect(await qtyOf(c.cat.wood)).toBe('10.000');
    await expectNoStock(c.transport);
    const rows = await admin<{ qty: string; total: string; move: string | null; batch: string | null }>(
      `SELECT qty_base::numeric(14,3)::text AS qty, line_total_centimes::text AS total, stock_movement_id::text AS move, batch_id::text AS batch
         FROM receipt_lines WHERE receipt_id = $1 ORDER BY position`, [r.id]);
    expect(rows[1]).toEqual({ qty: '1.000', total: '12000', move: null, batch: null });
    expect(rows[0]!.move).not.toBeNull();
    expect([await openQty(c, r.lines[0]!), await openQty(c, r.lines[1]!)]).toEqual(['10.000', '1.000']);

    const b = await billFromOrder(c, po.id);
    await confirmBill(c, b);
    expect((await billLines(b)).map((l) => [l.item_id, l.matched, l.receipt_line])).toEqual([
      [c.cat.wood, '10.000', r.lines[0]], [c.transport, '1.000', r.lines[1]]]);
    expect(await openQty(c, r.lines[1]!)).toBe('0.000');
    await expectNoStock(c.transport);

    // The second transport, received and billed later: only what is left.
    const r2 = await received(c, [buy(c, c.transport, 1, 12000, 2000, { po_line_id: po.lines[1] })], c.cat.warehouse, po.id);
    const b2 = await billFromOrder(c, po.id);
    await confirmBill(c, b2);
    expect((await billLines(b2)).map((l) => [l.item_id, l.matched, l.receipt_line])).toEqual([[c.transport, '1.000', r2.lines[0]]]);
    await expect(billFromOrder(c, po.id)).rejects.toThrow('empty_document');
    await expectStockInvariants(t, c.co.companyId);
    await expectLedgerClean(t, c.as('owner'));
  });

  it('another price on the bill changes no stock value; a received service is not billed twice', async () => {
    const r = await received(c, [buy(c, c.pose, 4, 48000, 8000)]);
    const line = (qty: number, ttc: number, vat: number) => buy(c, c.pose, qty, ttc, vat, { vat_rate_bp: 2000, receipt_line_id: r.lines[0] });
    const b = await bill(c, [line(3, 60000, 10000)]);
    await confirmBill(c, b);
    expect((await billLines(b))[0]).toMatchObject({ matched: '3.000', move: null });
    expect(await openQty(c, r.lines[0]!)).toBe('1.000');
    await expect(confirmBill(c, await bill(c, [line(2, 24000, 4000)]))).rejects.toThrow('over_invoiced');
    await expectNoStock(c.pose);
    await expectLedgerClean(t, c.as('owner'));
  });

  it('a bill typed without a receipt: the wood enters stock, the service does not; its cost is a purchase of the period', async () => {
    const wood = Number(await qtyOf(c.cat.wood));
    const b = await bill(c, [buy(c, c.cat.wood, 5, 60000, 10000, { vat_rate_bp: 2000 }), buy(c, c.pose, 1, 36000, 6000, { vat_rate_bp: 2000 })]);
    await confirmBill(c, b);
    expect(Number(await qtyOf(c.cat.wood))).toBe(wood + 5);
    await expectNoStock(c.pose);
    const [woodLine, poseLine] = await billLines(b);
    expect(woodLine!.move).not.toBeNull();
    expect(poseLine).toMatchObject({ matched: '1.000', move: null });
    expect(poseLine!.receipt_line).not.toBeNull();
    // Debits of the bill outside the supplier: the purchases (300 + 500 DH before tax) and the VAT, nothing else.
    const debits = (await admin<{ code: string; v: string }>(
      `SELECT a.code, sum(l.debit_centimes)::text AS v FROM ledger_entries e JOIN ledger_lines l ON l.entry_id = e.id JOIN ledger_accounts a ON a.id = l.account_id
        WHERE e.source_type = 'supplier_invoice' AND e.source_id = $1 AND l.debit_centimes > 0 GROUP BY a.code ORDER BY a.code`, [b]));
    expect(debits.reduce((s, d) => s + Number(d.v), 0)).toBe(96000);
    expect(debits.filter((d) => d.code.startsWith('61')).reduce((s, d) => s + Number(d.v), 0)).toBe(80000);
    await expectLedgerClean(t, c.as('owner'));
  });

  it("the supplier's credit note takes back a service: nothing leaves the stock, never more than received", async () => {
    const r = await received(c, [buy(c, c.pose, 3, 36000, 6000)]);
    const b = await bill(c, [buy(c, c.pose, 3, 36000, 6000, { vat_rate_bp: 2000, receipt_line_id: r.lines[0] })]);
    await confirmBill(c, b);
    const back = (qty: number, ttc: number, vat: number) => ({
      item_id: c.pose, unit_id: c.cat.piece, line_total_centimes: ttc, vat_centimes: vat, vat_rate_bp: 2000, return_qty: qty });
    const cn = await bill(c, [back(2, 24000, 4000)], 'credit_note', b);
    await confirmBill(c, cn);
    await expectNoStock(c.pose);
    expect(await val<string>(c.as('admin'), 'SELECT returned::numeric(14,3)::text AS v FROM app.receipt_line_backs($1)', [r.lines[0]])).toBe('2.000');
    await expect(confirmBill(c, await bill(c, [back(2, 12000, 2000)], 'credit_note', b))).rejects.toThrow('over_returned');
    await expectLedgerClean(t, c.as('owner'));
  });

  it('cancelling a receipt takes the wood out again; the service had nothing to undo', async () => {
    const wood = await qtyOf(c.cat.wood);
    const r = await received(c, [buy(c, c.pose, 1, 12000, 2000), buy(c, c.cat.wood, 2, 24000, 4000)]);
    await cancelReceipt(c, r.id);
    expect(await qtyOf(c.cat.wood)).toBe(wood);
    expect((await admin<{ s: string }>('SELECT status::text AS s FROM receipts WHERE id = $1', [r.id]))[0]!.s).toBe('cancelled');
    expect(await openQty(c, r.lines[0]!)).toBeNull();
    await expectNoStock(c.pose);
    await expectStockInvariants(t, c.co.companyId);
  });

  it('a service marked "with lots" is received without a lot; goods with lots still ask for one', async () => {
    const lots = await saveItem(c, { name: 'Contrôle', base_unit_id: c.cat.piece, item_type: 'service', tracks_batches: true });
    await received(c, [buy(c, lots, 1, 12000, 2000)]);
    await expectNoStock(lots);
    await confirmBill(c, await bill(c, [buy(c, lots, 1, 12000, 2000, { vat_rate_bp: 2000 })]));
    const glue = await saveItem(c, { name: 'Colle', base_unit_id: c.cat.piece, item_type: 'stockable', tracks_batches: true });
    await expect(postReceipt(c, await draftReceipt(c, [buy(c, glue, 1, 12000, 2000)]))).rejects.toThrow('batch_required');
    await expect(confirmBill(c, await bill(c, [buy(c, glue, 1, 12000, 2000, { vat_rate_bp: 2000 })]))).rejects.toThrow('batch_required');
    // For a project it is written in and out: a movement of an item with lots carries its lot (app._check_item_batch), so it is asked.
    const s = await site(c, 'Villa contrôlée', 'suivi');
    await expect(postReceipt(c, await draftReceipt(c, [buy(c, lots, 1, 12000, 2000)], s.store))).rejects.toThrow('batch_required');
    await expect(confirmBill(c, await bill(c, [buy(c, lots, 1, 12000, 2000, { vat_rate_bp: 2000 })]), s.store)).rejects.toThrow('batch_required');
    await received(c, [buy(c, lots, 1, 12000, 2000, { batch_number: 'PV-1' })], s.store);
    expect((await movesOf(lots)).map((m) => m[0])).toEqual(['receipt', 'issue_production']);
    expect(await qtyOf(lots)).toBe('0.000');
  });

  it('a minimum stock typed on a service never asks to reorder it (no receipt could fill it); the wood still is', async () => {
    for (const item of [c.transport, c.cat.wood]) await saveItem(c, { id: item, min_qty_base: 5000 });
    const low = await t.asUser(c.as('office'), (q) => q<{ id: string }>('SELECT item_id::text AS id FROM app.low_stock_items()'));
    expect(low.map((x) => x.id)).toContain(c.cat.wood);
    expect(low.map((x) => x.id)).not.toContain(c.transport);
  });

  it('last purchase price: the one of the last posted receipt of the service', async () => {
    const own = await saveItem(c, { name: 'Location grue', base_unit_id: c.cat.piece, item_type: 'service' });
    const price = () => val<string | null>(c.as('owner'), 'SELECT app.item_last_purchase_price($1)::numeric(14,2)::text AS v', [own]);
    expect(await price()).toBeNull();
    await received(c, [buy(c, own, 2, 24000, 4000)]);
    const basis = (await admin<{ v: string }>('SELECT cost_basis::text AS v FROM companies WHERE id = $1', [c.co.companyId]))[0]!.v;
    expect(await price()).toBe(basis === 'ht' ? '10000.00' : '12000.00');
    const later = await received(c, [buy(c, own, 1, 18000, 3000)]);
    expect(await price()).toBe(basis === 'ht' ? '15000.00' : '18000.00');
    await cancelReceipt(c, later.id);
    expect(await price()).toBe(basis === 'ht' ? '10000.00' : '12000.00');
  });

  it('received and not billed: counted in the books at its amount until its bill comes', async () => {
    const f = await company('Factures non parvenues', { ledger: true });
    const waiting = () => waitingForBill(f);
    const accrual = () => accrualOf(f);
    const r = await received(f, [buy(f, f.transport, 1, 12000, 2000), buy(f, f.cat.wood, 1, 6000, 1000)]);
    const ht = (await admin<{ v: boolean }>(`SELECT cost_basis = 'ht' AS v FROM companies WHERE id = $1`, [f.co.companyId]))[0]!.v;
    expect(await waiting()).toBe(ht ? 15000 : 18000);
    expect(await accrual()).toBe(ht ? '15000' : '18000');
    await confirmBill(f, await bill(f, [buy(f, f.transport, 1, 12000, 2000, { vat_rate_bp: 2000, receipt_line_id: r.lines[0] })]));
    expect(await waiting()).toBe(ht ? 5000 : 6000);
    await expectLedgerClean(t, f.as('owner'));
  });

  it('the company goes from TTC to HT later: what waits for its bill keeps its amount of the receipt day, the last price follows, both as for goods', async () => {
    const f = await seedInvoicing(t, 'Du TTC au HT');
    await admin(`UPDATE companies SET cost_basis = 'ttc' WHERE id = $1`, [f.co.companyId]); // before any stock
    const crane = await saveItem(f, { name: 'Location grue', base_unit_id: f.cat.piece, item_type: 'service' });
    const plank = await saveItem(f, { name: 'Planche', base_unit_id: f.cat.piece, item_type: 'stockable' });
    const co: Co = { ...f, pose: crane, transport: crane, approved: false };
    const prices = () => Promise.all([crane, plank].map((i) =>
      val<string>(co.as('owner'), 'SELECT app.item_last_purchase_price($1)::numeric(14,2)::text AS v', [i])));
    await received(co, [buy(co, crane, 1, 12000, 2000), buy(co, plank, 1, 12000, 2000)]);
    expect(await prices()).toEqual(['12000.00', '12000.00']);
    await run(co.as('owner'), `SELECT app.switch_cost_basis_to_ht_once($1::uuid, 'no')`, [uuid()]);
    await ledgerOn(t, co.co.companyId); // the switch is refused once the books are live
    expect(await waitingForBill(co)).toBe(24000);
    expect(await accrualOf(co)).toBe('24000');
    expect(await prices()).toEqual(['10000.00', '10000.00']);
  });
});

describe('a service bought for a project: in and out at once, the project takes its cost', () => {
  let c: Co;
  beforeAll(async () => {
    c = await company('Travaux');
  });

  it('a followed site: the wood stays in its store, the service is used at once; cancelling undoes both', async () => {
    const s = await site(c, 'Villa suivie', 'suivi');
    const r = await received(c, [buy(c, c.transport, 1, 12000, 0), buy(c, c.cat.wood, 10, 100000, 0)], s.store);
    expect(await qtyOf(c.cat.wood)).toBe('10.000');
    expect(await qtyOf(c.transport)).toBe('0.000');
    expect(await movesOf(c.transport)).toEqual([['receipt', '1.000', '12000'], ['issue_production', '-1.000', '-12000']]);
    expect(await materials(c, s.project)).toBe(12000);
    // Billed at another price: the difference never goes into stock.
    await expectStockInvariants(t, c.co.companyId);
    await cancelReceipt(c, r.id);
    expect(await materials(c, s.project)).toBe(0);
    expect(await qtyOf(c.cat.wood)).toBe('0.000');
    expect(await qtyOf(c.transport)).toBe('0.000');
    await expectStockInvariants(t, c.co.companyId);
  });

  it('a followed site, the service turned into a stocked product since: its receipt is still undone as it was written', async () => {
    const s = await site(c, 'Villa reclassée', 'suivi');
    const crane = await saveItem(c, { name: 'Grutage', base_unit_id: c.cat.piece, item_type: 'service' });
    const r = await received(c, [buy(c, crane, 1, 12000, 0)], s.store);
    expect(await materials(c, s.project)).toBe(12000);
    await oldTypeChange(crane, 'stockable');
    await cancelReceipt(c, r.id);
    expect(await materials(c, s.project)).toBe(0);
    expect(await qtyOf(crane)).toBe('0.000');
    await expectStockInvariants(t, c.co.companyId);
  });

  it('billed at another price, then partly credited: no stock value is made, the project keeps the cost taken at receipt', async () => {
    const s = await site(c, 'Villa facturée', 'suivi');
    const r = await received(c, [buy(c, c.pose, 2, 24000, 0)], s.store);
    const b = await bill(c, [buy(c, c.pose, 2, 30000, 0, { vat_rate_bp: 0, receipt_line_id: r.lines[0] })]);
    await confirmBill(c, b);
    // As goods already used: the difference is written on the bill line, it reaches neither the stock nor the project.
    expect((await billLines(b))[0]).toMatchObject({ matched: '2.000', diff: '6000', move: null });
    expect(await materials(c, s.project)).toBe(24000);
    const moves = await movesOf(c.pose);
    const back = { item_id: c.pose, unit_id: c.cat.piece, line_total_centimes: 15000, vat_centimes: 0, vat_rate_bp: 0, return_qty: 1 };
    await confirmBill(c, await bill(c, [back], 'credit_note', b));
    expect(await movesOf(c.pose)).toEqual(moves);
    expect(await materials(c, s.project)).toBe(24000);
    expect((await admin<{ q: string; v: string }>('SELECT total_qty_base::text AS q, total_value_centimes::text AS v FROM item_costs WHERE item_id = $1', [c.pose]))[0]).toEqual({ q: '0.000', v: '0' });
    await expectStockInvariants(t, c.co.companyId);
  });

  it('a direct site: as goods (0079); its own cancellation undoes it', async () => {
    const s = await site(c, 'Villa directe', 'direct');
    const r = await received(c, [buy(c, c.transport, 1, 12000, 0), buy(c, c.cat.wood, 1, 10000, 0)], s.store);
    expect(await materials(c, s.project)).toBe(22000);
    // The ordinary cancellation stays refused for its goods, as before 1604 (which code depends on the stock held elsewhere).
    await expect(cancelReceipt(c, r.id)).rejects.toThrow(/insufficient_stock|reversal_not_possible/);
    expect(await materials(c, s.project)).toBe(22000);
    await run(c.as('owner'), `SELECT app.cancel_direct_receipt_once($1, $2, 'erreur')`, [uuid(), r.id]);
    expect(await materials(c, s.project)).toBe(0);
    await expectStockInvariants(t, c.co.companyId);
  });

  it('goods received while a site was direct, the site followed today: their use is undone with the receipt, the other goods stay', async () => {
    const s = await site(c, 'Villa passée en suivi', 'direct');
    const wood = Number(await qtyOf(c.cat.wood));
    const r = await received(c, [buy(c, c.cat.wood, 2, 20000, 0)], s.store);
    await run(c.as('owner'), 'SELECT app.update_chantier($1, $2::jsonb)', [s.project, JSON.stringify({ site_mode: 'suivi' })]);
    await received(c, [buy(c, c.cat.wood, 5, 50000, 0)], s.store);
    expect(await materials(c, s.project)).toBe(20000);
    // Before 1604: two of the five other pieces left the store and the project kept its 20 000.
    await cancelReceipt(c, r.id);
    expect({ cost: await materials(c, s.project), wood: Number(await qtyOf(c.cat.wood)) - wood }).toEqual({ cost: 0, wood: 5 });
    await expectStockInvariants(t, c.co.companyId);
  });

  it("the depot, for an order that has a project: the service goes to that project; once it is closed, only the goods are received", async () => {
    const s = await site(c, 'Villa commandée', 'suivi');
    const po = await purchaseOrder(c, [buy(c, c.transport, 2, 24000, 0), buy(c, c.cat.wood, 2, 20000, 0)], s.project);
    const lines = () => [buy(c, c.transport, 1, 12000, 0, { po_line_id: po.lines[0] }), buy(c, c.cat.wood, 1, 10000, 0, { po_line_id: po.lines[1] })];
    const wood = Number(await qtyOf(c.cat.wood));
    const first = await received(c, lines(), c.cat.warehouse, po.id);
    expect(await materials(c, s.project)).toBe(12000);
    expect(Number(await qtyOf(c.cat.wood))).toBe(wood + 1);
    expect(await qtyOf(c.transport)).toBe('0.000');

    // The type changed afterwards: the receipt is still undone as it was written.
    await oldTypeChange(c.transport, 'stockable');
    await cancelReceipt(c, first.id);
    await oldTypeChange(c.transport, 'service');
    expect(await materials(c, s.project)).toBe(0);
    expect(await qtyOf(c.transport)).toBe('0.000');

    await admin(`UPDATE projects SET status = 'closed' WHERE id = $1`, [s.project]);
    const moves = (await movesOf(c.transport)).length;
    await received(c, lines(), c.cat.warehouse, po.id);
    expect(Number(await qtyOf(c.cat.wood))).toBe(wood + 1);
    expect((await movesOf(c.transport)).length).toBe(moves);
    await expectStockInvariants(t, c.co.companyId);
  });
});

describe('stock a service got before 1604', () => {
  it('stays as it is: selling, buying and crediting the service change nothing; the review query finds it', async () => {
    const c = await company('Ancien stock');
    const old = await saveItem(c, { name: 'Montage', base_unit_id: c.cat.piece, item_type: 'stockable', invoice_policy: 'delivery' });
    await received(c, [buy(c, old, 3, 36000, 6000)]);
    const stock = async () => (await admin<{ q: string; v: string }>('SELECT total_qty_base::text AS q, total_value_centimes::text AS v FROM item_costs WHERE item_id = $1', [old]))[0]!;
    const was = await stock();
    expect(was.q).toBe('3.000');
    await oldTypeChange(old, 'service');

    const o = await order(c, [sale(old, 2, 30000)]);
    await postNote(c, await draftNote(c, o.id, [{ item_id: old, qty: 2, sales_order_line_id: o.lines[0]! }]));
    await postInvoice(c, await draftInvoice(c, o.id, [sale(old, 2, 30000, o.lines[0])]));
    await received(c, [buy(c, old, 1, 12000, 2000)]);
    expect(await stock()).toEqual(was);
    expect((await movesOf(old)).length).toBe(1);
    const found = await admin<{ id: string }>(
      `SELECT i.id::text FROM item_costs c JOIN items i ON i.company_id = c.company_id AND i.id = c.item_id
        WHERE i.item_type = 'service' AND i.company_id = $1 AND (c.total_qty_base <> 0 OR c.total_value_centimes <> 0)`, [c.co.companyId]);
    expect(found.map((r) => r.id)).toEqual([old]);
    await expectStockInvariants(t, c.co.companyId);
  });
});

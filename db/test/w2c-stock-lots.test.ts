// W2-C (trade swarm 2026-11-26): near-expiry lots (0665, EPI-005) and a credit note's return to stock of a
// lot-tracked item (0666, EPI-004). REVIEW STOP: stock moves on a money document.
//   0665 stock_lots_list: daysLeft = expiry - today; the expired / expiring filters leave out the scrap place.
//   0666 credit notes: the lot chosen on the line (set_credit_return_batches, same statement as the create) or,
//        without one, the lots that invoice line delivered (newest expiry first, up to what is not back yet);
//        nothing covering it -> batch_required; credit_return_lots lists the delivered lots first.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { expectStockInvariants, levelOf, makeLotItem } from './stock-count-invariants.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;

const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const batch = async (c: InvoicingCo, item: string, number: string, days: number | null): Promise<string> =>
  (await admin<{ id: string }>(
    `INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, $3, CASE WHEN $4::int IS NULL THEN NULL ELSE app.today() + $4::int END) RETURNING id::text AS id`,
    [c.co.companyId, item, number, days],
  ))[0]!.id;
const receive = (c: InvoicingCo, item: string, location: string, qty: number, b: string) =>
  t.asUser(c.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'receipt', $4, $5, 'test', NULL)`, [item, location, b, qty, qty * 1000]));

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Epicerie W2C');
  B = await seedInvoicing(t, 'Autre W2C');
}, 120_000);
afterAll(async () => {
  await t.db.close();
});

describe('0665 near-expiry lots', () => {
  it('daysLeft from the server; expiring / expired leave out the scrap place; the plain list keeps it', async () => {
    const yog = await makeLotItem(t, L, 'YAOURT');
    const soon = await batch(L, yog, 'YAO-NOV', 3);
    const old = await batch(L, yog, 'YAO-OLD', -2);
    const scrapSoon = await batch(L, yog, 'YAO-REBUT', 5);
    const late = await batch(L, yog, 'YAO-JUN', 200);
    await receive(L, yog, L.cat.warehouse, 8, soon);
    await receive(L, yog, L.cat.warehouse, 2, old);
    await receive(L, yog, L.cat.damaged, 4, scrapSoon);
    await receive(L, yog, L.cat.warehouse, 6, late);
    type Row = { batchNumber: string; daysLeft: number | null; expired: boolean | null; locationId: string };
    const list = async (f: string[]) =>
      (await t.asUser(L.as('magasin'), (q) => q<{ total: number; list: Row[] | null }>(
        `SELECT * FROM app.stock_lots_list($1::text[], NULL, 'item', 'YAOURT', 'expiry', 'asc', 0, 80, false, NULL)`, [f])))[0]!;
    const all = await list([]);
    expect(all.list!.map((r) => [r.batchNumber, r.daysLeft])).toEqual([['YAO-OLD', -2], ['YAO-NOV', 3], ['YAO-REBUT', 5], ['YAO-JUN', 200]]);
    expect((await list(['expiring'])).list!.map((r) => r.batchNumber)).toEqual(['YAO-NOV']);
    expect((await list(['expired'])).list!.map((r) => r.batchNumber)).toEqual(['YAO-OLD']);
    expect((await list(['expiring'])).total).toBe(1);
  });
});

describe('0666 credit note return of a lot-tracked item', () => {
  let oil: string;
  let lotA: string;
  let lotB: string;
  let other: string;
  let inv: string;
  let invLine: string;

  const lines = async (invoice: string) => (await admin<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [invoice])).map((r) => r.id);
  const createOn = (invoice: string, lns: object[], batches: object[] = [], e = crypto.randomUUID()) =>
    val<string>(L.as('office'), 'SELECT app.set_credit_return_batches(app.create_credit_note_once($1, $2, $3::jsonb, NULL), $4::jsonb)::text AS v', [
      e, invoice, JSON.stringify(lns), JSON.stringify(batches),
    ]);
  const create = (lns: object[], batches: object[] = [], e = crypto.randomUUID()) => createOn(inv, lns, batches, e);
  const setLots = (cn: string, batches: object[], who = L.as('office')) =>
    t.asUser(who, (q) => q('SELECT app.set_credit_return_batches($1, $2::jsonb)', [cn, JSON.stringify(batches)]));
  const post = (cn: string) => t.asUser(L.as('office'), async (q) => {
    // 1593: the body is no longer callable by app_user; the wrapper returns the id, the number is read back.
    await q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]);
    return (await q<{ v: number }>('SELECT number AS v FROM public.invoices WHERE id = $1', [cn]))[0]!.v;
  });
  const returns = (cn: string) =>
    admin<{ b: string | null; q: string }>(
      `SELECT m.batch_id::text AS b, m.qty_base::text AS q FROM stock_movements m JOIN invoice_lines l ON l.id = m.source_id
        WHERE m.source_type = 'invoice_line' AND m.movement_type = 'customer_return' AND l.invoice_id = $1 ORDER BY m.qty_base DESC`, [cn]);
  const counterSale = async (item: string, qty: number) => {
    const id = await createInvoice(t, L.as('office'), L.p.customer, [{ item_id: item, qty, unit_price_centimes: 6000, vat_rate_bp: 2000 }]);
    await approveInvoiceText(t, L, id);
    await postInvoice(t, L.as('office'), id, L.cat.warehouse);
    return id;
  };

  beforeAll(async () => {
    oil = await makeLotItem(t, L, 'HUILE');
    lotA = await batch(L, oil, 'HUI-A', 40);
    lotB = await batch(L, oil, 'HUI-B', 90);
    other = await batch(L, oil, 'HUI-C', 120);
    // FEFO delivers the 4 of A (earliest expiry) then 6 of B
    await receive(L, oil, L.cat.warehouse, 4, lotA);
    await receive(L, oil, L.cat.warehouse, 10, lotB);
    inv = await counterSale(oil, 10);
    invLine = (await lines(inv))[0]!;
  });

  it('credit_return_lots: the delivered lots first (what is not back), then the other lots; rights and company', async () => {
    const lots = await val<{ invoiceLineId: string; lots: { batchNumber: string; deliveredQtyBase: string | null }[] }[]>(L.as('office'), 'SELECT app.credit_return_lots($1) AS v', [inv]);
    expect(lots).toHaveLength(1);
    expect(lots[0]!.invoiceLineId).toBe(invLine);
    expect(lots[0]!.lots.map((l) => [l.batchNumber, l.deliveredQtyBase])).toEqual([['HUI-B', '6.000'], ['HUI-A', '4.000'], ['HUI-C', null]]);
    await expect(t.asUser(L.as('worker'), (q) => q('SELECT app.credit_return_lots($1)', [inv]))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(B.as('owner'), (q) => q('SELECT app.credit_return_lots($1)', [inv]))).rejects.toThrow('not_found');
  });

  it('no lot chosen: back into the delivered lots, newest expiry first, never more than each delivered', async () => {
    const beforeA = await levelOf(t, oil, L.cat.warehouse, lotA);
    const cn = await create([{ invoice_line_id: invLine, qty: 8, return_to: 'stock' }]);
    expect(await post(cn)).toBeGreaterThan(0);
    expect(await returns(cn)).toEqual([{ b: lotB, q: '6.000' }, { b: lotA, q: '2.000' }]);
    expect(Number(await levelOf(t, oil, L.cat.warehouse, lotA))).toBe(Number(beforeA) + 2);
    // what is back no longer counts as delivered
    const lots = await val<{ lots: { batchNumber: string; deliveredQtyBase: string | null }[] }[]>(L.as('office'), 'SELECT app.credit_return_lots($1) AS v', [inv]);
    expect(lots[0]!.lots.map((l) => [l.batchNumber, l.deliveredQtyBase])).toEqual([['HUI-A', '2.000'], ['HUI-C', null], ['HUI-B', null]]);
    await expectStockInvariants(t, L.co.companyId);
  });

  it('a chosen lot: the return goes into it (even a lot this line never delivered); a draft gets its lot later', async () => {
    const cn = await create([{ invoice_line_id: invLine, qty: 1, return_to: 'stock' }], [{ invoice_line_id: invLine, batch_id: other }]);
    expect((await admin<{ b: string }>('SELECT return_batch_id::text AS b FROM invoice_lines WHERE invoice_id = $1', [cn]))[0]!.b).toBe(other);
    await post(cn);
    expect(await returns(cn)).toEqual([{ b: other, q: '1.000' }]);
    const draft = await create([{ invoice_line_id: invLine, qty: 1, return_to: 'damaged' }]);
    await setLots(draft, [{ invoice_line_id: invLine, batch_id: lotB }]);
    await post(draft);
    expect(await returns(draft)).toEqual([{ b: lotB, q: '1.000' }]);
    expect(Number(await levelOf(t, oil, L.cat.damaged, lotB))).toBe(1);
    await expectStockInvariants(t, L.co.companyId);
  });

  it('set_credit_return_batches: a lot of another item, a line without return -> invalid_event; a posted note changed -> already_decided; a replay answers the same id', async () => {
    const inv2 = await counterSale(oil, 2);
    const line2 = (await lines(inv2))[0]!;
    const salt = await makeLotItem(t, L, 'SEL');
    const foreign = await batch(L, salt, 'SEL-1', 10);
    const noReturn = await createOn(inv2, [{ invoice_line_id: line2, qty: 1 }]);
    await expect(setLots(noReturn, [{ invoice_line_id: line2, batch_id: lotA }])).rejects.toThrow('invalid_event');
    await expect(createOn(inv2, [{ invoice_line_id: line2, qty: 1, return_to: 'stock' }], [{ invoice_line_id: line2, batch_id: foreign }])).rejects.toThrow('invalid_event');
    const e = crypto.randomUUID();
    const cn = await createOn(inv2, [{ invoice_line_id: line2, qty: 1, return_to: 'stock' }], [{ invoice_line_id: line2, batch_id: lotA }], e);
    await post(cn);
    expect(await createOn(inv2, [{ invoice_line_id: line2, qty: 1, return_to: 'stock' }], [{ invoice_line_id: line2, batch_id: lotA }], e)).toBe(cn);
    await expect(setLots(cn, [{ invoice_line_id: line2, batch_id: lotB }])).rejects.toThrow('already_decided');
    await expect(setLots(cn, [], L.as('worker'))).rejects.toThrow('forbidden_role');
    await expect(setLots(cn, [{ invoice_line_id: line2, batch_id: lotA }], B.as('owner'))).rejects.toThrow('not_found');
  });

  it('a line delivered before lot tracking was on (no lot to put it back into) -> batch_required until a lot is chosen', async () => {
    const jam = (await admin<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'CONFITURE', 'Confiture', 'test/x.jpg', $2) RETURNING id::text AS id`,
      [L.co.companyId, L.cat.piece]))[0]!.id;
    await t.asUser(L.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 5, 5000, 'test', NULL)`, [jam, L.cat.warehouse]));
    const inv3 = await counterSale(jam, 2);
    const line3 = (await lines(inv3))[0]!;
    // legacy data: tracking switched on while stock exists, before 1606 refused it on every path
    await t.asAdmin(async (q) => {
      await q('ALTER TABLE items DISABLE TRIGGER items_batch_tracking_with_stock');
      await q(`UPDATE items SET tracks_batches = true WHERE id = $1`, [jam]);
      await q('ALTER TABLE items ENABLE TRIGGER items_batch_tracking_with_stock');
    });
    const lot = await batch(L, jam, 'CONF-1', 60);
    const cn = await createOn(inv3, [{ invoice_line_id: line3, qty: 1, return_to: 'stock' }]);
    await expect(post(cn)).rejects.toThrow('batch_required');
    expect((await admin<{ s: string }>('SELECT status::text AS s FROM invoices WHERE id = $1', [cn]))[0]!.s).toBe('draft');
    await setLots(cn, [{ invoice_line_id: line3, batch_id: lot }]);
    await post(cn);
    expect(await returns(cn)).toEqual([{ b: lot, q: '1.000' }]);
  });
});

describe('0666 review S1: what came back by a BL return is not "delivered" any more', () => {
  const v = <T>(who: UserCtx, sql: string, params: unknown[] = []) => val<T>(who, sql, params);
  let item = '';
  let lotA = '';
  let lotB = '';
  let n = 0;

  /** A fresh lot item with A (40 days) x4 and B (90 days) x10 in the warehouse: FEFO delivers A4 + B6 for 10. */
  async function freshItem() {
    n += 1;
    item = await makeLotItem(t, L, `COMPOTE-${n}`);
    lotA = await batch(L, item, `CMP-${n}-A`, 40);
    lotB = await batch(L, item, `CMP-${n}-B`, 90);
    await receive(L, item, L.cat.warehouse, 4, lotA);
    await receive(L, item, L.cat.warehouse, 10, lotB);
  }
  async function deliver(orderId: string | null, orderLine: string | null) {
    const dn = await v<string>(L.as('ventes'), 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
      L.p.customer, JSON.stringify([{ item_id: item, qty: 10, ...(orderLine ? { sales_order_line_id: orderLine } : {}) }]), orderId, L.cat.warehouse,
    ]);
    await t.asUser(L.as('ventes'), (q) => q('SELECT app.post_delivery_note($1)', [dn]));
    const dnl = (await admin<{ id: string }>('SELECT id::text FROM delivery_note_lines WHERE delivery_note_id = $1', [dn]))[0]!.id;
    return { dn, dnl };
  }
  async function blReturnB(dn: string, dnl: string) {
    const br = await v<string>(L.as('ventes'), 'SELECT app.create_delivery_return($1, $2::jsonb, $3, NULL, NULL, NULL)::text AS v', [
      dn, JSON.stringify([{ delivery_note_line_id: dnl, qty: 6, batch_id: lotB }]), 'refus',
    ]);
    await t.asUser(L.as('ventes'), (q) => q('SELECT app.post_delivery_return($1)', [br]));
  }
  async function creditAll(inv: string) {
    await approveInvoiceText(t, L, inv);
    await t.asUser(L.as('office'), (q) => q('SELECT app.post_invoice($1, NULL)', [inv]));
    const line = (await admin<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv]))[0]!.id;
    const lots = await v<{ lots: { batchNumber: string; deliveredQtyBase: string | null }[] }[]>(L.as('office'), 'SELECT app.credit_return_lots($1) AS v', [inv]);
    const cn = await v<string>(L.as('office'), 'SELECT app.set_credit_return_batches(app.create_credit_note_once($1, $2, $3::jsonb, NULL), $4::jsonb)::text AS v', [
      crypto.randomUUID(), inv, JSON.stringify([{ invoice_line_id: line, qty: 4, return_to: 'stock' }]), '[]',
    ]);
    await v<number>(L.as('office'), 'SELECT app.post_credit_note_once(gen_random_uuid(), $1) AS v', [cn]);
    const moves = await admin<{ b: string; q: string }>(
      `SELECT m.batch_id::text AS b, m.qty_base::text AS q FROM stock_movements m JOIN invoice_lines l ON l.id = m.source_id
        WHERE m.source_type = 'invoice_line' AND m.movement_type = 'customer_return' AND l.invoice_id = $1`, [cn]);
    return { lots: lots[0]!.lots.filter((l) => l.deliveredQtyBase !== null).map((l) => [l.batchNumber, l.deliveredQtyBase]), moves };
  }

  it('note-line path: A4 + B6 delivered, B6 back by the BL, the rest invoiced: the credit note returns into A, never B', async () => {
    await freshItem();
    const order = await v<string>(L.as('ventes'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
      L.p.customer, JSON.stringify([{ item_id: item, qty: 10, unit_price_centimes: 40000, vat_rate_bp: 2000 }]),
    ]);
    const ol = (await admin<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1', [order]))[0]!.id;
    const { dn, dnl } = await deliver(order, ol);
    await blReturnB(dn, dnl);
    const inv = await v<string>(L.as('ventes'), 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [[dn]]);
    expect((await admin<{ d: string | null; q: string }>('SELECT delivery_note_line_id::text AS d, qty::text AS q FROM invoice_lines WHERE invoice_id = $1', [inv]))[0]).toEqual({ d: dnl, q: '4.000' });
    const r = await creditAll(inv);
    expect(r.lots).toEqual([[`CMP-${n}-A`, '4.000']]);
    expect(r.moves).toEqual([{ b: lotA, q: '4.000' }]);
    await expectStockInvariants(t, L.co.companyId);
  });

  it('order-line path: the invoice names the order line (no note line): BL returns of every note of that order line are counted', async () => {
    await freshItem();
    const order = await v<string>(L.as('ventes'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
      L.p.customer, JSON.stringify([{ item_id: item, qty: 10, unit_price_centimes: 40000, vat_rate_bp: 2000 }]),
    ]);
    const ol = (await admin<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1', [order]))[0]!.id;
    const { dn, dnl } = await deliver(order, ol);
    await blReturnB(dn, dnl);
    const inv = await v<string>(L.as('ventes'), 'SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)::text AS v', [
      L.p.customer, JSON.stringify([{ item_id: item, qty: 4, unit_price_centimes: 40000, vat_rate_bp: 2000, sales_order_line_id: ol }]), order,
    ]);
    expect((await admin<{ d: string | null }>('SELECT delivery_note_line_id::text AS d FROM invoice_lines WHERE invoice_id = $1', [inv]))[0]!.d).toBeNull();
    const r = await creditAll(inv);
    expect(r.lots).toEqual([[`CMP-${n}-A`, '4.000']]);
    expect(r.moves).toEqual([{ b: lotA, q: '4.000' }]);
    await expectStockInvariants(t, L.co.companyId);
  });
});

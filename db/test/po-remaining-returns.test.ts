// #96 (0907): a supplier return that no confirmed credit note covers reopens the order line (replacement owed);
// a return covered by a credit note stays closed. app.po_remaining: received = posted receipts - reopened.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let L: InvoicingCo;
const uuid = () => crypto.randomUUID();
const DATE = '2026-01-15';
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier PO retours');
}, 120_000);
afterAll(async () => {
  await t.db.close();
});

/** A sent order of `qty` wood. */
async function order(qty: number) {
  const po = await val<string>(L.as('admin'), 'SELECT app.create_purchase_order($1, $2::jsonb)::text AS v', [
    L.p.supplier,
    JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, qty, line_total_centimes: 1200 * qty, vat_centimes: 200 * qty }]),
  ]);
  await val<number>(L.as('admin'), 'SELECT app.send_purchase_order($1) AS v', [po]);
  const pl = (await admin<{ id: string }>('SELECT id::text FROM purchase_order_lines WHERE purchase_order_id = $1', [po]))[0]!.id;
  return { po, pl };
}
/** Draft + post a receipt of `qty` against the order line; returns the receipt and its line. */
async function receive(po: string, pl: string, qty: number) {
  const id = await val<string>(L.as('admin'), 'SELECT app.draft_receipt($1, $2, NULL, NULL, $3::jsonb, $4)::text AS v',
    [uuid(), L.p.supplier, JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, qty, po_line_id: pl }]), po]);
  await val<number>(L.as('admin'), 'SELECT app.post_receipt_once($1, $2) AS v', [uuid(), id]);
  const line = (await admin<{ id: string }>('SELECT id::text FROM receipt_lines WHERE receipt_id = $1', [id]))[0]!.id;
  return { id, line };
}
async function sendBack(receipt: string, line: string, qty: number) {
  const ret = await val<string>(L.as('achats'), 'SELECT app.supplier_return_create_once($1, $2, NULL, $3::jsonb, NULL)::text AS v', [uuid(), receipt, JSON.stringify([{ receipt_line_id: line, qty_base: qty }])]);
  await val<number>(L.as('achats'), 'SELECT app.supplier_return_post_once($1, $2) AS v', [uuid(), ret]);
  return (await admin<{ id: string }>('SELECT id::text FROM supplier_return_lines WHERE supplier_return_id = $1', [ret]))[0]!.id;
}
const rem = async (po: string) =>
  (await t.asUser(L.as('achats'), (q) => q<{ r: string; x: string }>('SELECT received_qty_base::text AS r, remaining_qty_base::text AS x FROM app.po_remaining($1)', [po])))[0]!;

describe('app.po_remaining and supplier returns (#96)', () => {
  it('counts replacements in open supply until a confirmed credit settles them', async () => {
    const incoming = () => val<number>(L.as('admin'),
      'SELECT coalesce(sum(on_order_qty_base),0)::int AS v FROM app.po_open_on_order() WHERE item_id=$1', [L.cat.wood]);
    const baseline = await incoming();
    const { po, pl } = await order(10);
    const r = await receive(po, pl, 10);
    const { inv, rl } = await billAndReturn(r, 10, 4, 'Reorder');
    expect(await incoming()).toBe(baseline + 4);
    await creditBack(inv, rl, 2, 'Partial');
    expect(await incoming()).toBe(baseline + 2);
    await receive(po, pl, 2);
    expect(await incoming()).toBe(baseline);
  });

  it('receive 10, return 4 for replacement -> 4 remaining; a receipt of 4 closes it again', async () => {
    const { po, pl } = await order(10);
    const r = await receive(po, pl, 10);
    expect(await rem(po)).toEqual({ r: '10.000', x: '0.000' });
    await sendBack(r.id, r.line, 4);
    expect(await rem(po)).toEqual({ r: '6.000', x: '4.000' });
    await receive(po, pl, 4);
    expect(await rem(po)).toEqual({ r: '10.000', x: '0.000' });
  });

  /** Confirmed invoice of the whole receipt line (qty pieces), then the posted return of `ret` pieces. Returns the return line id. */
  async function billAndReturn(r: { id: string; line: string }, qty: number, ret: number, ref: string) {
    const inv = await val<string>(L.as('magasin'),
      `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice'::app.payable_kind)::text AS v`,
      [uuid(), JSON.stringify({ supplier_id: L.p.supplier, supplier_ref: ref, invoice_date: DATE, total_centimes: qty * 1200, vat_centimes: qty * 200 }),
        JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, qty, line_total_centimes: qty * 1200, vat_centimes: qty * 200, vat_rate_bp: 2000, receipt_line_id: r.line }])]);
    await val<number>(L.as('admin'), 'SELECT app.confirm_supplier_invoice($1) AS v', [inv]);
    return { inv, rl: await sendBack(r.id, r.line, ret) };
  }
  /** A credit note of `qty` pieces linked to the return line, confirmed. */
  async function creditBack(inv: string, rl: string, qty: number, ref: string) {
    const cn = await val<string>(L.as('magasin'),
      `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'credit_note'::app.payable_kind)::text AS v`,
      [uuid(), JSON.stringify({ supplier_id: L.p.supplier, supplier_ref: ref, invoice_date: DATE, total_centimes: qty * 1200, vat_centimes: qty * 200, corrects_id: inv }),
        JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, line_total_centimes: qty * 1200, vat_centimes: qty * 200, vat_rate_bp: 2000, return_qty: qty }])]);
    const cnLine = (await admin<{ id: string }>('SELECT id::text FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [cn]))[0]!.id;
    await t.asUser(L.as('achats'), (q) => q('SELECT app.supplier_return_link_credit_note($1, $2::jsonb)', [cn, JSON.stringify([{ line_id: cnLine, supplier_return_line_id: rl }])]));
    await val<number>(L.as('admin'), 'SELECT app.confirm_supplier_invoice($1) AS v', [cn]);
  }
  const post = (receipt: string, yes?: boolean) =>
    val<number>(L.as('admin'), 'SELECT app.post_receipt_once($1, $2, $3) AS v', [uuid(), receipt, yes ?? false]);
  const draft = (po: string, pl: string, qty: number) =>
    val<string>(L.as('admin'), 'SELECT app.draft_receipt($1, $2, NULL, NULL, $3::jsonb, $4)::text AS v',
      [uuid(), L.p.supplier, JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, qty, po_line_id: pl }]), po]);

  it('a return covered by a confirmed credit note stays closed', async () => {
    const { po, pl } = await order(10);
    const r = await receive(po, pl, 10);
    const { inv, rl } = await billAndReturn(r, 10, 4, 'F-96');
    expect(await rem(po)).toEqual({ r: '6.000', x: '4.000' });
    await creditBack(inv, rl, 4, 'AV-96');
    expect(await rem(po)).toEqual({ r: '10.000', x: '0.000' });
  });

  it('(e) intended anomaly: replacement received, then the credit note confirmed -> 4 over ("Reçu en trop")', async () => {
    const { po, pl } = await order(10);
    const r = await receive(po, pl, 10);
    const { inv, rl } = await billAndReturn(r, 10, 4, 'F-96E');
    await receive(po, pl, 4); // replacement while the credit is pending: 4 reopened, nothing over
    expect(await rem(po)).toEqual({ r: '10.000', x: '0.000' });
    await creditBack(inv, rl, 4, 'AV-96E'); // the supplier also credits: user holds 10 but pays for 6
    expect(await rem(po)).toEqual({ r: '14.000', x: '-4.000' });
  });

  it('the over-receipt gate uses the same rule: after a credit-covered return a further receipt is an over-receipt', async () => {
    const { po, pl } = await order(10);
    const r = await receive(po, pl, 10);
    const { inv, rl } = await billAndReturn(r, 10, 4, 'F-96G');
    await creditBack(inv, rl, 4, 'AV-96G');
    const extra = await draft(po, pl, 1);
    await expect(post(extra)).rejects.toThrow('over_receipt_unconfirmed'); // nothing open: closed by the credit
    await post(extra, true);
    // an uncredited return keeps its replacement open: no question asked
    const o2 = await order(10);
    const r2 = await receive(o2.po, o2.pl, 10);
    await sendBack(r2.id, r2.line, 4);
    await post(await draft(o2.po, o2.pl, 4));
    expect(await rem(o2.po)).toEqual({ r: '10.000', x: '0.000' });
  });

  it('two receipt lines on one order line: one returned and credited, one returned not credited -> only the second reopens', async () => {
    const { po, pl } = await order(10);
    const a = await receive(po, pl, 5);
    const b = await receive(po, pl, 5);
    const x = await billAndReturn(a, 5, 2, 'F-96A');
    await creditBack(x.inv, x.rl, 2, 'AV-96A');
    await sendBack(b.id, b.line, 3);
    expect(await rem(po)).toEqual({ r: '7.000', x: '3.000' });
  });
});

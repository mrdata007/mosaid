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
  it('receive 10, return 4 for replacement -> 4 remaining; a receipt of 4 closes it again', async () => {
    const { po, pl } = await order(10);
    const r = await receive(po, pl, 10);
    expect(await rem(po)).toEqual({ r: '10.000', x: '0.000' });
    await sendBack(r.id, r.line, 4);
    expect(await rem(po)).toEqual({ r: '6.000', x: '4.000' });
    await receive(po, pl, 4);
    expect(await rem(po)).toEqual({ r: '10.000', x: '0.000' });
  });

  it('a return covered by a confirmed credit note stays closed', async () => {
    const { po, pl } = await order(10);
    const r = await receive(po, pl, 10);
    const inv = await val<string>(L.as('magasin'),
      `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice'::app.payable_kind)::text AS v`,
      [uuid(), JSON.stringify({ supplier_id: L.p.supplier, supplier_ref: 'F-96', invoice_date: DATE, total_centimes: 12000, vat_centimes: 2000 }),
        JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, qty: 10, line_total_centimes: 12000, vat_centimes: 2000, vat_rate_bp: 2000, receipt_line_id: r.line }])]);
    await val<number>(L.as('admin'), 'SELECT app.confirm_supplier_invoice($1) AS v', [inv]);
    const rl = await sendBack(r.id, r.line, 4);
    expect(await rem(po)).toEqual({ r: '6.000', x: '4.000' });
    const cn = await val<string>(L.as('magasin'),
      `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'credit_note'::app.payable_kind)::text AS v`,
      [uuid(), JSON.stringify({ supplier_id: L.p.supplier, supplier_ref: 'AV-96', invoice_date: DATE, total_centimes: 4800, vat_centimes: 800, corrects_id: inv }),
        JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, line_total_centimes: 4800, vat_centimes: 800, vat_rate_bp: 2000, return_qty: 4 }])]);
    const cnLine = (await admin<{ id: string }>('SELECT id::text FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [cn]))[0]!.id;
    await t.asUser(L.as('achats'), (q) => q('SELECT app.supplier_return_link_credit_note($1, $2::jsonb)', [cn, JSON.stringify([{ line_id: cnLine, supplier_return_line_id: rl }])]));
    await val<number>(L.as('admin'), 'SELECT app.confirm_supplier_invoice($1) AS v', [cn]);
    expect(await rem(po)).toEqual({ r: '10.000', x: '0.000' });
  });
});

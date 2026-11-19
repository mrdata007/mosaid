// 0120 (Gemini money/stock review, group A: sales side). One test per confirmed finding:
//   H1  credit note return_to only up to what was delivered minus what already came back; a posted
//       delivery note whose goods came back on a posted credit note cannot be cancelled.
//   H2  an item line of an order-linked invoice / delivery note must resolve to one line of that order.
//   H10 orders.close refused while an item line is invoiced above delivered; post on a cancelled order refused.
//   M1a a stored approved quote line lets ONE identical line skip the discount limit, not many.
//   M9a a full credit of a line made from a delivery in another unit nets its qty_base exactly.
// Amounts are test values only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let c: InvoicingCo;

async function val<T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(who, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
const json = (o: unknown) => JSON.stringify(o);

async function order(lines: object[]): Promise<{ id: string; lines: string[] }> {
  const id = await val<string>(c.as('ventes'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [c.p.customer, json(lines)]);
  const rows = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position', [id]));
  return { id, lines: rows.map((r) => r.id) };
}
const newNote = (o: { id: string } | null, lines: object[]) =>
  val<string>(c.as('ventes'), 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
    c.p.customer,
    json(lines),
    o?.id ?? null,
    c.cat.warehouse,
  ]);
async function deliver(o: { id: string }, lines: object[]): Promise<string> {
  const dn = await newNote(o, lines);
  await t.asUser(c.as('ventes'), (q) => q('SELECT app.post_delivery_note($1)', [dn]));
  return dn;
}
const cancelNote = (dn: string) => t.asUser(c.as('ventes'), (q) => q(`SELECT app.cancel_delivery_note($1, 'erreur')`, [dn]));
const draft = (o: { id: string } | null, lines: object[]) =>
  val<string>(c.as('ventes'), 'SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)::text AS v', [c.p.customer, json(lines), o?.id ?? null]);
const fromNotes = (ids: string[]) => val<string>(c.as('ventes'), 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [ids]);
const post = (id: string, loc: string | null = c.cat.warehouse) => t.asUser(c.as('office'), (q) => q('SELECT app.post_invoice($1, $2)', [id, loc]));
const credit = (inv: string, lines: object[]) =>
  val<string>(c.as('ventes'), 'SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [inv, json(lines)]);
const postCredit = (cn: string) => t.asUser(c.as('office'), (q) => q('SELECT app.post_credit_note($1)', [cn]));
const closeOrder = (o: { id: string }) => t.asUser(c.as('ventes'), (q) => q('SELECT app.close_sales_order($1)', [o.id]));
const linesOf = async (inv: string) =>
  (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [inv]))).map((r) => r.id);
const stockOf = async (item: string) =>
  (await t.asAdmin((q) => q<{ v: string }>('SELECT coalesce(sum(qty_base), 0)::numeric(14,3)::text AS v FROM stock_levels WHERE item_id = $1', [item])))[0]!.v;
type Fig = { delivered: string | null; invoiced: string };
const figures = async (line: string): Promise<Fig> =>
  (
    await t.asUser(c.as('ventes'), (q) =>
      q<Fig>(
        `SELECT delivered::numeric(14,3)::text AS delivered, invoiced::numeric(14,3)::text AS invoiced
           FROM app.order_line_invoicing(ARRAY[$1::uuid])`,
        [line],
      ),
    )
  )[0]!;

const chair = (qty: number, line?: string) => ({
  item_id: c.chair,
  qty,
  unit_price_centimes: 40000,
  vat_rate_bp: 2000,
  ...(line ? { sales_order_line_id: line } : {}),
});
const dnChair = (qty: number, line?: string) => ({ item_id: c.chair, qty, ...(line ? { sales_order_line_id: line } : {}) });

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Atelier Gemini A');
  await t.asUser(c.as('owner'), async (q) => {
    await q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 200, 7600000, 'test', NULL)`, [c.chair, c.cat.warehouse]);
    await q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 1000, 100000, 'test', NULL)`, [c.cat.screw, c.cat.warehouse]);
  });
  // The customer's first invoice needs the checker's text approval; done once here.
  const first = await draft(null, [{ description: 'Pose', qty: 1, unit_price_centimes: 10000, vat_rate_bp: 2000 }]);
  await approveInvoiceText(t, c, first);
  await post(first, null);
});
afterAll(async () => {
  await t.db.close();
});

describe('H1 credit notes: goods come back only up to what was delivered', () => {
  it("'order' invoice, nothing delivered: return_to -> over_credit, no stock; a credit without return passes", async () => {
    const o = await order([chair(5)]);
    const inv = await draft(o, [chair(5, o.lines[0])]);
    await post(inv);
    const [il] = await linesOf(inv);
    const before = await stockOf(c.chair);
    await expect(credit(inv, [{ invoice_line_id: il, qty: 5, return_to: 'stock' }])).rejects.toThrow('over_credit');
    const cn = await credit(inv, [{ invoice_line_id: il, qty: 1 }]);
    await postCredit(cn);
    expect(await stockOf(c.chair)).toBe(before);
  });

  it('2 of 5 delivered: return 2 passes (+2), one more -> over_credit', async () => {
    const o = await order([chair(5)]);
    await deliver(o, [dnChair(2, o.lines[0])]);
    const inv = await draft(o, [chair(5, o.lines[0])]);
    await post(inv);
    const [il] = await linesOf(inv);
    const before = Number(await stockOf(c.chair));
    const cn = await credit(inv, [{ invoice_line_id: il, qty: 2, return_to: 'stock' }]);
    await postCredit(cn);
    expect(Number(await stockOf(c.chair))).toBe(before + 2);
    await expect(credit(inv, [{ invoice_line_id: il, qty: 1, return_to: 'stock' }])).rejects.toThrow('over_credit');
  });

  it('a draft return counts at create; the cap is checked again at post (the note was cancelled meanwhile)', async () => {
    const o = await order([chair(2)]);
    const dn = await deliver(o, [dnChair(2, o.lines[0])]);
    const inv = await draft(o, [chair(2, o.lines[0])]);
    await post(inv);
    const [il] = await linesOf(inv);
    const cn = await credit(inv, [{ invoice_line_id: il, qty: 2, return_to: 'stock' }]);
    await cancelNote(dn); // only a draft return: the note may still be cancelled
    await expect(postCredit(cn)).rejects.toThrow('over_credit');
  });

  it('H1d: a note whose goods came back on a posted credit note cannot be cancelled (document_linked), stock unchanged', async () => {
    const o = await order([chair(3)]);
    const dn = await deliver(o, [dnChair(3, o.lines[0])]);
    const inv = await draft(o, [chair(3, o.lines[0])]);
    await post(inv);
    const [il] = await linesOf(inv);
    const cn = await credit(inv, [{ invoice_line_id: il, qty: 3, return_to: 'stock' }]);
    await postCredit(cn);
    const before = await stockOf(c.chair);
    await expect(cancelNote(dn)).rejects.toThrow('document_linked');
    expect(await stockOf(c.chair)).toBe(before);
  });

  it('a draft return over the remaining delivered quantity is refused at create', async () => {
    const o = await order([chair(4)]);
    await deliver(o, [dnChair(2, o.lines[0])]);
    const inv = await draft(o, [chair(4, o.lines[0])]);
    await post(inv);
    const [il] = await linesOf(inv);
    await credit(inv, [{ invoice_line_id: il, qty: 2, return_to: 'stock' }]);
    await expect(credit(inv, [{ invoice_line_id: il, qty: 1, return_to: 'stock' }])).rejects.toThrow('over_credit');
  });

  it('invoice from delivery notes and counter sale: a full return still passes', async () => {
    const o = await order([chair(4)]);
    const dn = await deliver(o, [dnChair(4, o.lines[0])]);
    const inv = await fromNotes([dn]);
    await post(inv);
    const [il] = await linesOf(inv);
    await postCredit(await credit(inv, [{ invoice_line_id: il, qty: 4, return_to: 'stock' }]));

    const spot = await draft(null, [chair(2)]);
    await post(spot);
    const [sl] = await linesOf(spot);
    await postCredit(await credit(spot, [{ invoice_line_id: sl, qty: 2, return_to: 'stock' }]));
  });
});

describe('H2 order-linked lines must name (or match) one order line', () => {
  it('invoice: an item line without order line takes the only line of that item and counts in the ceiling', async () => {
    const o = await order([chair(10)]);
    const inv = await draft(o, [chair(10)]);
    const r = await t.asAdmin((q) => q<{ v: string | null }>('SELECT sales_order_line_id::text AS v FROM invoice_lines WHERE invoice_id = $1', [inv]));
    expect(r[0]!.v).toBe(o.lines[0]);
    await expect(draft(o, [chair(1, o.lines[0])])).rejects.toThrow('over_invoiced');
    expect((await figures(o.lines[0]!)).invoiced).toBe('10.000');
  });

  it('invoice: two lines of the item, or an item not on the order -> invalid_event (create and update)', async () => {
    const two = await order([chair(5), chair(5)]);
    await expect(draft(two, [chair(1)])).rejects.toThrow('invalid_event');
    const one = await order([chair(5)]);
    await expect(draft(one, [{ item_id: c.cat.screw, qty: 1, unit_price_centimes: 100, vat_rate_bp: 2000 }])).rejects.toThrow('invalid_event');
    const d = await draft(two, [chair(1, two.lines[0])]);
    await expect(t.asUser(c.as('ventes'), (q) => q('SELECT app.update_invoice_draft($1, NULL, $2::jsonb)', [d, json([chair(1)])]))).rejects.toThrow(
      'invalid_event',
    );
    // a service line may still go without an order line
    await draft(one, [{ description: 'Pose', qty: 1, unit_price_centimes: 100, vat_rate_bp: 2000 }]);
  });

  it('delivery note: two lines of the item, or an item not on the order -> invalid_event; the only line is matched', async () => {
    const two = await order([chair(5), chair(5)]);
    await expect(newNote(two, [dnChair(1)])).rejects.toThrow('invalid_event');
    const one = await order([chair(5)]);
    await expect(newNote(one, [{ item_id: c.cat.screw, qty: 1 }])).rejects.toThrow('invalid_event');
    const dn = await newNote(one, [dnChair(1)]);
    const r = await t.asAdmin((q) => q<{ v: string | null }>('SELECT sales_order_line_id::text AS v FROM delivery_note_lines WHERE delivery_note_id = $1', [dn]));
    expect(r[0]!.v).toBe(one.lines[0]);
  });

  it('post_invoice: an unlinked item line on an order is not delivered on that order (invalid_event, no note)', async () => {
    const o = await order([chair(5)]);
    const inv = await draft(o, [chair(5, o.lines[0])]);
    await t.asAdmin((q) => q('UPDATE invoice_lines SET sales_order_line_id = NULL WHERE invoice_id = $1', [inv]));
    await expect(post(inv)).rejects.toThrow('invalid_event');
    const n = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM delivery_notes WHERE sales_order_id = $1', [o.id]));
    expect(n[0]!.n).toBe(0);
  });
});

describe('H10 orders.close and invoices', () => {
  it('close refused while an item line is invoiced above delivered (over_invoiced); after a credit it closes', async () => {
    const o = await order([chair(5)]);
    await deliver(o, [dnChair(2, o.lines[0])]);
    const inv = await draft(o, [chair(5, o.lines[0])]);
    await post(inv);
    await expect(closeOrder(o)).rejects.toThrow('over_invoiced');
    const [il] = await linesOf(inv);
    await postCredit(await credit(inv, [{ invoice_line_id: il, qty: 3 }]));
    await closeOrder(o);
    expect(await figures(o.lines[0]!)).toEqual({ delivered: '2.000', invoiced: '2.000' });
  });

  it('a draft invoice above delivered blocks the close too; a service line does not', async () => {
    const o = await order([chair(3), { description: 'Pose', qty: 1, unit_price_centimes: 100, vat_rate_bp: 2000 }]);
    const d = await draft(o, [chair(3, o.lines[0])]);
    await expect(closeOrder(o)).rejects.toThrow('over_invoiced');
    await t.asUser(c.as('ventes'), (q) => q('SELECT app.cancel_draft_invoice($1)', [d]));
    await draft(o, [{ description: 'Pose', qty: 1, unit_price_centimes: 100, vat_rate_bp: 2000, sales_order_line_id: o.lines[1] }]);
    await closeOrder(o);
  });

  it('post_invoice on a cancelled order -> invalid_transition', async () => {
    const o = await order([chair(2)]);
    const inv = await draft(o, [chair(2, o.lines[0])]);
    await t.asAdmin((q) => q(`UPDATE sales_orders SET status = 'cancelled' WHERE id = $1`, [o.id]));
    await expect(post(inv)).rejects.toThrow('invalid_transition');
  });
});

describe('M1a quote edit: one stored approved line excuses one identical line only', () => {
  it('200 copies of a 50 % line written by the owner -> discount_over_limit for ventes; the single line still passes', async () => {
    const item = await val<string>(c.as('owner'), 'SELECT app.save_item($1::jsonb)::text AS v', [
      json({ name: 'Lampe', base_unit_id: c.cat.piece, sale_price_centimes: 1000, sale_vat_rate_bp: 2000 }),
    ]);
    const line = { item_id: item, qty: 1, unit_price_centimes: 500, vat_rate_bp: 2000 };
    const q = await val<string>(c.as('owner'), 'SELECT app.create_quote($1, $2::jsonb, NULL, NULL)::text AS v', [c.p.customer, json([line])]);
    const update = (lines: object[]) => t.asUser(c.as('ventes'), (x) => x('SELECT app.update_quote($1, $2::jsonb, NULL)', [q, json(lines)]));
    await expect(update(Array.from({ length: 200 }, () => line))).rejects.toThrow('discount_over_limit');
    await expect(update([line, line])).rejects.toThrow('discount_over_limit');
    await update([line]);
  });
});

describe('M9a credit note qty_base', () => {
  it('a full credit of a line made from a delivery in pieces (order in cartons of 12) nets qty_base to 0', async () => {
    const item = await val<string>(c.as('owner'), 'SELECT app.save_item($1::jsonb)::text AS v', [
      json({ name: 'Carreau', base_unit_id: c.cat.piece, packagings: [{ unit_id: c.cat.box, factor_to_base: 12, label: 'Carton de 12' }] }),
    ]);
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 100, 100000, 'test', NULL)`, [item, c.cat.warehouse]));
    const o = await order([{ item_id: item, unit_id: c.cat.box, qty: 1, unit_price_centimes: 12000, vat_rate_bp: 2000 }]);
    const dn = await deliver(o, [{ item_id: item, unit_id: c.cat.piece, qty: 1, sales_order_line_id: o.lines[0] }]);
    const inv = await fromNotes([dn]);
    await post(inv);
    const [il] = await linesOf(inv);
    const r = await t.asAdmin((q) => q<{ qty: string; qb: string }>('SELECT qty::text AS qty, qty_base::text AS qb FROM invoice_lines WHERE id = $1', [il]));
    expect(r[0]).toEqual({ qty: '0.083', qb: '1.000' });
    const cn = await credit(inv, [{ invoice_line_id: il, qty: 0.083, return_to: 'stock' }]);
    const cl = await t.asAdmin((q) => q<{ qb: string }>('SELECT qty_base::text AS qb FROM invoice_lines WHERE invoice_id = $1', [cn]));
    expect(cl[0]!.qb).toBe('1.000');
    await postCredit(cn);
    expect((await figures(o.lines[0]!)).invoiced).toBe('0.000');
  });

  it('QA-M4 a money-only credit of 1 on a line of qty 10000 / qty_base 1 passes (qty_base kept at the smallest step 0.001)', async () => {
    const item = await val<string>(c.as('owner'), 'SELECT app.save_item($1::jsonb)::text AS v', [
      json({ name: 'Rouleau', base_unit_id: c.cat.box, packagings: [{ unit_id: c.cat.piece, factor_to_base: 0.0001, label: 'Dix-millieme' }] }),
    ]);
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 5, 50000, 'test', NULL)`, [item, c.cat.warehouse]));
    const inv = await draft(null, [{ item_id: item, unit_id: c.cat.piece, qty: 10000, unit_price_centimes: 10, vat_rate_bp: 2000 }]);
    await post(inv);
    const [il] = await linesOf(inv);
    const r = await t.asAdmin((q) => q<{ qty: string; qb: string }>('SELECT qty::text AS qty, qty_base::text AS qb FROM invoice_lines WHERE id = $1', [il]));
    expect(r[0]).toEqual({ qty: '10000.000', qb: '1.000' });
    const cn = await credit(inv, [{ invoice_line_id: il, qty: 1 }]);
    const cl = await t.asAdmin((q) => q<{ qb: string }>('SELECT qty_base::text AS qb FROM invoice_lines WHERE invoice_id = $1', [cn]));
    expect(cl[0]!.qb).toBe('0.001');
    await postCredit(cn);
    // With a return the base quantity must be real: refused.
    await expect(credit(inv, [{ invoice_line_id: il, qty: 1, return_to: 'stock' }])).rejects.toThrow('invalid_quantity');
  });
});

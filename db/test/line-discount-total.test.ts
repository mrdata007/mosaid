// 0716-0717 GA-09 (trade swarm Grossiste Atlas, 2026-11-26): a discounted sales line is rounded once, on the
// line total, and the discount travels to the invoice and the credit note. Amounts are test values only.
//
// Hand-computed (HT mode, 20 % = 2000 bp, discount 6 % = 600 bp):
//   4 x 4,20 x 0,94 = 15,792 -> 15,79 (the old rule: 4 x round(4,20 x 0,94) = 4 x 3,95 = 15,80)
//   4 x 8,40 x 0,94 = 31,584 -> 31,58 (old: 4 x 7,90 = 31,60)
//   1 000 x 4,20 x 0,94 = 3 948,00 (old: 1 000 x 3,95 = 3 950,00)
//   VAT 20 % of 1579 = 315,8 -> 316; of 3158 = 631,6 -> 632; of 394800 = 78960.
//   a delivery of 2 of the 4: 2 x 4,20 x 0,94 = 7,896 -> 7,90.
//   TTC mode, 4 x 4,20 TTC at 6 %: ttc 1579, vat round(1579 x 2000 / 12000) = round(263,17) = 263, ht 1316.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, postInvoice, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let c: InvoicingCo;
let ttc: InvoicingCo;

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Grossiste Remise HT');
  ttc = await seedInvoicing(t, 'Grossiste Remise TTC');
  await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  await t.asUser(ttc.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(true)'));
  await t.asUser(c.as('owner'), (q) =>
    q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 5000, 1000000, 'test', NULL)`, [c.chair, c.cat.warehouse]),
  );
});
afterAll(async () => {
  await t.db.close();
});

async function val<T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
}
const json = (x: unknown) => JSON.stringify(x);
type Amounts = [number, number, number];
const amounts = async (sql: string, params: unknown[]): Promise<Amounts[]> =>
  (await t.asAdmin((q) => q<{ ht: string; vat: string; ttc: string }>(sql, params))).map((r) => [Number(r.ht), Number(r.vat), Number(r.ttc)]);
const header = async (table: 'quotes' | 'sales_orders' | 'invoices', id: string): Promise<Amounts> =>
  (await amounts(`SELECT ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc FROM ${table} WHERE id = $1`, [id]))[0]!;
const lines = (table: 'quote_lines' | 'sales_order_lines' | 'invoice_lines', col: string, id: string) =>
  amounts(`SELECT ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc FROM ${table} WHERE ${col} = $1 ORDER BY position`, [id]);
const discountOf = (id: string) =>
  t.asAdmin((q) =>
    q<{ l: string | null; d: number | null }>('SELECT list_price_centimes::text AS l, discount_bp AS d FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [id]),
  );

/** A typed discounted line: net = round(list x (1 - r)), as the server's net rule wants it. */
const disc = (co: InvoicingCo, qty: number, list: number, bp = 600) => ({
  item_id: co.chair,
  qty,
  unit_price_centimes: Math.round((list * (10000 - bp)) / 10000),
  list_price_centimes: list,
  discount_bp: bp,
  price_source: 'manual',
  vat_rate_bp: 2000,
});
const SWARM = (co: InvoicingCo) => [disc(co, 4, 420), disc(co, 4, 840), disc(co, 1000, 420)];

describe('0716 app._line_amounts with a list price and a discount', () => {
  const la = async (qty: number | string, unit: number, rate: number, incl: boolean, list: number | null, bp: number | null): Promise<Amounts> =>
    (
      await amounts('SELECT ht::text AS ht, vat::text AS vat, ttc::text AS ttc FROM app._line_amounts($1::numeric, $2, $3, $4, $5, $6)', [
        qty, unit, rate, incl, list, bp,
      ])
    )[0]!;
  const la4 = async (qty: number | string, unit: number, rate: number, incl: boolean): Promise<Amounts> =>
    (await amounts('SELECT ht::text AS ht, vat::text AS vat, ttc::text AS ttc FROM app._line_amounts($1::numeric, $2, $3, $4)', [qty, unit, rate, incl]))[0]!;

  it("the swarm's numbers: 15,79 / 31,58 / 3 948,00 (rounded once, on the line)", async () => {
    expect(await la(4, 395, 2000, false, 420, 600)).toEqual([1579, 316, 1895]);
    expect(await la(4, 790, 2000, false, 840, 600)).toEqual([3158, 632, 3790]);
    expect(await la(1000, 395, 2000, false, 420, 600)).toEqual([394800, 78960, 473760]);
  });

  it('TTC mode: the TTC line is rounded once, then the usual split', async () => {
    expect(await la(4, 395, 2000, true, 420, 600)).toEqual([1316, 263, 1579]);
  });

  it('0 % and 100 %', async () => {
    expect(await la(3, 420, 2000, false, 420, 0)).toEqual(await la4(3, 420, 2000, false));
    expect(await la(3, 0, 2000, false, 420, 10000)).toEqual([0, 0, 0]);
  });

  it('without a discount it is the 4-input function (table of cases)', async () => {
    const cases: [number | string, number, number, boolean][] = [
      [1, 0, 0, false], [4, 395, 2000, false], [4, 395, 2000, true], ['2.5', 1999, 1000, false], ['0.333', 12345, 2000, true],
      [1000, 395, 2000, false], ['7.125', 99, 1000, true], [12, 100000, 0, false],
    ];
    for (const [qty, unit, rate, incl] of cases) {
      const expected = await la4(qty, unit, rate, incl);
      expect(await la(qty, unit, rate, incl, null, null), `${qty} x ${unit}`).toEqual(expected);
      expect(await la(qty, unit, rate, incl, unit, 0), `${qty} x ${unit} at 0 %`).toEqual(expected);
      expect(await la(qty, unit, rate, incl, null, 500), `${qty} x ${unit} no list`).toEqual(expected);
    }
  });

  it('refuses what the 4-input function refuses', async () => {
    await expect(la(0, 395, 2000, false, 420, 600)).rejects.toThrow('invalid_quantity');
    await expect(la(1, -1, 2000, false, 420, 600)).rejects.toThrow('invalid_amount');
    await expect(la(1, 395, 10001, false, 420, 600)).rejects.toThrow('invalid_rate');
    await expect(la(1, 395, 2000, false, -1, 600)).rejects.toThrow('invalid_amount');
    await expect(la(1, 395, 2000, false, 420, 10001)).rejects.toThrow('invalid_event');
  });
});

describe('0716 quotes and orders follow the rule (the line_discount trigger)', () => {
  it('a quote: stored lines and header; quote -> order keeps them; editing the quantity re-totals', async () => {
    const owner = c.as('owner');
    const q = await val<string>(owner, 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, json(SWARM(c))]);
    // 0735 per-rate VAT: base 399537 -> round(399537 x 0.2) = 79907 (per-line 79908, diff -1 on largest line 394800 -> 78959).
    expect(await lines('quote_lines', 'quote_id', q)).toEqual([[1579, 316, 1895], [3158, 632, 3790], [394800, 78959, 473759]]);
    expect(await header('quotes', q)).toEqual([399537, 79907, 479444]);

    const o = await val<string>(owner, 'SELECT app.confirm_quote($1)::text AS v', [q]);
    expect(await lines('sales_order_lines', 'sales_order_id', o)).toEqual([[1579, 316, 1895], [3158, 632, 3790], [394800, 78959, 473759]]);
    expect(await header('sales_orders', o)).toEqual([399537, 79907, 479444]);

    const q2 = await val<string>(owner, 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, json([disc(c, 4, 420)])]);
    await t.asUser(owner, (x) => x('SELECT app.update_quote($1, $2::jsonb, NULL)', [q2, json([disc(c, 1000, 420)])]));
    expect(await lines('quote_lines', 'quote_id', q2)).toEqual([[394800, 78960, 473760]]);
    expect(await header('quotes', q2)).toEqual([394800, 78960, 473760]);
  });

  it('a direct order; a line without a discount keeps qty x unit price', async () => {
    const o = await val<string>(c.as('owner'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
      c.p.customer,
      json([...SWARM(c), { item_id: c.chair, qty: 3, unit_price_centimes: 333, price_source: 'manual', vat_rate_bp: 2000 }]),
    ]);
    // 0735 per-rate VAT: base 400536 -> round(400536 x 0.2) = 80107 (per-line 80108, diff -1 on largest line 394800 -> 78959).
    expect(await lines('sales_order_lines', 'sales_order_id', o)).toEqual([
      [1579, 316, 1895], [3158, 632, 3790], [394800, 78959, 473759], [999, 200, 1199],
    ]);
    expect(await header('sales_orders', o)).toEqual([400536, 80107, 480643]);
  });

  it('TTC mode: the order line is 13,16 / 2,63 / 15,79', async () => {
    const o = await val<string>(ttc.as('owner'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [ttc.p.customer, json([disc(ttc, 4, 420)])]);
    expect(await lines('sales_order_lines', 'sales_order_id', o)).toEqual([[1316, 263, 1579]]);
    expect(await header('sales_orders', o)).toEqual([1316, 263, 1579]);
  });

  it('a direct change of quantity on a stored discounted line is re-totalled by the trigger', async () => {
    const q = await val<string>(c.as('owner'), 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, json([disc(c, 4, 420)])]);
    await t.asAdmin((x) => x('UPDATE quote_lines SET qty = 1000 WHERE quote_id = $1', [q]));
    expect(await lines('quote_lines', 'quote_id', q)).toEqual([[394800, 78960, 473760]]);
  });
});

/** A posted delivery note for `qty` of the order line. */
async function deliver(order: string, orderLine: string, qty: number): Promise<string> {
  const owner = c.as('owner');
  const dn = await val<string>(owner, 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
    c.p.customer,
    json([{ item_id: c.chair, qty, sales_order_line_id: orderLine }]),
    order,
    c.cat.warehouse,
  ]);
  await t.asUser(owner, (q) => q('SELECT app.post_delivery_note($1)', [dn]));
  return dn;
}
async function orderOf(lns: object[]): Promise<{ order: string; lines: string[] }> {
  const order = await val<string>(c.as('owner'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [c.p.customer, json(lns)]);
  const ids = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position', [order]));
  return { order, lines: ids.map((r) => r.id) };
}
const fromNotes = (ids: string[]) => val<string>(c.as('owner'), 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [ids]);

describe('0717 invoices carry the discount', () => {
  it('invoice from a delivery: list price + 6 % kept, 15,79; it posts (post_invoice checks by the same rule)', async () => {
    const { order, lines: [ol] } = await orderOf([disc(c, 4, 420)]);
    const inv = await fromNotes([await deliver(order, ol!, 4)]);
    expect(await discountOf(inv)).toEqual([{ l: '420', d: 600 }]);
    expect(await lines('invoice_lines', 'invoice_id', inv)).toEqual([[1579, 316, 1895]]);
    expect(await header('invoices', inv)).toEqual([1579, 316, 1895]);
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, c.as('owner'), inv);
    expect(await header('invoices', inv)).toEqual([1579, 316, 1895]);
  });

  it('a partial delivery (2 of 4) is rounded on its own quantity: 7,90', async () => {
    const { order, lines: [ol] } = await orderOf([disc(c, 4, 420)]);
    const inv = await fromNotes([await deliver(order, ol!, 2)]);
    expect(await discountOf(inv)).toEqual([{ l: '420', d: 600 }]);
    expect(await lines('invoice_lines', 'invoice_id', inv)).toEqual([[790, 158, 948]]);
  });

  it('invoice typed from the order: same price and unit -> discount kept; a price typed otherwise -> a plain price', async () => {
    const { order, lines: [ol1, ol2] } = await orderOf([disc(c, 4, 420), disc(c, 4, 840)]);
    const inv = await val<string>(c.as('owner'), 'SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)::text AS v', [
      c.p.customer,
      json([
        { item_id: c.chair, qty: 4, unit_price_centimes: 395, vat_rate_bp: 2000, sales_order_line_id: ol1 },
        { item_id: c.chair, qty: 4, unit_price_centimes: 800, vat_rate_bp: 2000, sales_order_line_id: ol2 },
      ]),
      order,
    ]);
    expect(await discountOf(inv)).toEqual([{ l: '420', d: 600 }, { l: null, d: null }]);
    expect(await lines('invoice_lines', 'invoice_id', inv)).toEqual([[1579, 316, 1895], [3200, 640, 3840]]);
    expect(await header('invoices', inv)).toEqual([4779, 956, 5735]);
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, c.as('owner'), inv);
  });

  it('new-rule invoice: credit 1 of 4, then 3 of 4 -> the two sum exactly to the invoice line, and copy the discount', async () => {
    const { order, lines: [ol] } = await orderOf([disc(c, 4, 420)]);
    const inv = await fromNotes([await deliver(order, ol!, 4)]);
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, c.as('owner'), inv);
    const il = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
    const credit = (qty: number) =>
      val<string>(c.as('owner'), 'SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [inv, json([{ invoice_line_id: il, qty }])]);
    const a = await credit(1);
    // round(1 x 420 x 0,94) = round(394,8) = 395
    expect(await header('invoices', a)).toEqual([395, 79, 474]);
    expect(await discountOf(a)).toEqual([{ l: '420', d: 600 }]);
    await t.asUser(c.as('owner'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [a]));
    const b = await credit(3);
    expect(await header('invoices', b)).toEqual([1579 - 395, 316 - 79, 1895 - 474]);
    await t.asUser(c.as('owner'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [b]));
  });

  it('cancelling a credit-note draft re-prices the other draft by the new rule', async () => {
    const { order, lines: [ol] } = await orderOf([disc(c, 4, 420)]);
    const inv = await fromNotes([await deliver(order, ol!, 4)]);
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, c.as('owner'), inv);
    const il = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
    const credit = (qty: number) =>
      val<string>(c.as('owner'), 'SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [inv, json([{ invoice_line_id: il, qty }])]);
    const a = await credit(1);
    const b = await credit(2);
    // b next to a: amounts(3) - amounts(1) = round(1184,4) - 395 = 1184 - 395 = 789
    expect((await header('invoices', b))[0]).toBe(789);
    await t.asUser(c.as('owner'), (q) => q('SELECT app.cancel_draft_invoice($1)', [a]));
    // alone: round(2 x 420 x 0,94) = round(789,6) = 790
    expect(await header('invoices', b)).toEqual([790, 158, 948]);
  });
});

describe('0717 credit notes on new-rule lines: TTC mode and a fractional quantity (review N5)', () => {
  /** A posted invoice typed from a new order (same price and unit: the discount is kept), and its line id. */
  async function postedFromOrder(co: InvoicingCo, line: ReturnType<typeof disc>): Promise<{ inv: string; il: string }> {
    const owner = co.as('owner');
    const order = await val<string>(owner, 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [co.p.customer, json([line])]);
    const ol = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1', [order])))[0]!.id;
    const inv = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)::text AS v', [
      co.p.customer,
      json([{ item_id: co.chair, qty: line.qty, unit_price_centimes: line.unit_price_centimes, vat_rate_bp: 2000, sales_order_line_id: ol }]),
      order,
    ]);
    await approveInvoiceText(t, co, inv);
    await postInvoice(t, owner, inv);
    const il = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
    return { inv, il };
  }
  const creditOf = (co: InvoicingCo, inv: string, il: string, qty: number) =>
    val<string>(co.as('owner'), 'SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [inv, json([{ invoice_line_id: il, qty }])]);
  const post = (co: InvoicingCo, cn: string) => t.asUser(co.as('owner'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]));

  it('TTC: 4 x 4,20 TTC at 6 % (13,16 / 2,63 / 15,79); credit 1 then 3 -> the two sum exactly to the line', async () => {
    const { inv, il } = await postedFromOrder(ttc, disc(ttc, 4, 420));
    expect(await header('invoices', inv)).toEqual([1316, 263, 1579]);
    expect(await discountOf(inv)).toEqual([{ l: '420', d: 600 }]);
    const a = await creditOf(ttc, inv, il, 1);
    // TTC round(1 x 420 x 0,94) = 395, VAT round(395 x 2000 / 12000) = round(65,83) = 66, HT 329
    expect(await header('invoices', a)).toEqual([329, 66, 395]);
    await post(ttc, a);
    const b = await creditOf(ttc, inv, il, 3);
    expect(await header('invoices', b)).toEqual([1316 - 329, 263 - 66, 1579 - 395]);
    await post(ttc, b);
  });

  it('fractional quantity: 2,5 x 3,33 at 6 % = round(782,55) = 7,83; credit 1, 1, then 0,5 -> 3,13 + 3,13 + 1,57 = 7,83', async () => {
    const { inv, il } = await postedFromOrder(c, disc(c, 2.5, 333));
    expect(await header('invoices', inv)).toEqual([783, 157, 940]);
    // 1 -> round(313,02) = 313; 2 -> round(626,04) - 313 = 313; the last 0,5 completes the line: 783 - 626 = 157
    const parts: number[] = [];
    for (const qty of [1, 1, 0.5]) {
      const cn = await creditOf(c, inv, il, qty);
      parts.push((await header('invoices', cn))[0]);
      await post(c, cn);
    }
    expect(parts).toEqual([313, 313, 157]);
    expect(parts.reduce((x, y) => x + y, 0)).toBe(783);
  });
});

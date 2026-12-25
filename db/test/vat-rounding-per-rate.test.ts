// 0735-0737 W3-A4 (specs/w3a-money-2026-11-27.md Addendum A; accountant rule 4.3):
// VAT rounded once per rate on new quotes, sales orders, invoices and credit notes (EN 16931 BR-CO-17).
// Amounts are test values only.
//
// Hand-computed reference cases:
//   1. 3 lines of 10,02 HT at 20 %: per-line VAT 200 x 3 = 600; per-rate base 3006 -> round(601.2) = 601,
//      allocated [201, 200, 200], TTC 3607.
//   2. 3 lines of 0,33 HT at 20 %: per-line VAT 7 x 3 = 21; per-rate base 99 -> round(19.8) = 20,
//      allocated [6, 7, 7], TTC 119.
//   3. TTC mode S = 0,09 (3 lines of 0,03 TTC at 20 %): per-line VAT 1 x 3 = 3; per-rate
//      round(9 x 2000 / 12000) = round(1.5) = 2, base 7, lines (3,0,3), (2,1,3), (2,1,3).
//   4. 200 lines of 10,02 HT at 20 %: base 200400, per-rate VAT 40080 (per-line 40000, diff +80),
//      first 80 lines get 201, remaining 120 lines get 200.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, postInvoice, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let htCo: InvoicingCo;
let ttcCo: InvoicingCo;

beforeAll(async () => {
  t = await createTestDb();
  htCo = await seedInvoicing(t, 'Atlas Per-Rate HT');
  ttcCo = await seedInvoicing(t, 'Atlas Per-Rate TTC');
  await t.asUser(htCo.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  await t.asUser(ttcCo.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(true)'));
  for (const co of [htCo, ttcCo]) {
    await t.asAdmin((q) =>
      q(`INSERT INTO vat_rates (company_id, rate_bp, label) VALUES ($1, 1000, '10 %') ON CONFLICT (company_id, rate_bp) DO NOTHING`, [co.co.companyId]),
    );
    await t.asUser(co.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 5000, 1000000, 'test', NULL)`, [co.chair, co.cat.warehouse]),
    );
  }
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
const docLines = (table: 'quote_lines' | 'sales_order_lines' | 'invoice_lines', col: string, id: string) =>
  amounts(`SELECT ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc FROM ${table} WHERE ${col} = $1 ORDER BY position`, [id]);
const roundingOf = async (table: 'quotes' | 'sales_orders' | 'invoices', id: string): Promise<string> =>
  (await t.asAdmin((q) => q<{ v: string }>(`SELECT vat_rounding AS v FROM ${table} WHERE id = $1`, [id])))[0]!.v;

const line1002 = (desc = 'Article') => ({ description: desc, qty: 1, unit_price_centimes: 1002, vat_rate_bp: 2000 });
const line33 = (desc = 'Vis') => ({ description: desc, qty: 1, unit_price_centimes: 33, vat_rate_bp: 2000 });

describe('0735 per-rate VAT on quotes, sales orders and invoices', () => {
  it('3 lines of 10,02 HT at 20 % -> 6,01 VAT on new quote, order (direct & from quote) and invoice (typed & from delivery)', async () => {
    const owner = htCo.as('owner');
    const three = [line1002('A'), line1002('B'), line1002('C')];

    // Quote
    const qId = await val<string>(owner, 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [htCo.p.customer, json(three)]);
    expect(await roundingOf('quotes', qId)).toBe('rate');
    expect(await header('quotes', qId)).toEqual([3006, 601, 3607]);
    expect(await docLines('quote_lines', 'quote_id', qId)).toEqual([[1002, 201, 1203], [1002, 200, 1202], [1002, 200, 1202]]);

    // Order from quote
    const oFromQ = await val<string>(owner, 'SELECT app.confirm_quote($1)::text AS v', [qId]);
    expect(await roundingOf('sales_orders', oFromQ)).toBe('rate');
    expect(await header('sales_orders', oFromQ)).toEqual([3006, 601, 3607]);
    expect(await docLines('sales_order_lines', 'sales_order_id', oFromQ)).toEqual([[1002, 201, 1203], [1002, 200, 1202], [1002, 200, 1202]]);

    // Direct order with items -> delivery -> invoice
    const itemLines = [1, 2, 3].map((k) => ({ item_id: htCo.chair, description: `Item ${k}`, qty: 1, unit_price_centimes: 1002, price_source: 'manual', vat_rate_bp: 2000 }));
    const oDirect = await val<string>(owner, 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [htCo.p.customer, json(itemLines)]);
    expect(await roundingOf('sales_orders', oDirect)).toBe('rate');
    expect(await header('sales_orders', oDirect)).toEqual([3006, 601, 3607]);
    const ols = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position', [oDirect]));
    const dn = await val<string>(owner, 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
      htCo.p.customer, json(ols.map((ol) => ({ item_id: htCo.chair, qty: 1, sales_order_line_id: ol.id }))), oDirect, htCo.cat.warehouse,
    ]);
    await t.asUser(owner, (q) => q('SELECT app.post_delivery_note($1)', [dn]));
    const invDn = await val<string>(owner, 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [[dn]]);
    expect(await roundingOf('invoices', invDn)).toBe('rate');
    expect(await header('invoices', invDn)).toEqual([3006, 601, 3607]);
    expect(await docLines('invoice_lines', 'invoice_id', invDn)).toEqual([[1002, 201, 1203], [1002, 200, 1202], [1002, 200, 1202]]);
    await approveInvoiceText(t, htCo, invDn);
    await postInvoice(t, owner, invDn);
    expect(await header('invoices', invDn)).toEqual([3006, 601, 3607]);

    // Typed invoice
    const invTyped = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [htCo.p.customer, json(three)]);
    expect(await roundingOf('invoices', invTyped)).toBe('rate');
    expect(await header('invoices', invTyped)).toEqual([3006, 601, 3607]);
    await approveInvoiceText(t, htCo, invTyped);
    await postInvoice(t, owner, invTyped);
  });

  it('3 lines of 0,33 HT at 20 % -> base 0,99, VAT 0,20, lines 0,06 / 0,07 / 0,07, TTC 1,19', async () => {
    const owner = htCo.as('owner');
    const inv = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [htCo.p.customer, json([line33('1'), line33('2'), line33('3')])]);
    expect(await header('invoices', inv)).toEqual([99, 20, 119]);
    expect(await docLines('invoice_lines', 'invoice_id', inv)).toEqual([[33, 6, 39], [33, 7, 40], [33, 7, 40]]);
    await approveInvoiceText(t, htCo, inv);
    await postInvoice(t, owner, inv);
  });

  it('mixed rates (20 %, 10 %, 0 %) on one invoice: each rate obeys round(base x rate); invoice_vat_totals matches', async () => {
    const owner = htCo.as('owner');
    const lines = [
      // 20 %: 3 x 1002 = 3006 -> VAT 601 (per-line 600)
      { description: 'A1', qty: 1, unit_price_centimes: 1002, vat_rate_bp: 2000 },
      { description: 'A2', qty: 1, unit_price_centimes: 1002, vat_rate_bp: 2000 },
      { description: 'A3', qty: 1, unit_price_centimes: 1002, vat_rate_bp: 2000 },
      // 10 %: 3 x 105 = 315 -> round(31.5) = 32 (per-line 11 x 3 = 33, diff -1)
      { description: 'B1', qty: 1, unit_price_centimes: 105, vat_rate_bp: 1000 },
      { description: 'B2', qty: 1, unit_price_centimes: 105, vat_rate_bp: 1000 },
      { description: 'B3', qty: 1, unit_price_centimes: 105, vat_rate_bp: 1000 },
      // 0 %: 500 -> VAT 0
      { description: 'C1', qty: 1, unit_price_centimes: 500, vat_rate_bp: 0 },
    ];
    const inv = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [htCo.p.customer, json(lines)]);
    const zeroLine = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 AND vat_rate_bp = 0', [inv])))[0]!.id;
    await t.asUser(owner, (q) => q('SELECT app.update_invoice_draft($1, NULL, NULL, $2::jsonb)', [inv, json([{ line_id: zeroLine, article: '92', reference: 'Export 2026' }])]));
    expect(await header('invoices', inv)).toEqual([3006 + 315 + 500, 601 + 32, 3006 + 315 + 500 + 601 + 32]);
    const vt = await t.asUser(owner, (q) => q<{ r: number; h: string; v: string }>('SELECT vat_rate_bp AS r, ht_centimes::text AS h, vat_centimes::text AS v FROM invoice_vat_totals WHERE invoice_id = $1 ORDER BY vat_rate_bp', [inv]));
    expect(vt).toEqual([
      { r: 0, h: '500', v: '0' },
      { r: 1000, h: '315', v: '32' },
      { r: 2000, h: '3006', v: '601' },
    ]);
    await approveInvoiceText(t, htCo, inv);
    await postInvoice(t, owner, inv);
  });

  it('TTC mode: line TTC unchanged; S = 0,09 (3 x 0,03 TTC at 20 %) gives VAT 2, base 7, and posts cleanly', async () => {
    const owner = ttcCo.as('owner');
    const lines = [1, 2, 3].map((k) => ({ description: `T${k}`, qty: 1, unit_price_centimes: 3, vat_rate_bp: 2000 }));
    const inv = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [ttcCo.p.customer, json(lines)]);
    expect(await header('invoices', inv)).toEqual([7, 2, 9]);
    expect(await docLines('invoice_lines', 'invoice_id', inv)).toEqual([[3, 0, 3], [2, 1, 3], [2, 1, 3]]);
    await approveInvoiceText(t, ttcCo, inv);
    await postInvoice(t, owner, inv);
  });

  it('TTC mode discounted sales order preserves pre-allocated per-rate VAT through tg_line_discount', async () => {
    const owner = ttcCo.as('owner');
    // 3 lines of qty 4, list 420, discount 6 % -> each TTC = round(4 x 420 x 0.94) = 1579, init VAT = round(1579 x 2000/12000) = 263 (sum 789)
    // Per rate: S = 4737, VAT = round(4737 x 2000 / 12000) = round(789.5) = 790 (diff +1 on line 1 -> VAT 264, HT 1315)
    const dLine = { item_id: ttcCo.chair, qty: 4, unit_price_centimes: 395, list_price_centimes: 420, discount_bp: 600, price_source: 'manual', vat_rate_bp: 2000 };
    const order = await val<string>(owner, 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [ttcCo.p.customer, json([dLine, dLine, dLine])]);
    expect(await header('sales_orders', order)).toEqual([3947, 790, 4737]);
    expect(await docLines('sales_order_lines', 'sales_order_id', order)).toEqual([[1315, 264, 1579], [1316, 263, 1579], [1316, 263, 1579]]);
  });

  it('200-line invoice at one rate: sum(line VAT) = round(base x rate), every line within 1 centime, posts cleanly', async () => {
    const owner = htCo.as('owner');
    const lines = Array.from({ length: 200 }, (_, i) => line1002(`L${i + 1}`));
    const inv = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [htCo.p.customer, json(lines)]);
    // Base = 200 * 1002 = 200400; VAT = round(200400 * 0.2) = 40080 (per-line would be 40000 -> diff +80)
    expect(await header('invoices', inv)).toEqual([200400, 40080, 240480]);
    const rows = await docLines('invoice_lines', 'invoice_id', inv);
    expect(rows.length).toBe(200);
    expect(rows.slice(0, 80).every(([, vat]) => vat === 201)).toBe(true);
    expect(rows.slice(80).every(([, vat]) => vat === 200)).toBe(true);
    await approveInvoiceText(t, htCo, inv);
    await postInvoice(t, owner, inv);
  });

  it('0736 post_invoice refuses totals_mismatch when a rate-mode draft has tampered VAT', async () => {
    const owner = htCo.as('owner');
    const inv = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [htCo.p.customer, json([line1002('A'), line1002('B'), line1002('C')])]);
    await approveInvoiceText(t, htCo, inv);
    // Tamper line 1 back to per-line 200 (sum 600 instead of 601)
    await t.asAdmin(async (q) => {
      await q('UPDATE invoice_lines SET vat_centimes = 200, ttc_centimes = 1202 WHERE invoice_id = $1 AND position = 1', [inv]);
      await q('UPDATE invoices SET vat_centimes = 600, ttc_centimes = 3606 WHERE id = $1', [inv]);
    });
    await expect(postInvoice(t, owner, inv)).rejects.toThrow('totals_mismatch');

    // Tamper line 1 to 202 and line 2 to 199 (sum is still 601, but line 1 is 2 centimes away from 200!)
    await t.asAdmin(async (q) => {
      await q('UPDATE invoice_lines SET vat_centimes = 202, ttc_centimes = 1204 WHERE invoice_id = $1 AND position = 1', [inv]);
      await q('UPDATE invoice_lines SET vat_centimes = 199, ttc_centimes = 1201 WHERE invoice_id = $1 AND position = 2', [inv]);
      await q('UPDATE invoices SET vat_centimes = 601, ttc_centimes = 3607 WHERE id = $1', [inv]);
    });
    await expect(postInvoice(t, owner, inv)).rejects.toThrow('totals_mismatch');
  });
});

describe('0737 credit notes on rate-mode invoices (partial, full, TTC, cancel reprice)', () => {
  const credit = (co: InvoicingCo, inv: string, lines: { invoice_line_id: string; qty: number }[]) =>
    val<string>(co.as('owner'), 'SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [inv, json(lines)]);
  const postCn = (co: InvoicingCo, cn: string) => t.asUser(co.as('owner'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]));
  const cancelCn = (co: InvoicingCo, cn: string) => t.asUser(co.as('owner'), (q) => q('SELECT app.cancel_draft_invoice($1)', [cn]));

  it('full credit in one note nets 3 x 10,02 HT invoice to zero (6,01 VAT)', async () => {
    const owner = htCo.as('owner');
    const inv = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [htCo.p.customer, json([line1002('A'), line1002('B'), line1002('C')])]);
    await approveInvoiceText(t, htCo, inv);
    await postInvoice(t, owner, inv);
    const ils = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [inv]));

    const cn = await credit(htCo, inv, ils.map((x) => ({ invoice_line_id: x.id, qty: 1 })));
    expect(await roundingOf('invoices', cn)).toBe('rate');
    expect(await header('invoices', cn)).toEqual([3006, 601, 3607]);
    await postCn(htCo, cn);
  });

  it('partial credits across lines (10,02 HT x 3): Line 2 -> 200, Line 3 -> 201 (> line VAT 200!), Line 1 -> 200; all post and net to zero', async () => {
    const owner = htCo.as('owner');
    const inv = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [htCo.p.customer, json([line1002('A'), line1002('B'), line1002('C')])]);
    await approveInvoiceText(t, htCo, inv);
    await postInvoice(t, owner, inv);
    const ils = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [inv]));

    const cn1 = await credit(htCo, inv, [{ invoice_line_id: ils[1]!.id, qty: 1 }]);
    expect(await header('invoices', cn1)).toEqual([1002, 200, 1202]);
    await postCn(htCo, cn1);

    // Line 3 had allocated vat 200 on the invoice, but cumulative 2004 -> VAT 401 so this note carries 201!
    const cn2 = await credit(htCo, inv, [{ invoice_line_id: ils[2]!.id, qty: 1 }]);
    expect(await header('invoices', cn2)).toEqual([1002, 201, 1203]);
    await postCn(htCo, cn2);

    const cn3 = await credit(htCo, inv, [{ invoice_line_id: ils[0]!.id, qty: 1 }]);
    expect(await header('invoices', cn3)).toEqual([1002, 200, 1202]);
    await postCn(htCo, cn3);

    // Over-credit refused
    await expect(credit(htCo, inv, [{ invoice_line_id: ils[0]!.id, qty: 1 }])).rejects.toThrow('over_credit');
  });

  it('partial credits on 3 x 0,33 HT (line 1 had allocated VAT 6): crediting line 1 alone gives VAT 7 and posts; remaining two sum to 13 -> exact 20', async () => {
    const owner = htCo.as('owner');
    const inv = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [htCo.p.customer, json([line33('1'), line33('2'), line33('3')])]);
    await approveInvoiceText(t, htCo, inv);
    await postInvoice(t, owner, inv);
    const ils = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [inv]));

    const cn1 = await credit(htCo, inv, [{ invoice_line_id: ils[0]!.id, qty: 1 }]);
    expect(await header('invoices', cn1)).toEqual([33, 7, 40]);
    await postCn(htCo, cn1);

    const cn2 = await credit(htCo, inv, [{ invoice_line_id: ils[1]!.id, qty: 1 }, { invoice_line_id: ils[2]!.id, qty: 1 }]);
    expect(await header('invoices', cn2)).toEqual([66, 13, 79]);
    await postCn(htCo, cn2);
  });

  it('TTC partial credits on S = 0,09 (3 x 0,03 TTC): 3 notes post and sum to (7, 2, 9)', async () => {
    const owner = ttcCo.as('owner');
    const inv = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [ttcCo.p.customer, json([1, 2, 3].map((k) => ({ description: `T${k}`, qty: 1, unit_price_centimes: 3, vat_rate_bp: 2000 })))]);
    await approveInvoiceText(t, ttcCo, inv);
    await postInvoice(t, owner, inv);
    const ils = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [inv]));

    const sums: Amounts = [0, 0, 0];
    for (const il of ils) {
      const cn = await credit(ttcCo, inv, [{ invoice_line_id: il.id, qty: 1 }]);
      const h = await header('invoices', cn);
      sums[0] += h[0]; sums[1] += h[1]; sums[2] += h[2];
      await postCn(ttcCo, cn);
    }
    expect(sums).toEqual([7, 2, 9]);
  });

  it('cancelling a draft credit note reprices a later draft on a DIFFERENT line of the same rate', async () => {
    const owner = htCo.as('owner');
    const inv = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [htCo.p.customer, json([line1002('A'), line1002('B'), line1002('C')])]);
    await approveInvoiceText(t, htCo, inv);
    await postInvoice(t, owner, inv);
    const ils = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [inv]));

    const draftA = await credit(htCo, inv, [{ invoice_line_id: ils[0]!.id, qty: 1 }]);
    expect(await header('invoices', draftA)).toEqual([1002, 200, 1202]);
    // Draft B corrects line 2 (different line, same rate): cumulative 2004 -> VAT 401 -> B gets 201
    const draftB = await credit(htCo, inv, [{ invoice_line_id: ils[1]!.id, qty: 1 }]);
    expect(await header('invoices', draftB)).toEqual([1002, 201, 1203]);

    // Cancel Draft A -> Draft B is now alone at 20 % -> repriced back to 200!
    await cancelCn(htCo, draftA);
    expect(await header('invoices', draftB)).toEqual([1002, 200, 1202]);
    await postCn(htCo, draftB);

    // Remaining two lines credited together -> 2004 -> cumulative 3006 -> VAT 601 - 200 = 401
    const rest = await credit(htCo, inv, [{ invoice_line_id: ils[0]!.id, qty: 1 }, { invoice_line_id: ils[2]!.id, qty: 1 }]);
    expect(await header('invoices', rest)).toEqual([2004, 401, 2405]);
    await postCn(htCo, rest);
  });

  it('ledger entry of a new rate-mode invoice books the per-rate VAT (601 on base 3006) and balances', async () => {
    const co = await seedInvoicing(t, 'Atlas Per-Rate Ledger');
    const owner = co.as('owner');
    await t.asUser(owner, (q) => q('SELECT app.set_company_prices_include_vat(false)'));
    await t.asUser(owner, (q) => q(`SELECT app.set_company_cost_basis('ht')`));
    await t.asUser(owner, (q) => q(`SELECT app.ledger_activate('2026-01-01', true, false)`));

    const inv = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [co.p.customer, json([line1002('A'), line1002('B'), line1002('C')])]);
    await approveInvoiceText(t, co, inv);
    await postInvoice(t, owner, inv);

    const lines = await t.asAdmin((q) =>
      q<{ dr: string; cr: string; rate: number | null; base: string | null }>(
        `SELECT ll.debit_centimes::text AS dr, ll.credit_centimes::text AS cr, ll.vat_rate_bp AS rate, ll.vat_base_centimes::text AS base
           FROM ledger_lines ll
           JOIN ledger_entries le ON le.id = ll.entry_id
          WHERE le.source_type = 'invoice' AND le.source_id = $1`,
        [inv],
      ),
    );
    const totalDr = lines.reduce((s, x) => s + Number(x.dr), 0);
    const totalCr = lines.reduce((s, x) => s + Number(x.cr), 0);
    expect(totalDr).toBe(3607);
    expect(totalCr).toBe(3607);
    const vatLine = lines.find((x) => x.base !== null);
    expect(vatLine).toEqual({ dr: '0', cr: '601', rate: 2000, base: '3006' });
  });

  it('draft credit notes posted out of creation order (C, then A, then B) keep exact sums in HT and TTC', async () => {
    // HT: 3 x 10,02 at 20 % -> (3006, 601, 3607)
    const ownerHt = htCo.as('owner');
    const invHt = await val<string>(ownerHt, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [htCo.p.customer, json([line1002('A'), line1002('B'), line1002('C')])]);
    await approveInvoiceText(t, htCo, invHt);
    await postInvoice(t, ownerHt, invHt);
    const ilsHt = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [invHt]));

    const aHt = await credit(htCo, invHt, [{ invoice_line_id: ilsHt[0]!.id, qty: 1 }]);
    const bHt = await credit(htCo, invHt, [{ invoice_line_id: ilsHt[1]!.id, qty: 1 }]);
    const cHt = await credit(htCo, invHt, [{ invoice_line_id: ilsHt[2]!.id, qty: 1 }]);
    expect(await header('invoices', aHt)).toEqual([1002, 200, 1202]);
    expect(await header('invoices', bHt)).toEqual([1002, 201, 1203]);
    expect(await header('invoices', cHt)).toEqual([1002, 200, 1202]);

    // Post out of creation order: C, then A, then B
    await postCn(htCo, cHt);
    await postCn(htCo, aHt);
    await postCn(htCo, bHt);
    expect(await header('invoices', aHt)).toEqual([1002, 200, 1202]);
    expect(await header('invoices', bHt)).toEqual([1002, 201, 1203]);
    expect(await header('invoices', cHt)).toEqual([1002, 200, 1202]);

    // TTC: 3 x 0,03 at 20 % -> (7, 2, 9)
    const ownerTtc = ttcCo.as('owner');
    const invTtc = await val<string>(ownerTtc, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [
      ttcCo.p.customer, json([1, 2, 3].map((k) => ({ description: `T${k}`, qty: 1, unit_price_centimes: 3, vat_rate_bp: 2000 }))),
    ]);
    await approveInvoiceText(t, ttcCo, invTtc);
    await postInvoice(t, ownerTtc, invTtc);
    const ilsTtc = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [invTtc]));

    const aTtc = await credit(ttcCo, invTtc, [{ invoice_line_id: ilsTtc[0]!.id, qty: 1 }]);
    const bTtc = await credit(ttcCo, invTtc, [{ invoice_line_id: ilsTtc[1]!.id, qty: 1 }]);
    const cTtc = await credit(ttcCo, invTtc, [{ invoice_line_id: ilsTtc[2]!.id, qty: 1 }]);
    // Post out of creation order: C, then A, then B
    await postCn(ttcCo, cTtc);
    await postCn(ttcCo, aTtc);
    await postCn(ttcCo, bTtc);
    const tot = [aTtc, bTtc, cTtc];
    const sumTtc: Amounts = [0, 0, 0];
    for (const id of tot) {
      const h = await header('invoices', id);
      sumTtc[0] += h[0]; sumTtc[1] += h[1]; sumTtc[2] += h[2];
    }
    expect(sumTtc).toEqual([7, 2, 9]);
  });

  it('mixed-rate and discounted TTC credit notes (partial then remaining) net to zero at every rate', async () => {
    const owner = ttcCo.as('owner');
    const discLine = (qty: number, list: number, bp: number, rate: number) => ({
      item_id: ttcCo.chair,
      qty,
      unit_price_centimes: Math.round((list * (10000 - bp)) / 10000),
      list_price_centimes: list,
      discount_bp: bp,
      price_source: 'manual',
      vat_rate_bp: rate,
    });
    const orderLines = [
      discLine(4, 420, 600, 2000), // TTC round(4 x 420 x 0.94) = 1579
      discLine(4, 420, 600, 2000), // TTC 1579 -> S=3158, VAT round(3158x2000/12000)=526, HT=2632
      discLine(3, 510, 500, 1000), // TTC round(3 x 510 x 0.95) = 1454
      discLine(3, 510, 500, 1000), // TTC 1454 -> S=2908, VAT round(2908x1000/11000)=264, HT=2644
      discLine(2, 500, 1000, 0),   // TTC 900, VAT 0, HT 900
    ];
    const order = await val<string>(owner, 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [ttcCo.p.customer, json(orderLines)]);
    const ols = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position', [order]));
    const inv = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)::text AS v', [
      ttcCo.p.customer,
      json(orderLines.map((l, idx) => ({ item_id: l.item_id, qty: l.qty, unit_price_centimes: l.unit_price_centimes, vat_rate_bp: l.vat_rate_bp, sales_order_line_id: ols[idx]!.id }))),
      order,
    ]);
    const zeroLine = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 AND vat_rate_bp = 0', [inv])))[0]!.id;
    await t.asUser(owner, (q) => q('SELECT app.update_invoice_draft($1, NULL, NULL, $2::jsonb)', [inv, json([{ line_id: zeroLine, article: '92', reference: 'Export TTC' }])]));
    await approveInvoiceText(t, ttcCo, inv);
    await postInvoice(t, owner, inv);

    const invByRate = await t.asAdmin((q) =>
      q<{ r: number; ht: string; vat: string; ttc: string }>(
        'SELECT vat_rate_bp AS r, sum(ht_centimes)::text AS ht, sum(vat_centimes)::text AS vat, sum(ttc_centimes)::text AS ttc FROM invoice_lines WHERE invoice_id = $1 GROUP BY vat_rate_bp ORDER BY vat_rate_bp',
        [inv],
      ),
    );
    expect(invByRate).toEqual([
      { r: 0, ht: '900', vat: '0', ttc: '900' },
      { r: 1000, ht: '2644', vat: '264', ttc: '2908' },
      { r: 2000, ht: '2632', vat: '526', ttc: '3158' },
    ]);

    const ils = await t.asAdmin((q) => q<{ id: string; qty: string }>('SELECT id::text, qty::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [inv]));
    // Partial credit note 1: qty 1 of each line
    const cn1 = await credit(ttcCo, inv, ils.map((x) => ({ invoice_line_id: x.id, qty: 1 })));
    await postCn(ttcCo, cn1);
    // Remaining credit note 2: remaining qty of each line
    const cn2 = await credit(ttcCo, inv, ils.map((x) => ({ invoice_line_id: x.id, qty: Number(x.qty) - 1 })));
    await postCn(ttcCo, cn2);

    const creditedByRate = await t.asAdmin((q) =>
      q<{ r: number; ht: string; vat: string; ttc: string }>(
        `SELECT l.vat_rate_bp AS r, sum(l.ht_centimes)::text AS ht, sum(l.vat_centimes)::text AS vat, sum(l.ttc_centimes)::text AS ttc
           FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id
          WHERE i.corrects_invoice_id = $1 AND i.kind = 'credit_note' AND i.status = 'posted'
          GROUP BY l.vat_rate_bp ORDER BY l.vat_rate_bp`,
        [inv],
      ),
    );
    expect(creditedByRate).toEqual(invByRate);
  });

  it('app._credit_note_vat_allocate raises totals_mismatch instead of moving > 1 centime per line or dropping centimes', async () => {
    const owner = htCo.as('owner');
    const inv = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [htCo.p.customer, json([line1002('A'), line1002('B')])]);
    await approveInvoiceText(t, htCo, inv);
    await postInvoice(t, owner, inv);
    const ils = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [inv]));

    // Create two draft credit notes: cn1 (line 1) and cn2 (line 2).
    const cn1 = await credit(htCo, inv, [{ invoice_line_id: ils[0]!.id, qty: 1 }]);
    const cn2 = await credit(htCo, inv, [{ invoice_line_id: ils[1]!.id, qty: 1 }]);

    // Tamper cn1's VAT to 203 (leaving only inv_vat 401 - 203 = 198 for cn2's single line whose init_vat is 200 -> capped diff = -2 on 1 line!).
    // Single pass can move cn2's 1 line by at most 1 centime (200 -> 199), leaving 1 centime unplaced -> must raise totals_mismatch.
    await t.asAdmin(async (q) => {
      await q('UPDATE invoice_lines SET vat_centimes = 203, ttc_centimes = 1205 WHERE invoice_id = $1', [cn1]);
      await q('UPDATE invoices SET vat_centimes = 203, ttc_centimes = 1205 WHERE id = $1', [cn1]);
    });
    await expect(
      t.asAdmin((q) => q('SELECT app._credit_note_vat_allocate($1, $2, $3, false, NULL, NULL)', [htCo.co.companyId, cn2, inv])),
    ).rejects.toThrow('totals_mismatch');
  });
});

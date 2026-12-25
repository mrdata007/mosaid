// 0735-0737 W3-A4, frozen history: documents created BEFORE 0735 keep vat_rounding = 'line'
// (including posted invoices, pre-0735 drafts posted/edited later, and credit notes on pre-0735 invoices).
// 3 lines of 10,02 HT at 20 %: 6,00 stays on old invoices; 6,01 on new invoices after 0735.
// Amounts are test values only.
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrate } from '../src/migrate.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, postInvoice, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
const staged = mkdtempSync(join(tmpdir(), 'mosaid-w3a4-frozen-'));
const stage = (name: string) => copyFileSync(join(MIGRATIONS_DIR, name), join(staged, name));

beforeAll(async () => {
  for (const name of readdirSync(MIGRATIONS_DIR)) {
    if (/^\d{4}_.*\.sql$/.test(name) && name.slice(0, 4) < '0735') stage(name);
  }
  t = await createTestDb(staged);
});
afterAll(async () => {
  await t?.db.close();
  rmSync(staged, { recursive: true, force: true });
});

async function val<T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
}
const json = (x: unknown) => JSON.stringify(x);
type Amounts = [number, number, number];
const header = async (table: 'quotes' | 'sales_orders' | 'invoices', id: string): Promise<Amounts> => {
  const r = (await t.asAdmin((q) =>
    q<{ ht: string; vat: string; ttc: string }>(`SELECT ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc FROM ${table} WHERE id = $1`, [id]),
  ))[0]!;
  return [Number(r.ht), Number(r.vat), Number(r.ttc)];
};
const snapshot = (id: string) =>
  t.asAdmin((q) =>
    q<{ s: unknown }>(
      `SELECT jsonb_build_object(
         'h', to_jsonb(i),
         'l', (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.position) FROM invoice_lines l WHERE l.invoice_id = i.id),
         'le', (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM ledger_entries e WHERE e.source_type = 'invoice' AND e.source_id = i.id),
         'll', (SELECT jsonb_agg(to_jsonb(ll) ORDER BY ll.line_no)
                  FROM ledger_lines ll JOIN ledger_entries e ON e.id = ll.entry_id
                 WHERE e.source_type = 'invoice' AND e.source_id = i.id)
       ) AS s
         FROM invoices i WHERE i.id = $1`,
      [id],
    ),
  );
const roundingOf = async (table: 'quotes' | 'sales_orders' | 'invoices', id: string): Promise<string> =>
  (await t.asAdmin((q) => q<{ v: string }>(`SELECT vat_rounding AS v FROM ${table} WHERE id = $1`, [id])))[0]!.v;

it('posted invoices (incl. ledger entry) and pre-0735 drafts/conversions keep 6,00 VAT; new chains get 6,01', async () => {
  const [top] = await t.db.query<{ version: string }>('SELECT max(version) AS version FROM schema_migrations');
  expect(top!.version < '0735').toBe(true);

  const c: InvoicingCo = await seedInvoicing(t, 'Grossiste Avant W3-A4');
  const owner = c.as('owner');
  await t.asUser(owner, (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  await t.asUser(owner, (q) => q(`SELECT app.set_company_cost_basis('ht')`));
  await t.asUser(owner, (q) => q(`SELECT app.ledger_activate('2026-01-01', true, false)`));
  await t.asUser(owner, (q) =>
    q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 100, 100000, 'test', NULL)`, [c.chair, c.cat.warehouse]),
  );

  const three = [
    { description: 'L1', qty: 1, unit_price_centimes: 1002, vat_rate_bp: 2000 },
    { description: 'L2', qty: 1, unit_price_centimes: 1002, vat_rate_bp: 2000 },
    { description: 'L3', qty: 1, unit_price_centimes: 1002, vat_rate_bp: 2000 },
  ];
  const threeItems = [1, 2, 3].map((k) => ({
    item_id: c.chair, description: `Item ${k}`, qty: 1, unit_price_centimes: 1002, price_source: 'manual', vat_rate_bp: 2000,
  }));

  // Before 0735: posted invoice (with ledger entry), draft invoice, draft quote, and item quote for conversion — all 3006 / 600 / 3606.
  const posted = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [c.p.customer, json(three)]);
  await approveInvoiceText(t, c, posted);
  await postInvoice(t, owner, posted);
  expect(await header('invoices', posted)).toEqual([3006, 600, 3606]);

  const oldDraftInv = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [c.p.customer, json(three)]);
  expect(await header('invoices', oldDraftInv)).toEqual([3006, 600, 3606]);

  const oldDraftQuote = await val<string>(owner, 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, json(three)]);
  expect(await header('quotes', oldDraftQuote)).toEqual([3006, 600, 3606]);

  // Two pre-0735 quotes to test conversion inheritance (quote -> order -> typed invoice / delivery invoice).
  const oldQuoteTyped = await val<string>(owner, 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, json(three)]);
  const oldQuoteDn = await val<string>(owner, 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, json(threeItems)]);
  expect(await header('quotes', oldQuoteTyped)).toEqual([3006, 600, 3606]);
  expect(await header('quotes', oldQuoteDn)).toEqual([3006, 600, 3606]);

  const before = (await snapshot(posted))[0]!.s as {
    h: Record<string, unknown>; l: Record<string, unknown>[]; le: Record<string, unknown>[]; ll: Record<string, unknown>[];
  };
  expect(before.le.length).toBe(1);
  expect(before.ll.length).toBeGreaterThan(0);

  // Apply 0735-0737 on top
  stage('0735_vat_rounding_per_rate.sql');
  stage('0736_post_invoice_per_rate.sql');
  stage('0737_credit_note_per_rate.sql');
  expect(await migrate(t.db, staged)).toEqual(['0735', '0736', '0737']);

  // 1. Posted invoice AND its ledger entry/lines are completely untouched (except new vat_rounding = 'line').
  const after = (await snapshot(posted))[0]!.s as {
    h: Record<string, unknown>; l: Record<string, unknown>[]; le: Record<string, unknown>[]; ll: Record<string, unknown>[];
  };
  const { vat_rounding: postedRounding, ...afterHeaderRest } = after.h;
  expect(postedRounding).toBe('line');
  expect(afterHeaderRest).toEqual(before.h);
  expect(after.l).toEqual(before.l);
  expect(after.le).toEqual(before.le);
  expect(after.ll).toEqual(before.ll);

  // 2. Draft invoice created before 0735 stays 'line' even if edited, and posts with 6,00 VAT.
  await t.asUser(owner, (q) => q('SELECT app.update_invoice_draft($1, NULL, $2::jsonb)', [oldDraftInv, json(three)]));
  expect(await header('invoices', oldDraftInv)).toEqual([3006, 600, 3606]);
  await approveInvoiceText(t, c, oldDraftInv);
  await postInvoice(t, owner, oldDraftInv);
  expect(await header('invoices', oldDraftInv)).toEqual([3006, 600, 3606]);

  // 3. Draft quote created before 0735 stays 'line' even when edited.
  await t.asUser(owner, (q) => q('SELECT app.update_quote($1, $2::jsonb, NULL)', [oldDraftQuote, json(three)]));
  expect(await header('quotes', oldDraftQuote)).toEqual([3006, 600, 3606]);

  // 4. Conversions inherit 'line' from pre-0735 quote -> order -> typed invoice AND delivery invoice.
  const oldOrderTyped = await val<string>(owner, 'SELECT app.confirm_quote($1)::text AS v', [oldQuoteTyped]);
  expect(await roundingOf('sales_orders', oldOrderTyped)).toBe('line');
  expect(await header('sales_orders', oldOrderTyped)).toEqual([3006, 600, 3606]);
  const oldOlsTyped = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position', [oldOrderTyped]));
  const invFromOldOrder = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)::text AS v', [
    c.p.customer,
    json(three.map((l, idx) => ({ ...l, sales_order_line_id: oldOlsTyped[idx]!.id }))),
    oldOrderTyped,
  ]);
  expect(await roundingOf('invoices', invFromOldOrder)).toBe('line');
  expect(await header('invoices', invFromOldOrder)).toEqual([3006, 600, 3606]);
  await approveInvoiceText(t, c, invFromOldOrder);
  await postInvoice(t, owner, invFromOldOrder);
  expect(await header('invoices', invFromOldOrder)).toEqual([3006, 600, 3606]);

  const oldOrderDn = await val<string>(owner, 'SELECT app.confirm_quote($1)::text AS v', [oldQuoteDn]);
  expect(await roundingOf('sales_orders', oldOrderDn)).toBe('line');
  expect(await header('sales_orders', oldOrderDn)).toEqual([3006, 600, 3606]);
  const oldOlsDn = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position', [oldOrderDn]));
  const oldDn = await val<string>(owner, 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
    c.p.customer, json(oldOlsDn.map((ol) => ({ item_id: c.chair, qty: 1, sales_order_line_id: ol.id }))), oldOrderDn, c.cat.warehouse,
  ]);
  await t.asUser(owner, (q) => q('SELECT app.post_delivery_note($1)', [oldDn]));
  const invFromOldDn = await val<string>(owner, 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [[oldDn]]);
  expect(await roundingOf('invoices', invFromOldDn)).toBe('line');
  expect(await header('invoices', invFromOldDn)).toEqual([3006, 600, 3606]);
  await approveInvoiceText(t, c, invFromOldDn);
  await postInvoice(t, owner, invFromOldDn);
  expect(await header('invoices', invFromOldDn)).toEqual([3006, 600, 3606]);

  // 5. Credit notes on the old posted invoice follow 'line' rounding and net it to zero (200 + 400 = 600).
  const ils = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [posted]));
  const cn1 = await val<string>(owner, 'SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [posted, json([{ invoice_line_id: ils[0]!.id, qty: 1 }])]);
  expect(await header('invoices', cn1)).toEqual([1002, 200, 1202]);
  await t.asUser(owner, (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn1]));

  const cn2 = await val<string>(owner, 'SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [
    posted, json([{ invoice_line_id: ils[1]!.id, qty: 1 }, { invoice_line_id: ils[2]!.id, qty: 1 }]),
  ]);
  expect(await header('invoices', cn2)).toEqual([2004, 400, 2404]);
  await t.asUser(owner, (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn2]));

  // 6. A NEW quote -> order -> delivery invoice created after 0735 is 'rate' (6,01 VAT) all along!
  const newQuote = await val<string>(owner, 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, json(threeItems)]);
  expect(await roundingOf('quotes', newQuote)).toBe('rate');
  expect(await header('quotes', newQuote)).toEqual([3006, 601, 3607]);
  const newOrder = await val<string>(owner, 'SELECT app.confirm_quote($1)::text AS v', [newQuote]);
  expect(await roundingOf('sales_orders', newOrder)).toBe('rate');
  expect(await header('sales_orders', newOrder)).toEqual([3006, 601, 3607]);
  const newOls = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position', [newOrder]));
  const newDn = await val<string>(owner, 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
    c.p.customer, json(newOls.map((ol) => ({ item_id: c.chair, qty: 1, sales_order_line_id: ol.id }))), newOrder, c.cat.warehouse,
  ]);
  await t.asUser(owner, (q) => q('SELECT app.post_delivery_note($1)', [newDn]));
  const invFromNewDn = await val<string>(owner, 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [[newDn]]);
  expect(await roundingOf('invoices', invFromNewDn)).toBe('rate');
  expect(await header('invoices', invFromNewDn)).toEqual([3006, 601, 3607]);
  await approveInvoiceText(t, c, invFromNewDn);
  await postInvoice(t, owner, invFromNewDn);

  // Mixing a 'line' order delivery note and a 'rate' order delivery note on one invoice -> invalid_event.
  const oldQuoteMix = await val<string>(owner, 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, json(threeItems)]);
  await t.asAdmin((q) => q(`UPDATE quotes SET vat_rounding = 'line' WHERE id = $1`, [oldQuoteMix]));
  const mixLineOrder = await val<string>(owner, 'SELECT app.confirm_quote($1)::text AS v', [oldQuoteMix]);
  const mixLineOl = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position LIMIT 1', [mixLineOrder])))[0]!.id;
  const dnLine = await val<string>(owner, 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
    c.p.customer, json([{ item_id: c.chair, qty: 1, sales_order_line_id: mixLineOl }]), mixLineOrder, c.cat.warehouse,
  ]);
  await t.asUser(owner, (q) => q('SELECT app.post_delivery_note($1)', [dnLine]));

  const mixRateOrder = await val<string>(owner, 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [c.p.customer, json(threeItems)]);
  const mixRateOl = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position LIMIT 1', [mixRateOrder])))[0]!.id;
  const dnRate = await val<string>(owner, 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
    c.p.customer, json([{ item_id: c.chair, qty: 1, sales_order_line_id: mixRateOl }]), mixRateOrder, c.cat.warehouse,
  ]);
  await t.asUser(owner, (q) => q('SELECT app.post_delivery_note($1)', [dnRate]));

  await expect(val<string>(owner, 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [[dnLine, dnRate]])).rejects.toThrow('invalid_event');
});

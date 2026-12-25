// 0716-0717 GA-09, frozen history: documents written BEFORE the migrations keep their figures. The database is
// built up to 0715, an invoice is posted with the old rule (4 x round(4,20 x 0,94) = 4 x 3,95 = 15,80, line
// discount_bp NULL on the invoice), then 0716-0717 are applied on top. Amounts are test values only.
//
// Old rule on that line (linear, net 395): credit 1 -> 395; credit 2 more -> amounts(3) - 395 = 1185 - 395 = 790.
// The new rule would give 1184 - 395 = 789 there, so 790 proves the old rule is kept for an old line.
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrate } from '../src/migrate.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, postInvoice, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
const staged = mkdtempSync(join(tmpdir(), 'mosaid-ga09-frozen-'));
const stage = (name: string) => copyFileSync(join(MIGRATIONS_DIR, name), join(staged, name));

beforeAll(async () => {
  for (const name of readdirSync(MIGRATIONS_DIR)) {
    if (/^\d{4}_.*\.sql$/.test(name) && name.slice(0, 4) < '0716') stage(name);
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
/** Every column of the invoice and its lines, as stored. */
const snapshot = (id: string) =>
  t.asAdmin((q) =>
    q<{ s: unknown }>(
      `SELECT jsonb_build_object('h', to_jsonb(i), 'l', (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.position) FROM invoice_lines l WHERE l.invoice_id = i.id)) AS s
         FROM invoices i WHERE i.id = $1`,
      [id],
    ),
  );

it('an invoice posted with the old figures is identical after 0716-0717; its credit notes and their cancel keep the old rule', async () => {
  const [top] = await t.db.query<{ version: string }>('SELECT max(version) AS version FROM schema_migrations');
  expect(top!.version < '0716').toBe(true);
  const c: InvoicingCo = await seedInvoicing(t, 'Grossiste Avant GA-09');
  const owner = c.as('owner');
  await t.asUser(owner, (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  await t.asUser(owner, (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 100, 100000, 'test', NULL)`, [c.chair, c.cat.warehouse]));
  const line = { item_id: c.chair, qty: 4, unit_price_centimes: 395, list_price_centimes: 420, discount_bp: 600, price_source: 'manual', vat_rate_bp: 2000 };

  // Before 0716: a quote, an order and its delivery invoice, all with 4 x 3,95.
  const quote = await val<string>(owner, 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, json([line])]);
  expect(await header('quotes', quote)).toEqual([1580, 316, 1896]);
  const deliveredOrder = async (): Promise<{ order: string; dn: string }> => {
    const order = await val<string>(owner, 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [c.p.customer, json([line])]);
    const ol = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1', [order])))[0]!.id;
    const dn = await val<string>(owner, 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
      c.p.customer, json([{ item_id: c.chair, qty: 4, sales_order_line_id: ol }]), order, c.cat.warehouse,
    ]);
    await t.asUser(owner, (q) => q('SELECT app.post_delivery_note($1)', [dn]));
    return { order, dn };
  };
  const posted = await (async () => {
    const { dn } = await deliveredOrder();
    const inv = await val<string>(owner, 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [[dn]]);
    await approveInvoiceText(t, c, inv);
    await postInvoice(t, owner, inv);
    return inv;
  })();
  expect(await header('invoices', posted)).toEqual([1580, 316, 1896]);
  // A draft invoice written before, posted after.
  const { dn: dn2 } = await deliveredOrder();
  const draft = await val<string>(owner, 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [[dn2]]);
  // An old order not yet delivered (invoiced after 0716).
  const { dn: dn3, order: oldOrder } = await deliveredOrder();
  const before = await snapshot(posted);
  const il = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [posted])))[0]!.id;
  const credit = (inv: string, lineId: string, qty: number) =>
    val<string>(owner, 'SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [inv, json([{ invoice_line_id: lineId, qty }])]);
  const cnBefore = await credit(posted, il, 1);
  expect(await header('invoices', cnBefore)).toEqual([395, 79, 474]);

  stage('0716_line_discount_total.sql');
  stage('0717_invoice_lines_discount.sql');
  expect(await migrate(t.db, staged)).toEqual(['0716', '0717']);

  // The posted invoice: every stored column identical (the new columns read NULL), the old quote too.
  const after = (await snapshot(posted))[0]!.s as { h: unknown; l: Record<string, unknown>[] };
  const was = before[0]!.s as { h: unknown; l: Record<string, unknown>[] };
  expect(after.h).toEqual(was.h);
  expect(after.l.map(({ list_price_centimes, discount_bp, ...rest }) => [list_price_centimes, discount_bp, rest])).toEqual(
    was.l.map((rest) => [null, null, rest]),
  );
  expect(await header('quotes', quote)).toEqual([1580, 316, 1896]);

  // Credit notes on the old line keep the old rule: 395 (draft made before), then 2 more = 790, the rest = 395.
  await t.asUser(owner, (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cnBefore]));
  const two = await credit(posted, il, 2);
  expect(await header('invoices', two)).toEqual([790, 158, 948]);
  // Cancelling a draft re-prices the other draft with the old rule.
  const three = await credit(posted, il, 1);
  expect(await header('invoices', three)).toEqual([395, 79, 474]);
  await t.asUser(owner, (q) => q('SELECT app.cancel_draft_invoice($1)', [two]));
  expect(await header('invoices', three)).toEqual([395, 79, 474]);
  await t.asUser(owner, (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [three]));
  const rest = await credit(posted, il, 2);
  expect(await header('invoices', rest)).toEqual([790, 158, 948]);
  await t.asUser(owner, (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [rest]));
  const sum = await t.asAdmin((q) =>
    q<{ ht: string }>(
      `SELECT sum(l.ht_centimes)::text AS ht FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id
        WHERE l.corrects_line_id = $1 AND i.status = 'posted'`,
      [il],
    ),
  );
  expect(sum[0]!.ht).toBe('1580');

  // A full credit note on another old posted invoice totals 15,80.
  const posted2 = draft;
  expect(await header('invoices', posted2)).toEqual([1580, 316, 1896]);
  // The draft written before 0716 (discount NULL, 15,80) still posts: the line check keeps the old rule for it.
  await approveInvoiceText(t, c, posted2);
  await postInvoice(t, owner, posted2);
  const il2 = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [posted2])))[0]!.id;
  const full = await credit(posted2, il2, 4);
  expect(await header('invoices', full)).toEqual([1580, 316, 1896]);

  // Accepted in the spec: an invoice made after 0716 from an old discounted order uses the new rule (15,79),
  // and the old order itself keeps its stored 15,80.
  const fresh = await val<string>(owner, 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [[dn3]]);
  expect(await header('invoices', fresh)).toEqual([1579, 316, 1895]);
  expect(await header('sales_orders', oldOrder)).toEqual([1580, 316, 1896]);
  // The old quote (15,80 stored) confirmed after 0716: the order is a new document, on the new rule.
  const fromOldQuote = await val<string>(owner, 'SELECT app.confirm_quote($1)::text AS v', [quote]);
  expect(await header('sales_orders', fromOldQuote)).toEqual([1579, 316, 1895]);
  expect(await header('quotes', quote)).toEqual([1580, 316, 1896]);
});

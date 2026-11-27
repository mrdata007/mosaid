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
      `SELECT jsonb_build_object('h', to_jsonb(i), 'l', (SELECT jsonb_agg(to_jsonb(l) ORDER BY l.position) FROM invoice_lines l WHERE l.invoice_id = i.id)) AS s
         FROM invoices i WHERE i.id = $1`,
      [id],
    ),
  );

it('posted invoices and pre-0735 drafts keep 6,00 VAT (line rounding); credit notes on them stay line-mode; new invoices get 6,01', async () => {
  const [top] = await t.db.query<{ version: string }>('SELECT max(version) AS version FROM schema_migrations');
  expect(top!.version < '0735').toBe(true);

  const c: InvoicingCo = await seedInvoicing(t, 'Grossiste Avant W3-A4');
  const owner = c.as('owner');
  await t.asUser(owner, (q) => q('SELECT app.set_company_prices_include_vat(false)'));

  const three = [
    { description: 'L1', qty: 1, unit_price_centimes: 1002, vat_rate_bp: 2000 },
    { description: 'L2', qty: 1, unit_price_centimes: 1002, vat_rate_bp: 2000 },
    { description: 'L3', qty: 1, unit_price_centimes: 1002, vat_rate_bp: 2000 },
  ];

  // Before 0735: posted invoice, draft invoice, draft quote — all 3006 / 600 / 3606.
  const posted = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [c.p.customer, json(three)]);
  await approveInvoiceText(t, c, posted);
  await postInvoice(t, owner, posted);
  expect(await header('invoices', posted)).toEqual([3006, 600, 3606]);

  const oldDraftInv = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [c.p.customer, json(three)]);
  expect(await header('invoices', oldDraftInv)).toEqual([3006, 600, 3606]);

  const oldDraftQuote = await val<string>(owner, 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [c.p.customer, json(three)]);
  expect(await header('quotes', oldDraftQuote)).toEqual([3006, 600, 3606]);

  const before = (await snapshot(posted))[0]!.s as { h: Record<string, unknown>; l: Record<string, unknown>[] };

  // Apply 0735-0737 on top
  stage('0735_vat_rounding_per_rate.sql');
  stage('0736_post_invoice_per_rate.sql');
  stage('0737_credit_note_per_rate.sql');
  expect(await migrate(t.db, staged)).toEqual(['0735', '0736', '0737']);

  // 1. Posted invoice is completely untouched (except new vat_rounding = 'line').
  const after = (await snapshot(posted))[0]!.s as { h: Record<string, unknown>; l: Record<string, unknown>[] };
  const { vat_rounding: postedRounding, ...afterHeaderRest } = after.h;
  expect(postedRounding).toBe('line');
  expect(afterHeaderRest).toEqual(before.h);
  expect(after.l).toEqual(before.l);

  // 2. Draft invoice created before 0735 stays 'line' even if edited, and posts with 6,00 VAT.
  await t.asUser(owner, (q) => q('SELECT app.update_invoice_draft($1, NULL, $2::jsonb)', [oldDraftInv, json(three)]));
  expect(await header('invoices', oldDraftInv)).toEqual([3006, 600, 3606]);
  await approveInvoiceText(t, c, oldDraftInv);
  await postInvoice(t, owner, oldDraftInv);
  expect(await header('invoices', oldDraftInv)).toEqual([3006, 600, 3606]);

  // 3. Draft quote created before 0735 stays 'line' even when edited.
  await t.asUser(owner, (q) => q('SELECT app.update_quote($1, $2::jsonb, NULL)', [oldDraftQuote, json(three)]));
  expect(await header('quotes', oldDraftQuote)).toEqual([3006, 600, 3606]);

  // 4. Credit notes on the old posted invoice follow 'line' rounding and net it to zero (200 + 400 = 600).
  const ils = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [posted]));
  const cn1 = await val<string>(owner, 'SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [posted, json([{ invoice_line_id: ils[0]!.id, qty: 1 }])]);
  expect(await header('invoices', cn1)).toEqual([1002, 200, 1202]);
  await t.asUser(owner, (q) => q('SELECT app.post_credit_note($1)', [cn1]));

  const cn2 = await val<string>(owner, 'SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [
    posted, json([{ invoice_line_id: ils[1]!.id, qty: 1 }, { invoice_line_id: ils[2]!.id, qty: 1 }]),
  ]);
  expect(await header('invoices', cn2)).toEqual([2004, 400, 2404]);
  await t.asUser(owner, (q) => q('SELECT app.post_credit_note($1)', [cn2]));

  // 5. A NEW invoice created after 0735 gets vat_rounding = 'rate' and 6,01 VAT!
  const fresh = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [c.p.customer, json(three)]);
  expect(await header('invoices', fresh)).toEqual([3006, 601, 3607]);
  await approveInvoiceText(t, c, fresh);
  await postInvoice(t, owner, fresh);
  expect(await header('invoices', fresh)).toEqual([3006, 601, 3607]);
});

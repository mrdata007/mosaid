// The totals the confirmation window shows before a draft is saved (web/src/apps/ventes/factures.draft.ts editedTotals) must be
// the ones app.save_invoice_draft then writes. This test makes the drafts, edits them for real and holds the figures to
// contract/test/invoice-draft-totals.json, which the web test reads (web/src/apps/ventes/__tests__/draft-totals.test.ts).
// After a deliberate change of the rules: WRITE_DRAFT_TOTALS=1 npx vitest run test/invoice-draft-totals.test.ts, then the web test.
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';
import { addZeroRateEvidence, approveInvoiceText, postInvoice, seedInvoicing } from './fixtures/invoicing.js';

const FILE = new URL('../../contract/test/invoice-draft-totals.json', import.meta.url);

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.db.close(); });

let seed = 20261225;
const pick = (from: number, to: number) => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return from + Math.floor((seed / 2147483648) * (to - from + 1));
};
const oneOf = <T>(xs: readonly T[]): T => xs[pick(0, xs.length - 1)]!;

interface Line { qty: number; price: number; rate: number; order?: number }
interface OrderLine { qty: number; price: number; rate: number; list?: number; bp?: number }
/** A saved line: quantity, unit price, rate, on an order line, deducts a deposit, list price, discount. */
type SavedLine = [string, number, number, 0 | 1, 0 | 1, number | null, number | null];
interface Case { kind: string; ttc: boolean; order: boolean; before: { totals: number[]; lines: SavedLine[] }; edit: [string, number, number, 0 | 1][]; saved: number[] }

const RATES = [2000, 2000, 1000];
const qty = () => (pick(0, 2) === 0 ? pick(1, 40) : pick(1, 40_000) / 1000);
const free = (): Line => ({ qty: qty(), price: pick(1, 90_000), rate: oneOf(RATES) });
/** A free line, or the same line with another quantity, price or rate (an order line keeps its rate). */
const change = (l: Line): Line => {
  const what = oneOf(['same', 'qty', 'price', 'rate']);
  if (what === 'same' || (what === 'rate' && l.order !== undefined)) return l;
  return what === 'qty' ? { ...l, qty: qty() } : what === 'price' ? { ...l, price: pick(1, 90_000) } : { ...l, rate: oneOf([2000, 1000]) };
};

it('the drafts edited and saved give the figures the confirmation window is held to', async () => {
  const cases: Case[] = [];
  for (const ttc of [false, true]) {
    const c = await seedInvoicing(t, `Totaux ${ttc}`);
    const owner = c.as('owner');
    const val = async (sql: string, args: unknown[]) => (await t.asUser(owner, (q) => q<{ v: string }>(sql, args)))[0]!.v;
    await t.asUser(owner, (q) => q('SELECT app.set_company_prices_include_vat($1)', [ttc]));
    const read = async (id: string) => {
      const [h] = await t.asAdmin((q) => q<{ v: number[] }>('SELECT jsonb_build_array(ht_centimes,vat_centimes,ttc_centimes) AS v FROM invoices WHERE id=$1', [id]));
      const lines = await t.asAdmin((q) => q<{ v: SavedLine }>(`SELECT jsonb_build_array(qty::text,unit_price_centimes,vat_rate_bp,(sales_order_line_id IS NOT NULL)::int,
        (deducts_invoice_id IS NOT NULL)::int,list_price_centimes,discount_bp) AS v FROM invoice_lines WHERE invoice_id=$1 ORDER BY position`, [id]));
      return { totals: h!.v, lines: lines.map((l) => l.v) };
    };
    const json = (lines: Line[], ids: string[]) => JSON.stringify(lines.map((l) => ({
      description: 'Pose', qty: l.qty, unit_price_centimes: l.price, vat_rate_bp: l.rate, ...(l.order === undefined ? {} : { sales_order_line_id: ids[l.order] }),
    })));
    const save = (id: string, lines: Line[], ids: string[]) => t.asUser(owner, (q) => q("SELECT app.save_invoice_draft($1,$2,'{}'::jsonb,$3::jsonb,NULL,NULL)", [randomUUID(), id, json(lines, ids)]));

    /** A draft, on an order or not (its deposit posted, in hundredths of a percent), edited then saved. */
    const run = async (kind: string, lines: Line[], edit: Line[], order?: { lines: OrderLine[]; deposit?: number }) => {
      let orderId: string | null = null;
      let ids: string[] = [];
      if (order) {
        orderId = await val('SELECT app.create_sales_order($1,$2::jsonb)::text AS v', [c.p.customer, JSON.stringify(order.lines.map((l) => ({
          description: 'Pose', qty: l.qty, unit_price_centimes: l.price, vat_rate_bp: l.rate, ...(l.bp ? { list_price_centimes: l.list, discount_bp: l.bp, price_source: 'manual' } : {}),
        })))]);
        ids = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id=$1 ORDER BY position', [orderId]))).map((x) => x.id);
        if (order.deposit) {
          const deposit = await val("SELECT app.create_deposit_invoice_once($1,$2,'percent',$3,NULL,NULL)::text AS v", [randomUUID(), orderId, order.deposit]);
          await addZeroRateEvidence(t, owner, deposit);
          await approveInvoiceText(t, c, deposit);
          await postInvoice(t, owner, deposit);
        }
      }
      const id = await val('SELECT app.create_invoice($1,$2::jsonb,NULL,NULL,$3)::text AS v', [c.p.customer, json(lines, ids), orderId]);
      if (kind === 'by line') {
        // a draft made before 0735: its VAT is rounded line by line
        await t.asAdmin((q) => q("UPDATE invoices SET vat_rounding='line' WHERE id=$1", [id]));
        await save(id, lines, ids);
      }
      const before = await read(id);
      await save(id, edit, ids);
      cases.push({ kind, ttc, order: orderId !== null, before, edit: edit.map((l) => [String(l.qty), l.price, l.rate, l.order === undefined ? 0 : 1]), saved: (await read(id)).totals });
    };

    // 10 pieces at 1 000,00 with a 30 % deposit, invoiced for more or for less than the draft had
    for (const [from, to] of [[1, 10], [10, 2], [10, 9], [4, 3]] as const) {
      const l = { price: 100_000, rate: 2000, order: 0 };
      await run('deposit', [{ ...l, qty: from }], [{ ...l, qty: to }], { lines: [{ qty: 10, price: 100_000, rate: 2000 }], deposit: 3000 });
    }
    // the net price is rounded, the amount is worked out from the price before discount
    for (const [list, bp, from, to] of [[420, 600, 4, 1000], [3333, 1000, 3, 300], [1999, 1500, 10, 500]] as const) {
      const l = { price: Math.round((list * (10_000 - bp)) / 10_000), rate: 2000, order: 0 };
      await run('discount', [{ ...l, qty: from }], [{ ...l, qty: to }], { lines: [{ qty: 1000, price: l.price, rate: 2000, list, bp }] });
    }
    for (let i = 0; i < 12; i++) {
      const lines: OrderLine[] = Array.from({ length: pick(1, 3) }, () => {
        const [list, bp] = [pick(100, 90_000), oneOf([0, 500, 1250, 3333])];
        return { qty: 1000, price: Math.round((list * (10_000 - bp)) / 10_000), rate: oneOf(RATES), ...(bp ? { list, bp } : {}) };
      });
      const start: Line[] = [...lines.map((l, order) => ({ qty: qty(), price: l.price, rate: l.rate, order })), ...(pick(0, 1) ? [free()] : [])];
      await run('order', start, start.map(change), { lines, ...(i % 3 === 0 ? { deposit: pick(5, 60) * 100 } : {}) });
    }
    for (let i = 0; i < 60; i++) {
      const start = Array.from({ length: pick(1, 5) }, free);
      const edit = start.map(change);
      if (pick(0, 3) === 0) edit.push(free());
      if (edit.length > 1 && pick(0, 3) === 0) edit.shift();
      await run(i % 4 === 0 ? 'by line' : 'free', start, edit);
    }
  }
  if (process.env.WRITE_DRAFT_TOTALS) writeFileSync(FILE, `[\n${cases.map((x) => JSON.stringify(x)).join(',\n')}\n]\n`);
  expect(cases).toEqual(JSON.parse(readFileSync(FILE, 'utf8')));
}, 300_000);

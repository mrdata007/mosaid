// 0675 (EPI-008, trade swarm Épicerie 2026-11-26): a cancelled credit-note draft no longer shapes the
// amounts of the other drafts; draft and posted amounts of a credit note are the same.
//
// Hand-computed (prices with VAT inside, 10 % = 1000 bp, the swarm's numbers):
//   invoice line "Huile d'Olive 1L" 2 at 8100 -> ttc 16200, vat round(16200 x 1000 / 11000) = round(1472.73) = 1473, ht 14727.
//   credit 1 bottle alone -> _line_amounts(1, 8100) = ttc 8100, vat round(736.36) = 736, ht 7364 (73,64 / 7,36).
//   the bottle that completes the line -> what remains: 14727 - 7364 = 7363, 1473 - 736 = 737 (73,63 / 7,37).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.db.close();
});

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(c, (q) => q<{ v: T }>(sql, params)))[0]!.v;
}
async function totals(id: string): Promise<[number, number, number]> {
  const r = (await t.asAdmin((q) => q<{ ht: string; vat: string; ttc: string }>(
    'SELECT ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc FROM invoices WHERE id = $1', [id])))[0]!;
  return [Number(r.ht), Number(r.vat), Number(r.ttc)];
}
async function lineTotals(id: string): Promise<[number, number, number]> {
  const r = (await t.asAdmin((q) => q<{ ht: string; vat: string; ttc: string }>(
    'SELECT sum(ht_centimes)::text AS ht, sum(vat_centimes)::text AS vat, sum(ttc_centimes)::text AS ttc FROM invoice_lines WHERE invoice_id = $1', [id])))[0]!;
  return [Number(r.ht), Number(r.vat), Number(r.ttc)];
}

let n = 0;
/** A posted invoice: 2 bottles of oil at 81,00 DH TTC, 10 %. */
async function oilInvoice(): Promise<{ c: InvoicingCo; inv: string; line: string }> {
  n += 1;
  const c = await seedInvoicing(t, `Epicerie ${n}`);
  await t.asAdmin((q) => q(`INSERT INTO vat_rates (company_id, rate_bp, label) VALUES ($1, 1000, '10 %') ON CONFLICT (company_id, rate_bp) DO NOTHING`, [c.co.companyId]));
  const inv = await createInvoice(t, c.as('office'), c.p.customer, [{ description: "Huile d'Olive 1L", qty: 2, unit_price_centimes: 8100, vat_rate_bp: 1000 }]);
  await approveInvoiceText(t, c, inv);
  await postInvoice(t, c.as('office'), inv);
  const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
  return { c, inv, line };
}
const credit = (c: InvoicingCo, inv: string, line: string, qty = 1) =>
  val<string>(c.as('office'), 'SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [inv, JSON.stringify([{ invoice_line_id: line, qty }])]);
const post = (c: InvoicingCo, cn: string) => val<number>(c.as('office'), 'SELECT app.post_credit_note_once(gen_random_uuid(), $1) AS v', [cn]);
const cancel = (c: InvoicingCo, cn: string) => t.asUser(c.as('office'), (q) => q('SELECT app.cancel_draft_invoice($1)', [cn]));

describe('0675 credit note amounts: draft = posted (EPI-008, 81,00 TTC at 10 %)', () => {
  it('the invoice line is 147,27 / 14,73 / 162,00', async () => {
    const { inv } = await oilInvoice();
    expect(await totals(inv)).toEqual([14727, 1473, 16200]);
  });

  it('one bottle credited: draft 73,64 / 7,36 / 81,00 and posted the same', async () => {
    const { c, inv, line } = await oilInvoice();
    const cn = await credit(c, inv, line);
    expect(await totals(cn)).toEqual([7364, 736, 8100]);
    await post(c, cn);
    expect(await totals(cn)).toEqual([7364, 736, 8100]);
  });

  it('swarm case: draft A, draft B made while A is open, A cancelled -> B re-priced 73,64 / 7,36 and posts so', async () => {
    const { c, inv, line } = await oilInvoice();
    const a = await credit(c, inv, line);
    expect(await totals(a)).toEqual([7364, 736, 8100]);
    const b = await credit(c, inv, line);
    // B completes the line next to A (0031 rule): the remainder
    expect(await totals(b)).toEqual([7363, 737, 8100]);
    await cancel(c, a);
    expect(await totals(b)).toEqual([7364, 736, 8100]);
    expect(await lineTotals(b)).toEqual([7364, 736, 8100]);
    await post(c, b);
    expect(await totals(b)).toEqual([7364, 736, 8100]);
    // the second bottle later takes what remains: the two posted notes add up to the invoice line
    const last = await credit(c, inv, line);
    expect(await totals(last)).toEqual([7363, 737, 8100]);
    await post(c, last);
    const sum = (await t.asAdmin((q) => q<{ ht: string; vat: string; ttc: string }>(
      `SELECT sum(l.ht_centimes)::text AS ht, sum(l.vat_centimes)::text AS vat, sum(l.ttc_centimes)::text AS ttc
         FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id WHERE l.corrects_line_id = $1 AND i.status = 'posted'`, [line])))[0]!;
    expect(sum).toEqual({ ht: '14727', vat: '1473', ttc: '16200' });
  });

  it('two drafts both posted (A not cancelled): unchanged 0031 behaviour, exact sum', async () => {
    const { c, inv, line } = await oilInvoice();
    const a = await credit(c, inv, line);
    const b = await credit(c, inv, line);
    await post(c, b);
    await post(c, a);
    expect(await totals(a)).toEqual([7364, 736, 8100]);
    expect(await totals(b)).toEqual([7363, 737, 8100]);
  });

  it('a draft created before the cancelled one is not touched; a posted note is never re-priced', async () => {
    const { c, inv, line } = await oilInvoice();
    const first = await credit(c, inv, line);
    await post(c, first);
    const second = await credit(c, inv, line);
    expect(await totals(second)).toEqual([7363, 737, 8100]);
    await cancel(c, second);
    expect(await totals(first)).toEqual([7364, 736, 8100]);
    const third = await credit(c, inv, line);
    expect(await totals(third)).toEqual([7363, 737, 8100]);
  });
});

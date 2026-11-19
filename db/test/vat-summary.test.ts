// Plan 3 Task 13: the monthly TVA summary — two NEUTRAL tables, no VAT regime encoded (design D7).
// Which one the company declares, and when purchase VAT is deductible, is [Verify with the
// accountant]; nothing here says so.
//   app.vat_summary(year, month): by document date. collected = posted invoices and credit notes
//   (credit notes negative) per line rate; deductible = confirmed supplier invoices, supplier credit
//   notes and expenses per printed rate (NULL when not known). Opening balances excluded.
//   app.vat_settled_summary(year, month): by the day money really moved (cash / transfer: paid_on;
//   cheque / LCN: the day it became cleared). VAT share of an allocation = round(allocation x
//   document VAT / document total); the allocation that finishes the document takes the remainder.
//   Expenses on their date.
// Test rate 2000 bp (test value only). Fixed past dates.
//
// Hand-computed:
//   invoice CHAIR 3 at 10000 -> 25000 / 5000; credit note 1 CHAIR -> 8333 / 1667.
//   supplier invoice 120000 / 20000 -> base 100000; expense 24000 / 4000 -> base 20000.
//   30000 invoice (VAT 5000) paid 15000 + 15000 -> round(15000 x 5000 / 30000) = 2500, then the rest 2500.
//   paid 10000 x 3 -> 1667, 1667, then the rest 5000 - 3334 = 1666.
//   supplier invoice 120000 / 20000 paid 60000 by transfer -> 10000.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, chairLine, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

let n = 0;
async function fresh(): Promise<InvoicingCo> {
  n += 1;
  const c = await seedInvoicing(t, `Atelier V${n}`);
  await t.asUser(c.as('owner'), (q) =>
    q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 10, 380000, 'test', NULL)`, [c.chair, c.cat.warehouse]),
  );
  return c;
}

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

async function postedInvoice(c: InvoicingCo, qty: number, price: number, date: string, first: boolean): Promise<string> {
  const id = await val<string>(c.as('office'), 'SELECT app.create_invoice($1, $2::jsonb, $3::date)::text AS v', [
    c.p.customer,
    JSON.stringify([chairLine(c, qty, price)]),
    date,
  ]);
  if (first) await approveInvoiceText(t, c, id);
  await t.asUser(c.as('office'), (q) => q('SELECT app.post_invoice($1, $2)', [id, c.cat.warehouse]));
  return id;
}

async function supplierInvoice(c: InvoicingCo, ref: string, date: string, total: number, vat: number, rate: number | null): Promise<string> {
  const admin = c.as('admin');
  const id = await val<string>(admin, `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb)::text AS v`, [
    crypto.randomUUID(),
    JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: ref, invoice_date: date, total_centimes: total, vat_centimes: vat }),
    JSON.stringify([{ description: 'Service', line_total_centimes: total, vat_centimes: vat, vat_rate_bp: rate }]),
  ]);
  await t.asUser(admin, (q) => q('SELECT app.confirm_supplier_invoice($1)', [id]));
  return id;
}

async function summary(c: UserCtx, year: number, month: number): Promise<[string, string, number | null, number, number][]> {
  const rows = await t.asUser(c, (q) =>
    q<{ side: string; source: string; rate: number | null; base: string; vat: string }>(
      `SELECT side, source, vat_rate_bp AS rate, base_ht_centimes::text AS base, vat_centimes::text AS vat
         FROM app.vat_summary($1, $2)`,
      [year, month],
    ),
  );
  return rows.map((r) => [r.side, r.source, r.rate, Number(r.base), Number(r.vat)]);
}

async function settled(c: UserCtx, year: number, month: number): Promise<[string, number][]> {
  const rows = await t.asUser(c, (q) =>
    q<{ side: string; vat: string }>('SELECT side, vat_centimes::text AS vat FROM app.vat_settled_summary($1, $2)', [year, month]),
  );
  return rows.map((r) => [r.side, Number(r.vat)]);
}


/**
 * 0130 (H5a): settled VAT counts an allocation from the day it was MADE, and a clearing from the day
 * it was RECORDED, at the earliest. These fixtures stand for entries typed on the payment day (and
 * status changes typed on their own day), so the allocations' created_at and the status history's
 * changed_at are moved back to those days (admin, triggers off for this one update). Call again after
 * a status change.
 */
async function typedOnPayDay(payment: string): Promise<void> {
  await t.asAdmin(async (q) => {
    await q('SET LOCAL session_replication_role = replica');
    await q(
      `UPDATE payment_allocations a SET created_at = (p.paid_on + time '12:00') AT TIME ZONE 'Africa/Casablanca'
         FROM payments p WHERE p.id = a.payment_id AND a.payment_id = $1`,
      [payment],
    );
    await q(
      `UPDATE payment_status_history SET changed_at = (on_day + time '12:00') AT TIME ZONE 'Africa/Casablanca' WHERE payment_id = $1`,
      [payment],
    );
  });
}

const payIn = async (c: InvoicingCo, method: string, amount: number, on: string, doc: string, o: { register?: string; instrument?: object } = {}): Promise<string> => {
  const id = await val<string>(
    c.as('office'),
    `SELECT app.record_customer_payment($1, $2::app.payment_method, $3, $4::date, $5::jsonb, $6, $7::jsonb)::text AS v`,
    [c.p.customer, method, amount, on, JSON.stringify(o.instrument ?? {}), o.register ?? null, JSON.stringify([{ document_id: doc, amount_centimes: amount }])],
  );
  await typedOnPayDay(id);
  return id;
};

describe('vat_summary (by document date)', () => {
  let c: InvoicingCo;

  beforeAll(async () => {
    c = await fresh();
    // Opening balances (customer and supplier) in March: they must appear nowhere.
    await t.asUser(c.as('office'), (q) => q(`SELECT app.set_customer_opening_balance($1, 250000, '2025-03-01')`, [c.p.customer]));
    await t.asUser(c.as('admin'), (q) => q(`SELECT app.set_supplier_opening_balance($1, 500000, '2025-03-01')`, [c.p.supplier]));
    const inv = await postedInvoice(c, 3, 10000, '2025-03-05', true);
    const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
    const cn = await val<string>(c.as('office'), `SELECT app.create_credit_note($1, $2::jsonb, '2025-03-20')::text AS v`, [
      inv,
      JSON.stringify([{ invoice_line_id: line, qty: 1 }]),
    ]);
    await t.asUser(c.as('office'), (q) => q('SELECT app.post_credit_note($1)', [cn]));
    await supplierInvoice(c, 'F-100', '2025-03-10', 120000, 20000, 2000);
    const e = await val<string>(c.as('driver'), `SELECT app.propose_expense($1, 'test/t.jpg', NULL, $2::jsonb)::text AS v`, [
      crypto.randomUUID(),
      JSON.stringify({ total_centimes: 24000, vat_centimes: 4000 }),
    ]);
    await t.asUser(c.as('admin'), (q) => q(`SELECT app.confirm_expense($1, '{"expense_date": "2025-03-12", "paid_from": "bank"}'::jsonb)`, [e]));
    // A rejected expense and a draft invoice in March count nowhere.
    const r = await val<string>(c.as('driver'), `SELECT app.propose_expense($1, 'test/t.jpg', NULL, '{"total_centimes": 999, "vat_centimes": 99}'::jsonb)::text AS v`, [
      crypto.randomUUID(),
    ]);
    await t.asUser(c.as('admin'), (q) => q('SELECT app.reject_expense($1)', [r]));
    await t.asUser(c.as('office'), (q) =>
      q(`SELECT app.create_invoice($1, $2::jsonb, '2025-03-25')`, [c.p.customer, JSON.stringify([chairLine(c, 1, 99900)])]),
    );
  });

  it('March 2025: invoice, credit note (negative), supplier invoice (rate 2000), expense (no rate); openings nowhere', async () => {
    expect(await summary(c.as('admin'), 2025, 3)).toEqual([
      ['collected', 'credit_note', 2000, -8333, -1667],
      ['collected', 'invoice', 2000, 25000, 5000],
      ['deductible', 'expense', null, 20000, 4000],
      ['deductible', 'supplier_invoice', 2000, 100000, 20000],
    ]);
  });

  it('February 2025 -> 0 rows; month 13 -> invalid_event', async () => {
    expect(await summary(c.as('admin'), 2025, 2)).toEqual([]);
    await expect(summary(c.as('admin'), 2025, 13)).rejects.toThrow('invalid_event');
    await expect(settled(c.as('admin'), 2025, 0)).rejects.toThrow('invalid_event');
  });

  it('a supplier credit note is deductible VAT given back (negative)', async () => {
    const admin = c.as('admin');
    const id = await val<string>(
      admin,
      `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'credit_note')::text AS v`,
      [
        crypto.randomUUID(),
        JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: 'AV-1', invoice_date: '2025-04-02', total_centimes: 1200, vat_centimes: 200 }),
        JSON.stringify([{ description: 'Remise', line_total_centimes: 1200, vat_centimes: 200, vat_rate_bp: 2000 }]),
      ],
    );
    await t.asUser(admin, (q) => q('SELECT app.confirm_supplier_invoice($1)', [id]));
    expect(await summary(admin, 2025, 4)).toEqual([['deductible', 'supplier_credit_note', 2000, -1000, -200]]);
  });
});

describe('vat_settled_summary (by the day money moved)', () => {
  it('30000 (VAT 5000) paid 15000 cash on 2025-04-05 + cheque 15000 received in April, cleared 2025-05-03 -> April 2500, May 2500', async () => {
    const c = await fresh();
    const reg = await val<string>(c.as('admin'), `SELECT app.create_cash_register('Caisse')::text AS v`);
    const inv = await postedInvoice(c, 3, 10000, '2025-04-01', true);
    await payIn(c, 'cash', 15000, '2025-04-05', inv, { register: reg });
    const ch = await payIn(c, 'cheque', 15000, '2025-04-20', inv, { instrument: { number: 'CH-1' } });
    expect(await settled(c.as('admin'), 2025, 4)).toEqual([['collected', 2500]]);
    expect(await settled(c.as('admin'), 2025, 5)).toEqual([]);
    await t.asUser(c.as('office'), (q) => q(`SELECT app.set_payment_status($1, 'cleared', '2025-05-03')`, [ch]));
    await typedOnPayDay(ch);
    expect(await settled(c.as('admin'), 2025, 4)).toEqual([['collected', 2500]]);
    expect(await settled(c.as('admin'), 2025, 5)).toEqual([['collected', 2500]]);
  });

  it('had the cheque bounced -> May has no row (April keeps its 2500)', async () => {
    const c = await fresh();
    const reg = await val<string>(c.as('admin'), `SELECT app.create_cash_register('Caisse')::text AS v`);
    const inv = await postedInvoice(c, 3, 10000, '2025-04-01', true);
    await payIn(c, 'cash', 15000, '2025-04-05', inv, { register: reg });
    const ch = await payIn(c, 'cheque', 15000, '2025-04-20', inv, { instrument: { number: 'CH-1' } });
    await t.asUser(c.as('office'), (q) => q(`SELECT app.set_payment_status($1, 'bounced', '2025-05-03')`, [ch]));
    expect(await settled(c.as('admin'), 2025, 5)).toEqual([]);
    expect(await settled(c.as('admin'), 2025, 4)).toEqual([['collected', 2500]]);
  });

  it('three payments of 10000 in June, July, August -> 1667, 1667, the rest 1666; supplier transfer and expense on the deductible side', async () => {
    const c = await fresh();
    const inv = await postedInvoice(c, 3, 10000, '2025-06-01', true);
    await payIn(c, 'transfer', 10000, '2025-06-30', inv);
    await payIn(c, 'transfer', 10000, '2025-07-01', inv);
    await payIn(c, 'transfer', 10000, '2025-08-01', inv);
    const sinv = await supplierInvoice(c, 'F-9', '2025-06-02', 120000, 20000, 2000);
    const sp = await val<string>(c.as('admin'), `SELECT app.record_supplier_payment($1, 'transfer', 60000, '2025-07-15', '{}'::jsonb, NULL, $2::jsonb)::text AS v`, [
      c.p.supplier,
      JSON.stringify([{ document_id: sinv, amount_centimes: 60000 }]),
    ]);
    await typedOnPayDay(sp);
    const e = await val<string>(c.as('driver'), `SELECT app.propose_expense($1, 'test/t.jpg', NULL, '{"total_centimes": 24000, "vat_centimes": 4000}'::jsonb)::text AS v`, [
      crypto.randomUUID(),
    ]);
    await t.asUser(c.as('admin'), (q) => q(`SELECT app.confirm_expense($1, '{"expense_date": "2025-08-20", "paid_from": "bank"}'::jsonb)`, [e]));
    expect(await settled(c.as('admin'), 2025, 6)).toEqual([['collected', 1667]]);
    expect(await settled(c.as('admin'), 2025, 7)).toEqual([
      ['collected', 1667],
      ['deductible', 10000],
    ]);
    expect(await settled(c.as('admin'), 2025, 8)).toEqual([
      ['collected', 1666],
      ['deductible', 4000],
    ]);
  });
});

describe('access', () => {
  it('office -> forbidden_role on both summaries; admin reads them', async () => {
    const c = await fresh();
    await expect(summary(c.as('office'), 2025, 3)).rejects.toThrow('forbidden_role');
    await expect(settled(c.as('office'), 2025, 3)).rejects.toThrow('forbidden_role');
    expect(await summary(c.as('admin'), 2025, 3)).toEqual([]);
  });

  it('set_role_permissions(X, {vat.view}) also returns sales.view, purchases.view, expenses.view and their own requirements', async () => {
    const C = await seedCompany(t, 'Atelier V roles');
    const owner: UserCtx = { userId: C.userIds.owner, companyId: C.companyId };
    const x = await val<string>(owner, `SELECT app.create_role('Comptable TVA')::text AS v`);
    const got = await val<string[]>(owner, `SELECT app.set_role_permissions($1, '{vat.view}') AS v`, [x]);
    expect(got).toEqual([
      'expenses.view',
      'partners.view',
      'purchase_prices.view',
      'purchases.view',
      'sale_prices.view',
      'sales.view',
      'vat.view',
    ]);
  });
});

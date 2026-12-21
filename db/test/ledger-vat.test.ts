// Ledger Task 13 (0241): VAT return, relevé des déductions, declaration, opening VAT, settings by period.
// Plan: docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md (Task 13 + D7). Made-up amounts, fixed past dates (2025), ledger on.
// Every case that posts documents ends with expectLedgerClean (blocking rows) unless a company holds opening items that were
// typed before the books start (no activation carry-in in these tests): those use expectLedgerCoreClean.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, expectLedgerClean, expectLedgerCoreClean, ledgerOn, lockPeriodForTest, type TestDb, type UserCtx } from '../src/testing.js';
import { approveTerms, createContract, priceLines, runDecompte, seedContractsCo, type ContractsCo } from './fixtures/contracts.js';
import { addZeroRateEvidence, approveInvoiceText, approveLegacyInvoiceText, createInvoice, postInvoice, postLegacyInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';
import { mapFixtureExpenseCategory } from './fixtures/ledger-expense.js';
import { useSeedCostBasis } from '../src/seed.js';

// S4: new companies are 'ht' (0727). This suite models an outside-VAT company, stock valued TTC: its pinned
// numbers include the VAT, so it seeds 'ttc' explicitly (the HT behaviour is in cost-basis-default.test.ts).
useSeedCostBasis('ttc');

let t: TestDb;

async function rows<T extends object>(sql: string, params: unknown[] = []): Promise<T[]> {
  return t.asAdmin((q) => q<T>(sql, params));
}
async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const r = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return r[0]!.v;
}

interface Co extends InvoicingCo {
  register: string;
  category: string;
}
const owner = (c: { as: (r: 'owner') => UserCtx }): UserCtx => c.as('owner');

let n = 0;
/** A company with invoicing, partners (supplier with ICE and IF), a cash box, an expense category and the ledger on. */
async function fresh(opts: { on?: boolean; settings?: object; basis?: 'ht' | 'ttc'; booksStart?: string } = {}): Promise<Co> {
  n += 1;
  const c = await seedInvoicing(t, `Atelier V${n}`);
  await rows('UPDATE companies SET prices_include_vat = false WHERE id = $1', [c.co.companyId]);
  if ((opts.basis ?? 'ht') === 'ht') await t.asUser(c.as('owner'), (q) => q(`SELECT app.set_company_cost_basis('ht')`));
  await rows(`UPDATE suppliers SET tax_id = '12345678' WHERE id = $1`, [c.p.supplier]);
  const register = await val<string>(c.as('admin'), `SELECT app.create_cash_register('Caisse')::text AS v`);
  const category = (
    await rows<{ id: string }>(`INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, 'Téléphone', 'icons/phone.svg') RETURNING id::text AS id`, [c.co.companyId])
  )[0]!.id;
  await mapFixtureExpenseCategory(t, c.as('owner'), category);
  if (opts.on !== false) await ledgerOn(t, c.co.companyId, opts.booksStart ?? '2025-01-01');
  if (opts.on !== false) await t.asUser(c.as('admin'), (q) => q(`SELECT app.post_cash_movement($1, 'opening', 100000000, $2::date)`, [register, opts.booksStart ?? '2025-01-01']));
  if (opts.settings) await saveSettings(c, opts.settings);
  return { ...c, register, category };
}

const saveSettings = (c: InvoicingCo, fields: object): Promise<unknown> =>
  t.asUser(owner(c), (q) => q('SELECT app.save_ledger_settings($1::jsonb)', [JSON.stringify(fields)]));

// ---- documents ------------------------------------------------------------------------------------------------------------
const postInv = async (c: InvoicingCo, lines: object[], date: string): Promise<string> => {
  const inv = await createInvoice(t, c.as('office'), c.p.customer, lines, date);
  await addZeroRateEvidence(t, c.as('office'), inv); // 0543 evidence on any 0 % line (default kind art. 92)
  await approveInvoiceText(t, c, inv);
  await postInvoice(t, c.as('office'), inv, c.cat.warehouse);
  return inv;
};
const rate10 = (price: number, desc = 'Pose'): object => serviceLine(price, desc, { vat_rate_bp: 1000 });
const rate0 = (price: number, desc = 'Export'): object => serviceLine(price, desc, { vat_rate_bp: 0 });

const instrument = (): string => JSON.stringify({ number: `N-${randomUUID().slice(0, 6)}`, bank_name: 'Banque Test' });
const custPay = (c: InvoicingCo, method: string, amount: number, on: string, opts: { box?: string | null; allocs?: object[]; instr?: string } = {}): Promise<string> =>
  val<string>(
    c.as('office'),
    `SELECT app.record_customer_payment($1, $2::app.payment_method, $3, $4::date, $5::jsonb, $6, $7::jsonb, NULL, NULL)::text AS v`,
    [c.p.customer, method, amount, on, opts.instr ?? (method === 'cheque' || method === 'lcn' ? instrument() : '{}'), opts.box ?? null, JSON.stringify(opts.allocs ?? [])],
  );
const suppPay = (c: InvoicingCo, method: string, amount: number, on: string, opts: { box?: string | null; allocs?: object[]; instr?: string } = {}): Promise<string> =>
  val<string>(
    c.as('admin'),
    `SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, $2::app.payment_method, $3, $4::date, $5::jsonb, $6, $7::jsonb)::text AS v`,
    [c.p.supplier, method, amount, on, opts.instr ?? (method === 'cheque' || method === 'lcn' ? instrument() : '{}'), opts.box ?? null, JSON.stringify(opts.allocs ?? [])],
  );
const setStatus = (c: InvoicingCo, payment: string, status: string, on: string, who: 'office' | 'admin' = 'office'): Promise<unknown> =>
  t.asUser(c.as(who), (q) => q(`SELECT app.set_payment_status($1, $2::app.payment_status, $3::date)`, [payment, status, on]));
const allocate = (c: InvoicingCo, payment: string, doc: string, amount: number, who: 'office' | 'admin' = 'office'): Promise<unknown> =>
  t.asUser(c.as(who), (q) => q('SELECT app.allocate_payment($1, $2, $3)', [payment, doc, amount]));

const propose = (c: Co, header: object, lines: object[], kind = 'invoice'): Promise<string> =>
  val<string>(c.as('achats'), `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, $4::app.payable_kind)::text AS v`, [
    randomUUID(),
    JSON.stringify(header),
    JSON.stringify(lines),
    kind,
  ]);
let refNo = 0;
const bill = async (c: Co, total: number, vat: number, date: string, lines?: object[], extra: object = {}): Promise<string> => {
  const header = { supplier_id: c.p.supplier, supplier_ref: `F-${(refNo += 1)}`, invoice_date: date, total_centimes: total, vat_centimes: vat, ...extra };
  const body = lines ?? [{ description: 'Sous-traitance', line_total_centimes: total, vat_centimes: vat, vat_rate_bp: 2000 }];
  const id = await propose(c, header, body);
  await val<number>(c.as('achats'), 'SELECT app.confirm_supplier_invoice($1) AS v', [id]);
  return id;
};
const expenseFields = (c: Co, extra: object = {}): object => ({
  total_centimes: 24000,
  vat_centimes: 4000,
  vat_rate_bp: 2000,
  expense_date: '2025-03-12',
  paid_from: 'cash',
  cash_register_id: c.register,
  category_id: c.category,
  supplier_id: c.p.supplier,
  ...extra,
});
const expense = async (c: Co, fields: object = {}): Promise<string> => {
  const id = await val<string>(c.as('driver'), 'SELECT app.propose_expense($1, $2, NULL, $3::jsonb)::text AS v', [randomUUID(), 'test/ticket.jpg', '{}']);
  await t.asUser(c.as('admin'), (q) => q('SELECT app.confirm_expense($1, $2::jsonb)', [id, JSON.stringify({ ...expenseFields(c), ...fields })]));
  return id;
};

// ---- the figures ----------------------------------------------------------------------------------------------------------
interface Fig {
  side: string;
  line: string;
  rate: number;
  base: string;
  vat: string;
  flag: string | null;
}
const figs = (c: InvoicingCo, year: number, period: number): Promise<Fig[]> =>
  t.asUser(owner(c), (q) =>
    q<Fig>(`SELECT side, line, vat_rate_bp AS rate, base_centimes::text AS base, vat_centimes::text AS vat, flag FROM app.ledger_vat_return($1, $2) ORDER BY side, line, vat_rate_bp`, [year, period]),
  );
const total = (f: Fig[], line: string): number => Number(f.find((x) => x.side === 'total' && x.line === line)?.vat ?? 0);
const lineVat = (f: Fig[], side: string, line: string, rate?: number): number =>
  f.filter((x) => x.side === side && x.line === line && (rate === undefined || x.rate === rate)).reduce((a, x) => a + Number(x.vat), 0);
const lineBase = (f: Fig[], side: string, line: string, rate?: number): number =>
  f.filter((x) => x.side === side && x.line === line && (rate === undefined || x.rate === rate)).reduce((a, x) => a + Number(x.base), 0);
const flagOf = (f: Fig[], side: string, line: string): string | null => f.find((x) => x.side === side && x.line === line)?.flag ?? null;
const declare = (c: InvoicingCo, year: number, period: number, ev = randomUUID()): Promise<string> =>
  val<string>(owner(c), 'SELECT app.declare_vat_return_once($1, $2, $3)::text AS v', [ev, year, period]);

interface Line {
  txt: string;
}
/** The settlement entry of a declared return, lines as `Dr 4455 25000`. */
async function settlement(c: InvoicingCo, returnId: string): Promise<{ date: string; journal: string; origin: string; lines: string[] }> {
  const e = (
    await rows<{ id: string; date: string; journal: string; origin: string }>(
      `SELECT e.id::text, e.entry_date::text AS date, j.code AS journal, e.origin
         FROM ledger_entries e JOIN ledger_journals j ON j.id = e.journal_id
        WHERE e.company_id = $1 AND e.source_type = 'vat_return' AND e.source_id = $2`,
      [c.co.companyId, returnId],
    )
  )[0]!;
  const l = await rows<{ dr: string; cr: string; code: string }>(
    `SELECT l.debit_centimes::text AS dr, l.credit_centimes::text AS cr, a.code FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id WHERE l.entry_id = $1`,
    [e.id],
  );
  return { date: e.date, journal: e.journal, origin: e.origin, lines: l.map((x) => (Number(x.dr) > 0 ? `Dr ${x.code} ${x.dr}` : `Cr ${x.code} ${x.cr}`)).sort() };
}
async function balance(c: InvoicingCo, code: string): Promise<number> {
  return Number(
    (
      await rows<{ n: string }>(
        `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS n FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id WHERE l.company_id = $1 AND a.code = $2`,
        [c.co.companyId, code],
      )
    )[0]!.n,
  );
}

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.db.close();
});

describe('regime debit', () => {
  it('March: invoices VAT 20000 (20 %) + 5000 (10 %), a bill with VAT 12000 paid in March -> collected 25000, deductible 12000, due 13000', async () => {
    const D = await fresh({ settings: { vat_regime: 'debit' } });
    await postInv(D, [serviceLine(100000)], '2025-03-05');
    await postInv(D, [rate10(50000)], '2025-03-06');
    const b = await bill(D, 72000, 12000, '2025-03-07');
    await suppPay(D, 'transfer', 72000, '2025-03-20', { allocs: [{ document_id: b, amount_centimes: 72000 }] });
    const f = await figs(D, 2025, 3);
    expect(lineVat(f, 'collected', 'sales', 2000)).toBe(20000);
    expect(lineVat(f, 'collected', 'sales', 1000)).toBe(5000);
    expect(total(f, 'collected')).toBe(25000);
    expect(total(f, 'deductible')).toBe(12000);
    expect(lineVat(f, 'deductible', 'charges', 2000)).toBe(12000);
    expect(total(f, 'due')).toBe(13000);
    expect(total(f, 'credit')).toBe(0);
    await expectLedgerClean(t, owner(D));
  });
});

describe('regime encaissement', () => {
  it('invoice 30000 (VAT 5000) paid 15000 cash in April and 15000 by cheque cleared in May: April 2500, May 2500', async () => {
    const E = await fresh();
    const inv = await postInv(E, [serviceLine(25000)], '2025-03-10'); // HT 25000 + VAT 5000
    expect(total(await figs(E, 2025, 3), 'collected')).toBe(0);
    const box = await val<string>(E.as('admin'), `SELECT app.create_cash_register('Caisse 2')::text AS v`);
    await t.asUser(E.as('admin'), (q) => q(`SELECT app.post_cash_movement($1, 'opening', 100000, '2025-01-06')`, [box]));
    await custPay(E, 'cash', 15000, '2025-04-10', { box, allocs: [{ document_id: inv, amount_centimes: 15000 }] });
    const chq = await custPay(E, 'cheque', 15000, '2025-04-20', { allocs: [{ document_id: inv, amount_centimes: 15000 }] });
    expect(total(await figs(E, 2025, 4), 'collected')).toBe(2500);
    await setStatus(E, chq, 'deposited', '2025-05-02');
    await setStatus(E, chq, 'cleared', '2025-05-05');
    expect(total(await figs(E, 2025, 4), 'collected')).toBe(2500);
    const may = await figs(E, 2025, 5);
    expect(total(may, 'collected')).toBe(2500);
    expect(lineVat(may, 'collected', 'sales', 2000)).toBe(2500);
    await expectLedgerClean(t, owner(E));
  });

  it('an invoice with two rates: the per-rate figures add up to vat_settled_summary, centime for centime', async () => {
    const E = await fresh();
    const inv = await postInv(E, [serviceLine(100000), rate10(50000)], '2025-03-10'); // VAT 20000 + 5000, TTC 175000
    await custPay(E, 'transfer', 100000, '2025-04-10', { allocs: [{ document_id: inv, amount_centimes: 100000 }] });
    await custPay(E, 'transfer', 75000, '2025-05-10', { allocs: [{ document_id: inv, amount_centimes: 75000 }] });
    for (const [m, expected] of [[4, 14286], [5, 10714]] as const) {
      const f = await figs(E, 2025, m);
      const settled = await val<string>(owner(E), `SELECT vat_centimes::text AS v FROM app.vat_settled_summary(2025, $1) WHERE side = 'collected'`, [m]);
      expect(Number(settled)).toBe(expected);
      expect(lineVat(f, 'collected', 'sales')).toBe(expected);
      expect(total(f, 'collected')).toBe(expected);
    }
    const apr = await figs(E, 2025, 4);
    expect([lineVat(apr, 'collected', 'sales', 2000), lineVat(apr, 'collected', 'sales', 1000)]).toEqual([11429, 2857]);
    await expectLedgerClean(t, owner(E));
  });
});

const setRate = (c: InvoicingCo, payment: string, rate: number, ev = randomUUID()): Promise<unknown> =>
  t.asUser(c.as('office'), (q) => q(`SELECT app.set_ledger_document_option_once($1, 'payment', $2, 'advance_vat_rate_bp', $3)`, [ev, payment, String(rate)]));

describe('advances (D7 b)', () => {
  it('120000 received by transfer in April, rate 1000 typed: April 10909 at 10 %; allocated in May to a 10 % invoice: May 10909 - 10909 = 0; April stays; entries Dr 34582 / Dr 4455', async () => {
    const A = await fresh({ booksStart: '2025-04-01' });
    const pay = await custPay(A, 'transfer', 120000, '2025-04-05');
    await setRate(A, pay, 1000);
    const apr = await figs(A, 2025, 4);
    expect(lineVat(apr, 'collected', 'advance', 1000)).toBe(10909);
    expect(lineBase(apr, 'collected', 'advance', 1000)).toBe(109091);
    expect(total(apr, 'collected')).toBe(10909);
    expect(flagOf(apr, 'collected', 'advance')).toBeNull();
    const rApr = await declare(A, 2025, 4);
    expect((await settlement(A, rApr)).lines).toEqual(['Cr 4456 10909', 'Dr 34582 10909']);
    const inv = await postInv(A, [rate10(109091)], '2025-05-03'); // HT 109091 + VAT 10909 = 120000
    await allocate(A, pay, inv, 120000);
    const may = await figs(A, 2025, 5);
    expect(lineVat(may, 'collected', 'sales', 1000)).toBe(10909);
    expect(lineVat(may, 'collected', 'advance', 1000)).toBe(-10909);
    expect(total(may, 'collected')).toBe(0);
    expect(total(await figs(A, 2025, 4), 'collected')).toBe(10909); // a declared return never changes
    const rMay = await declare(A, 2025, 5);
    expect((await settlement(A, rMay)).lines).toEqual(['Cr 34582 10909', 'Dr 4455 10909']);
    expect(await balance(A, '34582')).toBe(0);
    await expectLedgerClean(t, owner(A));
    // the union carries the VAT rows: both returns have their entry (the May one nets to 0 but has lines)
    const row = await t.asUser(owner(A), (q) => q<{ expected: string; actual: string }>(`SELECT expected_centimes::text AS expected, actual_centimes::text AS actual FROM app.ledger_checks() WHERE code = 'vat_returns_entry'`));
    expect(row).toEqual([{ expected: '0', actual: '0' }]);
  });

  it('the same advance with no rate typed: April 20000 at 20 % with flag advance_rate_unconfirmed; allocated to the 10 % invoice in May: May -9091', async () => {
    const A = await fresh({ booksStart: '2025-04-01' });
    const pay = await custPay(A, 'transfer', 120000, '2025-04-05');
    const apr = await figs(A, 2025, 4);
    expect(lineVat(apr, 'collected', 'advance', 2000)).toBe(20000);
    expect(flagOf(apr, 'collected', 'advance')).toBe('advance_rate_unconfirmed');
    await declare(A, 2025, 4);
    const inv = await postInv(A, [rate10(109091)], '2025-05-03');
    await allocate(A, pay, inv, 120000);
    const may = await figs(A, 2025, 5);
    expect(total(may, 'collected')).toBe(-9091);
    expect(total(await figs(A, 2025, 4), 'collected')).toBe(20000);
  });

  it('the rate of an advance is frozen (document_linked) once a declared return covers the payment; other payments stay free', async () => {
    const A = await fresh({ booksStart: '2025-04-01' });
    const p1 = await custPay(A, 'transfer', 120000, '2025-04-05');
    await setRate(A, p1, 1000);
    await setRate(A, p1, 2000); // before any declaration: changes freely
    await declare(A, 2025, 4);
    await expect(setRate(A, p1, 1000)).rejects.toThrow('document_linked');
    const p2 = await custPay(A, 'transfer', 60000, '2025-05-05');
    await setRate(A, p2, 1000);
    // a cheque written in April, not yet cleared: the April return did not count it
    const chq = await custPay(A, 'cheque', 12000, '2025-04-28');
    await setRate(A, chq, 1000);
  });

  it('an advance received before books_start and allocated after it: no line either way', async () => {
    const A = await fresh({ on: false });
    const pay = await custPay(A, 'transfer', 120000, '2025-03-10');
    await ledgerOn(t, A.co.companyId, '2025-04-01');
    const inv = await postInv(A, [serviceLine(100000)], '2025-04-05');
    await allocate(A, pay, inv, 120000);
    const apr = await figs(A, 2025, 4);
    expect(total(apr, 'collected')).toBe(0);
    expect(apr.filter((x) => x.side === 'collected')).toEqual([]);
  });
});

describe('old invoices and old bills (D7 c)', () => {
  it('open item 60000 from before the start paid in April: with ledger_opening_vat 10000 -> April collected 10000 at the typed rate', async () => {
    const A = await fresh({ on: false });
    const inv = await val<string>(A.as('office'), `SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, 'OLD-1', 60000, '2025-03-20'::date, '2025-04-20'::date)::text AS v`, [A.p.customer]);
    await ledgerOn(t, A.co.companyId, '2025-04-01');
    await val(owner(A), 'SELECT app.set_opening_vat_once($1, $2, $3, 10000, 2000)::text AS v', [randomUUID(), 'invoice', inv]);
    await custPay(A, 'transfer', 60000, '2025-04-12', { allocs: [{ document_id: inv, amount_centimes: 60000 }] });
    const apr = await figs(A, 2025, 4);
    expect(lineVat(apr, 'collected', 'old_invoice', 2000)).toBe(10000);
    expect(total(apr, 'collected')).toBe(10000);
    expect(flagOf(apr, 'collected', 'old_invoice')).toBeNull();
    await expectLedgerCoreClean(t, owner(A));
  });

  it('without ledger_opening_vat: 10000 at the default rate, flag opening_vat_unconfirmed; bad typed values and wrong documents are refused; frozen after the declaration', async () => {
    const A = await fresh({ on: false });
    const inv = await val<string>(A.as('office'), `SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, 'OLD-2', 60000, '2025-03-20'::date, '2025-04-20'::date)::text AS v`, [A.p.customer]);
    await ledgerOn(t, A.co.companyId, '2025-04-01');
    await custPay(A, 'transfer', 60000, '2025-04-12', { allocs: [{ document_id: inv, amount_centimes: 60000 }] });
    const apr = await figs(A, 2025, 4);
    expect(lineVat(apr, 'collected', 'old_invoice', 2000)).toBe(10000);
    expect(flagOf(apr, 'collected', 'old_invoice')).toBe('opening_vat_unconfirmed');
    const opening = (amount: number, id: string, who: UserCtx = owner(A)): Promise<unknown> =>
      val(who, 'SELECT app.set_opening_vat_once($1, $2, $3, $4, 2000)::text AS v', [randomUUID(), 'invoice', id, amount]);
    await expect(opening(60001, inv)).rejects.toThrow('invalid_amount');
    await expect(opening(-1, inv)).rejects.toThrow('invalid_amount');
    const normal = await postInv(A, [serviceLine(1000)], '2025-04-15');
    await expect(opening(100, normal)).rejects.toThrow('invalid_event');
    await expect(opening(100, randomUUID())).rejects.toThrow('not_found');
    await expect(opening(100, inv, A.as('office'))).rejects.toThrow('forbidden_role');
    // This company holds opening items typed before the start with no activation carry-in, so its checks are not green and a real
    // declaration is refused (ledger_mismatch); the frozen-VAT guard only reads vat_returns: write the April return as admin.
    await rows(
      `INSERT INTO vat_returns (company_id, year, period_no, period_kind, period_start, period_end, regime, lines, collected_centimes, deductible_centimes,
                               withheld_centimes, credit_used_centimes, due_centimes, credit_centimes, entry_id, declared_by)
       VALUES ($1, 2025, 4, 'monthly', '2025-04-01', '2025-04-30', 'encaissement', '[]', 0, 0, 0, 0, 0, 0, NULL, $2)`,
      [A.co.companyId, A.co.userIds.owner],
    );
    await expect(opening(5000, inv)).rejects.toThrow('document_linked');
  });

  it('old supplier bill (opening item) paid after the start: with ledger_opening_vat 8000 -> deductible 8000; without it -> 0, flagged', async () => {
    const A = await fresh({ on: false });
    const typed = await val<string>(A.as('achats'), `SELECT app.add_supplier_open_item_once(gen_random_uuid(), $1, 'OB-1', 'F-OLD-1', 48000, '2025-03-10'::date, '2025-04-10'::date)::text AS v`, [A.p.supplier]);
    const untyped = await val<string>(A.as('achats'), `SELECT app.add_supplier_open_item_once(gen_random_uuid(), $1, 'OB-2', 'F-OLD-2', 36000, '2025-03-12'::date, '2025-04-10'::date)::text AS v`, [A.p.supplier]);
    await ledgerOn(t, A.co.companyId, '2025-04-01');
    await val(owner(A), 'SELECT app.set_opening_vat_once($1, $2, $3, 8000, 2000)::text AS v', [randomUUID(), 'supplier_invoice', typed]);
    await suppPay(A, 'transfer', 48000, '2025-04-12', { allocs: [{ document_id: typed, amount_centimes: 48000 }] });
    await suppPay(A, 'transfer', 36000, '2025-04-13', { allocs: [{ document_id: untyped, amount_centimes: 36000 }] });
    const apr = await figs(A, 2025, 4);
    expect(lineVat(apr, 'deductible', 'charges', 2000)).toBe(8000);
    expect(total(apr, 'deductible')).toBe(8000);
    const flagged = apr.find((x) => x.side === 'deductible' && x.line === 'charges' && x.rate === 0);
    expect(flagged?.flag).toBe('opening_vat_unconfirmed');
    expect(Number(flagged?.vat)).toBe(0);
    await expectLedgerCoreClean(t, owner(A));
  });
});

// ---- décompte invoice (VAT withheld at source, penalty, retenue de garantie) ---------------------------------------------
async function decompteCo(settings: object = {}): Promise<{ D: ContractsCo; inv: string; hb: string }> {
  n += 1;
  const D = await seedContractsCo(t, `Atelier VD${n}`);
  await rows('UPDATE companies SET prices_include_vat = false WHERE id = $1', [D.co.companyId]);
  await ledgerOn(t, D.co.companyId, '2025-03-01');
  if (Object.keys(settings).length > 0) await saveSettings(D, settings);
  const k = await createContract(t, D, { number: `D-V${n}` });
  await approveTerms(t, D, k);
  const pl = await priceLines(t, k);
  const decompte = (await runDecompte(t, D, k, { [pl.l1]: 400, [pl.l2]: 50 }, { invoice: false })).id;
  const inv = await createInvoice(t, D.as('office'), D.p.customer, [serviceLine(1000000, 'Situation')], '2025-03-15');
  await rows(
    `INSERT INTO invoice_holdbacks (company_id, invoice_id, contract_id, decompte_id, kind, amount_centimes)
     SELECT $1, $2, $3, $4, x.kind, x.amount FROM (VALUES ('retenue_garantie', 70000), ('penalite', 10000), ('avance_remboursement', 100000), ('retenue_source', 150000)) AS x (kind, amount)`,
    [D.co.companyId, inv, k, decompte],
  );
  await approveInvoiceText(t, D, inv);
  await postInvoice(t, D.as('office'), inv, D.cat.warehouse);
  const hb = (await rows<{ id: string }>(`SELECT id::text FROM invoice_holdbacks WHERE invoice_id = $1 AND kind = 'retenue_garantie'`, [inv]))[0]!.id;
  return { D, inv, hb };
}
const withhold = (c: InvoicingCo, invoice: string, amount: number, day: string, ref = 'ATT-1'): Promise<string> =>
  val<string>(c.as('office'), 'SELECT app.record_vat_withholding_once($1, $2, $3, $4::date, $5)::text AS v', [randomUUID(), invoice, amount, day, ref]);

/** The life of the décompte invoice: March nothing; April 870000 paid + withholding 150000; May the advance 100000; June the retenue 70000. */
async function runDecompteLife(D: ContractsCo, inv: string, hb: string): Promise<Fig[][]> {
  const out: Fig[][] = [];
  out.push(await figs(D, 2025, 3));
  await custPay(D, 'transfer', 870000, '2025-04-10', { allocs: [{ document_id: inv, amount_centimes: 870000 }] });
  await withhold(D, inv, 150000, '2025-04-10');
  out.push(await figs(D, 2025, 4));
  const adv = await custPay(D, 'transfer', 100000, '2025-05-02');
  await allocate(D, adv, inv, 100000);
  out.push(await figs(D, 2025, 5));
  await val(D.as('owner'), 'SELECT app.release_holdback_once($1, $2, $3::date)::text AS v', [randomUUID(), hb, '2025-06-02']);
  await custPay(D, 'transfer', 70000, '2025-06-03', { allocs: [{ document_id: inv, amount_centimes: 70000 }] });
  out.push(await figs(D, 2025, 6));
  return out;
}

describe('VAT withheld at source, penalty, retenue de garantie (D7 d, e, f)', () => {
  it('décompte invoice dated March (TTC 1200000, VAT 200000): March nothing; April 191905 (RS 150000 + 41429 + 476); May +4762; June +3333; life total 200000', async () => {
    const { D, inv, hb } = await decompteCo();
    const [mar, apr, may, jun] = await runDecompteLife(D, inv, hb);
    expect(mar!.filter((x) => x.side !== 'total')).toEqual([]);
    expect(lineVat(apr!, 'withheld', 'withheld')).toBe(150000);
    expect(lineVat(apr!, 'collected', 'withheld_collected')).toBe(150000);
    expect(lineVat(apr!, 'collected', 'sales', 2000)).toBe(41905); // 870000 x 50000 / 1050000 = 41429 + penalty 10000 x 50000 / 1050000 = 476
    expect(total(apr!, 'collected')).toBe(191905);
    expect(total(apr!, 'withheld')).toBe(150000);
    expect(total(apr!, 'due')).toBe(41905); // collected 191905 - withheld 150000
    expect(total(may!, 'collected')).toBe(4762);
    expect(total(jun!, 'collected')).toBe(3333);
    expect(total(apr!, 'collected') + total(may!, 'collected') + total(jun!, 'collected')).toBe(200000);
    await expectLedgerClean(t, owner(D));
  });

  it('with penalty_vat_due off: April 191429 (no 476 at the first payment), the last allocation takes the rest (June +3810), life total 200000', async () => {
    const { D, inv, hb } = await decompteCo({ penalty_vat_due: false });
    const [, apr, may, jun] = await runDecompteLife(D, inv, hb);
    expect(lineVat(apr!, 'collected', 'sales', 2000)).toBe(41429);
    expect(total(apr!, 'collected')).toBe(191429);
    expect(total(jun!, 'collected')).toBe(3810);
    expect(total(apr!, 'collected') + total(may!, 'collected') + total(jun!, 'collected')).toBe(200000);
  });

  it('the withholding is counted on its date and taken back on the cancel date; cancel refused once a declared return contains it', async () => {
    const { D, inv } = await decompteCo();
    await custPay(D, 'transfer', 870000, '2025-04-10', { allocs: [{ document_id: inv, amount_centimes: 870000 }] });
    const w = await withhold(D, inv, 150000, '2025-04-10');
    expect(lineVat(await figs(D, 2025, 4), 'withheld', 'withheld')).toBe(150000);
    // cancelled today (a day far after April): April still shows it, the month of the cancel takes it back
    await val(D.as('office'), 'SELECT app.cancel_vat_withholding_once($1, $2, $3)::text AS v', [randomUUID(), w, 'Attestation erronée']);
    expect(lineVat(await figs(D, 2025, 4), 'withheld', 'withheld')).toBe(150000);
    const today = (await rows<{ d: string }>(`SELECT app.today()::text AS d`))[0]!.d;
    const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
    expect(lineVat(await figs(D, y, m), 'withheld', 'withheld')).toBe(-150000);
    expect(lineVat(await figs(D, y, m), 'collected', 'withheld_collected')).toBe(-150000);

    const E = await decompteCo();
    await custPay(E.D, 'transfer', 870000, '2025-04-10', { allocs: [{ document_id: E.inv, amount_centimes: 870000 }] });
    const choose = (code:string) => t.asUser(owner(E.D), (q) => q(
      "SELECT app.save_ledger_rule('vat_withheld',NULL,NULL,NULL,(SELECT id FROM ledger_accounts WHERE company_id=app.current_company_id() AND code=$1))", [code]));
    await choose('34581');
    const w2 = await withhold(E.D, E.inv, 75000, '2025-04-10');
    await choose('34553');
    await withhold(E.D, E.inv, 75000, '2025-04-11');
    await declare(E.D, 2025, 3);
    await declare(E.D, 2025, 4);
    await expect(val(E.D.as('office'), 'SELECT app.cancel_vat_withholding_once($1, $2, $3)::text AS v', [randomUUID(), w2, 'Erreur'])).rejects.toThrow('document_linked');
    // the settlement of April: collected 191905 (Dr 4455), withheld 150000 (Cr 34553), due 41905
    const ret = (await rows<{ id: string }>(`SELECT id::text FROM vat_returns WHERE company_id = $1 AND period_no = 4`, [E.D.co.companyId]))[0]!.id;
    expect((await settlement(E.D, ret)).lines).toEqual(['Cr 34553 75000', 'Cr 34581 75000', 'Cr 4456 41905', 'Dr 4455 191905']);
    expect(await balance(E.D, '34581')).toBe(0);
    expect(await balance(E.D, '34553')).toBe(0); // the withholding entry debited it, the settlement credited it
  });
});

// ---- deductible VAT --------------------------------------------------------------------------------------------------------
const accountId = async (c: InvoicingCo, code: string): Promise<string> =>
  (await rows<{ id: string }>('SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = $2', [c.co.companyId, code]))[0]!.id;
const lineIds = async (id: string): Promise<string[]> =>
  (await rows<{ id: string }>('SELECT id::text FROM supplier_invoice_lines WHERE supplier_invoice_id = $1 ORDER BY position', [id])).map((r) => r.id);
/** A bill whose single line goes to an account chosen before the confirmation. */
async function billOn(c: Co, total: number, vat: number, date: string, account: string, deductible: boolean, extra: object = {}): Promise<string> {
  const header = { supplier_id: c.p.supplier, supplier_ref: `F-${(refNo += 1)}`, invoice_date: date, total_centimes: total, vat_centimes: vat, ...extra };
  const id = await propose(c, header, [{ description: 'Matériel', line_total_centimes: total, vat_centimes: vat, vat_rate_bp: 2000 }]);
  const [line] = await lineIds(id);
  await val(c.as('achats'), 'SELECT app.set_bill_line_account_once($1, $2, $3, $4)::text AS v', [randomUUID(), line, await accountId(c, account), deductible]);
  await val<number>(c.as('achats'), 'SELECT app.confirm_supplier_invoice($1) AS v', [id]);
  return id;
}
const pay = (c: InvoicingCo, doc: string, amount: number, day: string, method = 'transfer', box: string | null = null): Promise<string> =>
  suppPay(c, method, amount, day, { box, allocs: [{ document_id: doc, amount_centimes: amount }] });

describe('reviewed VAT filing', () => {
  const review = (c: Co, kind = 'monthly') => val<{ revision: string; deductions: unknown[]; filed: boolean }>(
    owner(c), 'SELECT app.ledger_vat_review(2025, 1, $1) AS v', [kind],
  );
  const file = (c: Co, event: string, revision: string, kind = 'monthly') => val<string>(
    owner(c), 'SELECT app.declare_reviewed_vat_return_once($1, 2025, 1, $2, $3)::text AS v', [event, kind, revision],
  );

  it('can replay the raw VAT review migration after the normal migration runner', async () => {
    await t.db.exec(readFileSync(new URL('../migrations/1508_ledger_period_declared.sql', import.meta.url), 'utf8'));
    expect(await rows(`SELECT has_function_privilege('app_user',
      'app.declare_reviewed_vat_return_once(uuid,integer,integer,text,text)', 'EXECUTE') AS granted`)).toEqual([{ granted: true }]);
  });

  it('a nil return starts the quiet third fiscal year and the next quarter is ready to file', async () => {
    const c = await fresh({ booksStart: '2023-10-01', settings: { vat_period: 'quarterly' } });
    await declare(c, 2023, 4);
    for (const p of [1, 2, 3, 4]) await declare(c, 2024, p);
    const calendar = () => t.asUser(c.as('finance'), q => q<{ declared: boolean }>(
      `SELECT app._ledger_period_declared(period_id) AS declared FROM app.ledger_periods()
        WHERE start_date BETWEEN '2025-01-01' AND '2025-04-01' ORDER BY start_date`));
    expect(await calendar()).toEqual([]);
    const before = await review(c, 'quarterly');
    expect(before.filed).toBe(false);
    const id = await file(c, randomUUID(), before.revision, 'quarterly');
    expect(await rows('SELECT entry_id FROM vat_returns WHERE id = $1', [id])).toEqual([{ entry_id: null }]);
    expect((await calendar()).map(p => p.declared)).toEqual([true, true, true, false]);
    expect(await review(c, 'quarterly')).toMatchObject({ filed: true, revision: before.revision });
    expect((await review(c, 'monthly')).filed).toBe(false);
    await expect(declare(c, 2025, 2)).resolves.toBeTruthy();
    expect((await calendar()).map(p => p.declared)).toEqual([true, true, true, true]);
    await expectLedgerClean(t, owner(c));
  });

  it('an intervening receipt invalidates the unpaid review with no frozen return, settlement or event', async () => {
    const c = await fresh();
    const invoice = await postInv(c, [serviceLine(100000)], '2025-01-10');
    const event = randomUUID();
    const before = await review(c);
    expect(total(await figs(c, 2025, 1), 'due')).toBe(0);
    // A separate office transaction commits after the owner's preview and before the PIN submission.
    await custPay(c, 'transfer', 120000, '2025-01-11', { allocs: [{ document_id: invoice, amount_centimes: 120000 }] });
    await expect(file(c, event, before.revision)).rejects.toThrow('vat_review_changed');
    const counts = () => rows(`SELECT
      (SELECT count(*)::int FROM vat_returns WHERE company_id = $1) AS returns,
      (SELECT count(*)::int FROM ledger_entries WHERE company_id = $1 AND source_type = 'vat_return') AS settlements,
      (SELECT count(*)::int FROM client_events WHERE company_id = $1 AND client_event_id = $2) AS events`, [c.co.companyId, event]);
    expect(await counts()).toEqual([{ returns: 0, settlements: 0, events: 0 }]);
    const after = await review(c);
    expect(after.revision).not.toBe(before.revision);
    expect(total(await figs(c, 2025, 1), 'due')).toBe(20000);
    const id = await file(c, event, after.revision);
    expect(await file(c, event, after.revision)).toBe(id);
    expect(await counts()).toEqual([{ returns: 1, settlements: 1, events: 1 }]);
    expect(await settlement(c, id)).toMatchObject({ date: '2025-01-31', lines: ['Cr 4456 20000', 'Dr 4455 20000'] });
    await expectLedgerClean(t, owner(c));
  });

  it('detects a changed deduction even when the VAT totals do not move and binds the period kind', async () => {
    const c = await fresh({ settings: { vat_period: 'quarterly' } });
    const id = await bill(c, 72000, 12000, '2025-01-05');
    await pay(c, id, 72000, '2025-01-20');
    const before = await review(c, 'quarterly');
    expect(before.deductions.length).toBeGreaterThan(0);
    const totals = await figs(c, 2025, 1);
    await rows("UPDATE suppliers SET name = 'Fournisseur TEST 2' WHERE company_id = $1 AND id = $2", [c.co.companyId, c.p.supplier]);
    expect(await figs(c, 2025, 1)).toEqual(totals);
    const event = randomUUID();
    await expect(file(c, event, before.revision, 'quarterly')).rejects.toThrow('vat_review_changed');
    const current = await review(c, 'quarterly');
    expect(current.revision).not.toBe(before.revision);
    await expect(file(c, event, current.revision, 'monthly')).rejects.toThrow('vat_review_changed');
    await expect(file(c, event, current.revision, 'quarterly')).resolves.toBeTruthy();
    await expectLedgerClean(t, owner(c));
  });
});

describe('deductible VAT', () => {
  it('a non-deductible bill line and a no-supplier expense are absent from the deductible VAT and from the relevé', async () => {
    const N = await fresh({ booksStart: '2025-03-01' });
    const ok = await bill(N, 72000, 12000, '2025-03-05');
    const nd = await billOn(N, 36000, 6000, '2025-03-06', '6126', false);
    await pay(N, ok, 72000, '2025-03-20');
    await pay(N, nd, 36000, '2025-03-21');
    await expense(N, { supplier_id: null, expense_date: '2025-03-12' });
    const f = await figs(N, 2025, 3);
    expect(total(f, 'deductible')).toBe(12000);
    const rel = await t.asUser(owner(N), (q) => q<{ status: string; invoice_no: string; vat: string }>(`SELECT status, invoice_no, vat_centimes::text AS vat FROM app.ledger_vat_deductions(2025, 3)`));
    expect(rel).toHaveLength(1);
    expect(rel[0]!.vat).toBe('12000');
    await expectLedgerClean(t, owner(N));
  });

  it('P1-16: a paid bill with a line marked vat_unverified carries that flag on the relevé; another bill does not', async () => {
    const N = await fresh({ booksStart: '2025-03-01' });
    const plain = await bill(N, 72000, 12000, '2025-03-05');
    const marked = await bill(N, 36000, 6000, '2025-03-06', [{ description: 'Ligne a verifier', line_total_centimes: 36000, vat_centimes: 6000, vat_rate_bp: 2000, vat_unverified: true }]);
    await pay(N, plain, 72000, '2025-03-20');
    await pay(N, marked, 36000, '2025-03-21');
    const rel = await t.asUser(owner(N), (q) => q<{ invoice_no: string; flag: string | null; vat: string }>(
      `SELECT invoice_no, flag, vat_centimes::text AS vat FROM app.ledger_vat_deductions(2025, 3) ORDER BY order_no`));
    expect(rel.map((r) => [r.flag, r.vat])).toEqual([[null, '12000'], ['vat_unverified', '6000']]);
  });

  it('basis ttc company: no deductible lines at all', async () => {
    const T = await fresh({ basis: 'ttc', booksStart: '2025-03-01' });
    const b = await bill(T, 72000, 12000, '2025-03-05');
    await pay(T, b, 72000, '2025-03-20');
    const f = await figs(T, 2025, 3);
    expect(f.filter((x) => x.side === 'deductible')).toEqual([]);
    expect(total(f, 'deductible')).toBe(0);
  });

  it('prorata 8000 (80 %): deductible 12000 -> deducted 9600, 2400 to vat_lost_charge in the settlement; the rest is a VAT credit', async () => {
    const P = await fresh({ booksStart: '2025-03-01', settings: { vat_prorata_bp: 8000 } });
    const b = await bill(P, 72000, 12000, '2025-03-05');
    await pay(P, b, 72000, '2025-03-20');
    const f = await figs(P, 2025, 3);
    expect(lineVat(f, 'deductible', 'charges', 2000)).toBe(9600);
    expect(lineVat(f, 'lost', 'prorata:charges', 2000)).toBe(2400);
    expect(total(f, 'deductible')).toBe(9600);
    expect(total(f, 'lost')).toBe(2400);
    const r = await declare(P, 2025, 3);
    expect((await settlement(P, r)).lines).toEqual(['Cr 34552 12000', 'Dr 3456 9600', 'Dr 6165 2400']);
    expect(await balance(P, '3456')).toBe(9600);
    await expectLedgerClean(t, owner(P));
  });

  it('cash ceiling, one day: a bill of 600000 (VAT 100000) paid in cash -> excess: lost 16667, deducted 83333; all: 0; off: 100000; the line is listed', async () => {
    const C = await fresh({ booksStart: '2025-03-01' });
    const b = await bill(C, 600000, 100000, '2025-03-05');
    await pay(C, b, 600000, '2025-03-10', 'cash', C.register);
    let f = await figs(C, 2025, 3);
    expect(lineVat(f, 'lost', 'cash:charges', 2000)).toBe(16667);
    expect(lineVat(f, 'deductible', 'charges', 2000)).toBe(83333);
    const rel = await t.asUser(owner(C), (q) => q<{ vat: string; lost: string; mode: string }>(`SELECT vat_centimes::text AS vat, lost_centimes::text AS lost, payment_mode AS mode FROM app.ledger_vat_deductions(2025, 3)`));
    expect(rel).toEqual([{ vat: '83333', lost: '16667', mode: '1' }]);
    await saveSettings(C, { cash_deduction_mode: 'all' });
    f = await figs(C, 2025, 3);
    expect(total(f, 'deductible')).toBe(0);
    expect(total(f, 'lost')).toBe(100000);
    await saveSettings(C, { cash_deduction_mode: 'off' });
    f = await figs(C, 2025, 3);
    expect(total(f, 'deductible')).toBe(100000);
    expect(total(f, 'lost')).toBe(0);
    await saveSettings(C, { cash_deduction_mode: 'excess' });
    const r = await declare(C, 2025, 3);
    expect((await settlement(C, r)).lines).toEqual(['Cr 34552 100000', 'Dr 3456 83333', 'Dr 6165 16667']);
    await expectLedgerClean(t, owner(C));
  });

  it('cash ceiling, one month: eleven cash payments of 480000 to one supplier (5280000) -> the 280000 above 5000000 loses its VAT share (46667)', async () => {
    const C = await fresh({ booksStart: '2025-03-01' });
    const b = await bill(C, 5280000, 880000, '2025-03-01');
    for (let d = 3; d <= 13; d += 1) await pay(C, b, 480000, `2025-03-${String(d).padStart(2, '0')}`, 'cash', C.register);
    const f = await figs(C, 2025, 3);
    expect(lineVat(f, 'lost', 'cash:charges', 2000)).toBe(46667);
    expect(lineVat(f, 'deductible', 'charges', 2000)).toBe(880000 - 46667);
    await expectLedgerClean(t, owner(C));
  });

  it('the same bill paid by transfer is fully deducted; a cash expense with a supplier counts in the same ceiling', async () => {
    const C = await fresh({ booksStart: '2025-03-01' });
    const b = await bill(C, 600000, 100000, '2025-03-05');
    await pay(C, b, 600000, '2025-03-10');
    expect(total(await figs(C, 2025, 3), 'deductible')).toBe(100000);
    // a cash expense of 600000 (VAT 100000) with the supplier: above the daily ceiling like a payment
    await expense(C, { total_centimes: 600000, vat_centimes: 100000, expense_date: '2025-03-11' });
    const f = await figs(C, 2025, 3);
    expect(lineVat(f, 'lost', 'cash:charges', 2000)).toBe(16667);
    expect(total(f, 'deductible')).toBe(100000 + 83333);
  });

  it('equipment VAT shows on its own 34551 line', async () => {
    const C = await fresh({ booksStart: '2025-03-01' });
    const b = await billOn(C, 240000, 40000, '2025-03-05', '2332', true);
    await pay(C, b, 240000, '2025-03-20');
    const f = await figs(C, 2025, 3);
    expect(lineVat(f, 'deductible', 'assets', 2000)).toBe(40000);
    expect(lineVat(f, 'deductible', 'charges')).toBe(0);
    const r = await declare(C, 2025, 3);
    expect((await settlement(C, r)).lines).toEqual(['Cr 34551 40000', 'Dr 3456 40000']);
  });

  it('payment date rules: a cheque written 28 March and debited 3 April -> April; with instrument_vat_date recorded -> March; a cash expense of 15 March -> March', async () => {
    const C = await fresh({ booksStart: '2025-03-01' });
    const b = await bill(C, 72000, 12000, '2025-03-05');
    const chq = await suppPay(C, 'cheque', 72000, '2025-03-28', { allocs: [{ document_id: b, amount_centimes: 72000 }] });
    await setStatus(C, chq, 'deposited', '2025-04-01', 'admin');
    await setStatus(C, chq, 'cleared', '2025-04-03', 'admin');
    await expense(C, { expense_date: '2025-03-15' });
    expect(total(await figs(C, 2025, 3), 'deductible')).toBe(4000);
    expect(total(await figs(C, 2025, 4), 'deductible')).toBe(12000);
    await saveSettings(C, { instrument_vat_date: 'recorded' });
    expect(total(await figs(C, 2025, 3), 'deductible')).toBe(16000);
    expect(total(await figs(C, 2025, 4), 'deductible')).toBe(0);
  });

  it('a cheque counted in April that bounces in May: May shows the VAT taken back (-2500)', async () => {
    const C = await fresh({ booksStart: '2025-03-01' });
    const inv = await postInv(C, [serviceLine(25000)], '2025-03-10'); // VAT 5000, TTC 30000
    const chq = await custPay(C, 'cheque', 15000, '2025-04-02', { allocs: [{ document_id: inv, amount_centimes: 15000 }] });
    await setStatus(C, chq, 'deposited', '2025-04-05');
    await setStatus(C, chq, 'cleared', '2025-04-08');
    await declare(C, 2025, 3);
    expect(total(await figs(C, 2025, 4), 'collected')).toBe(2500);
    await declare(C, 2025, 4);
    await setStatus(C, chq, 'bounced', '2025-05-10');
    const may = await figs(C, 2025, 5);
    expect(total(may, 'collected')).toBe(-2500);
    expect(total(await figs(C, 2025, 4), 'collected')).toBe(2500);
    const r = await declare(C, 2025, 5);
    expect((await settlement(C, r)).lines).toEqual(['Cr 4455 2500', 'Dr 3456 2500']);
  });
});

// ---- relevé des déductions ---------------------------------------------------------------------------------------------------
const suppPayTo = (c: InvoicingCo, supplier: string, doc: string, amount: number, day: string): Promise<string> =>
  val<string>(
    c.as('admin'),
    `SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'transfer'::app.payment_method, $2, $3::date, '{}'::jsonb, NULL, $4::jsonb)::text AS v`,
    [supplier, amount, day, JSON.stringify([{ document_id: doc, amount_centimes: amount }])],
  );
interface Rel {
  order_no: number;
  status: string;
  missing: string | null;
  kind: string;
  invoice_no: string | null;
  description: string;
  ht: string;
  vat: string;
  lost: string;
  ttc: string;
  sif: string | null;
  sice: string | null;
  sname: string | null;
  rate: number;
  mode: string;
  paid: string;
  dated: string | null;
  flag: string | null;
}
const releve = (c: InvoicingCo, y: number, p: number): Promise<Rel[]> =>
  t.asUser(owner(c), (q) =>
    q<Rel>(
      `SELECT order_no, status, missing, kind, invoice_no, description, ht_centimes::text AS ht, vat_centimes::text AS vat, lost_centimes::text AS lost,
              ttc_centimes::text AS ttc, supplier_if AS sif, supplier_ice AS sice, supplier_name AS sname, vat_rate_bp AS rate, payment_mode AS mode,
              payment_date::text AS paid, invoice_date::text AS dated, flag
         FROM app.ledger_vat_deductions($1, $2)`,
      [y, p],
    ),
  );

describe('relevé des déductions (Simpl-TVA)', () => {
  it('a bill paid by transfer: the 13 fields, one row; a bill whose supplier has no ICE is listed apart ("ICE manquant") and is not deducted; CSV holds the deducted row only', async () => {
    const R = await fresh({ booksStart: '2025-03-01' });
    const sup = (await rows<{ ice: string; name: string }>('SELECT ice, name FROM suppliers WHERE id = $1', [R.p.supplier]))[0]!;
    const b1 = await bill(R, 72000, 12000, '2025-03-05', [{ description: 'Plomberie', line_total_centimes: 72000, vat_centimes: 12000, vat_rate_bp: 2000 }]);
    await pay(R, b1, 72000, '2025-03-20');
    const sup2 = (
      await rows<{ id: string }>(`INSERT INTO suppliers (company_id, name, photo_path, tax_id, created_by) VALUES ($1, 'Sans ICE', 'p.jpg', '777', $2) RETURNING id::text`, [
        R.co.companyId,
        R.co.userIds.owner,
      ])
    )[0]!.id;
    const b2 = await bill(R, 36000, 6000, '2025-03-06', undefined, { supplier_id: sup2 });
    await suppPayTo(R, sup2, b2, 36000, '2025-03-21');
    const f = await figs(R, 2025, 3);
    expect(total(f, 'deductible')).toBe(12000);
    expect(lineVat(f, 'excluded', 'documents')).toBe(6000);
    expect(flagOf(f, 'excluded', 'documents')).toBe('missing_fields');
    const rel = await releve(R, 2025, 3);
    expect(rel).toHaveLength(2);
    const ok = rel.find((x) => x.status === 'deducted')!;
    expect(ok).toMatchObject({
      order_no: expect.any(Number), kind: 'bill', description: 'Plomberie', ht: '60000', vat: '12000', lost: '0', ttc: '72000', sif: '12345678',
      sice: sup.ice, sname: sup.name, rate: 2000, mode: '4', paid: '2025-03-20', dated: '2025-03-05', missing: null,
    });
    expect(ok.invoice_no).toMatch(/^F-/);
    const bad = rel.find((x) => x.status === 'excluded')!;
    expect(bad.missing).toBe('ICE manquant');
    expect(bad.sname).toBe('Sans ICE');
    const csv = await val<string>(owner(R), 'SELECT app.ledger_vat_deductions_csv(2025, 3) AS v');
    const lines = csv.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('ordre;facture;numero_interne;description;ht;tva;ttc;if;ice;fournisseur;taux;mode_paiement;date_paiement;date_facture');
    expect(lines[1]).toContain('"Plomberie";600,00;120,00;720,00;"12345678";');
    expect(lines[1]).not.toContain('Sans ICE');
    // the declaration freezes the relevé with the return
    const r = await declare(R, 2025, 3);
    expect(r).toMatch(/^[0-9a-f-]{36}$/);
    expect(await releve(R, 2025, 3)).toHaveLength(2);
    await expectLedgerClean(t, owner(R));
  });

  it('an item paid more than 12 months before the end of the period and counted only now is flagged over_12_months (late allocation)', async () => {
    const Q = await fresh({ settings: { vat_period: 'quarterly' } });
    const b = await bill(Q, 72000, 12000, '2025-03-05');
    const unallocated = await suppPay(Q, 'transfer', 72000, '2025-03-20');
    for (const [y, p] of [[2025, 1], [2025, 2], [2025, 3], [2025, 4], [2026, 1]] as const) await declare(Q, y, p);
    await t.asUser(Q.as('admin'), (q) => q('SELECT app.allocate_payment($1, $2, $3)', [unallocated, b, 72000]));
    const f = await figs(Q, 2026, 2);
    expect(lineVat(f, 'deductible', 'charges', 2000)).toBe(12000);
    expect(flagOf(f, 'deductible', 'charges')).toContain('over_12_months');
    const rel = await releve(Q, 2026, 2);
    expect(rel).toHaveLength(1);
    expect(rel[0]!.flag).toContain('over_12_months');
    expect(rel[0]!.paid).toBe('2025-03-20');
  });
});

// ---- exemption kinds ---------------------------------------------------------------------------------------------------------
const invoiceLineIds = async (inv: string): Promise<string[]> =>
  (await rows<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [inv])).map((r) => r.id);
const setKind = (c: InvoicingCo, line: string, kind: string): Promise<unknown> =>
  t.asUser(c.as('office'), (q) => q(`SELECT app.set_ledger_document_option_once($1, 'invoice_line', $2, 'exemption_kind', $3)`, [randomUUID(), line, kind]));

describe('sales at 0 %: exemption kinds (D7)', () => {
  it('L2 VTE-01: the posted articles drive the draft VAT return and each linked credit reverses its bucket', async () => {
    const c = await fresh({ booksStart: '2025-03-01', settings: { vat_regime: 'debit' } });
    const invoice = await createInvoice(t, c.as('office'), c.p.customer, [
      rate0(30000, 'Article 91'), rate0(20000, 'Article 92'), rate0(10000, 'Article 94'), serviceLine(10000),
    ], '2025-03-10');
    const ids = await invoiceLineIds(invoice);
    const exemptions = ['91', '92', '94'].map((article, index) => ({
      line_id: ids[index]!, article, reference: `REF-TEST-${article}`,
    }));
    const save = () => val(c.as('office'), 'SELECT app.update_invoice_draft($1, NULL, NULL, $2::jsonb) AS v',
      [invoice, JSON.stringify(exemptions)]);
    const request = () => val<string>(c.as('office'), 'SELECT app.request_invoice_check($1) AS v', [invoice]);
    const approve = (check: string) => val(c.as('checker'), 'SELECT app.decide_text_check($1, true) AS v', [check]);
    const post = () => val<number>(c.as('office'), 'SELECT app.post_invoice($1, $2, $3::jsonb) AS v',
      [invoice, c.cat.warehouse, JSON.stringify(exemptions)]);

    await expect(request()).rejects.toThrow('vat_exemption_required');
    await expect(post()).rejects.toThrow('vat_exemption_required');
    await save();
    const pending = await request();
    exemptions[0]!.reference = 'REF-TEST-91-PENDING';
    await save();
    expect(await rows('SELECT status FROM text_checks WHERE id = $1', [pending])).toEqual([{ status: 'superseded' }]);
    const approved = await request();
    await approve(approved);
    exemptions[0]!.reference = 'REF-TEST-91-FINAL';
    await expect(post()).rejects.toThrow('vat_exemption_required');
    await save();
    await expect(post()).rejects.toThrow('check_required');
    const finalCheck = await request();
    await approve(finalCheck);
    await save(); // the same proof does not create a new text revision
    expect(await request()).toBe(finalCheck);
    await post();
    const [snapshot] = await rows<{ notes: (string | null)[] }>(
      "SELECT jsonb_path_query_array(snapshot, '$.lines[*].vat_exemption_note') AS notes FROM text_checks WHERE id = $1", [finalCheck]);
    expect(snapshot!.notes).toEqual([...exemptions.map(({ article, reference }) => `Art. ${article} CGI — ${reference}`), null]);
    expect((await rows<{ note: string | null }>(
      'SELECT vat_exemption_note AS note FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [invoice])).map(({ note }) => note))
      .toEqual(snapshot!.notes);
    await expect(setKind(c, ids[0]!, 'art92_with_deduction')).rejects.toThrow('immutable_row');

    const buckets = async () => {
      const f = await figs(c, 2025, 3);
      return ['art91_without_deduction', 'art92_with_deduction', 'art94_suspension'].map(
        (kind) => lineBase(f, 'collected', `exempt:${kind}`),
      );
    };
    expect(await buckets()).toEqual([30000, 20000, 10000]);
    const credit = await val<string>(c.as('office'), 'SELECT app.create_credit_note($1, $2::jsonb, $3::date)::text AS v', [
      invoice, JSON.stringify(exemptions.map((entry) => ({ invoice_line_id: entry.line_id, qty: 0.5 }))), '2025-03-11',
    ]);
    expect(await rows('SELECT vat_exemption_article, vat_exemption_reference FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [credit]))
      .toEqual(exemptions.map(({ article, reference }) => ({ vat_exemption_article: article, vat_exemption_reference: reference })));
    await val<number>(c.as('office'), 'SELECT app.post_credit_note_once(gen_random_uuid(), $1) AS v', [credit]);
    expect(await buckets()).toEqual([15000, 10000, 5000]);
    await expectLedgerClean(t, owner(c));
  });

  it('L2 VTE-01: activation and resume warn about ambiguous pre-0543 sales and preserve issued evidence', async () => {
    const c = await fresh({ on: false });
    const draft = async (date: string) => {
      const invoice = await createInvoice(t, c.as('office'), c.p.customer, [rate0(10000)], date);
      await approveLegacyInvoiceText(t, c, invoice);
      await postLegacyInvoice(t, c.as('office'), invoice);
      return invoice;
    };
    const historical = await draft('2025-02-01'); // carried in, outside the replay gate
    const invoice = await draft('2025-03-10');
    const unresolved = await draft('2025-03-11');
    const snapshot = (id: string) => rows('SELECT * FROM invoice_lines WHERE invoice_id = $1', [id]);
    const before = await snapshot(invoice);
    const unresolvedBefore = await snapshot(unresolved);
    const [historicalLine] = await invoiceLineIds(invoice);
    const [unresolvedLine] = await invoiceLineIds(unresolved);
    type Check = { code: string; blocking: boolean; label: string; actual: number };
    const activate = (dry: boolean) => val<{ ok: boolean; checks: Check[]; diffs: Check[] }>(owner(c),
      'SELECT app.ledger_activate($1::date, false, $2) AS v', ['2025-03-01', dry]);
    const warnings = (checks: Check[]) => checks.filter(check => check.code.startsWith('vat_exemption_history_ambiguous:'));
    const warning = (doc: string, line: string) => expect.objectContaining({
      code: 'vat_exemption_history_ambiguous:' + line, label: expect.stringContaining(doc), actual: 10000, blocking: false,
    });
    const preview = await activate(true);
    expect(preview).toMatchObject({ ok: true, diffs: [] });
    expect(warnings(preview.checks)).toHaveLength(2);
    expect(preview.checks).toEqual(expect.arrayContaining([warning(invoice, historicalLine!), warning(unresolved, unresolvedLine!)]));
    expect(await rows('SELECT live FROM ledger_settings WHERE company_id = $1', [c.co.companyId])).toEqual([{ live: false }]);
    await setKind(c, historicalLine!, 'out_of_scope');
    await expect(activate(true)).rejects.toMatchObject({
      message: 'vat_exemption_activation_out_of_scope',
      detail: `invoice_id=${invoice} invoice_line_id=${historicalLine}`,
    });
    await expect(activate(false)).rejects.toThrow('vat_exemption_activation_out_of_scope');

    const annotate = async (id: string, event: string, reference: string, who = owner(c), kind = 'art91_without_deduction') => {
      const [line] = await invoiceLineIds(id);
      return val<string>(who, "SELECT app.set_ledger_document_option_once($1, 'invoice_line', $2, 'exemption_kind', $3, $4) AS v",
        [event, line, kind, reference]);
    };
    const generic = (who: UserCtx, kind: string, delegated = false) => val(who, delegated
      ? "SELECT app.set_ledger_document_option_once($1, 'invoice_line', $2, 'exemption_kind', $3, NULL) AS v"
      : "SELECT app.set_ledger_document_option_once($1, 'invoice_line', $2, 'exemption_kind', $3) AS v",
      [randomUUID(), historicalLine, kind]);
    const event = randomUUID();
    await expect(generic(c.as('ventes'), 'art91_without_deduction')).rejects.toThrow('immutable_row');
    await expect(generic(owner(c), 'art91_without_deduction', true)).rejects.toThrow('immutable_row');
    await expect(annotate(invoice, event, 'REF-TEST', c.as('ventes'))).rejects.toThrow('forbidden_role');
    // A genuine correction supplies the paper proof together with the new category.
    const proof = await annotate(invoice, event, 'REF-TEST');
    expect(await annotate(invoice, event, 'REF-TEST')).toBe(proof);
    await expect(annotate(invoice, event, 'DIFFERENT-REF')).rejects.toThrow('invalid_event');
    await expect(generic(c.as('ventes'), 'art92_with_deduction')).rejects.toThrow('immutable_row');
    await expect(generic(owner(c), 'art92_with_deduction', true)).rejects.toThrow('immutable_row');
    await expect(annotate(invoice, randomUUID(), 'REF-TEST', owner(c), 'art92_with_deduction')).rejects.toThrow('immutable_row');
    expect(await rows('SELECT exemption_reference, exemption_recorded_by, exemption_recorded_at FROM ledger_document_options WHERE id = $1', [proof])).toEqual([
      { exemption_reference: 'REF-TEST', exemption_recorded_by: c.co.userIds.owner, exemption_recorded_at: expect.anything() },
    ]);
    expect(await rows(`SELECT old_row->>'exemption_kind' AS former, new_row->>'exemption_reference' AS proof, user_id
        FROM audit_log WHERE table_name = 'ledger_document_options' AND row_id = $1 AND action = 'update'`, [proof])).toContainEqual({
      former: 'out_of_scope', proof: 'REF-TEST', user_id: c.co.userIds.owner,
    });
    const activation = await activate(false);
    expect(activation).toMatchObject({ ok: true, diffs: [] });
    expect(warnings(activation.checks)).toEqual([warning(unresolved, unresolvedLine!)]);
    expect(await snapshot(unresolved)).toEqual(unresolvedBefore);
    expect(await snapshot(invoice)).toEqual(before);
    const historicalBefore = await snapshot(historical);
    expect(historicalBefore).toMatchObject([{ vat_exemption_article: null, vat_exemption_reference: null }]);
    const [originalLine] = await invoiceLineIds(historical);
    const credit = await val<string>(c.as('office'), 'SELECT app.create_credit_note($1, $2::jsonb, $3::date) AS v',
      [historical, JSON.stringify([{ invoice_line_id: originalLine, qty: 0.5 }]), '2025-03-11']);
    const postCredit = () => val(c.as('office'), 'SELECT app.post_credit_note_once(gen_random_uuid(), $1) AS v', [credit]);
    await expect(postCredit()).rejects.toThrow('vat_exemption_credit_source_required');
    await annotate(historical, randomUUID(), 'REF-TEST-ORIGINAL', owner(c), 'art94_suspension');
    await postCredit();
    const [creditLine] = await invoiceLineIds(credit);
    expect(await rows('SELECT exemption_kind, exemption_reference FROM ledger_document_options WHERE target_id = $1', [creditLine])).toEqual([
      { exemption_kind: 'art94_suspension', exemption_reference: 'REF-TEST-ORIGINAL' },
    ]);
    expect(await snapshot(historical)).toEqual(historicalBefore);
    await custPay(c, 'transfer', 10000, '2025-03-12', { allocs: [{ document_id: invoice, amount_centimes: 10000 }] });
    await declare(c, 2025, 3);
    await expect(annotate(invoice, randomUUID(), 'AFTER-DECLARATION')).rejects.toThrow('document_linked');
    await expect(generic(owner(c), 'art92_with_deduction')).rejects.toThrow('document_linked');

    await val(owner(c), 'SELECT app.ledger_pause() AS v');
    const duringPause = await draft('2025-04-10');
    const [pauseLine] = await invoiceLineIds(duringPause);
    const pausedSnapshot = await snapshot(duringPause);
    const resumeEvent = randomUUID();
    const resume = () => val<string>(owner(c), 'SELECT app.ledger_resume_once($1) AS v', [resumeEvent]);
    expect(await resume()).toBe(c.co.companyId);
    const hasPauseWarning = () => t.asUser(owner(c), q => q(
      'SELECT blocking FROM app.ledger_checks() WHERE code=$1', ['vat_exemption_history_ambiguous:' + pauseLine]));
    expect(await hasPauseWarning()).toEqual([{ blocking: false }]);
    expect(await snapshot(duringPause)).toEqual(pausedSnapshot);
    await annotate(duringPause, randomUUID(), 'REF-TEST-PAUSE', owner(c), 'out_of_scope');
    expect(await hasPauseWarning()).toEqual([]);
    expect(await resume()).toBe(c.co.companyId);
    await expectLedgerClean(t, owner(c));
  });

  it('0324 keeps the historic paper basis of a sale and its full credit together', async () => {
    const c = await fresh({ booksStart: '2025-03-01', settings: { vat_regime: 'debit' } });
    const invoice = await createInvoice(t, c.as('office'), c.p.customer, [rate0(20000)], '2025-03-10');
    await approveLegacyInvoiceText(t, c, invoice);
    await postLegacyInvoice(t, c.as('office'), invoice);
    const [original] = await invoiceLineIds(invoice);
    const annotate = (line: string, kind: string, reference: string, event = randomUUID()) => val<string>(owner(c),
      "SELECT app.set_ledger_document_option_once($1,'invoice_line',$2,'exemption_kind',$3,$4) AS v", [event, line, kind, reference]);
    const event = randomUUID();
    const option = await annotate(original!, 'out_of_scope', 'PAPIER-HC', event);
    const credit = await val<string>(c.as('office'), 'SELECT app.create_credit_note($1,$2::jsonb,$3::date) AS v', [
      invoice, JSON.stringify([{ invoice_line_id: original, qty: 1 }]), '2025-03-11',
    ]);
    await val(c.as('office'), 'SELECT app.post_credit_note_once(gen_random_uuid(), $1) AS v', [credit]);
    const [reversal] = await invoiceLineIds(credit);
    await expect(annotate(original!, 'art91_without_deduction', 'PAPIER-91')).rejects.toThrow('immutable_row');
    await expect(annotate(reversal!, 'art91_without_deduction', 'PAPIER-91')).rejects.toThrow('vat_exemption_credit_source_required');
    expect(await annotate(original!, 'out_of_scope', 'PAPIER-HC', event)).toBe(option);
    const f = await figs(c, 2025, 3);
    expect(lineBase(f, 'collected', 'exempt:out_of_scope')).toBe(0);
    expect(lineBase(f, 'collected', 'exempt:art91_without_deduction')).toBe(0);
    await expectLedgerClean(t, owner(c));
  });

  it.each(['debit', 'encaissement'])('0324 uses issued article and hors champ evidence through partial credits (%s)', async (regime) => {
    const c = await fresh({ booksStart: '2025-03-01', settings: { vat_regime: regime, default_exemption_kind: 'art92_with_deduction' } });
    const invoice = await createInvoice(t, c.as('office'), c.p.customer, [rate0(30000, 'Statutaire'), rate0(20000, 'Hors champ')], '2025-03-10');
    const [statutory, outside] = await invoiceLineIds(invoice);
    const save = (proof: object[]) => val(c.as('office'), 'SELECT app.update_invoice_draft($1, NULL, NULL, $2::jsonb) AS v', [invoice, JSON.stringify(proof)]);
    const outsideProof = { line_id: outside, out_of_scope: true, reference: '  REF-HC-TEST  ' };
    const statutoryProof = { line_id: statutory, article: '91', reference: 'REF-91-TEST' };
    // Both a conflicting manual option and a conflicting company default exist.
    await setKind(c, statutory!, 'art94_suspension');
    await expect(save([{ ...outsideProof, article: '92' }])).rejects.toThrow('invalid_event');
    await expect(save([{ ...outsideProof, reference: '  ' }])).rejects.toThrow('invalid_event');
    await expect(save([{ ...outsideProof, out_of_scope: false }])).rejects.toThrow('invalid_event');
    await save([statutoryProof, { line_id: outside, article: '92', reference: 'REF-HC-TEST' }]);
    await approveInvoiceText(t, c, invoice);
    await save([outsideProof]);
    await expect(postInvoice(t, c.as('office'), invoice)).rejects.toThrow('check_required');
    await approveInvoiceText(t, c, invoice);
    expect(await rows(`SELECT snapshot->'lines'->1 AS line FROM text_checks WHERE subject_id=$1 AND status='approved'
      ORDER BY subject_rev DESC LIMIT 1`, [invoice])).toMatchObject([{ line: {
      vat_out_of_scope: true, vat_exemption_reference: 'REF-HC-TEST', vat_exemption_note: 'Hors champ de TVA — REF-HC-TEST',
    } }]);
    await val(c.as('office'), 'SELECT app.post_invoice($1, NULL, $2::jsonb) AS v', [invoice, JSON.stringify([outsideProof, statutoryProof])]);
    await expect(setKind(c, outside!, 'art92_with_deduction')).rejects.toThrow('immutable_row');
    const issued = (id: string) => val<{ lines: object[] }>(c.as('office'), 'SELECT app.invoice_ubl_source($1) AS v', [id]);
    const checkIssued = async (id: string) => expect((await issued(id)).lines).toMatchObject([
      { vatOutOfScope: false, vatExemptionCode: 'CGI-91', vatExemptionNote: 'REF-91-TEST' },
      { vatOutOfScope: true, vatExemptionCode: null, vatExemptionNote: 'REF-HC-TEST' },
    ]);
    await checkIssued(invoice);
    const credit = await val<string>(c.as('office'), 'SELECT app.create_credit_note($1, $2::jsonb, $3::date) AS v',
      [invoice, JSON.stringify([statutory, outside].map(invoice_line_id => ({ invoice_line_id, qty: 0.5 }))), '2025-03-11']);
    await val(c.as('office'), 'SELECT app.post_credit_note_once(gen_random_uuid(), $1) AS v', [credit]);
    await checkIssued(credit);
    await custPay(c, 'transfer', 25000, '2025-03-12', { allocs: [{ document_id: invoice, amount_centimes: 25000 }] });
    const march = await figs(c, 2025, 3);
    expect(lineBase(march, 'collected', 'exempt:art91_without_deduction')).toBe(15000);
    expect(lineBase(march, 'collected', 'exempt:out_of_scope')).toBe(10000);
    expect(lineBase(march, 'collected', 'exempt:art92_with_deduction')).toBe(0);
    expect(lineBase(march, 'collected', 'exempt:art94_suspension')).toBe(0);
    expect(flagOf(march, 'collected', 'exempt:out_of_scope')).toBeNull();
    await declare(c, 2025, 3);
    expect(await figs(c, 2025, 3)).toEqual(march);
    await expectLedgerClean(t, owner(c));
  });

  it('L2 VTE-01 protects an out-of-scope option inherited from an earlier draft line id', async () => {
    const c = await fresh({ on: false });
    const lines = [rate0(10000, 'Prestation hors champ')];
    const invoice = await createInvoice(t, c.as('office'), c.p.customer, lines, '2025-03-10');
    const [oldLine] = await invoiceLineIds(invoice);
    await setKind(c, oldLine!, 'out_of_scope');
    await t.asUser(c.as('office'), (q) => q('SELECT app.update_invoice_draft($1, NULL, $2::jsonb)', [invoice, JSON.stringify(lines)]));
    await approveLegacyInvoiceText(t, c, invoice);
    await postLegacyInvoice(t, c.as('office'), invoice);

    const [currentLine] = await invoiceLineIds(invoice);
    expect(currentLine).not.toBe(oldLine);
    await expect(setKind(c, currentLine!, 'art92_with_deduction')).rejects.toThrow('immutable_row');
    expect(await rows('SELECT exemption_kind FROM ledger_document_options WHERE target_id = $1', [oldLine])).toEqual([
      { exemption_kind: 'out_of_scope' },
    ]);
    expect(await rows('SELECT exemption_kind FROM ledger_document_options WHERE target_id = $1', [currentLine])).toEqual([]);
    const proof = await val<string>(owner(c),
      "SELECT app.set_ledger_document_option_once($1, 'invoice_line', $2, 'exemption_kind', 'art92_with_deduction', $3) AS v",
      [randomUUID(), currentLine, 'REF-TEST-CORRECTION']);
    expect(await rows('SELECT exemption_kind, exemption_reference FROM ledger_document_options WHERE id = $1', [proof])).toEqual([
      { exemption_kind: 'art92_with_deduction', exemption_reference: 'REF-TEST-CORRECTION' },
    ]);
    expect(await rows('SELECT exemption_kind FROM ledger_document_options WHERE target_id = $1', [oldLine])).toEqual([
      { exemption_kind: 'out_of_scope' },
    ]);
    await expectLedgerClean(t, owner(c));
  });

  it('historical ledger classification: 30000 tagged art. 92 and 20000 tagged art. 91 -> two lines; an untagged 0 % line follows default_exemption_kind; the choice survives a new save of the draft; art. 91 with prorata 100 % warns', async () => {
    const X = await fresh({ booksStart: '2025-03-01', settings: { vat_regime: 'debit' } });
    const lines = [rate0(30000, 'Export A'), rate0(20000, 'Export B'), rate0(10000, 'Export C'), serviceLine(10000)];
    const inv = await createInvoice(t, X.as('office'), X.p.customer, lines, '2025-03-10');
    const [l1, l2] = await invoiceLineIds(inv);
    await setKind(X, l1!, 'art92_with_deduction');
    await setKind(X, l2!, 'art91_without_deduction');
    // the draft is saved again: lines are deleted and inserted with new ids
    await t.asUser(X.as('ventes'), (q) => q('SELECT app.update_invoice_draft($1, NULL, $2::jsonb)', [inv, JSON.stringify(lines)]));
    expect((await invoiceLineIds(inv))[0]).not.toBe(l1);
    await approveLegacyInvoiceText(t, X, inv);
    await postLegacyInvoice(t, X.as('office'), inv, X.cat.warehouse);
    const f = await figs(X, 2025, 3);
    expect(lineBase(f, 'collected', 'exempt:art92_with_deduction')).toBe(40000);
    expect(lineBase(f, 'collected', 'exempt:art91_without_deduction')).toBe(20000);
    expect(flagOf(f, 'collected', 'exempt:art91_without_deduction')).toContain('art91_prorata_100');
    expect(lineBase(f, 'collected', 'sales', 2000)).toBe(10000);
    expect(total(f, 'collected')).toBe(2000);
    await saveSettings(X, { default_exemption_kind: 'out_of_scope', vat_prorata_bp: 9000 });
    const g = await figs(X, 2025, 3);
    expect(lineBase(g, 'collected', 'exempt:out_of_scope')).toBe(10000);
    expect(lineBase(g, 'collected', 'exempt:art92_with_deduction')).toBe(30000);
    expect(flagOf(g, 'collected', 'exempt:art91_without_deduction')).toBeNull();
    await expectLedgerClean(t, owner(X));
  });

  it('historical ledger classification: an option left on a position that is no longer a 0 % line is ignored; a line option is refused on a 20 % line', async () => {
    const X = await fresh({ booksStart: '2025-03-01', settings: { vat_regime: 'debit' } });
    const inv = await createInvoice(t, X.as('office'), X.p.customer, [rate0(30000), serviceLine(10000)], '2025-03-10');
    const [l1, l2] = await invoiceLineIds(inv);
    await setKind(X, l1!, 'art94_suspension');
    await expect(setKind(X, l2!, 'art94_suspension')).rejects.toThrow('invalid_event');
    // the first line becomes a 20 % line, the 0 % line moves to position 2
    await t.asUser(X.as('ventes'), (q) => q('SELECT app.update_invoice_draft($1, NULL, $2::jsonb)', [inv, JSON.stringify([serviceLine(10000), rate0(30000)])]));
    await approveLegacyInvoiceText(t, X, inv);
    await postLegacyInvoice(t, X.as('office'), inv, X.cat.warehouse);
    const f = await figs(X, 2025, 3);
    expect(lineBase(f, 'collected', 'exempt:art92_with_deduction')).toBe(30000); // default kind: the position-1 option is not on a 0 % line
    expect(lineBase(f, 'collected', 'exempt:art94_suspension')).toBe(0);
  });
});

// ---- catch-up, credit, order, declared months -----------------------------------------------------------------------------------
describe('catch-up rule: a declared return never changes', () => {
  it('April declared; an allocation later attached to a payment cleared in April shows in May', async () => {
    const K = await fresh({ booksStart: '2025-03-01' });
    const inv = await postInv(K, [serviceLine(25000)], '2025-03-10'); // VAT 5000, TTC 30000
    await custPay(K, 'transfer', 15000, '2025-04-10', { allocs: [{ document_id: inv, amount_centimes: 15000 }] });
    const p2 = await custPay(K, 'transfer', 15000, '2025-04-25');
    await setRate(K, p2, 0);
    await declare(K, 2025, 3);
    const rApr = await declare(K, 2025, 4);
    expect((await settlement(K, rApr)).lines).toEqual(['Cr 4456 2500', 'Dr 4455 2500']);
    await allocate(K, p2, inv, 15000);
    const may = await figs(K, 2025, 5);
    expect(lineVat(may, 'collected', 'sales', 2000)).toBe(2500);
    expect(lineBase(may, 'collected', 'advance', 0)).toBe(-15000);
    expect(total(may, 'collected')).toBe(2500);
    const apr = await figs(K, 2025, 4);
    expect(total(apr, 'collected')).toBe(2500);
    expect(lineBase(apr, 'collected', 'advance', 0)).toBe(15000);
    await expectLedgerClean(t, owner(K));
  });
});

describe('credit carried and used', () => {
  it('March collected 10000, deductible 25000 -> Dr 4455 10000, Dr 3456 15000, Cr 34552 25000; April collected 40000, deductible 5000 -> uses the credit; 3456 back to 0', async () => {
    const C = await fresh({ booksStart: '2025-03-01', settings: { vat_regime: 'debit' } });
    await postInv(C, [serviceLine(50000)], '2025-03-05');
    const b1 = await bill(C, 150000, 25000, '2025-03-06');
    await pay(C, b1, 150000, '2025-03-10');
    const mar = await figs(C, 2025, 3);
    expect([total(mar, 'collected'), total(mar, 'deductible'), total(mar, 'due'), total(mar, 'credit'), total(mar, 'credit_used')]).toEqual([10000, 25000, 0, 15000, 0]);
    const rMar = await declare(C, 2025, 3);
    expect((await settlement(C, rMar)).lines).toEqual(['Cr 34552 25000', 'Dr 3456 15000', 'Dr 4455 10000']);
    expect(await balance(C, '3456')).toBe(15000);
    await postInv(C, [serviceLine(200000)], '2025-04-05');
    const b2 = await bill(C, 30000, 5000, '2025-04-06');
    await pay(C, b2, 30000, '2025-04-10');
    const apr = await figs(C, 2025, 4);
    expect([total(apr, 'collected'), total(apr, 'deductible'), total(apr, 'credit_used'), total(apr, 'due'), total(apr, 'credit')]).toEqual([40000, 5000, 15000, 20000, 0]);
    const rApr = await declare(C, 2025, 4);
    expect((await settlement(C, rApr)).lines).toEqual(['Cr 3456 15000', 'Cr 34552 5000', 'Cr 4456 20000', 'Dr 4455 40000'].sort());
    expect(await balance(C, '3456')).toBe(0);
    expect(await balance(C, '4456')).toBe(-20000);
    const row = (await rows<{ due: string; credit: string; used: string }>(`SELECT due_centimes::text AS due, credit_centimes::text AS credit, credit_used_centimes::text AS used FROM vat_returns WHERE company_id = $1 AND period_no = 4`, [C.co.companyId]))[0]!;
    expect(row).toEqual({ due: '20000', credit: '0', used: '15000' });
    await expectLedgerClean(t, owner(C));
  });
});

describe('declaration: order, replay, permissions, declared months', () => {
  it('in order from the period of books_start; once; replay with the same event answers the same id; future period and bad numbers refused; office cannot declare nor read', async () => {
    const O = await fresh({ booksStart: '2025-03-01' });
    await expect(declare(O, 2025, 4)).rejects.toThrow('invalid_transition');
    await expect(declare(O, 2025, 2)).rejects.toThrow('invalid_transition');
    await expect(declare(O, 2099, 1)).rejects.toThrow('invalid_date');
    await expect(declare(O, 2025, 13)).rejects.toThrow('invalid_event');
    await expect(val(O.as('office'), 'SELECT app.declare_vat_return_once($1, 2025, 3)::text AS v', [randomUUID()])).rejects.toThrow('forbidden_role');
    await expect(t.asUser(O.as('office'), (q) => q('SELECT * FROM app.ledger_vat_return(2025, 3)'))).rejects.toThrow('forbidden_role');
    const ev = randomUUID();
    const id = await declare(O, 2025, 3, ev);
    expect(await declare(O, 2025, 3, ev)).toBe(id);
    await expect(declare(O, 2025, 3)).rejects.toThrow('invalid_transition');
    await expect(val(owner(O), 'SELECT app.declare_vat_return_once($1, 2025, 4)::text AS v', [ev])).rejects.toThrow('invalid_event'); // same event, other content
    await declare(O, 2025, 4);
    // append-only, and nobody writes it directly
    await expect(rows('UPDATE vat_returns SET due_centimes = 1 WHERE id = $1', [id])).rejects.toThrow('immutable_row');
    await expect(rows('DELETE FROM vat_returns WHERE id = $1', [id])).rejects.toThrow('immutable_row');
    await expect(t.asUser(owner(O), (q) => q('DELETE FROM vat_returns'))).rejects.toThrow();
    const mine = await t.asUser(owner(O), (q) => q<{ n: string }>('SELECT count(*)::text AS n FROM vat_returns'));
    expect(mine[0]!.n).toBe('2');
  });

  it('a books start in the middle of a month: the first declarable period is the one that contains it', async () => {
    const M = await fresh({ booksStart: '2025-03-15' });
    await expect(declare(M, 2025, 2)).rejects.toThrow('invalid_transition');
    await declare(M, 2025, 3);
    await declare(M, 2025, 4);
  });

  it('reports exactly the months covered by a quarter using the same rule as reopening, scoped to the active ledger', async () => {
    const Q = await fresh({ settings: { vat_period: 'quarterly' } });
    const other = await fresh();
    const read = () => t.asUser(Q.as('finance'), q => q<{ id: string; declared: boolean }>(
      `SELECT period_id AS id, app._ledger_period_declared(period_id) AS declared
         FROM app.ledger_periods() WHERE start_date BETWEEN '2025-01-01' AND '2025-04-01' ORDER BY start_date`));
    expect((await read()).map(p => p.declared)).toEqual([false, false, false, false]);
    await declare(Q, 2025, 1);
    const periods = await read();
    expect(periods.map(p => p.declared)).toEqual([true, true, true, false]);
    const id = periods[0]!.id;
    expect(await val(owner(other), 'SELECT app._ledger_period_declared($1) AS v', [id])).toBe(false);
    await expect(val(Q.as('ventes'), 'SELECT app._ledger_period_declared($1) AS v', [id])).rejects.toThrow('forbidden_role');
    expect(await rows(`SELECT has_function_privilege('app_user', 'app._ledger_period_declared(uuid,uuid)', 'EXECUTE') AS internal`))
      .toEqual([{ internal: false }]);
  });

  it('a declared month cannot be unlocked (document_linked); the declaration needs an open month (period_locked)', async () => {
    const U = await fresh({ booksStart: '2025-03-01' });
    await declare(U, 2025, 3);
    await val(owner(U), 'SELECT app.lock_period_once($1, 2025, 3)::text AS v', [randomUUID()]);
    await expect(val(owner(U), 'SELECT app.unlock_period_once($1, 2025, 3, $2)::text AS v', [randomUUID(), 'Erreur de saisie'])).rejects.toThrow('document_linked');
    const L = await fresh({ booksStart: '2025-03-01' });
    await lockPeriodForTest(t, L.co.companyId, 2025, 3);
    await expect(declare(L, 2025, 3)).rejects.toThrow('period_locked');
  });

  it('checks survive a declaration: declare March, type an opening entry on 4455 / 3455 / 3456, lock March -> ledger_checks all 0 and the lock works', async () => {
    const S = await fresh({ booksStart: '2025-03-01' });
    const inv = await postInv(S, [serviceLine(25000)], '2025-03-10');
    await custPay(S, 'transfer', 30000, '2025-03-12', { allocs: [{ document_id: inv, amount_centimes: 30000 }] });
    const b = await bill(S, 72000, 12000, '2025-03-05');
    await pay(S, b, 72000, '2025-03-20');
    await declare(S, 2025, 3);
    await t.asUser(owner(S), (q) =>
      q(`SELECT app.post_ledger_entry_once($1, 'AN', '2025-03-01'::date, 'Ouverture TVA', '', $2::jsonb)`, [
        randomUUID(),
        JSON.stringify([{ account: '4455', credit: 5000 }, { account: '34552', debit: 3000 }, { account: '3456', debit: 2000 }]),
      ]),
    );
    await expectLedgerClean(t, owner(S));
    await val(owner(S), 'SELECT app.lock_period_once($1, 2025, 3)::text AS v', [randomUUID()]);
    await expectLedgerClean(t, owner(S));
    const chk = await t.asUser(owner(S), (q) => q<{ code: string; diff: string }>(`SELECT code, diff_centimes::text AS diff FROM app._ledger_checks_vat()`));
    expect(chk.map((x) => x.code).sort()).toEqual(['vat_returns_entry', 'vat_withheld_account']);
    expect(chk.every((x) => x.diff === '0')).toBe(true);
  });
});

// ---- settings by period (replaces the permanent freeze of Block A) -------------------------------------------------------------
describe('VAT settings by period', () => {
  it('after a declared return a setting changes from the first period not yet declared; the declared period never moves', async () => {
    const S = await fresh({ booksStart: '2025-03-01' });
    const b1 = await bill(S, 72000, 12000, '2025-03-05');
    await pay(S, b1, 72000, '2025-03-20');
    const b2 = await bill(S, 72000, 12000, '2025-04-05');
    await pay(S, b2, 72000, '2025-04-20');
    await declare(S, 2025, 3);
    await saveSettings(S, { vat_prorata_bp: 5000 });
    const hist = await rows<{ effective_from: string; p: number }>(`SELECT effective_from::text, vat_prorata_bp AS p FROM ledger_vat_settings_history WHERE company_id = $1 ORDER BY effective_from`, [S.co.companyId]);
    expect(hist).toEqual([{ effective_from: '0001-01-01', p: 10000 }, { effective_from: '2025-04-01', p: 5000 }]);
    expect(total(await figs(S, 2025, 3), 'deductible')).toBe(12000); // declared: frozen
    const apr = await figs(S, 2025, 4);
    expect(total(apr, 'deductible')).toBe(6000);
    expect(lineVat(apr, 'lost', 'prorata:charges')).toBe(6000);
    await saveSettings(S, { vat_prorata_bp: 8000 }); // again, still before April is declared: the same effective day
    expect(total(await figs(S, 2025, 4), 'deductible')).toBe(9600);
    const hist2 = await rows<{ n: string }>(`SELECT count(*)::text AS n FROM ledger_vat_settings_history WHERE company_id = $1`, [S.co.companyId]);
    expect(hist2[0]!.n).toBe('2');
    await declare(S, 2025, 4);
    await saveSettings(S, { vat_prorata_bp: 10000, penalty_vat_due: false, default_item_nature: 'goods' });
    expect(total(await figs(S, 2025, 4), 'deductible')).toBe(9600);
    expect(total(await figs(S, 2025, 3), 'deductible')).toBe(12000);
    // a setting that is not a VAT setting does not write history
    const n3 = await rows<{ n: string }>(`SELECT count(*)::text AS n FROM ledger_vat_settings_history WHERE company_id = $1`, [S.co.companyId]);
    expect(n3[0]!.n).toBe('3');
    await expectLedgerClean(t, owner(S));
  });

  it('quarterly returns start only at a quarter boundary: refused while the last declared month is not a quarter end', async () => {
    const Q = await fresh({ booksStart: '2025-01-01' });
    await declare(Q, 2025, 1);
    await declare(Q, 2025, 2);
    await expect(saveSettings(Q, { vat_period: 'quarterly' })).rejects.toThrow('invalid_transition');
    await declare(Q, 2025, 3);
    await saveSettings(Q, { vat_period: 'quarterly' });
    const rQ2 = await declare(Q, 2025, 2); // April to June
    expect(rQ2).toMatch(/^[0-9a-f-]{36}$/);
    const kinds = await rows<{ period_kind: string; period_start: string; period_end: string }>(
      `SELECT period_kind, period_start::text, period_end::text FROM vat_returns WHERE company_id = $1 ORDER BY period_start`,
      [Q.co.companyId],
    );
    expect(kinds.map((x) => [x.period_kind, x.period_start, x.period_end])).toEqual([
      ['monthly', '2025-01-01', '2025-01-31'], ['monthly', '2025-02-01', '2025-02-28'], ['monthly', '2025-03-01', '2025-03-31'], ['quarterly', '2025-04-01', '2025-06-30'],
    ]);
    await expect(declare(Q, 2025, 2)).rejects.toThrow('invalid_transition'); // once
    await declare(Q, 2025, 3); // the next quarter: July to September
  });

  it('the regime of a document is the one in force on its date: an invoice of March counted at invoicing (debit), one of May counted at payment (encaissement)', async () => {
    const R = await fresh({ booksStart: '2025-03-01', settings: { vat_regime: 'debit' } });
    await postInv(R, [serviceLine(100000)], '2025-03-10');
    await declare(R, 2025, 3);
    await saveSettings(R, { vat_regime: 'encaissement' });
    const inv = await postInv(R, [serviceLine(50000)], '2025-05-10'); // VAT 10000, TTC 60000
    await declare(R, 2025, 4);
    expect(total(await figs(R, 2025, 5), 'collected')).toBe(0); // May invoice not paid yet
    await custPay(R, 'transfer', 60000, '2025-06-05', { allocs: [{ document_id: inv, amount_centimes: 60000 }] });
    expect(total(await figs(R, 2025, 5), 'collected')).toBe(0);
    expect(total(await figs(R, 2025, 6), 'collected')).toBe(10000);
    expect(total(await figs(R, 2025, 3), 'collected')).toBe(20000); // declared: frozen
  });
});

describe('isolation and rights', () => {
  it('another company sees none of it; a direct insert into the VAT tables is refused', async () => {
    const A = await fresh({ booksStart: '2025-03-01' });
    const B = await fresh({ booksStart: '2025-03-01' });
    await postInv(A, [serviceLine(100000)], '2025-03-05');
    await saveSettings(A, { vat_regime: 'debit' });
    expect(total(await figs(A, 2025, 3), 'collected')).toBe(20000);
    expect(total(await figs(B, 2025, 3), 'collected')).toBe(0);
    await declare(A, 2025, 3);
    expect((await t.asUser(owner(B), (q) => q<{ n: string }>('SELECT count(*)::text AS n FROM vat_returns')))[0]!.n).toBe('0');
    await expect(t.asUser(owner(A), (q) => q(`INSERT INTO ledger_opening_vat (company_id, invoice_id, vat_centimes, vat_rate_bp, created_by) VALUES ($1, NULL, 1, 1, $2)`, [A.co.companyId, A.co.userIds.owner]))).rejects.toThrow();
    await expect(t.asUser(owner(A), (q) => q(`UPDATE ledger_vat_settings_history SET vat_prorata_bp = 1`))).rejects.toThrow();
    const a = await rows<{ n: string }>(`SELECT count(*)::text AS n FROM audit_log WHERE company_id = $1 AND table_name = 'vat_returns'`, [A.co.companyId]);
    expect(a[0]!.n).toBe('1');
  });
});

describe('checks of this area', () => {
  it('vat_returns_entry sees a declared return with figures and no settlement entry; vat_withheld_account follows the withholdings', async () => {
    const K = await fresh({ booksStart: '2025-03-01' });
    const rowOf = async (code: string): Promise<{ expected: string; actual: string; diff: string; blocking: boolean }> =>
      (
        await t.asUser(owner(K), (q) =>
          q<{ expected: string; actual: string; diff: string; blocking: boolean }>(
            `SELECT expected_centimes::text AS expected, actual_centimes::text AS actual, diff_centimes::text AS diff, blocking FROM app._ledger_checks_vat() WHERE code = $1`,
            [code],
          ),
        )
      )[0]!;
    expect(await rowOf('vat_returns_entry')).toEqual({ expected: '0', actual: '0', diff: '0', blocking: true });
    // a return the application never wrote (admin only): figures but no entry
    await rows(
      `INSERT INTO vat_returns (company_id, year, period_no, period_kind, period_start, period_end, regime, lines, collected_centimes, deductible_centimes,
                               withheld_centimes, credit_used_centimes, due_centimes, credit_centimes, declared_by)
       VALUES ($1, 2025, 3, 'monthly', '2025-03-01', '2025-03-31', 'encaissement', '[]', 100, 0, 0, 0, 100, 0, $2)`,
      [K.co.companyId, K.co.userIds.owner],
    );
    expect(await rowOf('vat_returns_entry')).toEqual({ expected: '0', actual: '1', diff: '1', blocking: true });
    expect((await rowOf('vat_withheld_account')).blocking).toBe(false);
  });
});

describe('security read fixes (Task 13)', () => {
  it('H1: a bill excluded for a missing ICE in return 1 is deducted AND listed in return 2 once the ICE is typed', async () => {
    const R = await fresh({ booksStart: '2025-03-01' });
    const sup2 = (
      await rows<{ id: string }>(`INSERT INTO suppliers (company_id, name, photo_path, tax_id, created_by) VALUES ($1, 'Sans ICE', 'p.jpg', '777', $2) RETURNING id::text`, [
        R.co.companyId,
        R.co.userIds.owner,
      ])
    )[0]!.id;
    const b = await bill(R, 72000, 12000, '2025-03-05', undefined, { supplier_id: sup2 });
    await suppPayTo(R, sup2, b, 72000, '2025-03-20');
    expect(total(await figs(R, 2025, 3), 'deductible')).toBe(0);
    await declare(R, 2025, 3);
    await rows(`UPDATE suppliers SET ice = '001234567000089' WHERE id = $1`, [sup2]);
    const apr = await figs(R, 2025, 4);
    expect(total(apr, 'deductible')).toBe(12000);
    const rel = (await releve(R, 2025, 4)).filter((x) => x.status === 'deducted');
    expect(rel.reduce((a, x) => a + Number(x.vat), 0)).toBe(12000);
    expect(rel[0]!.sice).toBe('001234567000089');
  });

  it('M1: a declared monthly period stays readable after the switch to quarterly (p_kind)', async () => {
    const Q = await fresh({ booksStart: '2025-01-01' });
    const b = await bill(Q, 72000, 12000, '2025-03-05');
    await pay(Q, b, 72000, '2025-03-20');
    for (const p of [1, 2, 3]) await declare(Q, 2025, p);
    await saveSettings(Q, { vat_period: 'quarterly' });
    const frozen = await t.asUser(owner(Q), (q) => q<{ v: string }>(`SELECT vat_centimes::text AS v FROM app.ledger_vat_return(2025, 3, 'monthly') WHERE side = 'total' AND line = 'deductible'`));
    const snapshot = (kind: string) => val<{ filed: boolean; figures: { line: string; vat_centimes: string }[] }>(
      owner(Q), 'SELECT app.ledger_vat_review(2025, 3, $1) AS v', [kind]);
    const march = await snapshot('monthly');
    expect(march.filed).toBe(true);
    expect(march.figures.find(r => r.line === 'deductible')?.vat_centimes).toBe('12000');
    expect((await snapshot('quarterly')).filed).toBe(false);
    expect(frozen[0]!.v).toBe('12000');
    const rel = await t.asUser(owner(Q), (q) => q<{ n: string }>(`SELECT count(*)::text AS n FROM app.ledger_vat_deductions(2025, 3, 'monthly')`));
    expect(rel[0]!.n).toBe('1');
    expect(total(await figs(Q, 2025, 3), 'deductible')).toBe(0); // the default kind is now quarterly: Q3
    await expect(t.asUser(owner(Q), (q) => q(`SELECT * FROM app.ledger_vat_return(2025, 3, 'weekly')`))).rejects.toThrow('invalid_event');
  });

  it('M2: CSV keeps TTC = HT + VAT deducted + VAT lost, doubles quotes and neutralises formulas', async () => {
    const C = await fresh({ booksStart: '2025-03-01' });
    await rows(`UPDATE suppliers SET name = '=cmd|"x"' WHERE id = $1`, [C.p.supplier]);
    const b = await bill(C, 600000, 100000, '2025-03-05', [{ description: '@SUM(A1)', line_total_centimes: 600000, vat_centimes: 100000, vat_rate_bp: 2000 }]);
    await pay(C, b, 600000, '2025-03-10', 'cash', C.register);
    const csv = await val<string>(owner(C), 'SELECT app.ledger_vat_deductions_csv(2025, 3) AS v');
    const row = csv.split('\n')[1]!;
    expect(row).toContain(';5000,00;833,33;6000,00;');
    expect(row).toContain(`"'@SUM(A1)"`);
    expect(row).toContain(`"'=cmd|""x"""`);
  });

  it('historical ledger classification: M5: an option only follows a line with the same position AND description', async () => {
    const X = await fresh({ booksStart: '2025-03-01', settings: { vat_regime: 'debit' } });
    const inv = await createInvoice(t, X.as('office'), X.p.customer, [rate0(30000, 'Export A'), serviceLine(10000)], '2025-03-10');
    const [l1] = await invoiceLineIds(inv);
    await setKind(X, l1!, 'art94_suspension');
    await t.asUser(X.as('ventes'), (q) => q('SELECT app.update_invoice_draft($1, NULL, $2::jsonb)', [inv, JSON.stringify([rate0(30000, 'Autre export'), serviceLine(10000)])]));
    await approveLegacyInvoiceText(t, X, inv);
    await postLegacyInvoice(t, X.as('office'), inv, X.cat.warehouse);
    const f = await figs(X, 2025, 3);
    expect(lineBase(f, 'collected', 'exempt:art94_suspension')).toBe(0);
    expect(lineBase(f, 'collected', 'exempt:art92_with_deduction')).toBe(30000);
  });

  it('M6: a décompte invoice fully paid with no recorded withholding raises a red flag row (VAT never declared)', async () => {
    const { D, inv } = await decompteCo();
    await custPay(D, 'transfer', 1050000, '2025-04-10', { allocs: [{ document_id: inv, amount_centimes: 1050000 }] });
    const apr = await figs(D, 2025, 4);
    const flag = apr.find((x) => x.side === 'flag' && x.line === 'flag:withholding_not_recorded');
    expect(flag?.flag).toBe('withholding_not_recorded');
    expect(Number(flag?.vat)).toBe(150000);
    expect(total(apr, 'collected')).toBe(50000); // only VAT - RS is declared
    await withhold(D, inv, 150000, '2025-04-20');
    const apr2 = await figs(D, 2025, 4);
    expect(apr2.find((x) => x.side === 'flag')).toBeUndefined();
    expect(total(apr2, 'collected')).toBe(200000);
  });
});

describe('verdict Task 13 F1-F5, S1, S2', () => {
  it('F2: a bill refused by the relevé (no ICE) moves its VAT from 34552 to vat_lost_charge; the ICE typed next month brings it back and deducts it', async () => {
    const R = await fresh({ booksStart: '2025-03-01' });
    const sup2 = (
      await rows<{ id: string }>(`INSERT INTO suppliers (company_id, name, photo_path, tax_id, created_by) VALUES ($1, 'Sans ICE', 'p.jpg', '777', $2) RETURNING id::text`, [
        R.co.companyId,
        R.co.userIds.owner,
      ])
    )[0]!.id;
    const b = await bill(R, 120000, 20000, '2025-03-05', undefined, { supplier_id: sup2 });
    await suppPayTo(R, sup2, b, 120000, '2025-03-20');
    const mar = await figs(R, 2025, 3);
    expect(total(mar, 'deductible')).toBe(0);
    expect(lineVat(mar, 'lost', 'excluded:charges', 2000)).toBe(20000);
    const rMar = await declare(R, 2025, 3);
    expect((await settlement(R, rMar)).lines).toEqual(['Cr 34552 20000', 'Dr 6165 20000']);
    expect(await balance(R, '34552')).toBe(0);
    expect((await releve(R, 2025, 3)).map((x) => [x.status, x.missing])).toEqual([['excluded', 'ICE manquant']]);
    await rows(`UPDATE suppliers SET ice = '001234567000089' WHERE id = $1`, [sup2]);
    const apr = await figs(R, 2025, 4);
    expect(total(apr, 'deductible')).toBe(20000);
    expect(lineVat(apr, 'lost', 'excluded:charges', 2000)).toBe(-20000);
    await declare(R, 2025, 4);
    expect(await balance(R, '6165')).toBe(0);
    await expectLedgerClean(t, owner(R));
  });

  it('F3: an expense with a supplier and no receipt number is deducted and marked internal; the receipt number typed is shown, not marked; frozen after a return', async () => {
    const E = await fresh({ booksStart: '2025-03-01' });
    const ex = await expense(E, { expense_date: '2025-03-12' });
    const row = (await releve(E, 2025, 3))[0]!;
    expect(row.status).toBe('deducted');
    expect(row.invoice_no).toMatch(/^2025\/\d+$|^\d{4}\/\d+$/);
    const internal = (): Promise<{ n: boolean; no: string }[]> =>
      t.asUser(owner(E), (q) => q<{ n: boolean; no: string }>(`SELECT invoice_no_internal AS n, invoice_no AS no FROM app.ledger_vat_deductions(2025, 3)`));
    expect((await internal())[0]!.n).toBe(true);
    const csv0 = await val<string>(owner(E), 'SELECT app.ledger_vat_deductions_csv(2025, 3) AS v');
    expect(csv0.split('\n')[1]).toContain(';oui;');
    await t.asUser(owner(E), (q) => q(`SELECT app.set_ledger_document_option_once($1, 'expense', $2, 'supplier_doc_ref', 'TK-0042')`, [randomUUID(), ex]));
    expect(await internal()).toEqual([{ n: false, no: 'TK-0042' }]);
    expect((await val<string>(owner(E), 'SELECT app.ledger_vat_deductions_csv(2025, 3) AS v')).split('\n')[1]).toContain(';"TK-0042";non;');
    await expect(t.asUser(owner(E), (q) => q(`SELECT app.set_ledger_document_option_once($1, 'expense', $2, 'supplier_doc_ref', '  ')`, [randomUUID(), ex]))).rejects.toThrow('invalid_event');
    await declare(E, 2025, 3);
    await expect(t.asUser(owner(E), (q) => q(`SELECT app.set_ledger_document_option_once($1, 'expense', $2, 'supplier_doc_ref', 'TK-9')`, [randomUUID(), ex]))).rejects.toThrow('document_linked');
  });

  it('F4: the exemption kind of a posted invoice line can be corrected until a declared return counted it (debit and encaissement)', async () => {
    const X = await fresh({ booksStart: '2025-03-01', settings: { vat_regime: 'debit' } });
    const inv = await createInvoice(t, X.as('office'), X.p.customer, [rate0(30000, 'Export A'), serviceLine(10000)], '2025-03-10');
    await approveLegacyInvoiceText(t, X, inv);
    await postLegacyInvoice(t, X.as('office'), inv, X.cat.warehouse);
    const [l1] = await invoiceLineIds(inv);
    expect(lineBase(await figs(X, 2025, 3), 'collected', 'exempt:art92_with_deduction')).toBe(30000);
    await setKind(X, l1!, 'art94_suspension');
    const f = await figs(X, 2025, 3);
    expect(lineBase(f, 'collected', 'exempt:art94_suspension')).toBe(30000);
    expect(lineBase(f, 'collected', 'exempt:art92_with_deduction')).toBe(0);
    await declare(X, 2025, 3);
    await expect(setKind(X, l1!, 'art91_without_deduction')).rejects.toThrow('document_linked');
    // encaissement: refused once a payment of the invoice counted in a declared period
    const E = await fresh({ booksStart: '2025-03-01' });
    const inv2 = await createInvoice(t, E.as('office'), E.p.customer, [rate0(30000, 'Export A'), serviceLine(10000)], '2025-03-10');
    await approveLegacyInvoiceText(t, E, inv2);
    await postLegacyInvoice(t, E.as('office'), inv2, E.cat.warehouse);
    const [m1] = await invoiceLineIds(inv2);
    await setKind(E, m1!, 'art94_suspension');
    await declare(E, 2025, 3); // nothing paid yet: not counted
    await setKind(E, m1!, 'art91_without_deduction');
    await custPay(E, 'transfer', 42000, '2025-04-05', { allocs: [{ document_id: inv2, amount_centimes: 42000 }] });
    await declare(E, 2025, 4);
    await expect(setKind(E, m1!, 'out_of_scope')).rejects.toThrow('document_linked');
  });

  it('F5: the CSV writes dirhams with two decimals and a decimal comma', async () => {
    const C = await fresh({ booksStart: '2025-03-01' });
    const b = await bill(C, 123457, 20576, '2025-03-05');
    await pay(C, b, 123457, '2025-03-10');
    const row = (await val<string>(owner(C), 'SELECT app.ledger_vat_deductions_csv(2025, 3) AS v')).split('\n')[1]!;
    expect(row).toContain(';1028,81;205,76;1234,57;');
  });

  it('S1: the withholding_not_recorded flag stays after a return that shows it', async () => {
    const { D, inv } = await decompteCo();
    await custPay(D, 'transfer', 1050000, '2025-04-10', { allocs: [{ document_id: inv, amount_centimes: 1050000 }] });
    await declare(D, 2025, 3);
    expect(await figs(D, 2025, 4)).toEqual(expect.arrayContaining([expect.objectContaining({ side: 'flag', vat: '150000' })]));
    await declare(D, 2025, 4);
    const may = await figs(D, 2025, 5);
    expect(may.find((x) => x.side === 'flag')?.vat).toBe('150000');
  });
});

describe('final batch F1: the declaration refuses while a blocking check is red', () => {
  const redEntry = async (c: Co, debitCode: string, creditCode: string, amount: number, customer: string | null = null): Promise<void> => {
    await rows(
      `SELECT app._ledger_post($1, 'OD', date '2025-03-15', date '2025-03-15', 'auto', 'test_red', gen_random_uuid(), 'x', 'Rouge',
              jsonb_build_array(jsonb_build_object('account_id', $2::uuid, 'debit', $4::bigint, 'customer_id', $5::uuid),
                                jsonb_build_object('account_id', $3::uuid, 'credit', $4::bigint, 'customer_id', $5::uuid)), 'refuse')`,
      [c.co.companyId, await accountId(c, debitCode), await accountId(c, creditCode), amount, customer],
    );
  };
  it('a blocking row red (receivables) -> ledger_mismatch with the code in the detail, nothing written; green again -> the same event declares', async () => {
    const R = await fresh({ booksStart: '2025-03-01' });
    await redEntry(R, '3421', '6126', 5000, R.p.customer);
    const ev = randomUUID();
    const err = await declare(R, 2025, 3, ev).then(() => null, (e: unknown) => e as { message: string; detail?: string });
    expect(err?.message).toContain('ledger_mismatch');
    expect(JSON.stringify(err)).toContain('receivables');
    expect((await rows<{ n: string }>('SELECT count(*)::text AS n FROM vat_returns WHERE company_id = $1', [R.co.companyId]))[0]!.n).toBe('0');
    expect((await rows<{ n: string }>(`SELECT count(*)::text AS n FROM ledger_entries WHERE company_id = $1 AND source_type = 'vat_return'`, [R.co.companyId]))[0]!.n).toBe('0');
    await rows(
      `SELECT app._ledger_post($1, 'OD', date '2025-03-16', date '2025-03-16', 'auto', 'test_red', gen_random_uuid(), 'undo', 'Vert',
              jsonb_build_array(jsonb_build_object('account_id', $2::uuid, 'debit', 5000, 'customer_id', $4::uuid),
                                jsonb_build_object('account_id', $3::uuid, 'credit', 5000, 'customer_id', $4::uuid)), 'refuse')`,
      [R.co.companyId, await accountId(R, '6126'), await accountId(R, '3421'), R.p.customer],
    );
    const id = await declare(R, 2025, 3, ev);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect((await rows<{ n: string }>('SELECT count(*)::text AS n FROM vat_returns WHERE company_id = $1', [R.co.companyId]))[0]!.n).toBe('1');
  });

  it('an information row that differs (vat_withheld_account) does not block the declaration', async () => {
    const R = await fresh({ booksStart: '2025-03-01' });
    await redEntry(R, '34581', '6126', 700);
    const row = (await t.asUser(owner(R), (q) => q<{ diff: string; blocking: boolean }>(`SELECT diff_centimes::text AS diff, blocking FROM app._ledger_checks_vat() WHERE code = 'vat_withheld_account'`)))[0]!;
    expect(row).toEqual({ diff: '700', blocking: false });
    await declare(R, 2025, 3);
  });
});

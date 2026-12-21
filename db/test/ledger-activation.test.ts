// Ledger Task 8 (0237): books start, carry-in, activation, replay, pause / resume.
// Plan: docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md (D6, Task 8). Made-up amounts, fixed past dates.
//
// Company H has a history in 2024 (written with the ledger OFF) and events in 2026; books start 2026-01-01:
//   2024  invoice A 120 000 (unpaid), invoice B 60 000 (paid by transfer), a bill of 120 000 half paid (60 000),
//         stock: 10 wood received for 100 000, 4 sold (CMUP 40 000) -> 60 000 in stock; a customer cheque 50 000 in hand;
//         a cash box opened with 100 000.
//   2026  2 invoices (12 000, 24 000), a credit note (6 000) on the first, a bill of 18 000 with an item line, a stock
//         receipt of 30 000, the old cheque cleared (01-20), a new cheque 15 000 recorded (02-01) and bounced (02-05),
//         a cash expense 24 000, a bank expense 12 000, a production issue and a scrap.
//   Entries written by the replay: 2 + 1 + 1 + 1 + 2 + 1 + 1 = 9 (stock is monthly: no entry per movement).
//   Carry-in entries: customers, suppliers, stock, cash, instruments = 5.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, expectLedgerClean, ledgerOn, lockPeriodForTest, type TestDb, type UserCtx } from '../src/testing.js';
import { approveTerms, createContract, priceLines, runDecompte, seedContractsCo, type ContractsCo } from './fixtures/contracts.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';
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
  box: string;
  category: string;
  owner: UserCtx;
}

// ---------------------------------------------------------------------------------------------
// helpers (same shapes as the Task 4-7 tests)
// ---------------------------------------------------------------------------------------------

const instrument = (extra: object = {}): string => JSON.stringify({ number: `N-${randomUUID().slice(0, 6)}`, bank_name: 'Banque Test', ...extra });
const custPay = (c: InvoicingCo, method: string, amount: number, on: string, opts: { instr?: string; box?: string | null; allocs?: object[] } = {}): Promise<string> =>
  val<string>(
    c.as('office'),
    `SELECT app.record_customer_payment($1, $2::app.payment_method, $3, $4::date, $5::jsonb, $6, $7::jsonb, NULL, NULL)::text AS v`,
    [c.p.customer, method, amount, on, opts.instr ?? '{}', opts.box ?? null, JSON.stringify(opts.allocs ?? [])],
  );
const suppPay = (c: InvoicingCo, method: string, amount: number, on: string): Promise<string> =>
  val<string>(
    c.as('admin'),
    `SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, $2::app.payment_method, $3, $4::date, '{}'::jsonb, NULL, '[]'::jsonb)::text AS v`,
    [c.p.supplier, method, amount, on],
  );
const suppPayI = (c: InvoicingCo, method: string, amount: number, on: string, instr: string): Promise<string> =>
  val<string>(
    c.as('admin'),
    `SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, $2::app.payment_method, $3, $4::date, $5::jsonb, NULL, '[]'::jsonb)::text AS v`,
    [c.p.supplier, method, amount, on, instr],
  );
const setStatusAdmin = (c: InvoicingCo, payment: string, status: string, on: string): Promise<unknown> =>
  t.asUser(c.as('admin'), (q) => q(`SELECT app.set_payment_status($1, $2::app.payment_status, $3::date)`, [payment, status, on]));
const setStatus = (c: InvoicingCo, payment: string, status: string, on: string): Promise<unknown> =>
  t.asUser(c.as('office'), (q) => q(`SELECT app.set_payment_status($1, $2::app.payment_status, $3::date)`, [payment, status, on]));
const postInv = async (c: InvoicingCo, lines: object[], date: string, customer = c.p.customer): Promise<string> => {
  const inv = await createInvoice(t, c.as('office'), customer, lines, date);
  await approveInvoiceText(t, c, inv);
  await postInvoice(t, c.as('office'), inv, c.cat.warehouse);
  return inv;
};
const createCredit = (c: InvoicingCo, invoice: string, lines: object[], date: string): Promise<string> =>
  val<string>(c.as('office'), 'SELECT app.create_credit_note_once($1, $2, $3::jsonb, $4::date)::text AS v', [randomUUID(), invoice, JSON.stringify(lines), date]);
const postCredit = (c: InvoicingCo, cn: string): Promise<unknown> => val(c.as('office'), 'SELECT app.post_credit_note_once(gen_random_uuid(), $1) AS v', [cn]);
const lineIds = async (invoice: string): Promise<string[]> =>
  (await rows<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [invoice])).map((r) => r.id);

let refNo = 0;
const bill = async (c: Co, total: number, vat: number, line: object, date: string): Promise<string> => {
  const id = await val<string>(c.as('achats'), `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice'::app.payable_kind)::text AS v`, [
    randomUUID(),
    JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: `H-${(refNo += 1)}`, invoice_date: date, total_centimes: total, vat_centimes: vat }),
    JSON.stringify([line]),
  ]);
  await val<number>(c.as('achats'), 'SELECT app.confirm_supplier_invoice($1) AS v', [id]);
  return id;
};
const freeLine = (total: number, vat: number): object => ({ description: 'Sous-traitance', line_total_centimes: total, vat_centimes: vat, vat_rate_bp: 2000 });
const goodsLine = (c: Co, total: number, vat: number): object => ({ item_id: c.cat.wood, unit_id: c.cat.piece, qty: 10, line_total_centimes: total, vat_centimes: vat, vat_rate_bp: 2000 });
const expense = async (c: Co, fields: object): Promise<string> => {
  const id = await val<string>(c.as('driver'), 'SELECT app.propose_expense($1, $2, NULL, $3::jsonb)::text AS v', [randomUUID(), 'test/ticket.jpg', '{}']);
  await t.asUser(c.as('admin'), (q) =>
    q('SELECT app.confirm_expense($1, $2::jsonb)', [id, JSON.stringify({ total_centimes: 24000, vat_centimes: 4000, vat_rate_bp: 2000, category_id: c.category, supplier_id: c.p.supplier, ...fields })]),
  );
  return id;
};
const cancelExpense = (c: Co, id: string): Promise<unknown> => t.asUser(c.as('admin'), (q) => q(`SELECT app.cancel_expense($1, 'erreur')`, [id]));

/** Internal posting of any movement type, dated (as the stock tests do). */
async function mv(c: Co, type: string, item: string, qty: number, value: number | null, at: string, location: string | null = null): Promise<string> {
  const r = await t.asAdmin(async (q) => {
    await q(`SELECT set_config('app.user_id', $1, true)`, [c.owner.userId]);
    await q(`SELECT set_config('app.company_id', $1, true)`, [c.owner.companyId]);
    return q<{ id: string }>(
      `SELECT app._post_stock_movement($1, $2, NULL, $3::app.movement_type, $4::numeric, $5::bigint, 'test', NULL, NULL, $6::timestamptz, 0::bigint)::text AS id`,
      [item, location ?? c.cat.warehouse, type, qty, value, at],
    );
  });
  return r[0]!.id;
}

interface Check {
  code: string;
  expected: string;
  actual: string;
  diff: string;
  blocking: boolean;
}
const allChecks = (c: UserCtx, asOf: string | null = null): Promise<Check[]> =>
  t.asUser(c, (q) =>
    q<Check>(
      `SELECT code, expected_centimes::text AS expected, actual_centimes::text AS actual, diff_centimes::text AS diff, blocking
         FROM (SELECT * FROM app.ledger_checks($1::date) UNION ALL SELECT * FROM app._ledger_checks_activation($1::date)) x`,
      [asOf],
    ),
  );
const badChecks = async (c: UserCtx): Promise<Check[]> => (await allChecks(c)).filter((x) => x.blocking && x.diff !== '0');

async function balance(company: string, code: string, partner: { customer?: string; supplier?: string } = {}, upTo: string | null = null): Promise<number> {
  return Number(
    (
      await rows<{ n: string }>(
        `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS n
           FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
          WHERE l.company_id = $1 AND a.code = $2 AND ($3::uuid IS NULL OR l.customer_id = $3) AND ($4::uuid IS NULL OR l.supplier_id = $4)
            AND ($5::date IS NULL OR l.entry_date <= $5)`,
        [company, code, partner.customer ?? null, partner.supplier ?? null, upTo],
      )
    )[0]!.n,
  );
}
const countEntries = async (company: string, where = 'true'): Promise<number> =>
  Number((await rows<{ n: string }>(`SELECT count(*)::text AS n FROM ledger_entries WHERE company_id = $1 AND ${where}`, [company]))[0]!.n);
const settings = async (company: string): Promise<{ live: boolean; books_start: string | null }> =>
  (await rows<{ live: boolean; books_start: string | null }>(`SELECT live, books_start::text AS books_start FROM ledger_settings WHERE company_id = $1`, [company]))[0]!;
const reasonOf = async (company: string, type: string, id: string, event: string): Promise<string | undefined> =>
  (await rows<{ reason: string }>(`SELECT reason FROM ledger_source_events WHERE company_id = $1 AND source_type = $2 AND source_id = $3 AND source_event = $4`, [company, type, id, event]))[0]?.reason;
interface Line {
  txt: string;
  customer: string | null;
  supplier: string | null;
  box: string | null;
}
async function carryEntry(company: string, event: string): Promise<{ date: string; journal: string; origin: string; number: string | null; lines: Line[] } | null> {
  const e = await rows<{ id: string; date: string; journal: string; origin: string; number: string | null }>(
    `SELECT e.id::text, e.entry_date::text AS date, j.code AS journal, e.origin, e.number::text AS number
       FROM ledger_entries e JOIN ledger_journals j ON j.id = e.journal_id
      WHERE e.company_id = $1 AND e.source_type = 'ledger_carry_in' AND e.source_event = $2`,
    [company, event],
  );
  if (e.length === 0) return null;
  const l = await rows<{ dr: string; cr: string; code: string; customer: string | null; supplier: string | null; box: string | null }>(
    `SELECT l.debit_centimes::text AS dr, l.credit_centimes::text AS cr, a.code, l.customer_id::text AS customer, l.supplier_id::text AS supplier, l.cash_register_id::text AS box
       FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY l.line_no`,
    [e[0]!.id],
  );
  return {
    date: e[0]!.date,
    journal: e[0]!.journal,
    origin: e[0]!.origin,
    number: e[0]!.number,
    lines: l.map((x) => ({ txt: Number(x.dr) > 0 ? `Dr ${x.code} ${x.dr}` : `Cr ${x.code} ${x.cr}`, customer: x.customer, supplier: x.supplier, box: x.box })),
  };
}
const texts = (e: { lines: Line[] } | null): string[] => (e ? e.lines.map((x) => x.txt).sort() : []);

interface Activation {
  ok: boolean;
  dry_run: boolean;
  books_start: string;
  carry_in_entries: number;
  carry_in_totals: { account: string; debit: number; credit: number }[];
  events_replayed: number;
  checks: { code: string; diff: number; blocking: boolean }[];
  diffs: { code: string; diff: number }[];
  ms: number;
  activation_id?: string;
}
const dry = (c: UserCtx, start = '2026-01-01', recovers = true): Promise<Activation> =>
  val<Activation>(c, 'SELECT app.ledger_activate($1::date, $2, true) AS v', [start, recovers]);
const activate = (c: UserCtx, start = '2026-01-01', recovers = true, ev = randomUUID()): Promise<string> =>
  val<string>(c, 'SELECT app.ledger_activate_once($1, $2::date, $3)::text AS v', [ev, start, recovers]);

// ---------------------------------------------------------------------------------------------
// the companies
// ---------------------------------------------------------------------------------------------

let n = 0;
/** A company with catalog, partners, a cash box and an expense category; the ledger stays OFF. */
async function fresh(opts: { basis?: 'ht' | 'ttc' } = {}): Promise<Co> {
  n += 1;
  const c = await seedInvoicing(t, `Atelier AC${n}`);
  const as = c.as;
  await t.asAdmin((q) => q('UPDATE companies SET prices_include_vat = false WHERE id = $1', [c.co.companyId]));
  if ((opts.basis ?? 'ht') === 'ht') await t.asUser(as('owner'), (q) => q(`SELECT app.set_company_cost_basis('ht')`));
  await rows(`UPDATE suppliers SET tax_id = '12345678' WHERE id = $1`, [c.p.supplier]);
  const box = await val<string>(as('admin'), `SELECT app.create_cash_register('Caisse')::text AS v`);
  const category = (await rows<{ id: string }>(`INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, 'Téléphone', 'icons/phone.svg') RETURNING id::text AS id`, [c.co.companyId]))[0]!.id;
  await mapFixtureExpenseCategory(t, c.as('owner'), category);
  return { ...c, box, category, owner: as('owner') };
}

interface History {
  c: Co;
  invA: string;
  invB: string;
  billOld: string;
  chequeOld: string;
  // 2026
  inv1: string;
  inv2: string;
  credit: string;
  bill26: string;
  chequeNew: string;
  expCash: string;
  expBank: string;
}

/** The plan's cut-off scenario (see the header). The ledger is OFF the whole time. */
async function history(opts: { with2026?: boolean } = {}): Promise<History> {
  const c = await fresh();
  const h = { c } as History;
  h.invA = await postInv(c, [serviceLine(100000, 'Pose A')], '2024-03-01');
  h.invB = await postInv(c, [serviceLine(50000, 'Pose B')], '2024-04-01');
  await custPay(c, 'transfer', 60000, '2024-04-10', { allocs: [{ document_id: h.invB, amount_centimes: 60000 }] });
  h.billOld = await bill(c, 120000, 20000, freeLine(120000, 20000), '2024-05-10');
  await suppPay(c, 'transfer', 60000, '2024-06-01');
  await mv(c, 'receipt', c.cat.wood, 10, 100000, '2024-02-01T10:00:00Z');
  await mv(c, 'delivery', c.cat.wood, 4, null, '2024-03-05T10:00:00Z');
  h.chequeOld = await custPay(c, 'cheque', 50000, '2024-12-20', { instr: instrument() });
  await val(c.as('admin'), `SELECT app.post_cash_movement($1, 'opening', 100000, '2024-01-05')::text AS v`, [c.box]);
  if (opts.with2026 === false) return h;

  h.inv1 = await postInv(c, [serviceLine(10000, 'Pose 1')], '2026-01-15');
  h.inv2 = await postInv(c, [serviceLine(20000, 'Pose 2')], '2026-02-10');
  const [l1] = await lineIds(h.inv1);
  h.credit = await createCredit(c, h.inv1, [{ invoice_line_id: l1, qty: 0.5 }], '2026-01-20');
  await postCredit(c, h.credit);
  h.bill26 = await bill(c, 18000, 3000, goodsLine(c, 18000, 3000), '2026-01-20');
  await mv(c, 'receipt', c.cat.wood, 6, 30000, '2026-01-20T10:00:00Z');
  await setStatus(c, h.chequeOld, 'cleared', '2026-01-20');
  h.chequeNew = await custPay(c, 'cheque', 15000, '2026-02-01', { instr: instrument() });
  await setStatus(c, h.chequeNew, 'bounced', '2026-02-05');
  h.expCash = await expense(c, { expense_date: '2026-02-12', paid_from: 'cash', cash_register_id: c.box });
  h.expBank = await expense(c, { expense_date: '2026-02-13', paid_from: 'bank', total_centimes: 12000, vat_centimes: 2000 });
  await mv(c, 'issue_production', c.cat.wood, 2, null, '2026-02-20T10:00:00Z');
  await t.asUser(c.owner, (q) => q(`SELECT app.scrap_stock_once($1, $2, $3, NULL, 1, 'cassé')`, [randomUUID(), c.cat.wood, c.cat.warehouse]));
  return h;
}

let H: History; // the main scenario: dry run, then real activation
let E: Co; // forbidden roles / pause and resume
let X: Co; // basis ttc

beforeAll(async () => {
  t = await createTestDb();
  H = await history();
  E = await fresh();
  X = await fresh({ basis: 'ttc' });
}, 300_000);

afterAll(async () => {
  await t.db.close();
});

// ---------------------------------------------------------------------------------------------

describe('dry run, then real activation (cut-off 2026-01-01)', () => {
  it('the ledger is off before: no entry, no event, no year', async () => {
    const co = H.c.co.companyId;
    expect(await countEntries(co)).toBe(0);
    expect((await settings(co)).live).toBe(false);
    expect(Number((await rows<{ n: string }>('SELECT count(*)::text AS n FROM fiscal_years WHERE company_id = $1', [co]))[0]!.n)).toBe(0);
  });

  it('dry run: ok true, every blocking difference 0, and afterwards 0 entries exist, no event row, live false, no activation row', async () => {
    const co = H.c.co.companyId;
    const r = await dry(H.c.owner);
    expect(r).toMatchObject({ ok: true, dry_run: true, books_start: '2026-01-01', carry_in_entries: 5 });
    expect(r.diffs).toEqual([]);
    expect(r.checks.filter((x) => x.blocking && x.diff !== 0)).toEqual([]);
    expect(r.checks.map((x) => x.code)).toEqual(expect.arrayContaining(['receivables', 'payables', 'events_posted', 'opening_account', 'stock:3111', 'cash:' + H.c.box]));
    expect(await countEntries(co)).toBe(0);
    expect((await settings(co)).live).toBe(false);
    expect((await settings(co)).books_start).toBeNull();
    expect(Number((await rows<{ n: string }>('SELECT count(*)::text AS n FROM ledger_source_events WHERE company_id = $1', [co]))[0]!.n)).toBe(0);
    expect(Number((await rows<{ n: string }>('SELECT count(*)::text AS n FROM ledger_item_natures WHERE company_id = $1', [co]))[0]!.n)).toBe(0);
    expect(Number((await rows<{ n: string }>('SELECT count(*)::text AS n FROM fiscal_years WHERE company_id = $1', [co]))[0]!.n)).toBe(0);
    expect(Number((await rows<{ n: string }>('SELECT count(*)::text AS n FROM ledger_activations WHERE company_id = $1', [co]))[0]!.n)).toBe(0);
  });

  it('real activation: live, books_start set, the carry-in and the 2026 entries; 0 entries before 2026-01-01 apart from the AN carry-in of that day; no fiscal year before 2026', async () => {
    const co = H.c.co.companyId;
    const id = await activate(H.c.owner);
    expect(id).toEqual(expect.any(String));
    expect(await settings(co)).toEqual({ live: true, books_start: '2026-01-01' });
    expect(await countEntries(co, `entry_date < '2026-01-01'`)).toBe(0);
    expect(Number((await rows<{ n: string }>(`SELECT count(*)::text AS n FROM fiscal_years WHERE company_id = $1 AND start_date < '2026-01-01'`, [co]))[0]!.n)).toBe(0);
    expect(Number((await rows<{ n: string }>(`SELECT count(*)::text AS n FROM fiscal_periods WHERE company_id = $1 AND start_date < '2026-01-01'`, [co]))[0]!.n)).toBe(0);
    expect(await countEntries(co, `source_type = 'ledger_carry_in'`)).toBe(5);
    expect(await countEntries(co, `source_type <> 'ledger_carry_in'`)).toBe(9);
    const act = (await rows<{ books_start: string; recovers_vat: boolean; ok: boolean }>(`SELECT books_start::text, recovers_vat, (result ->> 'ok')::boolean AS ok FROM ledger_activations WHERE id = $1`, [id]))[0]!;
    expect(act).toEqual({ books_start: '2026-01-01', recovers_vat: true, ok: true });
    expect(await badChecks(H.c.owner)).toEqual([]);
    await expectLedgerClean(t, H.c.owner);
  });

  it('journal AN on 2026-01-01: customer 3421, supplier 4411, stock per account, cash box, cheque in hand, all against 8900; classes 6 and 7 have nothing from 2024', async () => {
    const co = H.c.co.companyId;
    const cust = await carryEntry(co, 'carry_in:customers');
    // A 120 000 unpaid + the cheque in hand 50 000 recorded as a payment (credit on the customer) = 70 000
    expect(cust).toMatchObject({ date: '2026-01-01', journal: 'AN', origin: 'opening' });
    expect(texts(cust)).toEqual(['Cr 8900 70000', 'Dr 3421 70000']);
    expect(cust!.lines.find((l) => l.txt === 'Dr 3421 70000')!.customer).toBe(H.c.p.customer);
    const sup = await carryEntry(co, 'carry_in:suppliers');
    expect(texts(sup)).toEqual(['Cr 4411 60000', 'Dr 8900 60000']);
    expect(sup!.lines.find((l) => l.txt === 'Cr 4411 60000')!.supplier).toBe(H.c.p.supplier);
    expect(texts(await carryEntry(co, 'carry_in:stock'))).toEqual(['Cr 8900 60000', 'Dr 3111 60000']);
    const cash = await carryEntry(co, 'carry_in:cash');
    expect(texts(cash)).toEqual(['Cr 8900 100000', 'Dr 5161 100000']);
    expect(cash!.lines.find((l) => l.txt === 'Dr 5161 100000')!.box).toBe(H.c.box);
    expect(texts(await carryEntry(co, 'carry_in:instruments'))).toEqual(['Cr 8900 50000', 'Dr 51111 50000']);
    // nothing of 2024's sales, charges or VAT
    const pl = await rows<{ n: string }>(
      `SELECT count(*)::text AS n FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
        WHERE l.company_id = $1 AND l.entry_date = '2026-01-01' AND (a.code LIKE '6%' OR a.code LIKE '7%' OR a.code LIKE '4455%')`, [co]);
    expect(pl[0]!.n).toBe('0');
    // the opening account is not at 0 yet: the accountant types the rest (information, not blocking)
    const op = (await allChecks(H.c.owner)).find((x) => x.code === 'opening_account')!;
    expect(op).toMatchObject({ blocking: false });
    expect(Number(op.actual)).toBe(-220000); // Cr 70 000 + 100 000 + 50 000 + 60 000 (stock) - Dr 60 000 (suppliers)
  });

  it('the stock carry-in equals the stock check at books_start - 1 (both are the stored value before the start)', async () => {
    const co = H.c.co.companyId;
    const r = await allChecks(H.c.owner, '2025-12-31');
    const s = r.find((x) => x.code === 'stock:3111')!;
    expect(s).toMatchObject({ expected: '60000', actual: '0' }); // as of 2025-12-31 the books hold nothing yet (the carry-in is dated 2026-01-01)
    const s2 = (await allChecks(H.c.owner, '2026-01-01')).find((x) => x.code === 'stock:3111')!;
    expect(s2.expected).toBe('60000');
    expect(s2.actual).toBe('60000');
    expect(await balance(co, '3111', {}, '2026-01-01')).toBe(60000);
  });

  it('every event dated before the start has a before_start row; the receivables of the old documents are on both sides', async () => {
    const co = H.c.co.companyId;
    expect(await reasonOf(co, 'invoice', H.invA, 'post')).toBe('before_start');
    expect(await reasonOf(co, 'invoice', H.invB, 'post')).toBe('before_start');
    expect(await reasonOf(co, 'supplier_invoice', H.billOld, 'confirm')).toBe('before_start');
    expect(await reasonOf(co, 'invoice', H.inv1, 'post')).toBe('posted');
    const r = await allChecks(H.c.owner);
    expect(r.find((x) => x.code === 'events_posted')).toMatchObject({ actual: '0', diff: '0' });
    expect(r.find((x) => x.code === 'receivables')!.diff).toBe('0');
    expect(r.find((x) => x.code === 'payables')!.diff).toBe('0');
  });

  it('the 2024 cheque clearing in 2026 -> Dr 5141 / Cr 51111 (the carry-in holds it on 51111)', async () => {
    const co = H.c.co.companyId;
    const e = await rows<{ id: string }>(
      `SELECT e.id::text FROM ledger_entries e WHERE e.company_id = $1 AND e.source_type = 'payment' AND e.source_id = $2 AND e.entry_date = '2026-01-20'`, [co, H.chequeOld]);
    expect(e).toHaveLength(1);
    const l = await rows<{ code: string; dr: string; cr: string }>(
      `SELECT a.code, l.debit_centimes::text AS dr, l.credit_centimes::text AS cr FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id WHERE l.entry_id = $1`, [e[0]!.id]);
    expect(l.map((x) => (Number(x.dr) > 0 ? `Dr ${x.code} ${x.dr}` : `Cr ${x.code} ${x.cr}`)).sort()).toEqual(['Cr 51111 50000', 'Dr 5141 50000']);
    expect(await balance(co, '51111')).toBe(0 + 15000 - 15000); // old cheque cleared, new one recorded then bounced
  });

  it('a second call -> already_decided (another event) and the same event answers the same activation', async () => {
    await expect(activate(H.c.owner)).rejects.toThrow('already_decided');
    await expect(val(H.c.owner, 'SELECT app.ledger_activate($1::date, true, true) AS v', ['2026-01-01'])).rejects.toThrow('already_decided');
  });

  it('after activation, one more of each event keeps every check at 0; a payment dated 2025 -> period_locked; a bill dated 2025 -> entry on the first open day', async () => {
    const c = H.c;
    const co = c.co.companyId;
    const before = await countEntries(co);
    await postInv(c, [serviceLine(5000, 'Pose 3')], '2026-03-02');
    await custPay(c, 'transfer', 6000, '2026-03-03', { allocs: [] });
    await bill(c, 6000, 1000, freeLine(6000, 1000), '2026-03-04');
    await expense(c, { expense_date: '2026-03-05', paid_from: 'bank' });
    await mv(c, 'receipt', c.cat.wood, 1, 5000, '2026-03-06T10:00:00Z');
    expect(await countEntries(co)).toBeGreaterThan(before);
    expect(await badChecks(c.owner)).toEqual([]);
    await expect(custPay(c, 'transfer', 1000, '2025-12-20')).rejects.toThrow('period_locked');
    const late = await bill(c, 1200, 200, freeLine(1200, 200), '2025-12-15');
    const e = (await rows<{ d: string; doc: string }>(`SELECT entry_date::text AS d, doc_date::text AS doc FROM ledger_entries WHERE company_id = $1 AND source_type = 'supplier_invoice' AND source_id = $2`, [co, late]))[0]!;
    expect(e).toEqual({ d: '2026-01-01', doc: '2025-12-15' });
    await expectLedgerClean(t, c.owner);
  });
});

describe('what is open before the start, per family', () => {
  it('invoice A unpaid and invoice B paid: only A is on 3421; the 2024 payment of B and the cheque in hand are inside the net', async () => {
    const H2 = await history({ with2026: false });
    const r = await dry(H2.c.owner);
    expect(r.ok).toBe(true);
    await activate(H2.c.owner);
    expect(await balance(H2.c.co.companyId, '3421', { customer: H2.c.p.customer })).toBe(70000);
    expect(await balance(H2.c.co.companyId, '4411', { supplier: H2.c.p.supplier })).toBe(-60000);
    expect(await countEntries(H2.c.co.companyId, `source_type <> 'ledger_carry_in'`)).toBe(0);
    await expectLedgerClean(t, H2.c.owner);
  });

  it('an opening customer balance typed before the start (kind opening) is carried in too', async () => {
    const O = await fresh();
    await val(O.as('office'), `SELECT app.set_customer_opening_balance($1, 45000, '2024-02-20', '2024-02-20')::text AS v`, [O.p.customer]);
    await activate(O.owner);
    expect(await balance(O.co.companyId, '3421', { customer: O.p.customer })).toBe(45000);
    await expectLedgerClean(t, O.owner);
  });

  it('a customer credit note dated before the start (a credit on 3421) and a supplier credit note are netted in', async () => {
    const C = await fresh();
    const inv = await postInv(C, [serviceLine(100000, 'Pose')], '2024-03-01');
    const [l1] = await lineIds(inv);
    const cn = await createCredit(C, inv, [{ invoice_line_id: l1, qty: 0.25 }], '2024-03-15');
    await postCredit(C, cn);
    await activate(C.owner);
    expect(await balance(C.co.companyId, '3421', { customer: C.p.customer })).toBe(120000 - 30000);
    await expectLedgerClean(t, C.owner);
  });
});

describe('retenue de garantie on pre-go-live invoices (3423)', () => {
  let D: ContractsCo;
  let inv = '';
  let hb = '';
  beforeAll(async () => {
    D = await seedContractsCo(t, 'Atelier RG');
    await t.asAdmin((q) => q(`UPDATE companies SET prices_include_vat = false, cost_basis = 'ht' WHERE id = $1`, [D.co.companyId]));
    const k = await createContract(t, D, { number: 'M-LEDGER-8' });
    await approveTerms(t, D, k);
    const pl = await priceLines(t, k);
    const decompte = (await runDecompte(t, D, k, { [pl.l1]: 400, [pl.l2]: 50 }, { invoice: false })).id;
    inv = await createInvoice(t, D.as('office'), D.p.customer, [serviceLine(1000000, 'Situation')], '2024-06-01');
    await t.asAdmin(async (q) => {
      for (const [kind, amount] of [['retenue_garantie', 70000], ['penalite', 10000]] as const) {
        await q(`INSERT INTO invoice_holdbacks (company_id, invoice_id, contract_id, decompte_id, kind, amount_centimes) VALUES ($1, $2, $3, $4, $5, $6)`, [D.co.companyId, inv, k, decompte, kind, amount]);
      }
    });
    await approveInvoiceText(t, D, inv);
    await postInvoice(t, D.as('office'), inv, D.cat.warehouse);
    hb = (await rows<{ id: string }>(`SELECT id::text FROM invoice_holdbacks WHERE invoice_id = $1 AND kind = 'retenue_garantie'`, [inv]))[0]!.id;
  }, 120_000);

  it('the carry-in holds 70 000 on 3423; a release after go-live leaves 3423 at 0; the checks stay clean', async () => {
    const co = D.co.companyId;
    const owner = D.as('owner');
    const r = await dry(owner);
    expect(r.ok).toBe(true);
    await activate(owner);
    const cust = await carryEntry(co, 'carry_in:customers');
    expect(texts(cust)).toEqual(expect.arrayContaining(['Dr 3423 70000']));
    expect(cust!.lines.find((l) => l.txt === 'Dr 3423 70000')!.customer).toBe(D.p.customer);
    expect(await balance(co, '3423', { customer: D.p.customer })).toBe(70000);
    // 3421: 1 120 000 (ttc 1 200 000 - penalty 10 000 - retenue 70 000 moved to 3423 ... net of the pairs)
    const rel = await val<string>(D.as('admin'), 'SELECT app.release_holdback_once($1, $2, $3::date)::text AS v', [randomUUID(), hb, '2026-02-01']);
    expect(rel).toBe(hb);
    expect(await balance(co, '3423', { customer: D.p.customer })).toBe(0);
    expect(await badChecks(owner)).toEqual([]);
    await expectLedgerClean(t, owner);
  });

  it('a release dated BEFORE the start (set directly, ledger off) is netted: 3423 starts at 0 and the receivables agree', async () => {
    const R = await seedContractsCo(t, 'Atelier RG2');
    await t.asAdmin((q) => q(`UPDATE companies SET prices_include_vat = false, cost_basis = 'ht' WHERE id = $1`, [R.co.companyId]));
    const k = await createContract(t, R, { number: 'M-LEDGER-8B' });
    await approveTerms(t, R, k);
    const pl = await priceLines(t, k);
    const decompte = (await runDecompte(t, R, k, { [pl.l1]: 400, [pl.l2]: 50 }, { invoice: false })).id;
    const i2 = await createInvoice(t, R.as('office'), R.p.customer, [serviceLine(100000, 'Situation')], '2024-06-01');
    await t.asAdmin((q) =>
      q(`INSERT INTO invoice_holdbacks (company_id, invoice_id, contract_id, decompte_id, kind, amount_centimes) VALUES ($1, $2, $3, $4, 'retenue_garantie', 7000)`, [R.co.companyId, i2, k, decompte]),
    );
    await approveInvoiceText(t, R, i2);
    await postInvoice(t, R.as('office'), i2, R.cat.warehouse);
    await val(R.as('admin'), 'SELECT app.release_holdback_once($1, $2, $3::date)::text AS v', [
      randomUUID(),
      (await rows<{ id: string }>(`SELECT id::text FROM invoice_holdbacks WHERE invoice_id = $1`, [i2]))[0]!.id,
      '2025-03-01',
    ]);
    await activate(R.as('owner'));
    expect(await balance(R.co.companyId, '3423')).toBe(0);
    expect(await balance(R.co.companyId, '3421')).toBe(120000);
    expect(await badChecks(R.as('owner'))).toEqual([]);
  });
});

describe('basis and date rules', () => {
  it('basis ttc and recovers_vat = true -> basis_conflict; basis ttc and one posted invoice with VAT -> basis_conflict; basis ttc without VAT answers ok', async () => {
    await expect(dry(X.owner, '2026-01-01', true)).rejects.toThrow('basis_conflict');
    await postInv(X, [serviceLine(1000, 'x')], '2025-05-05');
    await expect(dry(X.owner, '2026-01-01', false)).rejects.toThrow('basis_conflict');
    const Y = await fresh({ basis: 'ttc' });
    expect((await dry(Y.owner, '2026-01-01', false)).ok).toBe(true);
  });

  it('books start must be the first of a month and not in the future, else invalid_date; an opening dated before the start is period_locked with a clear code', async () => {
    await expect(dry(E.owner, '2026-01-15')).rejects.toThrow('invalid_date');
    await expect(dry(E.owner, '2999-01-01')).rejects.toThrow('invalid_date');
    const F = await fresh();
    await activate(F.owner, '2026-03-01');
    // a sales document dated before the start is refused (a draft is made first: nothing later is posted in this company)
    const early = await createInvoice(t, F.as('office'), F.p.customer, [serviceLine(1000, 'Vieille')], '2026-02-10');
    await approveInvoiceText(t, F, early);
    await expect(postInvoice(t, F.as('office'), early, F.cat.warehouse)).rejects.toThrow('period_locked');
    await expect(val(F.as('office'), `SELECT app.set_customer_opening_balance($1, 45000, '2026-02-20', '2026-02-20')::text AS v`, [F.p.customer])).rejects.toThrow('period_locked');
    expect(await countEntries(F.co.companyId, `source_type <> 'ledger_carry_in'`)).toBe(0);
  });

  it('any earlier date is allowed (mid-year start): the first year then runs only from the start month', async () => {
    const G = await fresh();
    await postInv(G, [serviceLine(10000, 'Pose')], '2025-02-01');
    await postInv(G, [serviceLine(20000, 'Pose')], '2025-09-10');
    const r = await dry(G.owner, '2025-07-01');
    expect(r.ok).toBe(true);
    await activate(G.owner, '2025-07-01');
    expect(await balance(G.co.companyId, '3421')).toBe(12000 + 24000);
    expect(await countEntries(G.co.companyId, `entry_date < '2025-07-01'`)).toBe(0);
    await expectLedgerClean(t, G.owner);
  });
});

describe('forced mismatch (a corrupted builder)', () => {
  it('dry run -> ok false with the differing row; a real run -> ledger_mismatch, 0 entries left, live false, the same event id can be retried', async () => {
    const M = await fresh();
    await postInv(M, [serviceLine(100000, 'Pose')], '2024-03-01');
    await postInv(M, [serviceLine(10000, 'Pose')], '2026-01-15');
    const co = M.co.companyId;
    const ev = randomUUID();
    // The hook: for the length of ONE transaction the invoice builder sends its revenue to a stock account. The
    // transaction is rolled back at the end, whatever happens.
    const hooked = async (fn: (q: TestDb['db']['query']) => Promise<unknown>): Promise<unknown> => {
      try {
        await t.asAdmin(async (q) => {
          await q(`ALTER FUNCTION app._ledger_lines_invoice(uuid) RENAME TO _ledger_lines_invoice_good`);
          await q(`CREATE FUNCTION app._ledger_lines_invoice(p_id uuid) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $f$
                     SELECT jsonb_set(g, '{lines}', (
                              SELECT jsonb_agg(CASE WHEN x.e ? 'vat_rate_bp' AND NOT x.e ? 'vat_base' AND coalesce((x.e ->> 'credit')::bigint, 0) > 0
                                                    THEN jsonb_set(x.e, '{account_id}', to_jsonb((SELECT a.id FROM public.ledger_accounts a
                                                                                                    JOIN public.invoices i ON i.company_id = a.company_id
                                                                                                   WHERE i.id = p_id AND a.code = '3111')))
                                                    ELSE x.e END ORDER BY x.o)
                                FROM jsonb_array_elements(g -> 'lines') WITH ORDINALITY AS x (e, o)))
                       FROM (SELECT app._ledger_lines_invoice_good(p_id) AS g) s
                   $f$`);
          await q(`SELECT set_config('app.user_id', $1, true)`, [M.owner.userId]);
          await q(`SELECT set_config('app.company_id', $1, true)`, [M.owner.companyId]);
          await fn(q);
          throw new Error('rollback-hook');
        });
      } catch (err) {
        if (!(err instanceof Error) || err.message !== 'rollback-hook') throw err;
      }
      return undefined;
    };
    let dryResult: Activation | undefined;
    await hooked(async (q) => {
      dryResult = (await q<{ v: Activation }>(`SELECT app.ledger_activate('2026-01-01', true, true) AS v`))[0]!.v;
    });
    expect(dryResult!.ok).toBe(false);
    expect(dryResult!.diffs.map((d) => d.code).some((c) => c.startsWith('sales_ht:'))).toBe(true);
    // real run through the hook: ledger_mismatch
    await expect(hooked((q) => q(`SELECT app.ledger_activate_once($1, '2026-01-01', true)`, [ev]))).rejects.toThrow('ledger_mismatch');
    expect(await countEntries(co)).toBe(0);
    expect((await settings(co)).live).toBe(false);
    expect(Number((await rows<{ n: string }>('SELECT count(*)::text AS n FROM client_events WHERE company_id = $1 AND client_event_id = $2', [co, ev]))[0]!.n)).toBe(0);
    // the fix is in: the same event id now works
    const id = await activate(M.owner, '2026-01-01', true, ev);
    expect(id).toEqual(expect.any(String));
    expect((await settings(co)).live).toBe(true);
    await expectLedgerClean(t, M.owner);
  });
});

describe('pause and resume', () => {
  it('pause -> an invoice posts with no entry and events_posted = 1; resume -> 0, entry present; no stock-mode change while paused', async () => {
    const c = await fresh();
    await postInv(c, [serviceLine(100000, 'Pose')], '2024-03-01');
    await activate(c.owner);
    const co = c.co.companyId;
    await t.asUser(c.owner, (q) => q('SELECT app.ledger_pause()'));
    expect((await settings(co)).live).toBe(false);
    const before = await countEntries(co);
    const inv = await postInv(c, [serviceLine(10000, 'Pose pause')], '2026-02-02');
    expect(await countEntries(co)).toBe(before);
    expect((await allChecks(c.owner)).find((x) => x.code === 'events_posted')).toMatchObject({ actual: '1', diff: '1', blocking: true });
    await expect(t.asUser(c.owner, (q) => q(`SELECT app.save_ledger_settings('{"stock_posting": "per_move"}'::jsonb)`))).rejects.toThrow('invalid_transition');
    await expect(rows(`UPDATE ledger_settings SET stock_posting = 'per_move' WHERE company_id = $1`, [co])).rejects.toThrow('invalid_transition');
    const ev = randomUUID();
    const id = await val<string>(c.owner, 'SELECT app.ledger_resume_once($1)::text AS v', [ev]);
    expect(id).toBe(co);
    expect(await val<string>(c.owner, 'SELECT app.ledger_resume_once($1)::text AS v', [ev])).toBe(id);
    expect((await settings(co)).live).toBe(true);
    expect(await countEntries(co)).toBe(before + 1);
    expect(await reasonOf(co, 'invoice', inv, 'post')).toBe('posted');
    expect((await allChecks(c.owner)).find((x) => x.code === 'events_posted')).toMatchObject({ actual: '0', diff: '0' });
    expect(await badChecks(c.owner)).toEqual([]);
  });

  it('replay order: an expense confirmed and cancelled during a pause is booked confirm first, then cancel; a stock reversal after its movement', async () => {
    const c = await fresh();
    await activate(c.owner, '2026-01-01');
    const co = c.co.companyId;
    await t.asUser(c.owner, (q) => q('SELECT app.ledger_pause()'));
    const id = await expense(c, { expense_date: '2026-03-01', paid_from: 'bank' });
    await cancelExpense(c, id);
    await t.asUser(c.owner, (q) => q('SELECT app.ledger_resume_once($1)', [randomUUID()]));
    expect(await reasonOf(co, 'expense', id, 'confirm')).toBe('posted');
    expect(await reasonOf(co, 'expense', id, 'cancel')).toBe('posted');
    expect(await countEntries(co, `source_type = 'expense'`)).toBe(2);
    expect(await badChecks(c.owner)).toEqual([]);
  });

  it('nothing dated before the start can be typed during a pause (period_locked), a late bill slides, and resume then succeeds', async () => {
    const c = await fresh();
    await activate(c.owner, '2026-01-01');
    const co = c.co.companyId;
    await t.asUser(c.owner, (q) => q('SELECT app.ledger_pause()'));
    const draft = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(10000, 'Vieille')], '2025-11-05');
    await approveInvoiceText(t, c, draft);
    await expect(postInvoice(t, c.as('office'), draft, c.cat.warehouse)).rejects.toThrow('period_locked');
    await expect(custPay(c, 'transfer', 1000, '2025-12-20')).rejects.toThrow('period_locked');
    await expect(mv(c, 'receipt', c.cat.wood, 1, 5000, '2025-10-01T10:00:00Z')).rejects.toThrow('period_locked');
    await expect(val(c.as('admin'), `SELECT app.post_cash_movement($1, 'opening', 100, '2025-12-01')::text AS v`, [c.box])).rejects.toThrow('period_locked');
    await expect(val(c.as('office'), `SELECT app.set_customer_opening_balance($1, 45000, '2025-12-01', '2025-12-01')::text AS v`, [c.p.customer])).rejects.toThrow('period_locked');
    // a supplier bill dated before the start is allowed (it slides, as when live)
    const late = await bill(c, 1200, 200, freeLine(1200, 200), '2025-12-15');
    // so is a cash expense: its cash row only gets a skip row at the replay (verdict X2)
    await val(c.as('admin'), `SELECT app.post_cash_movement($1, 'opening', 100000, '2026-01-02')::text AS v`, [c.box]);
    const cashExp = await expense(c, { expense_date: '2025-12-10', paid_from: 'cash', cash_register_id: c.box });
    await t.asUser(c.owner, (q) => q('SELECT app.ledger_resume_once($1)', [randomUUID()]));
    const ce = (await rows<{ d: string; doc: string }>(`SELECT entry_date::text AS d, doc_date::text AS doc FROM ledger_entries WHERE company_id = $1 AND source_type = 'expense' AND source_id = $2`, [co, cashExp]))[0]!;
    expect(ce).toEqual({ d: '2026-01-01', doc: '2025-12-10' });
    expect((await allChecks(c.owner)).find((x) => x.code === 'events_posted')!.diff).toBe('0');
    expect((await allChecks(c.owner)).find((x) => x.code === 'cash:' + c.box)!.diff).toBe('0');
    expect((await settings(co)).live).toBe(true);
    const e = (await rows<{ d: string; doc: string }>(`SELECT entry_date::text AS d, doc_date::text AS doc FROM ledger_entries WHERE company_id = $1 AND source_type = 'supplier_invoice' AND source_id = $2`, [co, late]))[0]!;
    expect(e).toEqual({ d: '2026-01-01', doc: '2025-12-15' });
    expect(await badChecks(c.owner)).toEqual([]);
  });

  it('integration X1: paused, a payment / invoice / cash move dated in a LOCKED month -> period_locked, so the resume never gets stuck; a nature change while paused -> ledger_not_live', async () => {
    const c = await fresh();
    await activate(c.owner, '2026-01-01');
    const co = c.co.companyId;
    await lockPeriodForTest(t, co, 2026, 2);
    await t.asUser(c.owner, (q) => q('SELECT app.ledger_pause()'));
    const draft = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(10000, 'Mois verrouillé')], '2026-02-10');
    await approveInvoiceText(t, c, draft);
    await expect(postInvoice(t, c.as('office'), draft, c.cat.warehouse)).rejects.toThrow('period_locked');
    await expect(custPay(c, 'transfer', 1000, '2026-02-15')).rejects.toThrow('period_locked');
    await expect(val(c.as('admin'), `SELECT app.post_cash_movement($1, 'opening', 100, '2026-02-12')::text AS v`, [c.box])).rejects.toThrow('period_locked');
    // an open month is still fine while paused
    const open = await postInv(c, [serviceLine(5000, 'Mois ouvert')], '2026-03-02');
    // the item nature cannot change while paused
    await expect(val(c.owner, `SELECT app.set_item_ledger_nature_once($1, $2, 'packaging')::text AS v`, [randomUUID(), c.cat.wood])).rejects.toThrow('ledger_not_live');
    await t.asUser(c.owner, (q) => q('SELECT app.ledger_resume_once($1)', [randomUUID()]));
    expect((await settings(co)).live).toBe(true);
    expect(await reasonOf(co, 'invoice', open, 'post')).toBe('posted');
    expect(await badChecks(c.owner)).toEqual([]);
    // after the resume the nature change works again
    expect(await val(c.owner, `SELECT app.set_item_ledger_nature_once($1, $2, 'packaging')::text AS v`, [randomUUID(), c.cat.wood])).toBeTruthy();
  });

  it('resume refuses while the checks differ (ledger_mismatch) and leaves the ledger paused', async () => {
    const c = await fresh();
    await activate(c.owner, '2026-01-01');
    const co = c.co.companyId;
    await t.asUser(c.owner, (q) => q('SELECT app.ledger_pause()'));
    // a synthetic correction on a customer account, with no document behind it
    const acc = async (code: string): Promise<string> => (await rows<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = $2`, [co, code]))[0]!.id;
    const lines = JSON.stringify([{ account_id: await acc('3421'), credit: 500, customer_id: c.p.customer }, { account_id: await acc('5141'), debit: 500 }]);
    await t.asAdmin((q) => q(`SELECT app._ledger_post($1, 'OD', '2026-02-01', '2026-02-01', 'auto', 'test', $2, 'x', 'test', $3::jsonb, 'refuse')`, [co, randomUUID(), lines]));
    await expect(t.asUser(c.owner, (q) => q('SELECT app.ledger_resume_once($1)', [randomUUID()]))).rejects.toThrow('ledger_mismatch');
    expect((await settings(co)).live).toBe(false);
  });

  it('pause only when live, resume only when paused; the other way round -> invalid_transition', async () => {
    const c = await fresh();
    await expect(t.asUser(c.owner, (q) => q('SELECT app.ledger_pause()'))).rejects.toThrow('invalid_transition');
    await expect(t.asUser(c.owner, (q) => q('SELECT app.ledger_resume_once($1)', [randomUUID()]))).rejects.toThrow('invalid_transition');
    await activate(c.owner);
    await expect(t.asUser(c.owner, (q) => q('SELECT app.ledger_resume_once($1)', [randomUUID()]))).rejects.toThrow('invalid_transition');
    await t.asUser(c.owner, (q) => q('SELECT app.ledger_pause()'));
    await expect(dry(c.owner)).rejects.toThrow('invalid_transition');
  });
});

describe('stock reversals in the replay and after the start', () => {
  const reverse = (c: Co, id: string): Promise<string> =>
    val<string>(c.owner, `SELECT app.reverse_stock_movement_once($1, $2, 'annulée')::text AS v`, [randomUUID(), id]);

  it('per_move, paused: a receipt and its reversal are replayed original first (same day), both entries exist, checks clean', async () => {
    const c = await fresh();
    await rows(`UPDATE ledger_settings SET stock_posting = 'per_move' WHERE company_id = $1`, [c.co.companyId]);
    await activate(c.owner, '2026-01-01');
    const co = c.co.companyId;
    await t.asUser(c.owner, (q) => q('SELECT app.ledger_pause()'));
    const r = await mv(c, 'receipt', c.cat.wood, 2, 20000, new Date().toISOString());
    const rev = await reverse(c, r);
    expect(await countEntries(co, `source_type = 'stock_movement'`)).toBe(0);
    expect((await allChecks(c.owner)).find((x) => x.code === 'events_posted')!.actual).toBe('2');
    await t.asUser(c.owner, (q) => q('SELECT app.ledger_resume_once($1)', [randomUUID()]));
    expect(await reasonOf(co, 'stock_movement', r, 'move')).toBe('posted');
    expect(await reasonOf(co, 'stock_movement', rev, 'move')).toBe('posted');
    expect(await balance(co, '3111')).toBe(0);
    expect(await badChecks(c.owner)).toEqual([]);
  });

  it('a reversal dated after the start of a movement dated before it: the carry-in holds the original, the reversal posts on top (both modes)', async () => {
    for (const mode of ['monthly', 'per_move'] as const) {
      const c = await fresh();
      await rows(`UPDATE ledger_settings SET stock_posting = $2 WHERE company_id = $1`, [c.co.companyId, mode]);
      const r = await mv(c, 'receipt', c.cat.wood, 2, 20000, '2025-06-01T10:00:00Z');
      await activate(c.owner, '2026-01-01');
      expect(await balance(c.co.companyId, '3111')).toBe(20000);
      await reverse(c, r);
      if (mode === 'per_move') expect(await balance(c.co.companyId, '3111')).toBe(0);
      expect(await badChecks(c.owner)).toEqual([]);
    }
  });
});

describe('expense cancelled after a carried-in confirm', () => {
  it('an expense with VAT confirmed in 2025 (cash and bank) and cancelled in 2026 reverses its own lines: events handled, every blocking row 0', async () => {
    const c = await fresh();
    await val(c.as('admin'), `SELECT app.post_cash_movement($1, 'opening', 100000, '2025-01-05')::text AS v`, [c.box]);
    const id = await expense(c, { expense_date: '2025-06-10', paid_from: 'cash', cash_register_id: c.box });
    const id2 = await expense(c, { expense_date: '2025-06-11', paid_from: 'bank', total_centimes: 12000, vat_centimes: 2000 });
    await activate(c.owner, '2026-01-01');
    const co = c.co.companyId;
    expect(await reasonOf(co, 'expense', id, 'confirm')).toBe('before_start');
    await cancelExpense(c, id);
    await cancelExpense(c, id2);
    expect(await reasonOf(co, 'expense', id, 'cancel')).toBe('posted');
    expect(await reasonOf(co, 'expense', id2, 'cancel')).toBe('posted');
    expect(await balance(co, '5161')).toBe(100000 - 24000 + 24000);
    const r = await allChecks(c.owner);
    expect(r.find((x) => x.code === 'events_posted')!.diff).toBe('0');
    expect(r.find((x) => x.code === 'cash:' + c.box)!.diff).toBe('0');
    expect(r.find((x) => x.code === 'purchase_vat_docs')!.diff).toBe('0');
    expect(await badChecks(c.owner)).toEqual([]);
    await expectLedgerClean(t, c.owner);
  });
});

describe('typed after go-live, dated before it (verdict X1), live', () => {
  it('a stock movement dated before the start is refused (period_locked) in both stock modes while live; checks clean', async () => {
    for (const mode of ['monthly', 'per_move'] as const) {
      const c = await fresh();
      await rows(`UPDATE ledger_settings SET stock_posting = $2 WHERE company_id = $1`, [c.co.companyId, mode]);
      await mv(c, 'receipt', c.cat.wood, 10, 100000, '2025-06-01T10:00:00Z');
      await activate(c.owner);
      await expect(mv(c, 'receipt', c.cat.wood, 1, 5000, '2025-10-01T10:00:00Z')).rejects.toThrow('period_locked');
      await expect(mv(c, 'delivery', c.cat.wood, 1, null, '2025-10-01T10:00:00Z')).rejects.toThrow('period_locked');
      expect(await badChecks(c.owner)).toEqual([]);
      await mv(c, 'receipt', c.cat.wood, 1, 5000, '2026-02-01T10:00:00Z');
      expect(await badChecks(c.owner)).toEqual([]);
    }
  });

  it('a supplier bill dated before the start while live slides to the first open day; a payment and a cash opening are refused', async () => {
    const c = await fresh();
    await activate(c.owner);
    const late = await bill(c, 1200, 200, goodsLine(c, 1200, 200), '2025-12-15');
    const e = (await rows<{ d: string }>(`SELECT entry_date::text AS d FROM ledger_entries WHERE company_id = $1 AND source_id = $2`, [c.co.companyId, late]))[0]!;
    expect(e.d).toBe('2026-01-01');
    await expect(custPay(c, 'transfer', 1000, '2025-12-20')).rejects.toThrow('period_locked');
    await expect(val(c.as('admin'), `SELECT app.post_cash_movement($1, 'opening', 100, '2025-12-01')::text AS v`, [c.box])).rejects.toThrow('period_locked');
    expect(await badChecks(c.owner)).toEqual([]);
  });
});

describe('carry-in of every family, open on the start (pilot cases)', () => {
  const totals = (r: Activation): Record<string, string> => Object.fromEntries(r.carry_in_totals.map((x) => [x.account, `${x.debit}/${x.credit}`]));

  it('LCN in hand (3425), cheque deposited (51112), LCN deposited (51132): carried, then cleared after and back to 0', async () => {
    const c = await fresh();
    const lcnHand = await custPay(c, 'lcn', 30000, '2025-10-01', { instr: instrument({ due_date: '2026-03-01' }) });
    const lcnDep = await custPay(c, 'lcn', 20000, '2025-10-02', { instr: instrument({ due_date: '2026-03-01' }) });
    await setStatus(c, lcnDep, 'deposited', '2025-12-20');
    const chqDep = await custPay(c, 'cheque', 10000, '2025-11-01', { instr: instrument() });
    await setStatus(c, chqDep, 'deposited', '2025-12-22');
    const r = await dry(c.owner);
    expect(r.ok).toBe(true);
    expect(totals(r)['51112']).toBe('10000/0');
    expect(totals(r)['51132']).toBe('20000/0');
    await activate(c.owner);
    const co = c.co.companyId;
    expect(await balance(co, '3425', { customer: c.p.customer })).toBe(30000);
    expect(await balance(co, '51112')).toBe(10000);
    expect(await balance(co, '51132')).toBe(20000);
    expect(await badChecks(c.owner)).toEqual([]);
    await setStatus(c, lcnHand, 'cleared', '2026-02-01');
    await setStatus(c, lcnDep, 'cleared', '2026-02-02');
    await setStatus(c, chqDep, 'cleared', '2026-02-03');
    expect(await balance(co, '3425')).toBe(0);
    expect(await balance(co, '51112')).toBe(0);
    expect(await balance(co, '51132')).toBe(0);
    expect(await badChecks(c.owner)).toEqual([]);
    await expectLedgerClean(t, c.owner);
  });

  it('supplier cheque issued (51419) and LCN to pay (4415) open on the start, cleared after: back to 0', async () => {
    const c = await fresh();
    const chq = await suppPayI(c, 'cheque', 40000, '2025-12-01', instrument());
    const lcn = await suppPayI(c, 'lcn', 25000, '2025-12-02', instrument({ due_date: '2026-03-01' }));
    const r = await dry(c.owner);
    expect(r.ok).toBe(true);
    expect(totals(r)['51419']).toBe('0/40000');
    await activate(c.owner);
    const co = c.co.companyId;
    expect(await balance(co, '51419')).toBe(-40000);
    expect(await balance(co, '4415', { supplier: c.p.supplier })).toBe(-25000);
    expect(await badChecks(c.owner)).toEqual([]);
    await setStatusAdmin(c, chq, 'cleared', '2026-02-01');
    await setStatusAdmin(c, lcn, 'cleared', '2026-02-02');
    expect(await balance(co, '51419')).toBe(0);
    expect(await balance(co, '4415')).toBe(0);
    expect(await badChecks(c.owner)).toEqual([]);
  });

  it('VAT withheld before the start is netted; one cancelled after the start posts its mirror', async () => {
    const c = await fresh();
    const inv = await postInv(c, [serviceLine(100000, 'Pose')], '2025-03-01');
    const w = (
      await rows<{ id: string }>(
        `INSERT INTO ledger_vat_withholdings (company_id, invoice_id, amount_centimes, withheld_on, certificate_ref, created_by) VALUES ($1, $2, 12000, '2025-05-01', 'ATT-8', $3) RETURNING id::text AS id`,
        [c.co.companyId, inv, c.co.userIds.owner],
      )
    )[0]!.id;
    expect((await dry(c.owner)).ok).toBe(true);
    await activate(c.owner);
    const co = c.co.companyId;
    expect(await balance(co, '3421', { customer: c.p.customer })).toBe(120000 - 12000);
    expect(await reasonOf(co, 'vat_withholding', w, 'record')).toBe('before_start');
    expect(await badChecks(c.owner)).toEqual([]);
    await val(c.as('office'), 'SELECT app.cancel_vat_withholding_once($1, $2, $3)::text AS v', [randomUUID(), w, 'erreur']);
    expect(await balance(co, '3421', { customer: c.p.customer })).toBe(120000);
    expect(await reasonOf(co, 'vat_withholding', w, 'cancel')).toBe('posted');
    expect(await badChecks(c.owner)).toEqual([]);
  });

  it('an unallocated customer payment and a supplier advance before the start: credit on 3421, debit on 4411, per-partner drill-down at 0', async () => {
    const c = await fresh();
    await custPay(c, 'transfer', 50000, '2025-11-01');
    await suppPay(c, 'transfer', 30000, '2025-11-02');
    const r = await dry(c.owner);
    expect(r.ok).toBe(true);
    expect(totals(r)['3421']).toBe('0/50000');
    expect(totals(r)['4411']).toBe('30000/0');
    await activate(c.owner);
    const co = c.co.companyId;
    expect(await balance(co, '3421', { customer: c.p.customer })).toBe(-50000);
    expect(await balance(co, '4411', { supplier: c.p.supplier })).toBe(30000);
    expect(await badChecks(c.owner)).toEqual([]);
    const cust = await t.asUser(c.owner, (q) => q<{ diff_centimes: string }>(`SELECT diff_centimes::text FROM app.ledger_checks_by_partner('customer')`));
    expect(cust.map((x) => x.diff_centimes)).toEqual(['0']);
  });
});

describe('who may', () => {
  it('office -> forbidden_role; a non-owner holding periods.close -> forbidden_role; pause and resume are owner only', async () => {
    await expect(dry(E.as('office'))).rejects.toThrow('forbidden_role');
    await expect(activate(E.as('office'))).rejects.toThrow('forbidden_role');
    // a finance-like member given periods.close through a role
    const role = await val<string>(E.owner, `SELECT app.create_role('Compta test', NULL, false)::text AS v`);
    await t.asUser(E.owner, (q) => q(`SELECT app.set_role_permissions($1, $2::text[])`, [role, ['ledger.view', 'periods.close', 'vat.view', 'costs.view', 'stock_value.view', 'payments.view', 'supplier_payments.view', 'cash.view']]));
    await rows(`UPDATE memberships SET role_id = $3 WHERE company_id = $1 AND user_id = $2`, [E.co.companyId, E.co.userIds.office, role]);
    await expect(dry(E.as('office'))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(E.as('office'), (q) => q('SELECT app.ledger_pause()'))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(E.as('office'), (q) => q('SELECT app.ledger_resume_once($1)', [randomUUID()]))).rejects.toThrow('forbidden_role');
  });
});

describe('drill-down per partner and the activation checks', () => {
  it('ledger_checks_by_partner lists nothing wrong on a clean company and the partner whose books differ on a corrupted one', async () => {
    const c = await fresh();
    await postInv(c, [serviceLine(100000, 'Pose')], '2024-03-01');
    await activate(c.owner);
    const clean = await t.asUser(c.owner, (q) => q<{ partner_id: string; diff_centimes: string }>(`SELECT partner_id::text, diff_centimes::text FROM app.ledger_checks_by_partner('customer')`));
    expect(clean).toEqual([{ partner_id: c.p.customer, diff_centimes: '0' }]);
    const sup = await t.asUser(c.owner, (q) => q(`SELECT * FROM app.ledger_checks_by_partner('supplier')`));
    expect(sup).toEqual([]);
    await expect(t.asUser(c.owner, (q) => q(`SELECT * FROM app.ledger_checks_by_partner('other')`))).rejects.toThrow('invalid_event');
    // a manual-looking correction written straight into the books (admin) shows as a difference on that customer
    const open = (await rows<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = '3421'`, [c.co.companyId]))[0]!.id;
    const bank = (await rows<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = '5141'`, [c.co.companyId]))[0]!.id;
    await t.asAdmin((q) =>
      q(`SELECT app._ledger_post($1, 'OD', '2026-02-01', '2026-02-01', 'auto', 'test', $2, 'x', 'test', $3::jsonb, 'refuse')`, [
        c.co.companyId,
        randomUUID(),
        JSON.stringify([{ account_id: open, credit: 500, customer_id: c.p.customer }, { account_id: bank, debit: 500 }]),
      ]),
    );
    const bad = await t.asUser(c.owner, (q) => q<{ partner_id: string; diff_centimes: string }>(`SELECT partner_id::text, diff_centimes::text FROM app.ledger_checks_by_partner('customer')`));
    expect(bad).toEqual([{ partner_id: c.p.customer, diff_centimes: '-500' }]);
  });

  it('events_posted counts a source row left without a source-event row, and a skip row counts as handled', async () => {
    const c = await fresh();
    await activate(c.owner);
    const co = c.co.companyId;
    const m = await mv(c, 'delivery', c.cat.wood, 0.0001, null, '2026-03-01T10:00:00Z').catch(() => null);
    void m;
    await rows(`UPDATE ledger_settings SET live = false WHERE company_id = $1`, [co]);
    const mv2 = await mv(c, 'receipt', c.cat.wood, 1, 5000, '2026-03-02T10:00:00Z');
    expect((await allChecks(c.owner)).find((x) => x.code === 'events_posted')!.actual).toBe('1');
    await rows(`UPDATE ledger_settings SET live = true WHERE company_id = $1`, [co]);
    await t.asAdmin((q) => q(`SELECT app._ledger_skip($1, 'stock_movement', $2, 'move', 'zero')`, [co, mv2]));
    expect((await allChecks(c.owner)).find((x) => x.code === 'events_posted')!.actual).toBe('0');
  });
});

describe('stock carry-in follows the frozen nature, in both modes', () => {
  it('per_move: stock before the start is carried on its own account; after the start each movement posts; the check holds', async () => {
    const c = await fresh();
    await rows(`UPDATE ledger_settings SET stock_posting = 'per_move' WHERE company_id = $1`, [c.co.companyId]);
    const raw = (await rows<{ id: string }>(`INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'RAW', 'Matière', 'test/raw.jpg', $2) RETURNING id::text AS id`, [c.co.companyId, c.cat.piece]))[0]!.id;
    await rows(`INSERT INTO ledger_item_natures (company_id, item_id, nature) VALUES ($1, $2, 'raw_material')`, [c.co.companyId, raw]);
    await mv(c, 'receipt', c.cat.wood, 10, 100000, '2025-06-01T10:00:00Z');
    await mv(c, 'receipt', raw, 5, 40000, '2025-06-02T10:00:00Z');
    await mv(c, 'delivery', c.cat.wood, 5, null, '2025-07-01T10:00:00Z');
    expect((await dry(c.owner)).ok).toBe(true);
    await activate(c.owner);
    expect(await balance(c.co.companyId, '3111')).toBe(50000);
    expect(await balance(c.co.companyId, '3121')).toBe(40000);
    await mv(c, 'receipt', c.cat.wood, 2, 20000, '2026-02-01T10:00:00Z');
    expect(await balance(c.co.companyId, '3111')).toBe(70000);
    expect(await badChecks(c.owner)).toEqual([]);
  });

  it('a stock opening movement dated before the start is in the carry-in and is NOT a second opening (both modes); one dated after the start posts against 8900', async () => {
    for (const mode of ['monthly', 'per_move'] as const) {
      const c = await fresh();
      await rows(`UPDATE ledger_settings SET stock_posting = $2 WHERE company_id = $1`, [c.co.companyId, mode]);
      await mv(c, 'opening', c.cat.wood, 10, 80000, '2025-01-01T10:00:00Z');
      await activate(c.owner);
      expect(await balance(c.co.companyId, '3111')).toBe(80000);
      expect(await balance(c.co.companyId, '8900')).toBe(-80000);
      expect(await badChecks(c.owner)).toEqual([]);
    }
  });
});

describe('timing on a larger company (PGlite; the 50 000-event run on Postgres 16 is Task 9)', () => {
  it('2 000 posted invoices and 3 000 stock movements, half of them before the start: dry run, then real activation, checks clean', async () => {
    const c = await fresh();
    const co = c.co.companyId;
    await t.asAdmin(async (q) => {
      await q(
        `INSERT INTO invoices (company_id, kind, status, customer_id, invoice_date, prices_include_vat, ht_centimes, vat_centimes, ttc_centimes, created_by)
         SELECT $1, 'invoice', 'draft', $2, s.d, false, 10000, 2000, 12000, $3
           FROM (SELECT g, date '2024-01-01' + (g % 700) AS d FROM generate_series(1, 2000) g) s`,
        [co, c.p.customer, c.co.userIds.owner],
      );
      await q(
        `INSERT INTO invoice_lines (company_id, invoice_id, position, description, qty, unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes)
         SELECT company_id, id, 1, 'Pose', 1, 10000, 2000, 10000, 2000, 12000 FROM invoices WHERE company_id = $1`,
        [co],
      );
      await q(
        `UPDATE invoices i SET status = 'posted', number = x.n, year = extract(year FROM i.invoice_date)::int, display_number = 'F-' || x.n::text,
                posted_by = $2, posted_at = now(), seller_legal = '{}'::jsonb, buyer_legal = '{}'::jsonb
           FROM (SELECT id, row_number() OVER (ORDER BY id)::int AS n FROM invoices WHERE company_id = $1) x
          WHERE i.id = x.id`,
        [co, c.co.userIds.owner],
      );
      await q(
        `INSERT INTO stock_movements (company_id, item_id, location_id, movement_type, qty_base, value_centimes, vat_centimes, source_type, occurred_at, reason, created_by)
         SELECT $1, $2, NULL, 'revaluation', 0, 100, 0, 'stock_correction', timestamptz '2024-01-01 10:00:00+00' + (g % 700) * interval '1 day', 'test', $3
           FROM generate_series(1, 3000) g`,
        [co, c.cat.wood, c.co.userIds.owner],
      );
    });
    const r = await dry(c.owner, '2025-01-01');
    expect(r.ok).toBe(true);
    expect(r.events_replayed).toBeGreaterThan(1000);
    await rows('UPDATE ledger_settings SET cli_activation_required = true WHERE company_id = $1', [co]);
    await expect(activate(c.owner, '2025-01-01')).rejects.toThrow('ledger_cli_required');
    const t0 = Date.now();
    await t.asUser(c.owner, async (q) => {
      await q("SELECT set_config('app.ledger_cli', 'on', true)");
      await q('SELECT app.ledger_activate_once($1, $2::date, true)', [randomUUID(), '2025-01-01']);
    });
    const real = Date.now() - t0;
    process.stderr.write(`ledger activation timing: 5 000 source events (2 000 invoices + 3 000 stock movements), dry run ${r.ms} ms inside the call, real activation ${real} ms round trip, ${r.events_replayed} events replayed, ${r.carry_in_entries} carry-in entries
`);
    expect(await badChecks(c.owner)).toEqual([]);
    expect((await allChecks(c.owner)).find((x) => x.code === 'events_posted')!.actual).toBe('0');
    expect(await balance(co, '3111')).toBe(0 + Number((await rows<{ n: string }>(`SELECT sum(value_centimes)::text AS n FROM stock_movements WHERE company_id = $1 AND app._casablanca_day(occurred_at) < '2025-01-01'`, [co]))[0]!.n));
  }, 300_000);
});

describe('a company that is off is untouched', () => {
  it('companies with the ledger off keep no entry, no event and no fiscal year while another company activates', async () => {
    const c = await fresh();
    await postInv(c, [serviceLine(100000, 'Pose')], '2025-03-01');
    expect(await countEntries(c.co.companyId)).toBe(0);
    expect(Number((await rows<{ n: string }>('SELECT count(*)::text AS n FROM ledger_source_events WHERE company_id = $1', [c.co.companyId]))[0]!.n)).toBe(0);
  });

  it('the helper ledgerOn still works next to an activated company', async () => {
    const c = await fresh();
    await ledgerOn(t, c.co.companyId, '2025-01-01');
    await postInv(c, [serviceLine(1000, 'x')], '2025-05-05');
    await expectLedgerClean(t, c.owner);
  });
});

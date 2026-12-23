// Ledger Task 6 (0235): payments, cheques, LCN, cash box and VAT withheld at source post to the ledger.
// Plan: docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md (Task 6 + D4 "Payments, cheques, LCN" and "Cash box").
// Ledger on, made-up amounts, fixed past dates. Every case ends with the treasury checks
// (app._ledger_checks_treasury, tested directly: the lead unions it into ledger_checks later) and expectLedgerClean.
// Also holds the Task 4 cases that waited for payments (advance on 3421, the buyer paying 870000 / 70000).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, expectLedgerClean, ledgerOn, lockPeriodForTest, type TestDb, type UserCtx } from '../src/testing.js';
import { approveTerms, createContract, priceLines, runDecompte, seedContractsCo, type ContractsCo } from './fixtures/contracts.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let P: InvoicingCo; // payments in / out, cash payments
let K: InvoicingCo; // cash box
let D: ContractsCo; // décompte invoice, VAT withholdings
let L: InvoicingCo; // locked month
let O: InvoicingCo; // ledger off
let S: InvoicingCo; // cheques_issued pointed to the bank
let Y: InvoicingCo; // bank typed balance
let R: InvoicingCo; // checks as of a past date

const owner = (c: { as: (r: 'owner') => UserCtx }): UserCtx => c.as('owner');

async function rows<T extends object>(sql: string, params: unknown[] = []): Promise<T[]> {
  return t.asAdmin((q) => q<T>(sql, params));
}
async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const r = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return r[0]!.v;
}

interface Line {
  txt: string;
  customer: string | null;
  supplier: string | null;
  box: string | null;
}
interface Entry {
  event: string;
  journal: string;
  date: string;
  origin: string;
  lines: Line[];
}
/** Entries of one source (type + id), in posting order, lines as `Dr 3421 175000`. */
async function entriesOf(company: string, sourceType: string, sourceId: string): Promise<Entry[]> {
  const es = await rows<{ id: string; event: string; journal: string; date: string; origin: string }>(
    `SELECT e.id::text, e.source_event AS event, j.code AS journal, e.entry_date::text AS date, e.origin
       FROM ledger_entries e JOIN ledger_journals j ON j.id = e.journal_id
      WHERE e.company_id = $1 AND e.source_type = $2 AND e.source_id = $3 ORDER BY e.seq`,
    [company, sourceType, sourceId],
  );
  const out: Entry[] = [];
  for (const e of es) {
    const l = await rows<{ dr: string; cr: string; code: string; customer: string | null; supplier: string | null; box: string | null }>(
      `SELECT l.debit_centimes::text AS dr, l.credit_centimes::text AS cr, a.code, l.customer_id::text AS customer,
              l.supplier_id::text AS supplier, l.cash_register_id::text AS box
         FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY l.line_no`,
      [e.id],
    );
    out.push({
      event: e.event,
      journal: e.journal,
      date: e.date,
      origin: e.origin,
      lines: l.map((x) => ({ txt: Number(x.dr) > 0 ? `Dr ${x.code} ${x.dr}` : `Cr ${x.code} ${x.cr}`, customer: x.customer, supplier: x.supplier, box: x.box })),
    });
  }
  return out;
}
const texts = (e: Entry | undefined): string[] => (e ? e.lines.map((x) => x.txt).sort() : []);
const pair = (dr: string, cr: string, amount: number): string[] => [`Cr ${cr} ${amount}`, `Dr ${dr} ${amount}`].sort();
const countEntries = async (company: string): Promise<number> =>
  Number((await rows<{ n: string }>('SELECT count(*)::text AS n FROM ledger_entries WHERE company_id = $1', [company]))[0]!.n);
const countEvents = async (company: string): Promise<number> =>
  Number((await rows<{ n: string }>('SELECT count(*)::text AS n FROM ledger_source_events WHERE company_id = $1', [company]))[0]!.n);

async function balance(company: string, code: string, partner: { customer?: string; supplier?: string } = {}): Promise<number> {
  return Number(
    (
      await rows<{ n: string }>(
        `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS n
           FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
          WHERE l.company_id = $1 AND a.code = $2
            AND ($3::uuid IS NULL OR l.customer_id = $3) AND ($4::uuid IS NULL OR l.supplier_id = $4)`,
        [company, code, partner.customer ?? null, partner.supplier ?? null],
      )
    )[0]!.n,
  );
}

interface CheckRow {
  code: string;
  expected: string;
  actual: string;
  diff: string;
  blocking: boolean;
}
const treasuryChecks = (c: UserCtx, asOf: string | null = null): Promise<CheckRow[]> =>
  t.asUser(c, (q) =>
    q<CheckRow>(
      `SELECT code, expected_centimes::text AS expected, actual_centimes::text AS actual, diff_centimes::text AS diff, blocking
         FROM app._ledger_checks_treasury($1::date)`,
      [asOf],
    ),
  );
async function expectClean(c: InvoicingCo): Promise<void> {
  const r = await treasuryChecks(owner(c));
  expect(r.filter((x) => x.diff !== '0' && x.blocking)).toEqual([]);
  await expectLedgerClean(t, owner(c));
}

const instrument = (extra: object = {}): string => JSON.stringify({ number: `N-${randomUUID().slice(0, 6)}`, bank_name: 'Banque Test', ...extra });
const custPay = (c: InvoicingCo, method: string, amount: number, on: string, opts: { instr?: string; box?: string | null; allocs?: object[] } = {}): Promise<string> =>
  val<string>(
    c.as('office'),
    `SELECT app.record_customer_payment($1, $2::app.payment_method, $3, $4::date, $5::jsonb, $6, $7::jsonb, NULL, NULL)::text AS v`,
    [c.p.customer, method, amount, on, opts.instr ?? '{}', opts.box ?? null, JSON.stringify(opts.allocs ?? [])],
  );
const suppPay = (c: InvoicingCo, method: string, amount: number, on: string, opts: { instr?: string; box?: string | null } = {}): Promise<string> =>
  val<string>(
    c.as('admin'),
    `SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, $2::app.payment_method, $3, $4::date, $5::jsonb, $6, '[]'::jsonb)::text AS v`,
    [c.p.supplier, method, amount, on, opts.instr ?? '{}', opts.box ?? null],
  );
const setStatus = (c: InvoicingCo, payment: string, status: string, on: string, who: 'office' | 'admin' = 'office'): Promise<unknown> =>
  t.asUser(c.as(who), (q) => q(`SELECT app.set_payment_status($1, $2::app.payment_status, $3::date)`, [payment, status, on]));
const newBox = (c: InvoicingCo, name = 'Caisse'): Promise<string> => val<string>(c.as('admin'), 'SELECT app.create_cash_register($1, NULL)::text AS v', [name]);
const openCash = (c: InvoicingCo, box: string, kind: string, amount: number, on: string): Promise<string> =>
  val<string>(c.as('admin'), 'SELECT app.post_cash_movement($1, $2, $3, $4::date, NULL)::text AS v', [box, kind, amount, on]);
const postInv = async (c: InvoicingCo, lines: object[], date: string): Promise<string> => {
  const inv = await createInvoice(t, c.as('office'), c.p.customer, lines, date);
  await approveInvoiceText(t, c, inv);
  await postInvoice(t, c.as('office'), inv, c.cat.warehouse);
  return inv;
};

beforeAll(async () => {
  t = await createTestDb();
  P = await seedInvoicing(t, 'Atelier TP');
  K = await seedInvoicing(t, 'Atelier TK');
  D = await seedContractsCo(t, 'Atelier TD');
  L = await seedInvoicing(t, 'Atelier TL');
  O = await seedInvoicing(t, 'Atelier TO');
  S = await seedInvoicing(t, 'Atelier TS');
  Y = await seedInvoicing(t, 'Atelier TY');
  R = await seedInvoicing(t, 'Atelier TR');
  for (const c of [P, K, D, L, S, Y, R]) {
    await t.asAdmin((q) => q('UPDATE companies SET prices_include_vat = false WHERE id = $1', [c.co.companyId]));
    await ledgerOn(t, c.co.companyId);
  }
});

afterAll(async () => {
  await t.db.close();
});

describe('customer payments by method', () => {
  it('cash in 30000 -> Dr 5161 (tagged with the box) / Cr 3421; exactly 1 entry; the cash movement is covered_by_payment', async () => {
    const box = await newBox(P);
    const pay = await custPay(P, 'cash', 30000, '2025-03-01', { box });
    const es = await entriesOf(P.co.companyId, 'payment', pay);
    expect(es).toHaveLength(1);
    expect(es[0]!.journal).toBe('CS');
    expect(es[0]!.date).toBe('2025-03-01');
    expect(texts(es[0])).toEqual(pair('5161', '3421', 30000));
    expect(es[0]!.lines.find((x) => x.txt.startsWith('Dr 5161'))!.box).toBe(box);
    expect(es[0]!.lines.find((x) => x.txt.startsWith('Cr 3421'))!.customer).toBe(P.p.customer);
    const mv = await rows<{ id: string }>(`SELECT id::text FROM cash_movements WHERE register_id = $1 AND kind = 'payment_in'`, [box]);
    expect(mv).toHaveLength(1);
    const src = await rows<{ reason: string; entry_id: string | null }>(
      `SELECT reason, entry_id::text FROM ledger_source_events WHERE source_type = 'cash_movement' AND source_id = $1`,
      [mv[0]!.id],
    );
    expect(src).toEqual([{ reason: 'covered_by_payment', entry_id: null }]);
    await expectClean(P);
  });

  it('transfer in 50000 -> Dr 5141 / Cr 3421 in BQ', async () => {
    const pay = await custPay(P, 'transfer', 50000, '2025-03-02');
    const es = await entriesOf(P.co.companyId, 'payment', pay);
    expect(es).toHaveLength(1);
    expect(es[0]!.journal).toBe('BQ');
    expect(texts(es[0])).toEqual(pair('5141', '3421', 50000));
    await expectClean(P);
  });

  it('cheque in 60000: recorded, deposited, cleared, bounced; 3421 is back where it started; cheque checks stay clean at every step', async () => {
    const before = await balance(P.co.companyId, '3421', { customer: P.p.customer });
    const pay = await custPay(P, 'cheque', 60000, '2025-04-01', { instr: instrument() });
    let es = await entriesOf(P.co.companyId, 'payment', pay);
    expect(texts(es[0])).toEqual(pair('51111', '3421', 60000));
    expect(await balance(P.co.companyId, '3421', { customer: P.p.customer })).toBe(before - 60000);
    await expectClean(P);
    await setStatus(P, pay, 'deposited', '2025-04-02');
    es = await entriesOf(P.co.companyId, 'payment', pay);
    expect(texts(es[1])).toEqual(pair('51112', '51111', 60000));
    expect(es[1]!.date).toBe('2025-04-02');
    await expectClean(P);
    await setStatus(P, pay, 'cleared', '2025-04-05');
    es = await entriesOf(P.co.companyId, 'payment', pay);
    expect(texts(es[2])).toEqual(pair('5141', '51112', 60000));
    await expectClean(P);
    await setStatus(P, pay, 'bounced', '2025-04-20');
    es = await entriesOf(P.co.companyId, 'payment', pay);
    expect(es).toHaveLength(4);
    expect(texts(es[3])).toEqual(pair('3421', '5141', 60000));
    expect(es.map((e) => e.event)).toHaveLength(4);
    expect(await balance(P.co.companyId, '3421', { customer: P.p.customer })).toBe(before);
    await expectClean(P);
  });

  it('cheque recorded -> cleared directly: Dr 5141 / Cr 51111; recorded -> cancelled: Dr 3421 / Cr 51111', async () => {
    const a = await custPay(P, 'cheque', 11000, '2025-05-01', { instr: instrument() });
    await setStatus(P, a, 'cleared', '2025-05-03');
    expect(texts((await entriesOf(P.co.companyId, 'payment', a))[1])).toEqual(pair('5141', '51111', 11000));
    const b = await custPay(P, 'cheque', 12000, '2025-05-01', { instr: instrument() });
    await setStatus(P, b, 'cancelled', '2025-05-04');
    expect(texts((await entriesOf(P.co.companyId, 'payment', b))[1])).toEqual(pair('3421', '51111', 12000));
    await expectClean(P);
  });

  it('LCN in 90000: Dr 3425 / Cr 3421; deposited Dr 51132 / Cr 3425; cleared Dr 5141 / Cr 51132; the partner is on 3425 too', async () => {
    const pay = await custPay(P, 'lcn', 90000, '2025-06-01', { instr: instrument({ due_date: '2025-12-01' }) });
    let es = await entriesOf(P.co.companyId, 'payment', pay);
    expect(texts(es[0])).toEqual(pair('3425', '3421', 90000));
    expect(es[0]!.lines.find((x) => x.txt.startsWith('Dr 3425'))!.customer).toBe(P.p.customer);
    await expectClean(P);
    await setStatus(P, pay, 'deposited', '2025-06-05');
    await expectClean(P);
    await setStatus(P, pay, 'cleared', '2025-06-10');
    es = await entriesOf(P.co.companyId, 'payment', pay);
    expect(es.map((e) => texts(e))).toEqual([pair('3425', '3421', 90000), pair('51132', '3425', 90000), pair('5141', '51132', 90000)]);
    await expectClean(P);
  });

  it('cash payment cancelled -> Dr 3421 / Cr 5161 (1 more entry); the reversal cash movement is covered_by_payment', async () => {
    const box = await newBox(P, 'Caisse 2');
    const pay = await custPay(P, 'cash', 8000, '2025-06-15', { box });
    await setStatus(P, pay, 'cancelled', '2025-06-16');
    const es = await entriesOf(P.co.companyId, 'payment', pay);
    expect(es).toHaveLength(2);
    expect(es[1]!.journal).toBe('CS');
    expect(texts(es[1])).toEqual(pair('3421', '5161', 8000));
    const rev = await rows<{ reason: string }>(
      `SELECT s.reason FROM ledger_source_events s JOIN cash_movements m ON m.id = s.source_id AND s.source_type = 'cash_movement'
        WHERE m.register_id = $1 AND m.kind = 'reversal'`,
      [box],
    );
    expect(rev).toEqual([{ reason: 'covered_by_payment' }]);
    await expectClean(P);
  });

  it('a bank deposit slip marked done for 2 cheques -> 2 entries (Dr 51112 / Cr 51111) on the slip day', async () => {
    const a = await custPay(P, 'cheque', 21000, '2025-07-01', { instr: instrument() });
    const b = await custPay(P, 'cheque', 22000, '2025-07-01', { instr: instrument() });
    const slip = await val<string>(P.as('office'), 'SELECT app.save_bank_deposit($1::jsonb)::text AS v', [
      JSON.stringify({ bank_name: 'Banque Test', deposited_on: '2025-07-03', payment_ids: [a, b] }),
    ]);
    await val(P.as('office'), 'SELECT app.bank_deposit_done_once($1, $2, $3::date)::text AS v', [randomUUID(), slip, '2025-07-03']);
    for (const [pay, amount] of [[a, 21000], [b, 22000]] as const) {
      const es = await entriesOf(P.co.companyId, 'payment', pay);
      expect(es).toHaveLength(2);
      expect(es[1]!.date).toBe('2025-07-03');
      expect(texts(es[1])).toEqual(pair('51112', '51111', amount));
    }
    await expectClean(P);
  });

  it('allocate and release post nothing', async () => {
    const inv = await postInv(P, [serviceLine(40000, 'Alloc')], '2025-08-01');
    const pay = await custPay(P, 'transfer', 48000, '2025-08-02');
    const before = await countEntries(P.co.companyId);
    const alloc = await val<string>(P.as('office'), 'SELECT app.allocate_payment($1, $2, 20000)::text AS v', [pay, inv]);
    expect(await countEntries(P.co.companyId)).toBe(before);
    await t.asUser(P.as('office'), (q) => q('SELECT app.release_allocation($1)', [alloc]));
    expect(await countEntries(P.co.companyId)).toBe(before);
    await expectClean(P);
  });
});

describe('supplier payments by method', () => {
  it('cheque out 40000: recorded Dr 4411 / Cr 51419; cleared Dr 51419 / Cr 5141; the supplier is on 4411', async () => {
    const pay = await suppPay(P, 'cheque', 40000, '2025-03-10', { instr: instrument() });
    let es = await entriesOf(P.co.companyId, 'payment', pay);
    expect(texts(es[0])).toEqual(pair('4411', '51419', 40000));
    expect(es[0]!.lines.find((x) => x.txt.startsWith('Dr 4411'))!.supplier).toBe(P.p.supplier);
    await expectClean(P);
    await setStatus(P, pay, 'cleared', '2025-03-15', 'admin');
    es = await entriesOf(P.co.companyId, 'payment', pay);
    expect(texts(es[1])).toEqual(pair('51419', '5141', 40000));
    await expectClean(P);
  });

  it('cheque out bounced or cancelled before clearing -> Dr 51419 / Cr 4411', async () => {
    const a = await suppPay(P, 'cheque', 15000, '2025-03-20', { instr: instrument() });
    await setStatus(P, a, 'bounced', '2025-03-22', 'admin');
    expect(texts((await entriesOf(P.co.companyId, 'payment', a))[1])).toEqual(pair('51419', '4411', 15000));
    const b = await suppPay(P, 'cheque', 16000, '2025-03-20', { instr: instrument() });
    await setStatus(P, b, 'cancelled', '2025-03-22', 'admin');
    expect(texts((await entriesOf(P.co.companyId, 'payment', b))[1])).toEqual(pair('51419', '4411', 16000));
    await expectClean(P);
  });

  it('with the key cheques_issued pointed to 5141: recorded Dr 4411 / Cr 5141, cleared -> no entry (reason zero), checks clean', async () => {
    const bank = (await rows<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = '5141'`, [S.co.companyId]))[0]!.id;
    await t.asUser(owner(S), (q) => q(`SELECT app.save_ledger_rule('cheques_issued', NULL, NULL, NULL, $1)`, [bank]));
    const pay = await suppPay(S, 'cheque', 40000, '2025-03-10', { instr: instrument() });
    await setStatus(S, pay, 'cleared', '2025-03-15', 'admin');
    const es = await entriesOf(S.co.companyId, 'payment', pay);
    expect(es).toHaveLength(1);
    expect(texts(es[0])).toEqual(pair('4411', '5141', 40000));
    const src = await rows<{ reason: string; entry_id: string | null }>(
      `SELECT reason, entry_id::text FROM ledger_source_events WHERE source_type = 'payment' AND source_id = $1 ORDER BY at, source_event`,
      [pay],
    );
    expect(src.map((x) => x.reason).sort()).toEqual(['posted', 'zero']);
    expect((await treasuryChecks(owner(S))).some((x) => x.code === 'cheques_issued')).toBe(false); // nothing sits on its own account
    await expectClean(S);
  });

  it('LCN out: recorded Dr 4411 / Cr 4415; cleared Dr 4415 / Cr 5141; bounced before clearing Dr 4415 / Cr 4411', async () => {
    const a = await suppPay(P, 'lcn', 70000, '2025-09-01', { instr: instrument({ due_date: '2025-12-01' }) });
    expect(texts((await entriesOf(P.co.companyId, 'payment', a))[0])).toEqual(pair('4411', '4415', 70000));
    expect((await entriesOf(P.co.companyId, 'payment', a))[0]!.lines.find((x) => x.txt.startsWith('Cr 4415'))!.supplier).toBe(P.p.supplier);
    await expectClean(P);
    await setStatus(P, a, 'cleared', '2025-09-10', 'admin');
    expect(texts((await entriesOf(P.co.companyId, 'payment', a))[1])).toEqual(pair('4415', '5141', 70000));
    const b = await suppPay(P, 'lcn', 71000, '2025-09-01', { instr: instrument({ due_date: '2025-12-01' }) });
    await setStatus(P, b, 'bounced', '2025-09-12', 'admin');
    expect(texts((await entriesOf(P.co.companyId, 'payment', b))[1])).toEqual(pair('4415', '4411', 71000));
    await expectClean(P);
  });

  it('cash out and transfer out: Dr 4411 / Cr 5161 (box) and Dr 4411 / Cr 5141', async () => {
    const box = await newBox(P, 'Caisse 3');
    await openCash(P, box, 'opening', 90000, '2025-10-01');
    const cash = await suppPay(P, 'cash', 25000, '2025-10-02', { box });
    const es = await entriesOf(P.co.companyId, 'payment', cash);
    expect(es).toHaveLength(1);
    expect(es[0]!.journal).toBe('CS');
    expect(texts(es[0])).toEqual(pair('4411', '5161', 25000));
    expect(es[0]!.lines.find((x) => x.txt.startsWith('Cr 5161'))!.box).toBe(box);
    const tr = await suppPay(P, 'transfer', 26000, '2025-10-03');
    expect(texts((await entriesOf(P.co.companyId, 'payment', tr))[0])).toEqual(pair('4411', '5141', 26000));
    await expectClean(P);
  });
});

describe('cash box', () => {
  it('opening 100000 -> Dr 5161 / Cr 8900 (origin opening); to bank 20000 -> Dr 5141 / Cr 5161; from bank 5000 -> Dr 5161 / Cr 5141', async () => {
    const box = await newBox(K);
    const open = await openCash(K, box, 'opening', 100000, '2025-03-01');
    let es = await entriesOf(K.co.companyId, 'cash_movement', open);
    expect(es).toHaveLength(1);
    expect(es[0]!.journal).toBe('CS');
    expect(es[0]!.origin).toBe('opening');
    expect(texts(es[0])).toEqual(pair('5161', '8900', 100000));
    expect(es[0]!.lines.find((x) => x.txt.startsWith('Dr 5161'))!.box).toBe(box);
    const toBank = await openCash(K, box, 'to_bank', 20000, '2025-03-05');
    es = await entriesOf(K.co.companyId, 'cash_movement', toBank);
    expect(texts(es[0])).toEqual(pair('5141', '5161', 20000));
    const fromBank = await openCash(K, box, 'from_bank', 5000, '2025-03-06');
    es = await entriesOf(K.co.companyId, 'cash_movement', fromBank);
    expect(texts(es[0])).toEqual(pair('5161', '5141', 5000));
    const check = (await treasuryChecks(owner(K))).find((x) => x.code === `cash:${box}`)!;
    expect(check.expected).toBe('85000');
    expect(check.diff).toBe('0');
    // the opening account is the pivot: it holds the opening until the balance sheet is typed
    expect(await balance(K.co.companyId, '8900')).toBe(-100000);
    await expectClean(K);
  });

  it('a count showing -500 -> Dr 3497 / Cr 5161; a count showing +300 -> Dr 5161 / Cr 4497', async () => {
    const box = await newBox(K, 'Caisse comptage');
    await openCash(K, box, 'opening', 80000, '2025-04-01');
    expect(await val<string>(K.as('admin'), 'SELECT app.count_cash($1, 79500)::text AS v', [box])).toBe('-500');
    const adj1 = (await rows<{ id: string }>(`SELECT id::text FROM cash_movements WHERE register_id = $1 AND kind = 'count_adjustment'`, [box]))[0]!.id;
    const e1 = (await entriesOf(K.co.companyId, 'cash_movement', adj1))[0]!;
    expect(texts(e1)).toEqual(pair('3497', '5161', 500));
    expect(e1.journal).toBe('CS');
    expect(await val<string>(K.as('admin'), 'SELECT app.count_cash($1, 79800)::text AS v', [box])).toBe('300');
    const adj2 = (await rows<{ id: string }>(`SELECT id::text FROM cash_movements WHERE register_id = $1 AND kind = 'count_adjustment' ORDER BY seq DESC`, [box]))[0]!.id;
    expect(texts((await entriesOf(K.co.companyId, 'cash_movement', adj2))[0])).toEqual(pair('5161', '4497', 300));
    const check = (await treasuryChecks(owner(K))).find((x) => x.code === `cash:${box}`)!;
    expect([check.expected, check.diff]).toEqual(['79800', '0']);
    await expectClean(K);
  });

  it('the cash check sees a difference when a movement was written with the ledger off', async () => {
    const box = await newBox(K, 'Caisse hors ligne');
    await t.asAdmin((q) => q('UPDATE ledger_settings SET live = false WHERE company_id = $1', [K.co.companyId]));
    await openCash(K, box, 'opening', 1234, '2025-04-10');
    await t.asAdmin((q) => q('UPDATE ledger_settings SET live = true WHERE company_id = $1', [K.co.companyId]));
    const check = (await treasuryChecks(owner(K))).find((x) => x.code === `cash:${box}`)!;
    expect([check.expected, check.actual, check.diff]).toEqual(['1234', '0', '-1234']);
  });

  it('bank_vs_typed is an information row (not blocking): the bank in the books vs the balance typed by hand; none typed -> no row', async () => {
    expect((await treasuryChecks(owner(Y))).some((x) => x.code === 'bank_vs_typed')).toBe(false);
    await custPay(Y, 'transfer', 50000, '2025-03-02');
    await t.asUser(Y.as('admin'), (q) => q(`SELECT app.set_bank_balance('2025-03-10'::date, 52000)`));
    const row = (await treasuryChecks(owner(Y))).find((x) => x.code === 'bank_vs_typed')!;
    expect([row.expected, row.actual, row.diff, row.blocking]).toEqual(['52000', '50000', '-2000', false]);
    await expectClean(Y); // blocking rows only are asserted by expectClean's treasury part; ledger_checks has no such row yet
  });
});

describe('décompte invoice: advance, the buyer pays, VAT withheld at source, retenue released', () => {
  let inv = '';
  let hbRetenue = '';
  const cust = (): string => D.p.customer;

  it('advance 100000 by transfer, then the décompte invoice (VAT 200000, retenue 70000, penalty 10000, advance refund 100000, RS 150000): 3421 = 1020000', async () => {
    await custPay(D, 'transfer', 100000, '2025-05-01');
    const k = await createContract(t, D, { number: 'D-LEDGER' });
    await approveTerms(t, D, k);
    const pl = await priceLines(t, k);
    const decompte = (await runDecompte(t, D, k, { [pl.l1]: 400, [pl.l2]: 50 }, { invoice: false })).id;
    inv = await createInvoice(t, D.as('office'), cust(), [serviceLine(1000000, 'Situation')], '2025-06-01');
    await t.asAdmin(async (q) => {
      for (const [kind, amount] of [['retenue_garantie', 70000], ['penalite', 10000], ['avance_remboursement', 100000], ['retenue_source', 150000]] as const) {
        await q(`INSERT INTO invoice_holdbacks (company_id, invoice_id, contract_id, decompte_id, kind, amount_centimes) VALUES ($1, $2, $3, $4, $5, $6)`, [
          D.co.companyId, inv, k, decompte, kind, amount,
        ]);
      }
    });
    await approveInvoiceText(t, D, inv);
    await postInvoice(t, D.as('office'), inv, D.cat.warehouse);
    hbRetenue = (await rows<{ id: string }>(`SELECT id::text FROM invoice_holdbacks WHERE invoice_id = $1 AND kind = 'retenue_garantie'`, [inv]))[0]!.id;
    expect(await balance(D.co.companyId, '3421', { customer: cust() })).toBe(1020000);
  });

  it('the buyer pays 870000 -> 150000 stays on 3421 until the withholding is recorded', async () => {
    await custPay(D, 'transfer', 870000, '2025-07-01', { allocs: [{ document_id: inv, amount_centimes: 870000 }] });
    expect(await balance(D.co.companyId, '3421', { customer: cust() })).toBe(150000);
    await expectClean(D);
  });

  const record = (amount: number, day: string, ref: string, who: UserCtx = D.as('office'), ev = randomUUID(), invoice = inv): Promise<string> =>
    val<string>(who, 'SELECT app.record_vat_withholding_once($1, $2, $3, $4::date, $5)::text AS v', [ev, invoice, amount, day, ref]);

  it('record_vat_withholding_once(150000, 2025-07-10, ATT-17) -> OD entry Dr 34553 / Cr 3421 (customer) on that day; 3421 = 0; replay = same id', async () => {
    const ev = randomUUID();
    const id = await record(150000, '2025-07-10', 'ATT-17', D.as('office'), ev);
    expect(await record(150000, '2025-07-10', 'ATT-17', D.as('office'), ev)).toBe(id);
    const es = await entriesOf(D.co.companyId, 'vat_withholding', id);
    expect(es).toHaveLength(1);
    expect(es[0]!.journal).toBe('OD');
    expect(es[0]!.date).toBe('2025-07-10');
    expect(es[0]!.event).toBe('record');
    expect(texts(es[0])).toEqual(pair('34553', '3421', 150000));
    expect(es[0]!.lines.find((x) => x.txt.startsWith('Cr 3421'))!.customer).toBe(cust());
    expect(await balance(D.co.companyId, '3421', { customer: cust() })).toBe(0);
    expect(await balance(D.co.companyId, '34553')).toBe(150000);
    await expectClean(D);
  });

  it('a second withholding of 60000 -> invalid_amount (above the invoice VAT of 200000); no certificate, past date, future date, wrong kinds', async () => {
    await expect(record(60000, '2025-07-11', 'ATT-18')).rejects.toThrow('invalid_amount');
    await expect(record(0, '2025-07-11', 'ATT-18')).rejects.toThrow('invalid_amount');
    await expect(record(1000, '2025-07-11', '  ')).rejects.toThrow('invalid_event');
    await expect(record(1000, '2025-05-31', 'ATT-18')).rejects.toThrow('invalid_date'); // before the invoice
    await expect(record(1000, '2999-01-01', 'ATT-18')).rejects.toThrow('invalid_date');
    await expect(record(1000, '2025-07-11', 'ATT-18', D.as('checker'))).rejects.toThrow('forbidden_role');
    await expect(record(1000, '2025-07-11', 'ATT-18', D.as('office'), randomUUID(), randomUUID())).rejects.toThrow('not_found');
    const draft = await createInvoice(t, D.as('office'), cust(), [serviceLine(5000, 'Brouillon')], '2025-07-12');
    await expect(record(100, '2025-07-12', 'ATT-19', D.as('office'), randomUUID(), draft)).rejects.toThrow('invalid_transition');
    expect(await balance(D.co.companyId, '3421', { customer: cust() })).toBe(0);
  });

  it('an ordinary invoice to a private customer: withholding 4000 posts the same way; cancel -> mirror entry dated today; cancelling again -> already_decided; replay of the cancel = same id', async () => {
    await t.asAdmin((q) => q(`UPDATE customers SET is_public_buyer = false, buyer_type = NULL WHERE id = $1`, [cust()]));
    const choose = (code:string) => t.asUser(D.as('owner'), (q) => q(
      "SELECT app.save_ledger_rule('vat_withheld',NULL,NULL,NULL,(SELECT id FROM ledger_accounts WHERE company_id=app.current_company_id() AND code=$1))", [code]));
    await choose('34581');
    const inv2 = await postInv(D, [serviceLine(40000, 'Ordinaire')], '2025-08-01'); // VAT 8000
    const before = await balance(D.co.companyId, '3421', { customer: cust() });
    const w = await record(4000, '2025-08-05', 'ATT-20', D.as('office'), randomUUID(), inv2);
    expect(texts((await entriesOf(D.co.companyId, 'vat_withholding', w))[0])).toEqual(pair('34581', '3421', 4000));
    await choose('34553');
    expect(await balance(D.co.companyId, '3421', { customer: cust() })).toBe(before - 4000);
    const ev = randomUUID();
    const cancel = (reason: string, e = ev, who: UserCtx = D.as('office')): Promise<string> =>
      val<string>(who, 'SELECT app.cancel_vat_withholding_once($1, $2, $3)::text AS v', [e, w, reason]);
    await expect(cancel('', randomUUID())).rejects.toThrow('invalid_event');
    await expect(cancel('erreur', randomUUID(), D.as('checker'))).rejects.toThrow('forbidden_role');
    expect(await cancel('erreur de saisie')).toBe(w);
    expect(await cancel('erreur de saisie')).toBe(w);
    const es = await entriesOf(D.co.companyId, 'vat_withholding', w);
    expect(es.map((e) => e.event)).toEqual(['record', 'cancel']);
    expect(texts(es[1])).toEqual(pair('3421', '34581', 4000));
    expect(es[1]!.date).toBe((await rows<{ d: string }>('SELECT app.today()::text AS d'))[0]!.d);
    expect(await balance(D.co.companyId, '3421', { customer: cust() })).toBe(before);
    await expect(cancel('encore', randomUUID())).rejects.toThrow('already_decided');
    // the row keeps its history: only the cancellation columns changed
    const row = (await rows<{ cancel_reason: string; amount_centimes: string }>('SELECT cancel_reason, amount_centimes::text FROM ledger_vat_withholdings WHERE id = $1', [w]))[0]!;
    expect(row).toEqual({ cancel_reason: 'erreur de saisie', amount_centimes: '4000' });
    // after the cancel the full 8000 may be withheld again
    await record(8000, '2025-08-06', 'ATT-21', D.as('office'), randomUUID(), inv2);
    await t.asAdmin((q) => q(`UPDATE customers SET is_public_buyer = true, buyer_type = 'etat' WHERE id = $1`, [cust()]));
  });

  it('the receivables check counts the recorded withholdings: exactly 0, today and as of a month end before the cancel', async () => {
    for (const asOf of [null, '2025-08-31']) {
      const rec = await t.asUser(owner(D), (q) =>
        q<{ diff: string }>(`SELECT diff_centimes::text AS diff FROM app._ledger_checks_sales($1::date) WHERE code = 'receivables'`, [asOf]),
      );
      expect(rec[0]!.diff).toBe('0');
    }
  });

  it('M3: a withholding recorded in August and cancelled later: receivables 0 as of a day before the cancel (withheld) and as of a day after it (cancelled back), and the union agrees', async () => {
    await t.asAdmin((q) => q(`UPDATE customers SET is_public_buyer = false, buyer_type = NULL WHERE id = $1`, [cust()]));
    const inv3 = await postInv(D, [serviceLine(30000, 'Ordinaire M3')], '2025-08-10'); // VAT 6000
    const w = await record(5000, '2025-08-12', 'ATT-M3', D.as('office'), randomUUID(), inv3);
    const diffAt = async (asOf: string | null): Promise<string> =>
      (await t.asUser(owner(D), (q) => q<{ diff: string }>(`SELECT diff_centimes::text AS diff FROM app.ledger_checks($1::date) WHERE code = 'receivables'`, [asOf])))[0]!.diff;
    await val<string>(D.as('office'), 'SELECT app.cancel_vat_withholding_once($1, $2, $3)::text AS v', [randomUUID(), w, 'erreur M3']);
    const cancelDay = (await rows<{ d: string }>('SELECT cancelled_on::text AS d FROM ledger_vat_withholdings WHERE id = $1', [w]))[0]!.d;
    const dayBefore = (await rows<{ d: string }>(`SELECT ($1::date - 1)::text AS d`, [cancelDay]))[0]!.d;
    expect(dayBefore >= '2025-08-12').toBe(true);
    for (const asOf of ['2025-08-31', dayBefore, cancelDay, '2099-01-01', null]) expect(await diffAt(asOf)).toBe('0');
    await t.asAdmin((q) => q(`UPDATE customers SET is_public_buyer = true, buyer_type = 'etat' WHERE id = $1`, [cust()]));
  });

  it('release_holdback_once puts the retenue on 3421 (3423 = 0), the buyer then pays 70000 -> 3421 and 3423 are both 0 for that customer', async () => {
    await t.asUser(D.as('admin'), (q) => q('SELECT app.release_holdback_once($1, $2, $3::date)::text', [randomUUID(), hbRetenue, '2025-09-01']));
    expect(await balance(D.co.companyId, '3423', { customer: cust() })).toBe(0);
    const before3421 = await balance(D.co.companyId, '3421', { customer: cust() });
    await custPay(D, 'transfer', 70000, '2025-09-05', { allocs: [{ document_id: inv, amount_centimes: 70000 }] });
    expect(await balance(D.co.companyId, '3421', { customer: cust() })).toBe(before3421 - 70000);
    // invoice 1 is now fully settled: 3421 holds only what the second invoice still owes (VAT 8000 withheld, 40000 + 8000 billed)
    const left = await balance(D.co.companyId, '3421', { customer: cust() });
    expect(left).toBe(48000 - 8000 + 36000); // + the M3 invoice (30000 + VAT 6000), its withholding cancelled
    expect(await balance(D.co.companyId, '3423', { customer: cust() })).toBe(0);
    await expectClean(D);
  });
});

describe('security read fixes', () => {
  it('M1: the move leaves the account that actually holds the money, even after the rule is re-pointed (cheque out, key 5141 -> 51419 before clearing)', async () => {
    const bank = (await rows<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = '5141'`, [S.co.companyId]))[0]!.id;
    const tech = (await rows<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = '51419'`, [S.co.companyId]))[0]!.id;
    // S already points cheques_issued to the bank (earlier test); a cheque is recorded: Cr 5141
    const pay = await suppPay(S, 'cheque', 33000, '2025-04-01', { instr: instrument() });
    expect(texts((await entriesOf(S.co.companyId, 'payment', pay))[0])).toEqual(pair('4411', '5141', 33000));
    await t.asUser(owner(S), (q) => q(`SELECT app.save_ledger_rule('cheques_issued', NULL, NULL, NULL, $1)`, [tech]));
    await setStatus(S, pay, 'bounced', '2025-04-05', 'admin');
    const es = await entriesOf(S.co.companyId, 'payment', pay);
    expect(texts(es[1])).toEqual(pair('5141', '4411', 33000)); // back out of the bank, not out of 51419
    await t.asUser(owner(S), (q) => q(`SELECT app.save_ledger_rule('cheques_issued', NULL, NULL, NULL, $1)`, [bank]));
    expect(await balance(S.co.companyId, '51419')).toBe(0);
  });

  it('M2: cancelling a withholding while the ledger is off is refused (invalid_event) and the row stays active', async () => {
    const inv = await postInv(Y, [serviceLine(20000, 'Retenue')], '2025-05-01');
    const w = await val<string>(Y.as('office'), 'SELECT app.record_vat_withholding_once($1, $2, 1000, $3::date, $4)::text AS v', [randomUUID(), inv, '2025-05-02', 'ATT-Y']);
    await t.asAdmin((q) => q('UPDATE ledger_settings SET live = false WHERE company_id = $1', [Y.co.companyId]));
    await expect(val(Y.as('office'), 'SELECT app.cancel_vat_withholding_once($1, $2, $3)::text AS v', [randomUUID(), w, 'pause'])).rejects.toThrow('invalid_event');
    await t.asAdmin((q) => q('UPDATE ledger_settings SET live = true WHERE company_id = $1', [Y.co.companyId]));
    expect((await rows<{ c: string | null }>('SELECT cancelled_at::text AS c FROM ledger_vat_withholdings WHERE id = $1', [w]))[0]!.c).toBeNull();
    expect(await entriesOf(Y.co.companyId, 'vat_withholding', w)).toHaveLength(1);
  });

  // Task 13 (0241): cancel_vat_withholding_once -> document_linked once a declared return contains it, and the VAT sheet nets it at
  // cancelled_on: tested in ledger-vat.test.ts.
});

describe('guards', () => {
  it('a cash opening in a locked month saves neither movement nor entry', async () => {
    const box = await newBox(L);
    await lockPeriodForTest(t, L.co.companyId, 2025, 4);
    const before = await countEntries(L.co.companyId);
    await expect(openCash(L, box, 'opening', 1000, '2025-04-18')).rejects.toThrow('period_locked');
    expect(await rows('SELECT id FROM cash_movements WHERE register_id = $1', [box])).toEqual([]);
    expect(await countEntries(L.co.companyId)).toBe(before);
  });

  it('a withheld VAT certificate dated in a locked month cannot reduce receivables', async () => {
    const inv = await postInv(L, [serviceLine(10000, 'TEST retenue')], '2025-05-01');
    await lockPeriodForTest(t, L.co.companyId, 2025, 6);
    const before = await countEntries(L.co.companyId);
    await expect(val(L.as('office'), 'SELECT app.record_vat_withholding_once($1, $2, 100, $3::date, $4)::text AS v',
      [randomUUID(), inv, '2025-06-09', 'TEST-JUIN'])).rejects.toThrow('period_locked');
    expect(await rows('SELECT id FROM ledger_vat_withholdings WHERE invoice_id = $1', [inv])).toEqual([]);
    expect(await countEntries(L.co.companyId)).toBe(before);
  });

  it('a payment dated in a locked month -> period_locked, nothing written; a status change dated in a locked month -> period_locked', async () => {
    const pay = await custPay(L, 'cheque', 9000, '2025-02-10', { instr: instrument() });
    await lockPeriodForTest(t, L.co.companyId, 2025, 2);
    const payments = Number((await rows<{ n: string }>('SELECT count(*)::text AS n FROM payments WHERE company_id = $1', [L.co.companyId]))[0]!.n);
    const entries = await countEntries(L.co.companyId);
    await expect(custPay(L, 'transfer', 5000, '2025-02-12')).rejects.toThrow('period_locked');
    await expect(setStatus(L, pay, 'cleared', '2025-02-20')).rejects.toThrow('period_locked');
    expect(Number((await rows<{ n: string }>('SELECT count(*)::text AS n FROM payments WHERE company_id = $1', [L.co.companyId]))[0]!.n)).toBe(payments);
    expect(await countEntries(L.co.companyId)).toBe(entries);
    expect((await rows<{ status: string }>('SELECT status::text FROM payments WHERE id = $1', [pay]))[0]!.status).toBe('recorded');
    await expectClean(L);
  });

  it('ledger off: payments, a cash movement and a status change work, 0 entries, 0 source-event rows; a withholding is refused (invalid_event)', async () => {
    const box = await newBox(O);
    const cheque = await custPay(O, 'cheque', 7000, '2025-03-01', { instr: instrument() });
    await setStatus(O, cheque, 'cleared', '2025-03-05');
    await custPay(O, 'cash', 3000, '2025-03-06', { box });
    await openCash(O, box, 'to_bank', 1000, '2025-03-07');
    expect(await countEntries(O.co.companyId)).toBe(0);
    expect(await countEvents(O.co.companyId)).toBe(0);
    const inv = await postInv(O, [serviceLine(10000, 'Hors ligne')], '2025-03-08');
    await expect(
      val(O.as('office'), 'SELECT app.record_vat_withholding_once($1, $2, 100, $3::date, $4)::text AS v', [randomUUID(), inv, '2025-03-09', 'ATT-1']),
    ).rejects.toThrow('invalid_event');
    expect(await countEntries(O.co.companyId)).toBe(0);
    expect(await treasuryChecks(owner(O))).toEqual([]);
  });

  it('the internal builders, posters, triggers and holding account are not granted to app_user; the table is read-only', async () => {
    const names = [
      'app._ledger_holding_account(public.payments, app.payment_status)',
      'app._ledger_pay_line(public.payments, uuid, text, text)',
      'app._ledger_lines_payment_status(bigint)',
      'app._ledger_from_payment_status(bigint)',
      'app._ledger_lines_cash_movement(uuid)',
      'app._ledger_from_cash_movement(uuid)',
      'app._ledger_lines_vat_withholding(uuid, text)',
      'app._ledger_from_vat_withholding(uuid, text)',
    ];
    for (const n of names) {
      const r = await rows<{ ok: boolean }>(`SELECT has_function_privilege('app_user', '${n}', 'EXECUTE') AS ok`);
      expect(r[0]!.ok, n).toBe(false);
    }
    await expect(t.asUser(owner(D), (q) => q(`INSERT INTO ledger_vat_withholdings (company_id, invoice_id, amount_centimes, withheld_on, certificate_ref, created_by) VALUES ($1, $2, 1, '2025-01-01', 'x', $3)`, [D.co.companyId, randomUUID(), D.co.userIds.owner]))).rejects.toThrow();
  });

  it('rights: office sees no withholding row (no ledger.view), the owner does; another company never sees them; the table is append-only for every role', async () => {
    const office = await t.asUser(D.as('office'), (q) => q('SELECT id FROM ledger_vat_withholdings'));
    expect(office).toHaveLength(0);
    const mine = await t.asUser(owner(D), (q) => q('SELECT id FROM ledger_vat_withholdings'));
    expect(mine.length).toBeGreaterThan(0);
    expect(await t.asUser(owner(P), (q) => q('SELECT id FROM ledger_vat_withholdings'))).toHaveLength(0);
    await expect(t.asAdmin((q) => q('DELETE FROM ledger_vat_withholdings'))).rejects.toThrow('immutable_row');
    await expect(t.asAdmin((q) => q('UPDATE ledger_vat_withholdings SET amount_centimes = 1'))).rejects.toThrow('immutable_row');
  });
});

describe('receivables and payables read the payment status as of the date (integration, 0243)', () => {
  const rec = async (asOf: string | null, code = 'receivables'): Promise<string> =>
    (
      await t.asUser(owner(R), (q) =>
        q<{ diff: string }>(`SELECT diff_centimes::text AS diff FROM app.ledger_checks($1::date) WHERE code = $2`, [asOf, code]),
      )
    )[0]!.diff;

  it('cheque in recorded in January and bounced in February: receivables 0 as of 31 Jan, 28 Feb and today', async () => {
    const pay = await custPay(R, 'cheque', 50000, '2025-01-10', { instr: instrument() });
    await setStatus(R, pay, 'bounced', '2025-02-10');
    for (const d of ['2025-01-31', '2025-02-28', null]) expect(await rec(d)).toBe('0');
    await expectLedgerClean(t, owner(R));
  });

  it('cheque in deposited in March and cleared in April: 0 at both month ends', async () => {
    const pay = await custPay(R, 'cheque', 30000, '2025-03-05', { instr: instrument() });
    await setStatus(R, pay, 'deposited', '2025-03-20');
    await setStatus(R, pay, 'cleared', '2025-04-10');
    for (const d of ['2025-03-31', '2025-04-30', null]) expect(await rec(d)).toBe('0');
  });

  it('LCN in hand (recorded) and deposited: receivables 0 (the LCN sits on 3425, a customer account); notes row 0 too', async () => {
    const pay = await custPay(R, 'lcn', 70000, '2025-05-05', { instr: instrument({ due_date: '2025-12-01' }) });
    expect(await rec('2025-05-31')).toBe('0');
    expect(await rec('2025-05-31', 'notes')).toBe('0');
    await setStatus(R, pay, 'deposited', '2025-06-05');
    for (const d of ['2025-05-31', '2025-06-30', null]) expect(await rec(d)).toBe('0');
    await setStatus(R, pay, 'cleared', '2025-07-05');
    for (const d of ['2025-06-30', '2025-07-31', null]) expect(await rec(d)).toBe('0');
  });

  it('VAT withholding recorded in August and cancelled later: receivables 0 at both month ends', async () => {
    // company D has the public-buyer fixture; its withholding was recorded 2025-08-05 and cancelled today (see above)
    for (const asOf of ['2025-08-31', '2025-12-31', null]) {
      const r = await t.asUser(owner(D), (q) =>
        q<{ diff: string }>(`SELECT diff_centimes::text AS diff FROM app.ledger_checks($1::date) WHERE code = 'receivables'`, [asOf]),
      );
      expect(r[0]!.diff).toBe('0');
    }
  });

  it('supplier LCN recorded in March and cleared in April: payables 0 as of 31 Mar, 30 Apr and today', async () => {
    const pay = await suppPay(R, 'lcn', 40000, '2025-03-10', { instr: instrument({ due_date: '2025-12-01' }) });
    expect(await rec('2025-03-31', 'payables')).toBe('0');
    await setStatus(R, pay, 'deposited', '2025-03-20', 'admin');
    await setStatus(R, pay, 'cleared', '2025-04-10', 'admin');
    for (const d of ['2025-03-31', '2025-04-30', null]) expect(await rec(d, 'payables')).toBe('0');
  });

  it('supplier cheque recorded in May and bounced in June: payables 0 at both month ends', async () => {
    const pay = await suppPay(R, 'cheque', 25000, '2025-05-10', { instr: instrument() });
    await setStatus(R, pay, 'bounced', '2025-06-10', 'admin');
    for (const d of ['2025-05-31', '2025-06-30', null]) expect(await rec(d, 'payables')).toBe('0');
    await expectLedgerClean(t, owner(R));
  });
});

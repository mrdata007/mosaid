// 1601: customer refunds, money given back to a customer out of a credit note or an overpayment.
// Fixed past dates, made-up amounts. With the books on, every case ends with app.ledger_checks() at zero.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, expectLedgerClean, ledgerOn, lockPeriodForTest, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); }, 300_000);
afterAll(async () => { await t?.db.close(); });

interface Co extends InvoicingCo { box: string; bank: string }
interface Refund { credit?: string | null; method?: string; amount?: number; on?: string; box?: string | null; bank?: string | null; note?: string | null; event?: string; who?: UserCtx }
interface Options { creditCentimes: number; refundableCentimes: number; waitingCentimes: number; owedCentimes: number; since: string | null; openCentimes: number;
  cashRegisters: { id: string; name: string; balanceCentimes: number | null }[]; bankAccounts: { id: string; label: string }[] }

const admin = <T extends object>(sql: string, args: unknown[] = []): Promise<T[]> => t.asAdmin((q) => q<T>(sql, args));
const val = async <T>(who: UserCtx, sql: string, args: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, args)))[0]!.v;

async function addBank(c: InvoicingCo, label: string): Promise<string> {
  const id = randomUUID();
  let key = (await admin<{ id: string }>('SELECT id::text FROM company_file_keys WHERE company_id = $1', [c.co.companyId]))[0]?.id;
  if (!key) {
    key = randomUUID();
    await admin('INSERT INTO company_file_keys (id, company_id, wrapped_key) VALUES ($1, $2, $3)', [key, c.co.companyId, 'test:' + Buffer.alloc(60).toString('base64')]);
  }
  await t.asUser(c.as('owner'), (q) => q(`SELECT app.bank_account_add_once($1, $2, $3, 'Banque fictive', $4, $5, '0000', $6)`,
    [randomUUID(), id, label, key, Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56)]), (randomUUID() + randomUUID()).replaceAll('-', '')]));
  return id;
}
let n = 0;
async function company(books = true): Promise<Co> {
  const c = await seedInvoicing(t, `Remboursements ${++n}`);
  await admin('UPDATE companies SET prices_include_vat = false WHERE id = $1', [c.co.companyId]);
  const box = await val<string>(c.as('admin'), `SELECT app.create_cash_register('Caisse', NULL)::text AS v`);
  const bank = await addBank(c, 'Compte courant');
  if (books) await ledgerOn(t, c.co.companyId);
  return { ...c, box, bank };
}

/** A posted invoice of one service line, 20 % VAT: price and VAT excluded (100000 -> 120000 to pay). */
async function invoice(c: Co, ht: number, on: string, qty = 1, operation: string | null = null): Promise<string> {
  const id = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(ht, 'Pose', { qty })], on);
  if (operation) await t.asUser(c.as('owner'), (q) => q(`SELECT app.set_cgi_operation('in', $1, $2)`, [id, operation]));
  await approveInvoiceText(t, c, id);
  await postInvoice(t, c.as('office'), id);
  return id;
}
/** `withheld`: tax the customer kept back (RAS), so the invoice counts amount + withheld and only `amount` came in. */
const pay = (c: Co, method: string, amount: number, on: string, inv: string | null, instrument: object = {}, withheld = 0): Promise<string> =>
  val<string>(c.as('finance'), 'SELECT app.record_customer_payment_once($1, $2, $3::app.payment_method, $4, $5::date, $6::jsonb, $7, $8::jsonb, $9)::text AS v', [
    randomUUID(), c.p.customer, method, amount, on, JSON.stringify(instrument), method === 'cash' ? c.box : null,
    JSON.stringify(inv ? [{ document_id: inv, amount_centimes: amount, ...(withheld ? { fiscal: { gross_centimes: amount + withheld, certificate_ref: 'RAS-1' } } : {}) }] : []),
    method === 'transfer' ? c.bank : null]);
async function creditNote(c: Co, inv: string, on: string, qty = 1): Promise<string> {
  const [line] = await admin<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv]);
  const id = await val<string>(c.as('ventes'), 'SELECT app.create_credit_note($1, $2::jsonb, $3::date)::text AS v', [inv, JSON.stringify([{ invoice_line_id: line!.id, qty }]), on]);
  await t.asUser(c.as('ventes'), (q) => q('SELECT app.post_credit_note_once($1, $2)', [randomUUID(), id]));
  return id;
}
/** Invoice of 1 200 DH paid in cash, then fully credited. */
async function credited(c: Co, method = 'cash'): Promise<{ inv: string; payment: string; credit: string }> {
  const inv = await invoice(c, 100000, '2025-03-03');
  const payment = await pay(c, method, 120000, '2025-03-10', inv);
  return { inv, payment, credit: await creditNote(c, inv, '2025-04-05') };
}
const refund = (c: Co, r: Refund = {}): Promise<string> => {
  const method = r.method ?? 'cash';
  return val<string>(r.who ?? c.as('finance'), 'SELECT app.record_customer_refund_once($1, $2, $3, $4::app.payment_method, $5, $6::date, $7, $8, $9)::text AS v', [
    r.event ?? randomUUID(), c.p.customer, r.credit ?? null, method, r.amount ?? 120000, r.on ?? '2025-04-10',
    r.box === undefined ? (method === 'cash' ? c.box : null) : r.box, r.bank === undefined ? (method === 'transfer' ? c.bank : null) : r.bank, r.note ?? null]);
};
const cancel = (c: Co, id: string, on = '2025-04-20', reason: string | null = 'Erreur de saisie', event = randomUUID()): Promise<string> =>
  val<string>(c.as('finance'), 'SELECT app.cancel_customer_refund_once($1, $2, $3::date, $4)::text AS v', [event, id, on, reason]);
const options = (c: Co, credit: string | null = null): Promise<Options> =>
  val<Options>(c.as('finance'), 'SELECT app.customer_refund_options($1, $2) AS v', [c.p.customer, credit]);

const cash = async (c: Co): Promise<number> => Number((await admin<{ v: string }>('SELECT coalesce(sum(amount_centimes), 0)::text AS v FROM cash_movements WHERE register_id = $1', [c.box]))[0]!.v);
const refunds = async (c: Co): Promise<number> => Number((await admin<{ v: string }>('SELECT count(*)::text AS v FROM customer_refunds WHERE company_id = $1', [c.co.companyId]))[0]!.v);
const setStatus = (c: Co, payment: string, status: string, on: string): Promise<unknown> =>
  t.asUser(c.as('finance'), (q) => q('SELECT app.set_payment_status($1, $2::app.payment_status, $3::date)', [payment, status, on]));
const allocate = (c: Co, payment: string, inv: string, amount: number): Promise<unknown> =>
  t.asUser(c.as('finance'), (q) => q('SELECT app.allocate_payment($1, $2, $3)', [payment, inv, amount]));
/** « Annuler le lettrage »: the payment comes off its invoice. */
const release = (c: Co, payment: string): Promise<unknown> =>
  t.asUser(c.as('finance'), (q) => q('SELECT app.release_allocation((SELECT id FROM payment_allocations WHERE payment_id = $1 AND released_at IS NULL))', [payment]));
/** Money already in the box: what stops a second refund is then the credit, not an empty box. */
const fillBox = (c: Co): Promise<unknown> => t.asUser(c.as('admin'), (q) => q(`SELECT app.post_cash_movement($1, 'opening', 500000, '2025-01-02', NULL)`, [c.box]));

async function openOf(c: Co, inv: string, asOf: string | null = null) {
  const [r] = await t.asUser(c.as('finance'), (q) => q<Record<string, string>>(
    `SELECT total_centimes::int AS total, credited_centimes::int AS credited, paid_centimes::int AS paid, open_centimes::int AS open, credit_centimes::int AS credit, state
       FROM app.document_open('in', ARRAY[$1::uuid], coalesce($2::date, app.today()))`, [inv, asOf]));
  return r;
}
async function aging(c: Co, asOf: string) {
  const [r] = await t.asUser(c.as('finance'), (q) => q<{ open: number; unalloc: number; credit: number }>(
    `SELECT total_open_centimes::int AS open, unallocated_centimes::int AS unalloc, customer_credit_centimes::int AS credit
       FROM app.receivables_aging($1::date) WHERE customer_id = $2`, [asOf, c.p.customer]));
  return r ?? null;
}
const balance = async (c: Co): Promise<{ onAccount: number; receivable: number }> => (await t.asUser(c.as('finance'), (q) => q<{ onAccount: number; receivable: number }>(
  'SELECT on_account_centimes::int AS "onAccount", receivable_centimes::int AS receivable FROM app.customer_exposure($1)', [c.p.customer])))[0]!;
const statement = (c: Co, from = '2025-01-01', to = '2025-12-31') =>
  val<{ openingCentimes: number; closingCentimes: number; lines: { date: string; kind: string; number: string; method: string | null; debitCentimes: number; creditCentimes: number; balanceCentimes: number }[] }>(
    c.as('finance'), 'SELECT app.customer_statement($1, $2::date, $3::date) AS v', [c.p.customer, from, to]);
/** Entries of a refund as `record 2025-04-10 CS: Dr 3421 120000 customer, Cr 5161 120000 box`. */
async function entries(id: string): Promise<string[]> {
  const rows = await admin<{ event: string; day: string; journal: string; lines: string }>(
    `SELECT e.source_event AS event, e.entry_date::text AS day, j.code AS journal,
            string_agg(CASE WHEN l.debit_centimes > 0 THEN 'Dr ' ELSE 'Cr ' END || a.code || ' ' || (l.debit_centimes + l.credit_centimes)
                       || CASE WHEN l.customer_id IS NOT NULL THEN ' customer' ELSE '' END || CASE WHEN l.cash_register_id IS NOT NULL THEN ' box' ELSE '' END, ', ' ORDER BY l.line_no) AS lines
       FROM ledger_entries e JOIN ledger_journals j ON j.id = e.journal_id JOIN ledger_lines l ON l.entry_id = e.id JOIN ledger_accounts a ON a.id = l.account_id
      WHERE e.source_type = 'customer_refund' AND e.source_id = $1 GROUP BY e.id, e.seq, j.code ORDER BY e.seq`, [id]);
  return rows.map((r) => `${r.event} ${r.day} ${r.journal}: ${r.lines}`);
}
/** Collected VAT the books declare for a month (amount per line). */
const vatReturn = async (c: Co, month: number) => t.asUser(c.as('owner'), (q) => q<{ line: string; base: number; vat: number }>(
  `SELECT line, base_centimes::int AS base, vat_centimes::int AS vat FROM app.ledger_vat_return(2025, $1) WHERE side = 'collected' AND line NOT LIKE 'flag:%' ORDER BY line`, [month]));
const settled = async (c: Co, from: string, to: string): Promise<number> => Number((await t.asUser(c.as('owner'), (q) => q<{ v: string }>(
  `SELECT coalesce(sum(vat_centimes), 0)::text AS v FROM app.vat_settled_summary_range($1::date, $2::date) WHERE side = 'collected'`, [from, to])))[0]!.v);

describe('from invoice to refund', () => {
  it.each([true, false])('invoice paid, credit note, refund in cash: box down, credit zero, VAT untouched (books on: %s)', async (books) => {
    const c = await company(books);
    const { inv, credit } = await credited(c);
    expect(await cash(c)).toBe(120000);
    expect(await openOf(c, inv)).toMatchObject({ credited: 120000, paid: 120000, open: 0, credit: 120000 });
    expect(await balance(c)).toEqual({ onAccount: 120000, receivable: -120000 });
    expect(await options(c, credit)).toMatchObject({ creditCentimes: 120000, refundableCentimes: 120000, waitingCentimes: 0, owedCentimes: 0, since: '2025-04-05', openCentimes: 0,
      cashRegisters: [{ id: c.box, name: 'Caisse', balanceCentimes: 120000 }], bankAccounts: [{ id: c.bank, label: 'Compte courant' }] });
    const vat = [await settled(c, '2025-03-01', '2025-03-31'), await settled(c, '2025-04-01', '2025-04-30')];
    const declared = books ? [await vatReturn(c, 3), await vatReturn(c, 4)] : [];
    expect(vat).toEqual([20000, -20000]);

    const id = await refund(c, { credit, note: 'Travaux annulés' });

    expect(await cash(c)).toBe(0);
    expect(await openOf(c, inv)).toMatchObject({ credited: 120000, paid: 0, open: 0, credit: 0 });
    expect(await openOf(c, inv, '2025-04-09')).toMatchObject({ paid: 120000, open: 0, credit: 120000 }); // the day before: not yet given back
    expect(await balance(c)).toEqual({ onAccount: 0, receivable: 0 });
    expect(await aging(c, '2025-04-09')).toEqual({ open: 0, unalloc: 0, credit: 120000 });
    expect(await aging(c, '2025-04-10')).toBeNull();
    expect(await options(c, credit)).toMatchObject({ creditCentimes: 0, refundableCentimes: 0 });
    const s = await statement(c);
    expect(s.closingCentimes).toBe(0);
    expect(s.lines.at(-1)).toMatchObject({ date: '2025-04-10', kind: 'refund', number: '2025/0001', method: 'cash', debitCentimes: 120000, creditCentimes: 0, balanceCentimes: 0 });
    // The credit note already gave the VAT back on 5 April: the refund changes no VAT figure, books on or off.
    expect([await settled(c, '2025-03-01', '2025-03-31'), await settled(c, '2025-04-01', '2025-04-30')]).toEqual(vat);
    expect(await entries(id)).toEqual(books ? ['record 2025-04-10 CS: Dr 3421 120000 customer, Cr 5161 120000 box'] : []);
    if (books) {
      expect([await vatReturn(c, 3), await vatReturn(c, 4)]).toEqual(declared);
      expect(await admin(`SELECT s.reason FROM ledger_source_events s JOIN cash_movements m ON m.id = s.source_id AND m.kind = 'customer_refund' WHERE s.company_id = $1`, [c.co.companyId]))
        .toEqual([{ reason: 'covered_by_refund' }]);
      await expectLedgerClean(t, c.as('owner'));
      for (const day of ['2025-04-09', '2025-04-10']) {
        expect(await t.asUser(c.as('owner'), (q) => q('SELECT code FROM app.ledger_checks($1::date) WHERE blocking AND diff_centimes <> 0', [day]))).toEqual([]);
        expect(await t.asUser(c.as('owner'), (q) => q(`SELECT * FROM app.ledger_checks_by_partner('customer', $1::date) WHERE diff_centimes <> 0`, [day]))).toEqual([]);
      }
    }
  });

  it('by bank transfer: the bank account down in the books, no cash box touched', async () => {
    const c = await company();
    const { credit } = await credited(c);
    const second = await addBank(c, 'Compte deux');
    const id = await refund(c, { credit, method: 'transfer', bank: second });
    const [entry] = await entries(id);
    expect(entry).toMatch(/^record 2025-04-10 BQ\d*: Dr 3421 120000 customer, Cr 5141\d+ 120000$/);
    expect(await cash(c)).toBe(120000);
    expect(await options(c)).toMatchObject({ creditCentimes: 0 });
    await expectLedgerClean(t, c.as('owner'));
    // The weekly finance letter counts it in the money that went out that week, and in no other week.
    await admin('INSERT INTO finance_agent_settings (company_id) VALUES ($1)', [c.co.companyId]);
    const out = (from: string, to: string) => t.asAdmin(async (q) => {
      await q(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true), set_config('app.device_id', '', true)`, [c.co.companyId, c.co.userIds.owner]);
      const [letter] = await q<{ v: number }>(
        `SELECT (finance._compute_letter_sections(s.company_id, $2::date, $3::date, s) #>> '{cash_flow,outTotalCentimes}')::int AS v FROM finance_agent_settings s WHERE s.company_id = $1`,
        [c.co.companyId, from, to]);
      return letter!.v;
    });
    expect([await out('2025-03-31', '2025-04-06'), await out('2025-04-07', '2025-04-13'), await out('2025-04-14', '2025-04-20')]).toEqual([0, 120000, 0]);
  });

  it('gives back part of a credit, twice, on two years: each refund has its own number', async () => {
    const c = await company();
    const inv = await invoice(c, 50000, '2025-03-03', 2);
    await pay(c, 'cash', 120000, '2025-03-10', inv);
    const credit = await creditNote(c, inv, '2025-04-05', 1);
    expect(await options(c, credit)).toMatchObject({ creditCentimes: 60000, refundableCentimes: 60000 });
    await refund(c, { credit, amount: 25000 });
    await refund(c, { credit, amount: 25000, on: '2025-04-11' });
    await refund(c, { credit, amount: 10000, on: '2026-01-05' });
    expect(await options(c, credit)).toMatchObject({ creditCentimes: 0 });
    expect(await openOf(c, inv)).toMatchObject({ credited: 60000, paid: 60000, open: 0, state: 'paid' });
    const rows = await t.asUser(c.as('finance'), (q) => q<{ number: string }>('SELECT number FROM app.customer_refunds_rows($1, $2, NULL, NULL, 50, 0)', [c.p.customer, credit]));
    expect(rows.map((r) => r.number)).toEqual(['2026/0001', '2025/0002', '2025/0001']);
    await expectLedgerClean(t, c.as('owner'));
  });
});

describe('what is refused, and nothing is written', () => {
  let c: Co;
  let credit: string;
  beforeAll(async () => {
    c = await company();
    ({ credit } = await credited(c));
  });
  const refused = async (r: Refund, code: string): Promise<void> => {
    const before = [await refunds(c), await cash(c)];
    await expect(refund(c, { credit, ...r })).rejects.toThrow(code);
    expect([await refunds(c), await cash(c)]).toEqual(before);
  };

  it('more than the credit, a day before the credit, a day to come, no amount', async () => {
    await refused({ amount: 120001 }, 'refund_above_credit');
    await refused({ on: '2025-04-04' }, 'refund_before_credit');
    await refused({ on: '2025-04-04', amount: 120001 }, 'refund_above_credit');
    await refused({ on: '2999-01-01' }, 'invalid_date');
    await refused({ amount: 0 }, 'invalid_amount');
    await refused({ amount: -5 }, 'invalid_amount');
  });

  it('a place the money leaves from that was not chosen, or is not this company\'s', async () => {
    const other = await company(false);
    await refused({ box: null }, 'invalid_event');
    await refused({ bank: c.bank }, 'invalid_event');
    await refused({ box: other.box }, 'not_found');
    await refused({ method: 'transfer', bank: null }, 'invalid_event');
    await refused({ method: 'transfer', bank: other.bank }, 'not_found');
    await refused({ method: 'transfer', box: c.box }, 'invalid_event');
    await refused({ method: 'cheque', box: null }, 'invalid_event');
  });

  it('a credit note that is a draft, an invoice, or another customer\'s', async () => {
    const inv = await invoice(c, 10000, '2025-03-04');
    const draft = await val<string>(c.as('ventes'), `SELECT app.create_credit_note($1, (SELECT jsonb_agg(jsonb_build_object('invoice_line_id', id, 'qty', 1)) FROM invoice_lines WHERE invoice_id = $1), '2025-04-06')::text AS v`, [inv]);
    await refused({ credit: draft }, 'not_found');
    await refused({ credit: inv }, 'not_found');
    const other = await company(false);
    const theirs = await credited(other);
    await refused({ credit: theirs.credit }, 'not_found');
    await expect(val(c.as('finance'), 'SELECT app.customer_refund_options($1, $2) AS v', [other.p.customer, null])).rejects.toThrow('not_found');
  });

  it('cash the box does not hold', async () => {
    await t.asUser(c.as('admin'), (q) => q(`SELECT app.post_cash_movement($1, 'to_bank', 50000, '2025-04-06', NULL)`, [c.box]));
    await refused({}, 'insufficient_cash');
    await t.asUser(c.as('admin'), (q) => q(`SELECT app.post_cash_movement($1, 'from_bank', 50000, '2025-04-07', NULL)`, [c.box]));
  });

  it('someone who may not both record payments and pay out, the AI channel, and a large refund without the PIN', async () => {
    for (const role of ['ventes', 'office', 'achats', 'worker'] as const) await refused({ who: c.as(role) }, 'forbidden_role');
    await expect(t.asUser(c.as('worker'), (q) => q('SELECT app.customer_refund_options($1, NULL)', [c.p.customer]))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(c.as('worker'), (q) => q('SELECT * FROM app.customer_refunds_rows($1, NULL, NULL, NULL, 50, 0)', [c.p.customer]))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(c.as('finance'), async (q) => {
      await q("SELECT set_config('app.ai_channel', 'chat', true)");
      return q(`SELECT app.record_customer_refund_once($1, $2, NULL, 'cash', 100, '2025-04-10', $3, NULL, NULL)`, [randomUUID(), c.p.customer, c.box]);
    })).rejects.toThrow('pin_required');
  });

  it('a month that is closed, for the refund and for its cancellation', async () => {
    const closed = await company();
    const doc = await credited(closed);
    const early = await refund(closed, { credit: doc.credit, amount: 20000, on: '2025-04-08' });
    await lockPeriodForTest(t, closed.co.companyId, 2025, 4);
    await expect(refund(closed, { credit: doc.credit, amount: 20000, on: '2025-04-30' })).rejects.toThrow('period_locked');
    await expect(cancel(closed, early, '2025-04-30')).rejects.toThrow('period_locked');
    expect([await refunds(closed), await cash(closed)]).toEqual([1, 100000]);
    await cancel(closed, early, '2025-05-02'); // the next open month takes it
    expect(await cash(closed)).toBe(120000);
    await expectLedgerClean(t, closed.as('owner'));
  });
});

it('asks the PIN above 5 000 DH, or when the small refunds of the day pass it, for the refund and its cancellation', async () => {
  const c = await company(false);
  const inv = await invoice(c, 1000000, '2025-03-03');
  await pay(c, 'cash', 1200000, '2025-03-10', inv);
  const credit = await creditNote(c, inv, '2025-04-05');
  const noPin: UserCtx = { ...c.as('finance'), pinSessionHash: '' };
  await expect(refund(c, { credit, amount: 500001, who: noPin })).rejects.toThrow('pin_required');
  const id = await refund(c, { credit, amount: 300000, who: noPin });
  await expect(refund(c, { credit, amount: 200001, who: noPin })).rejects.toThrow('pin_required');
  await expect(t.asUser(noPin, (q) => q(`SELECT app.cancel_customer_refund_once($1, $2, '2025-04-20', 'Erreur')`, [randomUUID(), id]))).rejects.toThrow('pin_required');
  await refund(c, { credit, amount: 200000, who: noPin });
  expect(await cash(c)).toBe(700000);
});

it('a double tap writes one refund; the same event with other values is refused', async () => {
  const c = await company();
  const { credit } = await credited(c);
  const event = randomUUID();
  const first = await refund(c, { credit, amount: 50000, event });
  expect(await refund(c, { credit, amount: 50000, event })).toBe(first);
  await expect(refund(c, { credit, amount: 40000, event })).rejects.toThrow('invalid_event');
  expect([await refunds(c), await cash(c)]).toEqual([1, 70000]);
  const undo = randomUUID();
  expect(await cancel(c, first, '2025-04-20', 'Erreur', undo)).toBe(first);
  expect(await cancel(c, first, '2025-04-20', 'Erreur', undo)).toBe(first);
  expect(await cash(c)).toBe(120000);
});

describe('cancelling a refund', () => {
  it('with a reason: the credit and the cash come back, the mirror entry is dated that day, and it can be refunded again', async () => {
    const c = await company();
    const { inv, credit } = await credited(c);
    const id = await refund(c, { credit });
    await expect(cancel(c, id, '2025-04-20', '  ')).rejects.toThrow('reason_required');
    await expect(cancel(c, id, '2025-04-09')).rejects.toThrow('invalid_date');
    await expect(cancel(c, id, '2999-01-01')).rejects.toThrow('invalid_date');
    // a rule pointed elsewhere in between: the cancellation gives back to the box account that was credited
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.save_ledger_rule('cash', 'cash_register', $1, NULL, (SELECT id FROM ledger_accounts WHERE company_id = app.current_company_id() AND code = '5165'))`, [c.box]));
    await cancel(c, id);
    expect(await cash(c)).toBe(120000);
    expect(await openOf(c, inv)).toMatchObject({ paid: 120000, open: 0, credit: 120000 });
    expect(await openOf(c, inv, '2025-04-15')).toMatchObject({ paid: 0, open: 0, credit: 0 }); // between the two days it was given back
    expect(await options(c, credit)).toMatchObject({ refundableCentimes: 120000, since: '2025-04-20' });
    const s = await statement(c);
    expect(s.lines.slice(-2).map((l) => [l.date, l.kind, l.number, l.balanceCentimes])).toEqual([
      ['2025-04-10', 'refund', '2025/0001', 0], ['2025-04-20', 'refund_cancelled', '2025/0001', -120000]]);
    expect((await entries(id))[1]).toBe('cancel 2025-04-20 CS: Cr 3421 120000 customer, Dr 5161 120000 box');
    // a period lists what was given back in it and what came back in it (the accountant's sheet: one row per movement)
    const listed = async (from: string, to: string) => (await t.asUser(c.as('finance'), (q) => q<{ number: string }>(
      'SELECT number FROM app.customer_refunds_rows(NULL, NULL, $1::date, $2::date, 50, 0)', [from, to]))).map((r) => r.number);
    expect([await listed('2025-04-10', '2025-04-10'), await listed('2025-04-11', '2025-04-19'), await listed('2025-04-20', '2025-04-30')]).toEqual([['2025/0001'], [], ['2025/0001']]);
    await expect(cancel(c, id)).rejects.toThrow('already_decided');
    await expectLedgerClean(t, c.as('owner'));
    await expect(refund(c, { credit, on: '2025-04-19' })).rejects.toThrow('refund_before_credit'); // still out of the box that day
    await refund(c, { credit, on: '2025-04-21' });
    expect(await cash(c)).toBe(0);
    await expectLedgerClean(t, c.as('owner'));
  });

  it('is never a deletion or an edit', async () => {
    const c = await company(false);
    const { credit } = await credited(c);
    const id = await refund(c, { credit });
    await expect(admin('DELETE FROM customer_refunds WHERE id = $1', [id])).rejects.toThrow('immutable_row');
    await expect(admin('UPDATE customer_refunds SET amount_centimes = 1 WHERE id = $1', [id])).rejects.toThrow('immutable_row');
    await expect(admin('UPDATE customer_refund_lines SET amount_centimes = 1 WHERE refund_id = $1', [id])).rejects.toThrow('immutable_row');
    await expect(admin('TRUNCATE customer_refund_lines')).rejects.toThrow('immutable_row');
    await expect(t.asUser(c.as('owner'), (q) => q('UPDATE customer_refunds SET cancelled_on = NULL'))).rejects.toThrow('permission denied');
  });
});

describe('the money a refund rests on', () => {
  it('its payment cannot be released or cancelled first; once the refund is cancelled it can', async () => {
    const c = await company();
    const { inv, credit, payment } = await credited(c);
    const id = await refund(c, { credit, amount: 1000 });
    // what was given back is not an amount left to pay: no other payment goes on that invoice
    const other = await pay(c, 'cash', 5000, '2025-04-12', null);
    await expect(allocate(c, other, inv, 1)).rejects.toThrow('over_allocated');
    await expect(release(c, payment)).rejects.toThrow('refund_linked');
    await expect(setStatus(c, payment, 'cancelled', '2025-04-20')).rejects.toThrow('refund_linked');
    await cancel(c, id);
    await release(c, payment);
    expect(await options(c)).toMatchObject({ creditCentimes: 125000 });
    await expectLedgerClean(t, c.as('owner'));
  });

  it('money not received yet is not given back: a cheque waits until it is cashed', async () => {
    const c = await company();
    const inv = await invoice(c, 100000, '2025-03-03');
    const cheque = await pay(c, 'cheque', 120000, '2025-03-10', inv, { number: 'CH-1', bank_name: 'Banque Test' });
    const credit = await creditNote(c, inv, '2025-04-05');
    await fillBox(c);
    expect(await options(c, credit)).toMatchObject({ creditCentimes: 120000, refundableCentimes: 0, waitingCentimes: 120000, since: null });
    await expect(refund(c, { credit })).rejects.toThrow('refund_above_credit');
    await setStatus(c, cheque, 'cleared', '2025-04-08');
    expect(await options(c, credit)).toMatchObject({ refundableCentimes: 120000, waitingCentimes: 0, since: '2025-04-08' });
    await expect(refund(c, { credit, on: '2025-04-07' })).rejects.toThrow('refund_before_credit');
    await refund(c, { credit });
    // the bank returns it after all: a fact, always recordable; the customer owes the money given back
    await setStatus(c, cheque, 'bounced', '2025-04-25');
    expect(await openOf(c, inv)).toMatchObject({ credited: 120000, paid: -120000, open: 120000 });
    expect(await balance(c)).toEqual({ onAccount: 0, receivable: 120000 });
    expect((await statement(c)).closingCentimes).toBe(120000);
    await expectLedgerClean(t, c.as('owner'));
  });

  // Found in review (#895): a cheque still in the drawer, or tax the customer kept back, passed as cover for the cash beside it.
  // The cash given back could be freed and given back a second time.
  it.each(['released', 'cancelled'] as const)('a cheque not cashed yet is no cover: the cash given back cannot be %s, then given back again', async (how) => {
    const c = await company();
    await fillBox(c);
    const today = await val<string>(c.as('finance'), 'SELECT app.today()::text AS v');
    const inv = await invoice(c, 100000, '2025-03-03');
    const paid = await pay(c, 'cash', 60000, '2025-03-10', inv);
    const cheque = await pay(c, 'cheque', 60000, '2025-03-10', inv, { number: 'CH-3', bank_name: 'Banque Test' });
    const credit = await creditNote(c, inv, '2025-04-05');
    expect(await options(c, credit)).toMatchObject({ creditCentimes: 120000, refundableCentimes: 60000, waitingCentimes: 60000 });
    await refund(c, { credit, amount: 60000 });
    const free = () => (how === 'released' ? release(c, paid) : setStatus(c, paid, 'cancelled', '2025-04-22'));
    await expect(free()).rejects.toThrow('refund_linked');
    await expect(refund(c, { amount: 1, on: today })).rejects.toThrow('refund_above_credit');
    expect([await cash(c), await refunds(c)]).toEqual([500000, 1]);

    // once the cheque is cashed the refund rests on its money, and the cash is free: what goes out never passes what came in
    await setStatus(c, cheque, 'cleared', '2025-04-21');
    await free();
    await expect(release(c, cheque)).rejects.toThrow('refund_linked');
    if (how === 'released') await refund(c, { amount: 60000, on: today });
    await expect(refund(c, { amount: 1, on: today })).rejects.toThrow('refund_above_credit');
    expect(await options(c)).toMatchObject({ creditCentimes: 0, refundableCentimes: 0, waitingCentimes: 0, openCentimes: 0 });
    expect(await cash(c)).toBe(440000);
    await expectLedgerClean(t, c.as('owner'));
  });

  it('the cheque beside it, on which nothing was given back, can still be taken off the invoice or cancelled', async () => {
    for (const how of ['released', 'cancelled']) {
      const c = await company();
      const inv = await invoice(c, 100000, '2025-03-03');
      const paid = await pay(c, 'cash', 60000, '2025-03-10', inv);
      const cheque = await pay(c, 'cheque', 60000, '2025-03-10', inv, { number: 'CH-4', bank_name: 'Banque Test' });
      await refund(c, { credit: await creditNote(c, inv, '2025-04-05'), amount: 60000 });
      await (how === 'released' ? release(c, cheque) : setStatus(c, cheque, 'cancelled', '2025-04-20'));
      await expect(release(c, paid)).rejects.toThrow('refund_linked');
      expect(await openOf(c, inv)).toMatchObject({ open: 0, credit: 0 });
      await expectLedgerClean(t, c.as('owner'));
    }
  });

  it('tax the customer withheld is never given back, and is no cover for the cash beside it', async () => {
    const c = await company();
    await fillBox(c);
    const today = await val<string>(c.as('finance'), 'SELECT app.today()::text AS v');
    const inv = await invoice(c, 100000, '2026-03-03', 1, 'EQUIPMENT_WORKS'); // tax withheld: a rule of 2026
    // two halves: 500 DH came in and 100 DH were withheld, so each counts 600 DH on the invoice
    await pay(c, 'transfer', 50000, '2026-03-08', inv, {}, 10000);
    const paid = await pay(c, 'cash', 50000, '2026-03-10', inv, {}, 10000);
    const credit = await creditNote(c, inv, '2026-04-05');
    expect(await options(c, credit)).toMatchObject({ creditCentimes: 120000, refundableCentimes: 100000, waitingCentimes: 20000 });
    const id = await refund(c, { credit, amount: 60000, on: '2026-04-10' });
    await expect(release(c, paid)).rejects.toThrow('refund_linked'); // 500 DH received would be left for 600 DH given back
    await expect(setStatus(c, paid, 'cancelled', '2026-04-20')).rejects.toThrow('refund_linked');
    await cancel(c, id, '2026-04-20');
    await refund(c, { credit, amount: 50000, on: '2026-04-21' });
    await release(c, paid);                                          // 500 DH received are left for 500 DH given back
    await refund(c, { amount: 50000, on: today });
    // 1 000 DH came in and went back, and not the 100 DH withheld that are still on the invoice
    await expect(refund(c, { amount: 1, on: today })).rejects.toThrow('refund_above_credit');
    expect(await options(c)).toMatchObject({ creditCentimes: 10000, refundableCentimes: 0, waitingCentimes: 10000 });
    await expectLedgerClean(t, c.as('owner'));
  });
});

describe('an overpayment', () => {
  it('the unused part is refunded, the refunded part cannot be used on an invoice, and the VAT on the advance goes down that month', async () => {
    const c = await company();
    const free = await pay(c, 'cash', 120000, '2025-03-10', null);
    expect(await vatReturn(c, 3)).toEqual([{ line: 'advance', base: 100000, vat: 20000 }]);
    expect(await options(c)).toMatchObject({ creditCentimes: 120000, refundableCentimes: 120000, since: '2025-03-10' });
    await refund(c, { amount: 48000 });
    expect(await aging(c, '2025-04-30')).toEqual({ open: 0, unalloc: 72000, credit: 0 });
    expect(await balance(c)).toEqual({ onAccount: 72000, receivable: -72000 });
    expect(await vatReturn(c, 3)).toEqual([{ line: 'advance', base: 100000, vat: 20000 }]);
    expect(await vatReturn(c, 4)).toEqual([{ line: 'advance', base: -40000, vat: -8000 }]);
    const inv = await invoice(c, 100000, '2025-05-02');
    await expect(allocate(c, free, inv, 72001)).rejects.toThrow('over_allocated');
    await allocate(c, free, inv, 72000);
    expect(await options(c)).toMatchObject({ creditCentimes: 0, openCentimes: 48000 });
    await expect(setStatus(c, free, 'cancelled', '2025-05-10')).rejects.toThrow('refund_linked');
    await expectLedgerClean(t, c.as('owner'));
    // closing the months moves the advances to 4421: only what was still held at each month end
    for (const month of [1, 2, 3, 4]) await t.asUser(c.as('owner'), (q) => q('SELECT app.lock_period_once($1, 2025, $2)', [randomUUID(), month]));
    expect(await admin(`SELECT e.entry_date::text AS day, sum(l.debit_centimes)::int AS moved FROM ledger_entries e JOIN ledger_lines l ON l.entry_id = e.id
                         WHERE e.company_id = $1 AND e.source_type = 'advance_move' AND e.source_event NOT LIKE '%:mirror' GROUP BY 1 ORDER BY 1`, [c.co.companyId]))
      .toEqual([{ day: '2025-03-31', moved: 120000 }, { day: '2025-04-30', moved: 72000 }]);
    await expectLedgerClean(t, c.as('owner'));
  });

  it('a cheque returned after its money was given back: owed again, in the balance, the aging and the next refund', async () => {
    const c = await company();
    await fillBox(c);
    const cheque = await pay(c, 'cheque', 60000, '2025-03-10', null, { number: 'CH-2', bank_name: 'Banque Test' });
    await setStatus(c, cheque, 'cleared', '2025-03-12');
    const id = await refund(c, { amount: 60000, on: '2025-03-15' });
    await setStatus(c, cheque, 'bounced', '2025-03-20');
    expect(await aging(c, '2025-03-31')).toEqual({ open: 60000, unalloc: 0, credit: 0 });
    expect(await balance(c)).toMatchObject({ receivable: 60000 });
    expect((await statement(c)).closingCentimes).toBe(60000);
    await pay(c, 'cash', 100000, '2025-03-21', null);
    expect(await options(c)).toMatchObject({ creditCentimes: 100000, owedCentimes: 60000, refundableCentimes: 40000, waitingCentimes: 0 });
    await expect(refund(c, { amount: 40001 })).rejects.toThrow('refund_above_credit');
    await refund(c, { amount: 40000 });
    expect(await balance(c)).toMatchObject({ receivable: 0 });
    await expectLedgerClean(t, c.as('owner'));
    await cancel(c, id);
    expect(await balance(c)).toMatchObject({ receivable: -60000 });
    await expectLedgerClean(t, c.as('owner'));
  });

  it('of an earlier day: money that was still on an invoice that day was not free yet', async () => {
    const c = await company(false);
    const inv = await invoice(c, 100000, '2025-03-03');
    const payment = await pay(c, 'cash', 120000, '2025-03-10', inv);
    await release(c, payment);
    const today = await val<string>(c.as('finance'), 'SELECT app.today()::text AS v');
    expect(await options(c)).toMatchObject({ refundableCentimes: 120000, since: today });
    await expect(refund(c, { on: '2025-03-20' })).rejects.toThrow('refund_before_credit');

    // the same money moved to an invoice that is then credited: its credit starts the day the money came to it
    const moved = await invoice(c, 100000, '2025-03-05');
    await allocate(c, payment, moved, 120000);
    const credit = await creditNote(c, moved, '2025-04-05');
    expect(await options(c, credit)).toMatchObject({ refundableCentimes: 120000, since: today });
    await expect(refund(c, { credit, on: '2025-04-10' })).rejects.toThrow('refund_before_credit');
    await refund(c, { credit, on: today });
    expect(await cash(c)).toBe(0);
  });
});

describe('the books switched on, paused and resumed', () => {
  it('activation carries in the refunds before the start and posts the later ones', async () => {
    const c = await company(false);
    const { credit } = await credited(c);
    const free = await pay(c, 'cash', 60000, '2025-05-10', null);
    await refund(c, { credit, amount: 70000 });               // before the start, stays
    const undone = await refund(c, { credit, amount: 50000 }); // before the start, cancelled after it
    await cancel(c, undone, '2025-07-02');
    const later = await refund(c, { credit, amount: 50000, on: '2025-07-03' });
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.ledger_activate_once($1, '2025-07-01', true)`, [randomUUID()]));
    expect(await entries(undone)).toEqual(['cancel 2025-07-02 CS: Cr 3421 50000 customer, Dr 5161 50000 box']);
    expect(await entries(later)).toEqual(['record 2025-07-03 CS: Dr 3421 50000 customer, Cr 5161 50000 box']);
    await expectLedgerClean(t, c.as('owner'));

    await t.asUser(c.as('owner'), (q) => q('SELECT app.ledger_pause()'));
    await expect(refund(c, { amount: 10000, on: '2025-06-30' })).rejects.toThrow('period_locked'); // before the books start
    const paused = await refund(c, { amount: 60000, on: '2025-07-04' });
    expect(await entries(paused)).toEqual([]);
    await t.asUser(c.as('owner'), (q) => q('SELECT app.ledger_resume_once($1)', [randomUUID()]));
    expect(await entries(paused)).toEqual(['record 2025-07-04 CS: Dr 3421 60000 customer, Cr 5161 60000 box']);
    expect(await admin('SELECT payment_id::text AS id FROM customer_refund_lines WHERE refund_id = $1', [paused])).toEqual([{ id: free }]);
    await expectLedgerClean(t, c.as('owner'));
  });
});

it('a transfer refund is matched to its bank statement line, and cannot be cancelled until that match is undone', async () => {
  const c = await company();
  const { credit } = await credited(c);
  const id = await refund(c, { credit, method: 'transfer' });
  const owner = c.as('owner');
  const sheet = await val<string>(owner, `SELECT app.bank_statement_grid_once($1, $2, '2025-04-01', '2025-04-30', 500000, 380000, $3)::text AS v`,
    [randomUUID(), c.bank, JSON.stringify([['2025-04-11', 'VIREMENT EMIS', '-120000', '380000']])]);
  const [line] = await t.asUser(owner, (q) => q<{ id: string }>('SELECT id FROM app.bank_lines($1)', [sheet]));
  expect(await t.asUser(owner, (q) => q('SELECT target_kind, target_id::text, action, reference FROM app.bank_line_choices($1)', [line!.id])))
    .toEqual([{ target_kind: 'customer_refund', target_id: id, action: 'link', reference: '2025/0001' }]);
  await t.asUser(owner, (q) => q('SELECT app.bank_confirm_once($1, $2, $3)', [randomUUID(), line!.id, JSON.stringify([{ kind: 'customer_refund', id, amount: '120000', action: 'link' }])]));
  const [match] = await t.asUser(owner, (q) => q<{ id: string; target_kind: string; target_id: string }>('SELECT id, target_kind, target_id::text FROM app.bank_line_matches($1)', [line!.id]));
  expect(match).toMatchObject({ target_kind: 'customer_refund', target_id: id });
  await expect(cancel(c, id)).rejects.toThrow('refund_matched');
  await t.asUser(owner, (q) => q('SELECT app.bank_undo_once($1, $2)', [randomUUID(), match!.id]));
  await cancel(c, id);
  expect(await t.asUser(owner, (q) => q('SELECT 1 FROM app.bank_line_choices($1)', [line!.id]))).toEqual([]);
  await expectLedgerClean(t, owner);
});

it('stays inside the company', async () => {
  const [a, b] = [await company(false), await company(false)];
  const { credit } = await credited(a);
  const id = await refund(a, { credit });
  await expect(cancel(b, id)).rejects.toThrow('not_found');
  expect(await t.asUser(b.as('owner'), (q) => q('SELECT id FROM customer_refunds'))).toEqual([]);
  expect(await t.asUser(b.as('owner'), (q) => q('SELECT id FROM customer_refund_lines'))).toEqual([]);
  expect(await t.asUser(b.as('owner'), (q) => q('SELECT id FROM app.customer_refunds_rows(NULL, NULL, NULL, NULL, 50, 0)'))).toEqual([]);
  expect(await t.asUser(a.as('ventes'), (q) => q('SELECT id::text FROM customer_refunds'))).toEqual([{ id }]); // payments.view reads
});

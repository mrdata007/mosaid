// 0167 (G5, REVIEW STOP: money): cheques / LCN portfolio, bank deposit slip, customer statement,
// late supplier bills.
//
// Deposit slip: only incoming cheques / LCN still 'recorded' and on no other live slip; done (one
// clientEventId) numbers REM-YYYY-NNNN and moves every payment to 'deposited' through
// app.set_payment_status; a replay returns the first result; cancel releases the lines.
//
// Statement, customer C, 2025-03-01 .. 2025-03-31 (test values; prices typed with VAT):
//   before: INV0 10000 (2025-02-10), transfer 4000 (2025-02-20)          -> opening 6000
//   INV1 3 x 4115 = 12345 (2025-03-05)                                    -> 18345
//   credit note 1 x 4115 on INV1 (2025-03-10)                             -> 14230
//   cheque 8000 (2025-03-12)                                              -> 6230
//   the cheque bounced (2025-03-25): reversal                             -> 14230
//   transfer 1231 (2025-03-28)                                            -> 12999 = closing
//   transfer 500 on 2025-04-02 is after the period: not shown.
//
// Late bills (as of 2025-12-31, N1 60 / N2 120, "late" = MORE than N days): unpaid bills dated 59,
// 60, 61, 120, 121 days before -> 61 and 120 over_first, 121 over_second; bills of 2025-01-01 paid on
// day 60 (not listed) and day 61 (listed, settled_on set).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.db.close();
});

let n = 0;
const fresh = async (): Promise<InvoicingCo> => {
  n += 1;
  return seedInvoicing(t, `Grossiste G5 ${n}`);
};

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

const cheque = (no: string, due: string | null = null) => ({ number: no, bank_name: 'Banque Test', drawer_name: 'Client Test', ...(due ? { due_date: due } : {}) });

const payIn = (c: InvoicingCo, method: string, amount: number, on: string, instrument: object = {}, alloc: object[] = [], register: string | null = null) =>
  val<string>(
    c.as('finance'),
    'SELECT app.record_customer_payment($1, $2::app.payment_method, $3, $4::date, $5::jsonb, $6, $7::jsonb)::text AS v',
    [c.p.customer, method, amount, on, JSON.stringify(instrument), register, JSON.stringify(alloc)],
  );

const payOut = (c: InvoicingCo, method: string, amount: number, on: string, instrument: object = {}, alloc: object[] = []) =>
  val<string>(
    c.as('finance'),
    'SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, $2::app.payment_method, $3, $4::date, $5::jsonb, NULL, $6::jsonb)::text AS v',
    [c.p.supplier, method, amount, on, JSON.stringify(instrument), JSON.stringify(alloc)],
  );

const setStatus = (c: InvoicingCo, payment: string, status: string, on: string) =>
  t.asUser(c.as('finance'), (q) => q('SELECT app.set_payment_status($1, $2::app.payment_status, $3::date)', [payment, status, on]));

const saveSlip = (who: UserCtx, body: object) => val<string>(who, 'SELECT app.save_bank_deposit($1::jsonb)::text AS v', [JSON.stringify(body)]);
const doneSlip = (who: UserCtx, event: string, slip: string, on: string) =>
  val<string>(who, 'SELECT app.bank_deposit_done_once($1, $2, $3::date)::text AS v', [event, slip, on]);

async function invoice(c: InvoicingCo, lines: object[], date: string, first = false): Promise<string> {
  const id = await val<string>(c.as('office'), 'SELECT app.create_invoice($1, $2::jsonb, $3::date, NULL)::text AS v', [c.p.customer, JSON.stringify(lines), date]);
  if (first) await approveInvoiceText(t, c, id);
  await t.asUser(c.as('office'), (q) => q('SELECT app.post_invoice($1, NULL)', [id]));
  return id;
}

async function creditNote(c: InvoicingCo, inv: string, qty: number, date: string): Promise<string> {
  const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
  const cn = await val<string>(c.as('office'), 'SELECT app.create_credit_note($1, $2::jsonb, $3::date)::text AS v', [inv, JSON.stringify([{ invoice_line_id: line, qty }]), date]);
  await t.asUser(c.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]));
  return cn;
}

const statusOf = async (id: string) =>
  (await t.asAdmin((q) => q<{ s: string; d: string }>('SELECT status::text AS s, status_changed_on::text AS d FROM payments WHERE id = $1', [id])))[0]!;

describe('bank deposit slip', () => {
  let c: InvoicingCo;
  beforeAll(async () => {
    c = await fresh();
  });

  it('refuses cleared / bounced / cancelled / outgoing / cash / transfer / already-on-an-open-slip instruments', async () => {
    const fin = c.as('finance');
    const ok = await payIn(c, 'cheque', 1000, '2025-03-01', cheque('C-OK'));
    const cleared = await payIn(c, 'cheque', 1000, '2025-03-01', cheque('C-CL'));
    await setStatus(c, cleared, 'cleared', '2025-03-05');
    const bounced = await payIn(c, 'lcn', 1000, '2025-03-01', cheque('L-BO', '2025-03-30'));
    await setStatus(c, bounced, 'bounced', '2025-03-05');
    const cancelled = await payIn(c, 'cheque', 1000, '2025-03-01', cheque('C-CA'));
    await setStatus(c, cancelled, 'cancelled', '2025-03-05');
    const out = await payOut(c, 'cheque', 1000, '2025-03-01', { number: 'O-1' });
    const register = await val<string>(c.as('owner'), `SELECT app.create_cash_register('Caisse')::text AS v`);
    const cash = await payIn(c, 'cash', 1000, '2025-03-01', {}, [], register);
    const transfer = await payIn(c, 'transfer', 1000, '2025-03-01');
    for (const bad of [cleared, bounced, cancelled, out, cash, transfer]) {
      await expect(saveSlip(fin, { payment_ids: [bad] })).rejects.toThrow('instrument_unavailable');
    }
    await expect(saveSlip(fin, { payment_ids: [randomUUID()] })).rejects.toThrow('not_found');
    const first = await saveSlip(fin, { payment_ids: [ok] });
    await expect(saveSlip(fin, { payment_ids: [ok] })).rejects.toThrow('instrument_unavailable');
    // Saving the same draft again with the same cheque is fine (its own line).
    expect(await saveSlip(fin, { id: first, payment_ids: [ok], note: 'Agence centre' })).toBe(first);
    // Cancel the draft: the cheque is free again; a cancelled slip cannot be edited or cancelled twice.
    await t.asUser(fin, (q) => q('SELECT app.cancel_bank_deposit($1)', [first]));
    await expect(saveSlip(fin, { id: first, note: 'x' })).rejects.toThrow('invalid_transition');
    await expect(t.asUser(fin, (q) => q('SELECT app.cancel_bank_deposit($1)', [first]))).rejects.toThrow('invalid_transition');
    const second = await saveSlip(fin, { payment_ids: [ok] });
    expect(second).not.toBe(first);
    // Nothing on a slip moves a payment until done.
    expect((await statusOf(ok)).s).toBe('recorded');
    // Bad input.
    await expect(saveSlip(fin, { payment_ids: [ok, ok] })).rejects.toThrow('invalid_event');
    await expect(saveSlip(fin, { colour: 'red' })).rejects.toThrow('invalid_event');
    await expect(saveSlip(fin, { deposited_on: 'hier' })).rejects.toThrow('invalid_event');
    // No payments.record (checker), no payments.view (achats).
    await expect(saveSlip(c.as('checker'), { payment_ids: [] })).rejects.toThrow('forbidden_role');
    await expect(saveSlip(c.as('achats'), { payment_ids: [] })).rejects.toThrow('forbidden_role');
  });

  it('bank name / account default to the company legal details; total is the sum of the lines', async () => {
    const d = await fresh();
    await t.asAdmin((q) => q(`UPDATE company_legal_details SET bank_name = 'Banque du Test', bank_account = '000 111 222' WHERE company_id = $1`, [d.co.companyId]));
    const a = await payIn(d, 'cheque', 12345, '2025-04-01', cheque('C-1'));
    const b = await payIn(d, 'lcn', 55, '2025-04-01', cheque('L-1', '2025-05-01'));
    const slip = await saveSlip(d.as('finance'), { payment_ids: [a, b], deposited_on: '2025-04-02' });
    const got = await val<Record<string, unknown>>(d.as('ventes'), 'SELECT app.bank_deposit_get($1) AS v', [slip]);
    expect(got).toMatchObject({ status: 'draft', displayNumber: null, bankName: 'Banque du Test', bankAccount: '000 111 222', depositedOn: '2025-04-02', totalCentimes: 12400 });
    expect((got.lines as unknown[]).length).toBe(2);
    // Explicit empty values clear the defaults; dropping a line lowers the total.
    await saveSlip(d.as('finance'), { id: slip, bank_name: '', payment_ids: [a] });
    expect(await val<Record<string, unknown>>(d.as('finance'), 'SELECT app.bank_deposit_get($1) AS v', [slip])).toMatchObject({
      bankName: null,
      bankAccount: '000 111 222',
      totalCentimes: 12345,
    });
    await expect(val(d.as('finance'), 'SELECT app.bank_deposit_get($1) AS v', [randomUUID()])).rejects.toThrow('not_found');
    await expect(val(d.as('checker'), 'SELECT app.bank_deposit_get($1) AS v', [slip])).rejects.toThrow('forbidden_role');
  });

  it('done: REM-YYYY-NNNN, every payment deposited on the day, replay = first result, pending in the aging unchanged until cleared', async () => {
    const d = await fresh();
    const fin = d.as('finance');
    const inv = await invoice(d, [serviceLine(30000)], '2025-05-02', true);
    const a = await payIn(d, 'cheque', 20000, '2025-05-05', cheque('C-10'), [{ document_id: inv, amount_centimes: 20000 }]);
    const b = await payIn(d, 'lcn', 10000, '2025-05-05', cheque('L-10', '2025-06-30'), [{ document_id: inv, amount_centimes: 10000 }]);
    const pending = async (asOf: string) =>
      Number(
        await val<string>(fin, 'SELECT pending_instruments_centimes::text AS v FROM app.receivables_aging($1::date) WHERE customer_id = $2', [asOf, d.p.customer]),
      );
    const depositable = async () =>
      (await t.asUser(fin, (q) => q<{ id: string }>(`SELECT payment_id::text AS id FROM app.instruments_portfolio('{"depositable": true}'::jsonb)`))).map((r) => r.id).sort();
    expect(await pending('2025-05-10')).toBe(30000);
    const slip = await saveSlip(fin, { payment_ids: [a, b] });
    expect(await depositable()).toEqual([]);
    // Empty slip, day before a payment, day in the future.
    const empty = await saveSlip(fin, {});
    await expect(doneSlip(fin, randomUUID(), empty, '2025-05-10')).rejects.toThrow('empty_document');
    await expect(doneSlip(fin, randomUUID(), slip, '2025-05-04')).rejects.toThrow('invalid_date');
    await expect(doneSlip(fin, randomUUID(), slip, '2999-01-01')).rejects.toThrow('invalid_date');
    // No PIN-free bypass for a role without payments.record.
    await expect(doneSlip(d.as('checker'), randomUUID(), slip, '2025-05-10')).rejects.toThrow('forbidden_role');

    const ev = randomUUID();
    expect(await doneSlip(fin, ev, slip, '2025-05-10')).toBe(slip);
    expect(await statusOf(a)).toEqual({ s: 'deposited', d: '2025-05-10' });
    expect(await statusOf(b)).toEqual({ s: 'deposited', d: '2025-05-10' });
    const got = await val<Record<string, unknown>>(fin, 'SELECT app.bank_deposit_get($1) AS v', [slip]);
    expect(got).toMatchObject({ status: 'done', displayNumber: 'REM-2025-0001', depositedOn: '2025-05-10', totalCentimes: 30000 });
    expect(typeof got.doneAtLocal).toBe('string');
    // Replay: same result, nothing numbered twice; other content under the same id -> invalid_event.
    expect(await doneSlip(fin, ev, slip, '2025-05-10')).toBe(slip);
    await expect(doneSlip(fin, ev, slip, '2025-05-11')).rejects.toThrow('invalid_event');
    await expect(doneSlip(fin, randomUUID(), slip, '2025-05-10')).rejects.toThrow('already_decided');
    const counter = await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT last_number AS n FROM document_counters WHERE company_id = $1 AND doc_type = 'bank_deposit' AND year = 2025`, [d.co.companyId]),
    );
    expect(counter[0]!.n).toBe(1);
    await expect(saveSlip(fin, { id: slip, note: 'x' })).rejects.toThrow('invalid_transition');
    await expect(t.asUser(fin, (q) => q('SELECT app.cancel_bank_deposit($1)', [slip]))).rejects.toThrow('invalid_transition');
    // A deposited cheque cannot go on another slip.
    await expect(saveSlip(fin, { payment_ids: [a] })).rejects.toThrow('instrument_unavailable');
    // Waiting at the bank: still pending in the aging (deposited = not cleared yet); cleared -> leaves it.
    expect(await pending('2025-05-10')).toBe(30000);
    const due = await t.asUser(fin, (q) => q<{ s: string }>(`SELECT status::text AS s FROM app.instruments_due('2025-12-31') WHERE payment_id = $1`, [a]));
    expect(due).toEqual([{ s: 'deposited' }]);
    await setStatus(d, a, 'cleared', '2025-05-15');
    expect(await pending('2025-05-15')).toBe(10000);
    expect(await pending('2025-05-12')).toBe(30000);
    // The next slip of the year gets 0002.
    const c2 = await payIn(d, 'cheque', 100, '2025-05-20', cheque('C-11'));
    const s2 = await saveSlip(fin, { payment_ids: [c2] });
    await doneSlip(fin, randomUUID(), s2, '2025-05-21');
    expect(await val<Record<string, unknown>>(fin, 'SELECT app.bank_deposit_get($1) AS v', [s2])).toMatchObject({ displayNumber: 'REM-2025-0002' });
  });
});

describe('instruments portfolio', () => {
  it('one direction per call; week / late / bounced; by partner; permissions of the direction', async () => {
    const c = await fresh();
    const fin = c.as('finance');
    // as_of 2025-06-11 (Wednesday): week = 2025-06-11 .. 2025-06-15.
    const late = await payIn(c, 'lcn', 100, '2025-05-01', cheque('L-LATE', '2025-06-01'));
    const week = await payIn(c, 'lcn', 200, '2025-05-01', cheque('L-WEEK', '2025-06-14'));
    const later = await payIn(c, 'lcn', 300, '2025-05-01', cheque('L-NEXT', '2025-06-16'));
    const bounced = await payIn(c, 'cheque', 400, '2025-05-01', cheque('C-BOUNCE'));
    await setStatus(c, bounced, 'bounced', '2025-05-03');
    const out = await payOut(c, 'lcn', 500, '2025-05-01', { number: 'O-LCN', due_date: '2025-06-01' });
    const list = async (who: UserCtx, filters: object) =>
      (
        await t.asUser(who, (q) =>
          q<{ id: string; late: number | null; due: string; agreed: string | null; partner: string }>(
            `SELECT payment_id::text AS id, days_late AS late, due_date::text AS due, agreed_due_date::text AS agreed, partner_name AS partner
               FROM app.instruments_portfolio($1::jsonb)`,
            [JSON.stringify(filters)],
          ),
        )
      ).map((r) => ({ ...r, late: r.late === null ? null : Number(r.late) }));
    const ids = async (who: UserCtx, f: object) => (await list(who, f)).map((r) => r.id);
    expect(await ids(fin, { as_of: '2025-06-11' })).toEqual([bounced, late, week, later]);
    expect(await list(fin, { as_of: '2025-06-11', due: 'late' })).toEqual([{ id: late, late: 10, due: '2025-06-01', agreed: '2025-06-01', partner: expect.any(String) }]);
    expect(await ids(fin, { as_of: '2025-06-11', due: 'week' })).toEqual([week]);
    expect(await ids(fin, { due: 'bounced' })).toEqual([bounced]);
    expect(await ids(fin, { statuses: ['bounced'] })).toEqual([bounced]);
    expect(await ids(fin, { customer_id: randomUUID() })).toEqual([]);
    expect(await ids(fin, { direction: 'out', as_of: '2025-06-11', due: 'late' })).toEqual([out]);
    // ventes holds payments.view but not supplier_payments.view; achats the reverse.
    expect(await ids(c.as('ventes'), { customer_id: c.p.customer, due: 'week', as_of: '2025-06-11' })).toEqual([week]);
    await expect(ids(c.as('ventes'), { direction: 'out' })).rejects.toThrow('forbidden_role');
    expect(await ids(c.as('achats'), { direction: 'out', supplier_id: c.p.supplier })).toEqual([out]);
    await expect(ids(c.as('achats'), { direction: 'in' })).rejects.toThrow('forbidden_role');
    await expect(ids(fin, { direction: 'both' })).rejects.toThrow('invalid_event');
    await expect(ids(fin, { due: 'soon' })).rejects.toThrow('invalid_event');
    await expect(ids(fin, { statuses: ['lost'] })).rejects.toThrow('invalid_event');
    await expect(ids(fin, { colour: 'x' })).rejects.toThrow('invalid_event');
  });
});

describe('customer statement', () => {
  it('prints a payment and its reversal with the same list number, including after 9999', async () => {
    const c = await fresh();
    const first = await payIn(c, 'transfer', 1250, '2025-03-01');
    await t.asAdmin((q) => q("UPDATE document_counters SET last_number = 9999 WHERE company_id = $1 AND doc_type = 'payment_in' AND year = 2025", [c.co.companyId]));
    const next = await payIn(c, 'cheque', 1000, '2025-03-02', cheque('F15-TEST'));
    await setStatus(c, next, 'bounced', '2025-03-03');
    const st = await val<{ lines: { documentId: string; kind: string; number: string }[]; closingCentimes: number }>(
      c.as('finance'), `SELECT app.customer_statement($1, '2025-03-01', '2025-03-31') AS v`, [c.p.customer],
    );
    expect(st.lines.map((l) => [l.documentId, l.kind, l.number])).toEqual([
      [first, 'payment', '2025/0001'], [next, 'payment', '2025/10000'], [next, 'payment_bounced', '2025/10000'],
    ]);
    expect(st.closingCentimes).toBe(-1250);
  });

  it('opening balance, invoices, credit notes, payments, bounced reversal, running balance to the centime', async () => {
    const c = await fresh();
    await invoice(c, [serviceLine(10000)], '2025-02-10', true);
    await payIn(c, 'transfer', 4000, '2025-02-20');
    const inv1 = await invoice(c, [{ ...(serviceLine(4115) as object), qty: 3 }], '2025-03-05');
    const ttc = Number((await t.asAdmin((q) => q<{ v: string }>('SELECT ttc_centimes::text AS v FROM invoices WHERE id = $1', [inv1])))[0]!.v);
    expect(ttc).toBe(12345);
    await creditNote(c, inv1, 1, '2025-03-10');
    const chq = await payIn(c, 'cheque', 8000, '2025-03-12', cheque('C-ST'));
    await setStatus(c, chq, 'bounced', '2025-03-25');
    await payIn(c, 'transfer', 1231, '2025-03-28');
    await payIn(c, 'transfer', 500, '2025-04-02');
    const st = await val<{
      openingCentimes: number;
      closingCentimes: number;
      lines: { date: string; kind: string; debitCentimes: number; creditCentimes: number; balanceCentimes: number; paymentStatus: string | null }[];
    }>(c.as('ventes'), `SELECT app.customer_statement($1, '2025-03-01', '2025-03-31') AS v`, [c.p.customer]);
    expect(st.openingCentimes).toBe(6000);
    expect(st.lines.map((l) => [l.date, l.kind, l.debitCentimes, l.creditCentimes, l.balanceCentimes])).toEqual([
      ['2025-03-05', 'invoice', 12345, 0, 18345],
      ['2025-03-10', 'credit_note', 0, 4115, 14230],
      ['2025-03-12', 'payment', 0, 8000, 6230],
      ['2025-03-25', 'payment_bounced', 8000, 0, 14230],
      ['2025-03-28', 'payment', 0, 1231, 12999],
    ]);
    expect(st.lines[2]!.paymentStatus).toBe('bounced');
    expect(st.closingCentimes).toBe(12999);
    // Whole history from the start: opening 0, same closing on 2025-03-31.
    const all = await val<{ openingCentimes: number; closingCentimes: number }>(c.as('finance'), `SELECT app.customer_statement($1, '2025-01-01', '2025-03-31') AS v`, [c.p.customer]);
    expect([all.openingCentimes, all.closingCentimes]).toEqual([0, 12999]);
    await expect(val(c.as('finance'), `SELECT app.customer_statement($1, '2025-04-01', '2025-03-01') AS v`, [c.p.customer])).rejects.toThrow('invalid_date');
    await expect(val(c.as('finance'), `SELECT app.customer_statement($1, '2025-01-01', '2025-03-01') AS v`, [randomUUID()])).rejects.toThrow('not_found');
    await expect(val(c.as('achats'), `SELECT app.customer_statement($1, '2025-01-01', '2025-03-01') AS v`, [c.p.customer])).rejects.toThrow('forbidden_role');
  });

  it('shows the original invoice number (opening_ref) on imported opening invoices and null on lump opening balances', async () => {
    const c1 = await fresh();
    await val(c1.as('ventes'), `SELECT app.add_customer_open_item_once(gen_random_uuid(), $1, 'F-2025-0042', 125000, '2025-03-04', '2025-04-04') AS v`, [c1.p.customer]);
    const st1 = await val<{
      openingCentimes: number;
      closingCentimes: number;
      lines: { date: string; kind: string; number: string | null; debitCentimes: number; balanceCentimes: number }[];
    }>(c1.as('finance'), `SELECT app.customer_statement($1, '2025-03-01', '2025-03-31') AS v`, [c1.p.customer]);
    expect(st1.openingCentimes).toBe(0);
    expect(st1.lines.map((l) => [l.date, l.kind, l.number, l.debitCentimes, l.balanceCentimes])).toEqual([
      ['2025-03-04', 'opening', 'F-2025-0042', 125000, 125000],
    ]);
    expect(st1.closingCentimes).toBe(125000);

    const c2 = await fresh();
    await val(c2.as('ventes'), `SELECT app.set_customer_opening_balance($1, 50000, '2025-03-01') AS v`, [c2.p.customer]);
    const st2 = await val<{
      openingCentimes: number;
      closingCentimes: number;
      lines: { date: string; kind: string; number: string | null; debitCentimes: number; balanceCentimes: number }[];
    }>(c2.as('finance'), `SELECT app.customer_statement($1, '2025-03-01', '2025-03-31') AS v`, [c2.p.customer]);
    expect(st2.lines.map((l) => [l.date, l.kind, l.number, l.debitCentimes, l.balanceCentimes])).toEqual([
      ['2025-03-01', 'opening', null, 50000, 50000],
    ]);
  });
});

describe('late supplier bills', () => {
  const day = (iso: string, plus: number) => {
    const d = new Date(`${iso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + plus);
    return d.toISOString().slice(0, 10);
  };
  const AS_OF = '2025-12-31';

  it('more than 60 days = over_first, more than 120 = over_second; paid ones by the day they were settled; settings by company.edit', async () => {
    const c = await fresh();
    const admin = c.as('admin');
    const bill = async (ref: string, date: string, total = 12000) => {
      const id = await val<string>(admin, `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice')::text AS v`, [
        randomUUID(),
        JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: ref, invoice_date: date, total_centimes: total, vat_centimes: 2000 }),
        JSON.stringify([{ description: 'Marchandise', line_total_centimes: total, vat_centimes: 2000, vat_rate_bp: 2000 }]),
      ]);
      await t.asUser(admin, (q) => q('SELECT app.confirm_supplier_invoice($1)', [id]));
      return id;
    };
    const b59 = await bill('F-59', day(AS_OF, -59));
    const b60 = await bill('F-60', day(AS_OF, -60));
    const b61 = await bill('F-61', day(AS_OF, -61));
    const b120 = await bill('F-120', day(AS_OF, -120));
    const b121 = await bill('F-121', day(AS_OF, -121));
    const paid60 = await bill('F-P60', '2025-01-01');
    const paid61 = await bill('F-P61', '2025-01-01');
    await payOut(c, 'transfer', 12000, day('2025-01-01', 60), {}, [{ document_id: paid60, amount_centimes: 12000 }]);
    await payOut(c, 'transfer', 12000, day('2025-01-01', 61), {}, [{ document_id: paid61, amount_centimes: 12000 }]);
    // A bill paid late by a cheque that bounced is open again: counted to as_of.
    const bouncedPaid = await bill('F-BNC', '2025-01-01');
    const chq = await payOut(c, 'cheque', 12000, '2025-01-10', { number: 'O-B' }, [{ document_id: bouncedPaid, amount_centimes: 12000 }]);
    await setStatus(c, chq, 'bounced', '2025-01-20');

    const list = async (who: UserCtx, asOf = AS_OF) =>
      t.asUser(who, (q) =>
        q<{ id: string; days: number; band: string; settled: string | null; open: string; first: number; second: number }>(
          `SELECT bill_id::text AS id, days_to_pay AS days, band, settled_on::text AS settled, open_centimes::text AS open,
                  first_days AS first, second_days AS second
             FROM app.late_supplier_bills($1::date)`,
          [asOf],
        ),
      );
    const rows = await list(c.as('achats'));
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(byId[b59]).toBeUndefined();
    expect(byId[b60]).toBeUndefined();
    expect(byId[paid60]).toBeUndefined();
    expect(byId[b61]).toMatchObject({ days: 61, band: 'over_first', settled: null, open: '12000', first: 60, second: 120 });
    expect(byId[b120]).toMatchObject({ days: 120, band: 'over_first' });
    expect(byId[b121]).toMatchObject({ days: 121, band: 'over_second' });
    expect(byId[paid61]).toMatchObject({ days: 61, band: 'over_first', settled: day('2025-01-01', 61), open: '0' });
    expect(byId[bouncedPaid]).toMatchObject({ days: 364, band: 'over_second', settled: null, open: '12000' });
    expect(rows.length).toBe(5);

    // Settings: company.edit only (owner); 30 / 90 lists more.
    await expect(t.asUser(c.as('achats'), (q) => q('SELECT app.set_late_bill_days(30, 90)'))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(c.as('owner'), (q) => q('SELECT app.set_late_bill_days(90, 30)'))).rejects.toThrow('invalid_event');
    await expect(t.asUser(c.as('owner'), (q) => q('SELECT app.set_late_bill_days(0, 30)'))).rejects.toThrow('invalid_event');
    await t.asUser(c.as('owner'), (q) => q('SELECT app.set_late_bill_days(30, 90)'));
    const after = await list(c.as('finance'));
    expect(after.length).toBe(8);
    expect(after.find((r) => r.id === b120)).toMatchObject({ band: 'over_second', first: 30, second: 90 });
    await expect(list(c.as('ventes'))).rejects.toThrow('forbidden_role');
    await expect(list(c.as('achats'), null as unknown as string)).rejects.toThrow('invalid_date');
  });
});

describe('company wall', () => {
  it("B neither reads nor uses A's slips or instruments", async () => {
    const A = await fresh();
    const B = await fresh();
    const chq = await payIn(A, 'cheque', 700, '2025-03-01', cheque('C-A'));
    const slip = await saveSlip(A.as('finance'), { payment_ids: [chq] });
    const bFin = B.as('finance');
    await expect(saveSlip(bFin, { payment_ids: [chq] })).rejects.toThrow('not_found');
    await expect(saveSlip(bFin, { id: slip, note: 'x' })).rejects.toThrow('not_found');
    await expect(t.asUser(bFin, (q) => q('SELECT app.cancel_bank_deposit($1)', [slip]))).rejects.toThrow('not_found');
    await expect(doneSlip(bFin, randomUUID(), slip, '2025-03-02')).rejects.toThrow('not_found');
    await expect(val(bFin, 'SELECT app.bank_deposit_get($1) AS v', [slip])).rejects.toThrow('not_found');
    await expect(val(bFin, `SELECT app.customer_statement($1, '2025-01-01', '2025-12-31') AS v`, [A.p.customer])).rejects.toThrow('not_found');
    const seen = await t.asUser(bFin, async (q) => [
      ...(await q<{ n: number }>('SELECT count(*)::int AS n FROM bank_deposits')),
      ...(await q<{ n: number }>('SELECT count(*)::int AS n FROM bank_deposit_lines')),
      ...(await q<{ n: number }>(`SELECT count(*)::int AS n FROM app.instruments_portfolio('{}'::jsonb)`)),
    ]);
    expect(seen.map((r) => r.n)).toEqual([0, 0, 0]);
    // A sees its own; a role without payments.view sees no slip row (RLS).
    expect((await t.asUser(A.as('finance'), (q) => q<{ n: number }>('SELECT count(*)::int AS n FROM bank_deposits')))[0]!.n).toBe(1);
    expect((await t.asUser(A.as('checker'), (q) => q<{ n: number }>('SELECT count(*)::int AS n FROM bank_deposits')))[0]!.n).toBe(0);
    // No direct write for app_user.
    await expect(t.asUser(A.as('owner'), (q) => q(`UPDATE bank_deposits SET note = 'x' WHERE id = $1`, [slip]))).rejects.toThrow();
  });
});

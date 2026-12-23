// 1486 (instrument follow-up, GCE gap rows 22, 27, 30, 37): filters + totals of the portfolio and the issued
// cheques / LCN follow-up. Read only: none of the three functions writes (see the last test).
//
// Portfolio, company P (test values, centimes):
//   in : cheque 100000 BMCE 2026-09-01 due 2026-09-05 on a slip of account A deposited 2026-09-06 (deposited)
//        cheque 250000 CIH  2026-09-02 due 2026-09-10 (recorded)
//        lcn    400000 BMCE 2026-09-03 due 2026-10-01 (recorded)
//        cheque  30000 BMCE 2026-09-04 (recorded, then cleared)
//   out: cheque 500000 CIH 2026-09-01 (recorded): a cheque we issued without a paper here, so it is in circulation in the
//        issued follow-up too (1596; before, only the box counted it)
// Issued, as of today (days relative): A cheque 100000 given due today+2 (due soon), B lcn 200000 given due today+20 (circulation
// only), C cheque 50000 given then cashed today (cashed this month), D cheque 70000 prepared only, E cheque 80000
// prepared then cancelled.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, ledgerOn, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { instrumentAccount } from './fixtures/issued-instruments.js';

let t: TestDb;
let c: InvoicingCo;
let account: string;
const pinHash = 'c'.repeat(64);
let day = '';
const plus = (n: number) => new Date(Date.parse(day + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);

const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> =>
  (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const asPin = <T>(sql: string, params: unknown[] = []) =>
  t.asUser({ ...c.as('owner'), deviceId: c.co.deviceId }, async (q) => {
    await q("SELECT set_config('app.cheque_session_hash',$1,true)", [pinHash]);
    return q<T>(sql, params);
  });
const instr = (no: string, bank: string, due?: string) => ({ number: no, bank_name: bank, drawer_name: 'Tireur', ...(due ? { due_date: due } : {}) });
const payIn = (method: string, amount: number, on: string, instrument: object) =>
  val<string>(
    c.as('finance'),
    'SELECT app.record_customer_payment($1, $2::app.payment_method, $3, $4::date, $5::jsonb, NULL, $6::jsonb)::text AS v',
    [c.p.customer, method, amount, on, JSON.stringify(instrument), '[]'],
  );
const payOut = (method: string, amount: number, on: string, instrument: object) =>
  val<string>(
    c.as('finance'),
    'SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, $2::app.payment_method, $3, $4::date, $5::jsonb, NULL, $6::jsonb)::text AS v',
    [c.p.supplier, method, amount, on, JSON.stringify(instrument), '[]'],
  );
type Row = { payment_id: string; amount_centimes: string; bank_account_id: string | null; deposited_on: string | null; status: string };
const rows = (who: UserCtx, p: object, f: object = {}) =>
  t.asUser(who, (q) => q<Row>('SELECT f.*, f.deposited_on::text AS deposited_on FROM app.instruments_portfolio_filtered($1::jsonb, $2::jsonb) f', [JSON.stringify(p), JSON.stringify(f)]));
const amounts = async (p: object, f: object = {}, who = c.as('finance')) =>
  (await rows(who, p, f)).map((r) => Number(r.amount_centimes)).sort((a, b) => a - b);

let slipped: string;

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Suivi effets SARL');
  await ledgerOn(t, c.co.companyId);
  account = await instrumentAccount(t, c);
  day = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
  slipped = await payIn('cheque', 100000, '2026-09-01', instr('IN-1', 'BMCE', '2026-09-05'));
  await payIn('cheque', 250000, '2026-09-02', instr('IN-2', 'CIH', '2026-09-10'));
  await payIn('lcn', 400000, '2026-09-03', instr('IN-3', 'BMCE', '2026-10-01'));
  const cleared = await payIn('cheque', 30000, '2026-09-04', instr('IN-4', 'BMCE'));
  await t.asUser(c.as('finance'), (q) => q("SELECT app.set_payment_status($1, 'cleared'::app.payment_status, '2026-09-08'::date)", [cleared]));
  await payOut('cheque', 500000, '2026-09-01', { number: 'OUT-1', bank_name: 'CIH' });
  const slip = await val<string>(c.as('finance'), 'SELECT app.save_bank_deposit($1::jsonb)::text AS v', [
    JSON.stringify({ payment_ids: [slipped], bank_account_id: account, deposited_on: '2026-09-06' }),
  ]);
  await t.asUser(c.as('finance'), (q) => q('SELECT app.bank_deposit_done_once($1, $2, $3::date)', [randomUUID(), slip, '2026-09-06']));
  await t.asAdmin((q) =>
    q(
      `INSERT INTO auth.sessions(token_hash,company_id,user_id,device_id,expires_at,pin_verified_at) VALUES ($1,$2,$3,$4,now()+interval '1 hour',now())`,
      [pinHash, c.co.companyId, c.co.userIds.owner, c.co.deviceId],
    ),
  );
}, 240_000);
afterAll(async () => {
  await t.db.close();
});

describe('instruments_portfolio_filtered', () => {
  it('no filter = the portfolio of that direction, with the slip day and bank account', async () => {
    const all = await rows(c.as('finance'), { direction: 'in' });
    expect(all).toHaveLength(4);
    const s = all.find((r) => r.payment_id === slipped)!;
    expect(s.deposited_on).toBe('2026-09-06');
    expect(s.bank_account_id).toBe(account);
    expect(all.filter((r) => r.bank_account_id === null)).toHaveLength(3);
  });

  it('filters by bank name (contains, any case), amount range, status, bank account', async () => {
    expect(await amounts({ direction: 'in' }, { bank_name: 'bmce' })).toEqual([30000, 100000, 400000]);
    expect(await amounts({ direction: 'in' }, { bank_name: 'ci' })).toEqual([250000]);
    expect(await amounts({ direction: 'in' }, { min_centimes: 100000, max_centimes: 250000 })).toEqual([100000, 250000]);
    expect(await amounts({ direction: 'in', statuses: ['recorded'] })).toEqual([250000, 400000]);
    expect(await amounts({ direction: 'in' }, { bank_account_id: account })).toEqual([100000]);
    expect(await amounts({ direction: 'in' }, { bank_account_id: randomUUID() })).toEqual([]);
  });

  it('filters by issue, due and deposit day ranges (both ends included)', async () => {
    expect(await amounts({ direction: 'in' }, { issue_from: '2026-09-02', issue_to: '2026-09-03' })).toEqual([250000, 400000]);
    expect(await amounts({ direction: 'in' }, { due_from: '2026-09-05', due_to: '2026-09-10' })).toEqual([100000, 250000]);
    expect(await amounts({ direction: 'in' }, { due_from: '2026-09-11' })).toEqual([400000]);
    expect(await amounts({ direction: 'in' }, { deposit_from: '2026-09-06', deposit_to: '2026-09-06' })).toEqual([100000]);
    expect(await amounts({ direction: 'in' }, { deposit_from: '2026-09-07' })).toEqual([]);
  });

  it('money out keeps supplier_payments.view; bad filter keys and values are invalid_event', async () => {
    expect(await amounts({ direction: 'out' })).toEqual([500000]);
    await expect(rows(c.as('ventes'), { direction: 'out' })).rejects.toThrow('forbidden_role');
    await expect(rows(c.as('finance'), { direction: 'in' }, { colour: 'red' })).rejects.toThrow('invalid_event');
    await expect(rows(c.as('finance'), { direction: 'in' }, { min_centimes: 'beaucoup' })).rejects.toThrow('invalid_event');
    await expect(rows(c.as('finance'), { direction: 'in' }, { due_from: 'demain' })).rejects.toThrow('invalid_event');
  });
});

describe('instruments_totals', () => {
  type Totals = { rows: { status: string; count: number; totalCentimes: number }[] };
  const totals = (p: object, f: object = {}, who = c.as('finance')) =>
    val<Totals>(who, 'SELECT app.instruments_totals($1::jsonb, $2::jsonb) AS v', [JSON.stringify(p), JSON.stringify(f)]);

  it('one line per status in life order, zeros included, integer centimes', async () => {
    const r = await totals({ direction: 'in' });
    expect(r.rows).toEqual([
      { status: 'recorded', count: 2, totalCentimes: 650000 },
      { status: 'deposited', count: 1, totalCentimes: 100000 },
      { status: 'cleared', count: 1, totalCentimes: 30000 },
      { status: 'bounced', count: 0, totalCentimes: 0 },
      { status: 'cancelled', count: 0, totalCentimes: 0 },
      { status: 'endorsed', count: 0, totalCentimes: 0 },
    ]);
  });

  it('follows the filters, ignores the status filter, and keeps the direction rights', async () => {
    const r = await totals({ direction: 'in', statuses: ['cleared'] }, { bank_name: 'BMCE' });
    expect(r.rows.map((x) => [x.status, x.count, x.totalCentimes])).toEqual([
      ['recorded', 1, 400000],
      ['deposited', 1, 100000],
      ['cleared', 1, 30000],
      ['bounced', 0, 0],
      ['cancelled', 0, 0],
      ['endorsed', 0, 0],
    ]);
    expect((await totals({ direction: 'out' })).rows[0]).toEqual({ status: 'recorded', count: 1, totalCentimes: 500000 });
    await expect(totals({ direction: 'out' }, {}, c.as('ventes'))).rejects.toThrow('forbidden_role');
  });
});

describe('issued_followup', () => {
  type Follow = {
    inCirculation: { count: number; totalCentimes: number };
    dueSoon: { count: number; totalCentimes: number; items: { instrumentNumber: string; daysUntilDue: number; amountCentimes: number }[] };
    cashedThisMonth: { count: number; totalCentimes: number };
  } | null;
  const follow = (who: UserCtx = c.as('owner')) => val<Follow>(who, 'SELECT app.issued_followup($1) AS v', [day]);

  const paper = (bookId: string, no: string, amount: number, due: string) =>
    val<string>(c.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
      JSON.stringify({
        client_event_id: randomUUID(),
        book_id: bookId,
        payee_name: 'Fournisseur ' + no,
        amount_centimes: amount,
        words_lang: 'fr',
        place: 'Rabat',
        issue_date: '2026-09-01',
        due_date: due,
      }),
    ]);
  const give = (id: string, no: string) => asPin(`SELECT app.instrument_give($1,$2,$3,true,NULL,NULL)`, [randomUUID(), id, no]);
  const book = (kind: string, series: string, first: string, last: string) =>
    val<string>(c.as('owner'), 'SELECT app.instrument_book_create($1::jsonb) AS v', [
      JSON.stringify({ client_event_id: randomUUID(), bank_account_id: account, kind, series, first_number: first, last_number: last }),
    ]);

  it('counts the supplier cheque recorded without a paper, null without supplier_payments.view', async () => {
    expect(await follow()).toMatchObject({ inCirculation: { count: 1, totalCentimes: 500000 }, dueSoon: { count: 0, items: [] }, cashedThisMonth: { count: 0 } });
    expect(await follow(c.as('ventes'))).toBeNull();
  });

  it('counts circulation, due within 3 days and cashed this month, never prepared or cancelled papers', async () => {
    const chq = await book('cheque', 'FU', '0007001', '0007010');
    const lcn = await book('lcn', 'FL', '0000000001', '0000000010');
    const a = await paper(chq, 'A', 100000, plus(2));
    const b = await paper(lcn, 'B', 200000, plus(20));
    const cc = await paper(chq, 'C', 50000, plus(-3));
    await paper(chq, 'D', 70000, plus(1));
    const e = await paper(chq, 'E', 80000, plus(1));
    await give(a, '0007001');
    await give(b, '0000000001');
    await give(cc, '0007002');
    await asPin(`SELECT app.instrument_outcome($1,$2,'cashed',$3::date,NULL,NULL)`, [randomUUID(), cc, day]);
    await t.asUser(c.as('owner'), (q) => q('SELECT app.issued_cancel($1,$2)', [e, 'erreur']));
    const f = (await follow())!;
    expect(f.inCirculation).toEqual({ count: 3, totalCentimes: 800000 }); // A + B + the supplier cheque
    expect(f.dueSoon.count).toBe(1);
    expect(f.dueSoon.totalCentimes).toBe(100000);
    expect(f.dueSoon.items[0]).toMatchObject({ instrumentNumber: '0007001', daysUntilDue: 2, amountCentimes: 100000 });
    expect(f.cashedThisMonth).toEqual({ count: 1, totalCentimes: 50000 });
  });

  it('tracks supplier cheque/LCN outcomes stored on public.payments alongside non-supplier outcomes (#504)', async () => {
    const chq = await book('cheque', 'SUPC', '0008001', '0008020');
    const lcn = await book('lcn', 'SUPL', '0000000101', '0000000120');
    const saveSupplier = (bookId: string, amount: number, due: string) =>
      val<string>(c.as('owner'), 'SELECT app.issued_save($1::jsonb) AS v', [
        JSON.stringify({
          client_event_id: randomUUID(),
          book_id: bookId,
          supplier_id: c.p.supplier,
          amount_centimes: amount,
          words_lang: 'fr',
          place: 'Rabat',
          issue_date: day,
          due_date: due,
        }),
      ]);
    const outcome = (id: string, kind: 'cashed' | 'rejected' | 'cancelled', reason: string | null = null) =>
      asPin(`SELECT app.instrument_outcome($1,$2,$3,$4::date,$5,NULL)`, [randomUUID(), id, kind, day, reason]);

    const base = (await follow())!;

    // Supplier papers (payment_id IS NOT NULL after handover):
    // s1 cheque cashed, s2 LCN rejected, s3 cheque cancelled
    const s1 = await saveSupplier(chq, 110000, plus(1));
    const s2 = await saveSupplier(lcn, 120000, plus(2));
    const s3 = await saveSupplier(chq, 130000, plus(1));
    await give(s1, '0008001');
    await give(s2, '0000000101');
    await give(s3, '0008002');

    // Before outcomes, all 3 supplier papers are in circulation and due soon
    const beforeSupplierOutcomes = (await follow())!;
    expect(beforeSupplierOutcomes.inCirculation).toEqual({
      count: base.inCirculation.count + 3,
      totalCentimes: base.inCirculation.totalCentimes + 360000,
    });
    expect(beforeSupplierOutcomes.dueSoon.count).toBe(base.dueSoon.count + 3);
    expect(beforeSupplierOutcomes.dueSoon.totalCentimes).toBe(base.dueSoon.totalCentimes + 360000);
    expect(beforeSupplierOutcomes.dueSoon.items.map((x) => x.instrumentNumber)).toEqual(
      expect.arrayContaining(['0008001', '0000000101', '0008002']),
    );

    // Record outcomes via app.instrument_outcome -> updates payments.status, leaves issued_instruments.outcome NULL
    await outcome(s1, 'cashed');
    await outcome(s2, 'rejected', 'Provision insuffisante');
    await outcome(s3, 'cancelled');

    const supplierDb = await t.asAdmin((q) =>
      q<{ id: string; payment_id: string | null; outcome: string | null; p_status: string }>(
        `SELECT ii.id, ii.payment_id, ii.outcome, p.status::text AS p_status
           FROM public.issued_instruments ii
           JOIN public.payments p ON p.id = ii.payment_id
          WHERE ii.id = ANY($1::uuid[])`,
        [[s1, s2, s3]],
      ),
    );
    expect(supplierDb.every((r) => r.payment_id !== null && r.outcome === null)).toBe(true);
    expect(Object.fromEntries(supplierDb.map((r) => [r.id, r.p_status]))).toEqual({
      [s1]: 'cleared',
      [s2]: 'bounced',
      [s3]: 'cancelled',
    });

    const afterSupplierOutcomes = (await follow())!;
    expect(afterSupplierOutcomes.inCirculation).toEqual(base.inCirculation);
    expect(afterSupplierOutcomes.dueSoon.count).toBe(base.dueSoon.count);
    expect(afterSupplierOutcomes.dueSoon.totalCentimes).toBe(base.dueSoon.totalCentimes);
    expect(afterSupplierOutcomes.dueSoon.items.map((x) => x.instrumentNumber)).not.toContain('0008001');
    expect(afterSupplierOutcomes.dueSoon.items.map((x) => x.instrumentNumber)).not.toContain('0000000101');
    expect(afterSupplierOutcomes.dueSoon.items.map((x) => x.instrumentNumber)).not.toContain('0008002');
    expect(afterSupplierOutcomes.cashedThisMonth).toEqual({
      count: base.cashedThisMonth.count + 1,
      totalCentimes: base.cashedThisMonth.totalCentimes + 110000,
    });

    // Non-supplier cheques (payment_id IS NULL): cashed, rejected, cancelled still work identically
    const n1 = await paper(chq, 'N1', 140000, plus(1));
    const n2 = await paper(chq, 'N2', 150000, plus(2));
    const n3 = await paper(chq, 'N3', 160000, plus(2));
    await give(n1, '0008003');
    await give(n2, '0008004');
    await give(n3, '0008005');
    await outcome(n1, 'cashed');
    await outcome(n2, 'rejected', 'Signature non conforme');
    await outcome(n3, 'cancelled');

    const afterNonSupplier = (await follow())!;
    expect(afterNonSupplier.inCirculation).toEqual(base.inCirculation);
    expect(afterNonSupplier.dueSoon.count).toBe(base.dueSoon.count);
    expect(afterNonSupplier.dueSoon.totalCentimes).toBe(base.dueSoon.totalCentimes);
    expect(afterNonSupplier.cashedThisMonth).toEqual({
      count: base.cashedThisMonth.count + 2,
      totalCentimes: base.cashedThisMonth.totalCentimes + 250000,
    });
  });

  it('writes nothing: payment and issued states are unchanged by the reads', async () => {
    const snap = async () =>
      t.asAdmin((q) =>
        q<{ s: string }>(
          `SELECT (SELECT string_agg(id::text || status::text, ',' ORDER BY id) FROM payments) || '|' ||
                  (SELECT string_agg(id::text || state || coalesce(outcome, ''), ',' ORDER BY id) FROM issued_instruments) AS s`,
        ),
      );
    const before = await snap();
    await rows(c.as('finance'), { direction: 'in' });
    await follow();
    expect(await snap()).toEqual(before);
  });
});

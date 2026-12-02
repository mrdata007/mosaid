import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import type { Role } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
let singleCo: InvoicingCo;
let multiCo: InvoicingCo;

const qUser = <T = Record<string, unknown>>(c: InvoicingCo, sql: string, args: unknown[] = [], role: Role = 'owner') =>
  t.asUser(c.as(role), (q) => q<T>(sql, args));

const wrapped = 'test:' + Buffer.alloc(60, 65).toString('base64');
const encrypted = Buffer.concat([Buffer.from('MSDRV1\0\0'), Buffer.alloc(56, 70)]);
const fingerprint = () => randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');

async function addKey(c: InvoicingCo): Promise<string> {
  const keyId = randomUUID();
  await t.asAdmin((q) =>
    q('INSERT INTO public.company_file_keys (id, company_id, wrapped_key) VALUES ($1, $2, $3)', [keyId, c.co.companyId, wrapped]),
  );
  return keyId;
}

async function addBankAccount(c: InvoicingCo, keyId: string, label: string, bankName = 'Banque Fictive', last4 = '1234'): Promise<string> {
  const id = randomUUID();
  await qUser(
    c,
    'SELECT app.bank_account_add_once($1, $2, $3, $4, $5, $6, $7, $8)',
    [randomUUID(), id, label, bankName, keyId, encrypted, last4, fingerprint()],
  );
  return id;
}

async function activateLedger(c: InvoicingCo, booksStart = '2026-01-01'): Promise<void> {
  await qUser(c, 'SELECT app.ledger_activate_once($1, $2::date, true)', [randomUUID(), booksStart]);
}

async function entrySummary(c: InvoicingCo, sourceType: string, sourceId: string) {
  return t.asAdmin((q) =>
    q<{ event: string; journal: string; side: string; code: string; amount: string }>(
      `SELECT e.source_event AS event, j.code AS journal,
              CASE WHEN l.debit_centimes > 0 THEN 'Dr' ELSE 'Cr' END AS side,
              a.code, greatest(l.debit_centimes, l.credit_centimes)::text AS amount
         FROM public.ledger_entries e
         JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
         JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
         JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
        WHERE e.company_id = $1 AND e.source_type = $2 AND e.source_id = $3
        ORDER BY e.seq, l.line_no`,
      [c.co.companyId, sourceType, sourceId],
    ),
  );
}

beforeAll(async () => {
  t = await createTestDb();
  singleCo = await seedInvoicing(t, 'Entreprise Mono Banque');
  multiCo = await seedInvoicing(t, 'Entreprise Multi Banques');
}, 300_000);

afterAll(async () => {
  await t?.db.close();
});

describe('W4-5 per-bank-account ledger sub-accounts and journals', () => {
  it('single-account company remains unchanged on 5141 and journal BQ', async () => {
    const keyId = await addKey(singleCo);
    const bank1 = await addBankAccount(singleCo, keyId, 'Compte Unique', 'Banque A', '1111');
    await activateLedger(singleCo, '2026-01-01');

    // No 5141x sub-accounts or BQn journals provisioned for 1 bank account.
    const subs = await t.asAdmin((q) =>
      q<{ code: string }>(`SELECT code FROM public.ledger_accounts WHERE company_id = $1 AND code LIKE '5141%' ORDER BY code`, [
        singleCo.co.companyId,
      ]),
    );
    expect(subs.map((r) => r.code)).toEqual(['5141', '51419']);

    const journals = await t.asAdmin((q) =>
      q<{ code: string }>(`SELECT code FROM public.ledger_journals WHERE company_id = $1 AND code LIKE 'BQ%' ORDER BY code`, [
        singleCo.co.companyId,
      ]),
    );
    expect(journals.map((r) => r.code)).toEqual(['BQ']);

    const payRes = await qUser<{ id: string }>(
      singleCo,
      `SELECT app.record_customer_payment_once($1, $2, 'transfer'::app.payment_method, 40000, '2026-02-10'::date, '{}'::jsonb, NULL, '[]'::jsonb, $3)::text AS id`,
      [randomUUID(), singleCo.p.customer, bank1],
    );
    const lines = await entrySummary(singleCo, 'payment', payRes[0]!.id);
    expect(lines.map((l) => `${l.journal} ${l.side} ${l.code} ${l.amount}`)).toEqual([
      'BQ Dr 5141 40000',
      'BQ Cr 3421 40000',
    ]);

    const recon = await qUser<{ r: { accounts: { bankAccountId: string; accountCode: string; journalCode: string; ledgerBalanceCentimes: string }[]; total: { ledgerBalanceCentimes: string } } }>(
      singleCo,
      `SELECT app.ledger_bank_reconciliation('2026-02-28'::date) AS r`,
    );
    expect(recon[0]!.r.accounts).toHaveLength(1);
    expect(recon[0]!.r.accounts[0]).toMatchObject({
      bankAccountId: bank1,
      accountCode: '5141',
      journalCode: 'BQ',
      ledgerBalanceCentimes: '40000',
    });
    expect(recon[0]!.r.total.ledgerBalanceCentimes).toBe('40000');

    const badChecks = await qUser<{ code: string; diff_centimes: string }>(
      singleCo,
      `SELECT code, diff_centimes::text FROM app.ledger_checks('2026-02-28'::date) WHERE blocking AND diff_centimes <> 0`,
    );
    expect(badChecks).toEqual([]);
  });

  it('preserves 5141 history when adding a second bank, routes postings per bank, keeps reversals on same sub-account, and reports per account and total', async () => {
    const keyId = await addKey(multiCo);
    const bank1 = await addBankAccount(multiCo, keyId, 'Attijari Principal', 'Attijariwafa bank', '1111');
    await activateLedger(multiCo, '2026-01-01');

    // Legacy payment posted while still single-account -> sits on 5141 / BQ.
    const legacyPay = (
      await qUser<{ id: string }>(
        multiCo,
        `SELECT app.record_customer_payment_once($1, $2, 'transfer'::app.payment_method, 25000, '2026-01-15'::date, '{}'::jsonb, NULL, '[]'::jsonb, $3)::text AS id`,
        [randomUUID(), multiCo.p.customer, bank1],
      )
    )[0]!.id;
    expect((await entrySummary(multiCo, 'payment', legacyPay)).map((l) => `${l.journal} ${l.side} ${l.code}`)).toEqual([
      'BQ Dr 5141',
      'BQ Cr 3421',
    ]);

    // Adding a second bank account automatically provisions 51411/BQ1 (bank1) and 51412/BQ2 (bank2).
    const bank2 = await addBankAccount(multiCo, keyId, 'BMCE Secondaire', 'BMCE Bank', '2222');

    const bqJournals = await t.asAdmin((q) =>
      q<{ code: string; bank_account_id: string | null }>(
        `SELECT code, bank_account_id::text FROM public.ledger_journals WHERE company_id = $1 AND code LIKE 'BQ%' ORDER BY code`,
        [multiCo.co.companyId],
      ),
    );
    expect(bqJournals).toEqual([
      { code: 'BQ', bank_account_id: null },
      { code: 'BQ1', bank_account_id: bank1 },
      { code: 'BQ2', bank_account_id: bank2 },
    ]);

    const subAccounts = await t.asAdmin((q) =>
      q<{ id: string; code: string; name: string }>(
        `SELECT id::text, code, name FROM public.ledger_accounts WHERE company_id = $1 AND code LIKE '5141%' ORDER BY code`,
        [multiCo.co.companyId],
      ),
    );
    expect(subAccounts.map((a) => a.code)).toEqual(['5141', '51411', '51412', '51419']);

    // Customer & supplier payments on bank1 and bank2.
    const custB1 = (
      await qUser<{ id: string }>(
        multiCo,
        `SELECT app.record_customer_payment_once($1, $2, 'transfer'::app.payment_method, 100000, '2026-02-01'::date, '{}'::jsonb, NULL, '[]'::jsonb, $3)::text AS id`,
        [randomUUID(), multiCo.p.customer, bank1],
      )
    )[0]!.id;
    const custB2 = (
      await qUser<{ id: string }>(
        multiCo,
        `SELECT app.record_customer_payment_once($1, $2, 'transfer'::app.payment_method, 60000, '2026-02-02'::date, '{}'::jsonb, NULL, '[]'::jsonb, $3)::text AS id`,
        [randomUUID(), multiCo.p.customer, bank2],
      )
    )[0]!.id;
    const supB2 = (
      await qUser<{ id: string }>(
        multiCo,
        `SELECT app.record_supplier_payment_once($1, $2, 'transfer'::app.payment_method, 15000, '2026-02-03'::date, '{}'::jsonb, NULL, '[]'::jsonb, $3)::text AS id`,
        [randomUUID(), multiCo.p.supplier, bank2],
      )
    )[0]!.id;

    expect((await entrySummary(multiCo, 'payment', custB1)).map((l) => `${l.journal} ${l.side} ${l.code} ${l.amount}`)).toEqual([
      'BQ1 Dr 51411 100000',
      'BQ1 Cr 3421 100000',
    ]);
    expect((await entrySummary(multiCo, 'payment', custB2)).map((l) => `${l.journal} ${l.side} ${l.code} ${l.amount}`)).toEqual([
      'BQ2 Dr 51412 60000',
      'BQ2 Cr 3421 60000',
    ]);
    expect((await entrySummary(multiCo, 'payment', supB2)).map((l) => `${l.journal} ${l.side} ${l.code} ${l.amount}`)).toEqual([
      'BQ2 Dr 4411 15000',
      'BQ2 Cr 51412 15000',
    ]);

    // Cheque received without preset bank -> deposit slip to bank2 -> statement clearance on bank2 -> bounce reversal stays on 51412 / BQ2!
    const chq = (
      await qUser<{ id: string }>(
        multiCo,
        `SELECT app.record_customer_payment_once($1, $2, 'cheque'::app.payment_method, 20000, '2026-02-04'::date, '{"number":"CHQ-B2"}'::jsonb, NULL, '[]'::jsonb)::text AS id`,
        [randomUUID(), multiCo.p.customer],
      )
    )[0]!.id;
    const slip = (
      await qUser<{ id: string }>(
        multiCo,
        `SELECT app.save_bank_deposit($1::jsonb)::text AS id`,
        [JSON.stringify({ bank_account_id: bank2, payment_ids: [chq] })],
      )
    )[0]!.id;
    await qUser(multiCo, `SELECT app.bank_deposit_done_once($1, $2, '2026-02-05'::date)`, [randomUUID(), slip]);

    // Statement on bank1 and bank2.
    const stmtB1 = (
      await qUser<{ id: string }>(
        multiCo,
        `SELECT app.bank_statement_grid_once($1, $2, '2026-02-01'::date, '2026-02-28'::date, 0, 100000, $3::jsonb, $4)::text AS id`,
        [randomUUID(), bank1, JSON.stringify([['2026-02-01', 'Virement Client', 100000, 100000]]), fingerprint()],
      )
    )[0]!.id;
    const lineB1 = (
      await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM public.bank_statement_lines WHERE statement_id = $1`, [stmtB1]))
    )[0]!.id;

    // Deposit on bank2 must NOT appear as a proposal on bank1's statement line (same amount 20000 would match if unfiltered, here check deposit guard too).
    const stmtB2 = (
      await qUser<{ id: string }>(
        multiCo,
        `SELECT app.bank_statement_grid_once($1, $2, '2026-02-01'::date, '2026-02-28'::date, 0, 65000, $3::jsonb, $4)::text AS id`,
        [
          randomUUID(),
          bank2,
          JSON.stringify([
            ['2026-02-02', 'Vir Client B2', 60000, 60000],
            ['2026-02-03', 'Vir Fournisseur B2', -15000, 45000],
            ['2026-02-06', 'Remise CHQ-B2', 20000, 65000],
          ]),
          fingerprint(),
        ],
      )
    )[0]!.id;
    const linesB2 = await t.asAdmin((q) =>
      q<{ id: string; line_no: number }>(`SELECT id::text, line_no FROM public.bank_statement_lines WHERE statement_id = $1 ORDER BY line_no`, [stmtB2]),
    );
    await expect(qUser(multiCo, `SELECT app.bank_proposals($1)`, [linesB2[2]!.id])).rejects.toThrow();
    const propsB2Remise = await qUser<{ target_kind: string; target_id: string }>(
      multiCo,
      `SELECT target_kind, target_id::text FROM app.bank_line_choices($1)`,
      [linesB2[2]!.id],
    );
    expect(propsB2Remise.some((p) => p.target_kind === 'deposit' && p.target_id === slip)).toBe(true);

    // Cross-bank confirmation fails; same-bank deposit clearance succeeds on 51412 / BQ2!
    await expect(
      qUser(multiCo, `SELECT app.bank_confirm_once($1, $2, $3::jsonb)`, [
        randomUUID(),
        lineB1,
        JSON.stringify([{ kind: 'deposit', id: slip, amount: 20000, action: 'clear' }]),
      ]),
    ).rejects.toThrow();

    await qUser(multiCo, `SELECT app.bank_confirm_once($1, $2, $3::jsonb)`, [
      randomUUID(),
      linesB2[2]!.id,
      JSON.stringify([{ kind: 'deposit', id: slip, amount: 20000, action: 'clear' }]),
    ]);

    const chqSeqs = (
      await t.asAdmin((q) => q<{ seq: number }>(`SELECT seq FROM public.payment_status_history WHERE payment_id = $1 ORDER BY seq`, [chq]))
    ).map((r) => r.seq);
    expect((await entrySummary(multiCo, 'payment', chq)).map((l) => `${l.event} ${l.journal} ${l.side} ${l.code} ${l.amount}`)).toEqual([
      `status:${chqSeqs[0]} BQ Dr 51111 20000`,
      `status:${chqSeqs[0]} BQ Cr 3421 20000`,
      `status:${chqSeqs[1]} BQ2 Dr 51112 20000`,
      `status:${chqSeqs[1]} BQ2 Cr 51111 20000`,
      `status:${chqSeqs[2]} BQ2 Dr 51412 20000`,
      `status:${chqSeqs[2]} BQ2 Cr 51112 20000`,
    ]);

    // Bounce that cheque on B2 -> reverses 51412 on BQ2!
    await qUser(multiCo, `SELECT app.set_payment_status_once($1, $2, 'in', 'bounced'::app.payment_status, '2026-02-07'::date)`, [
      randomUUID(),
      chq,
    ]);
    const chqHist = await t.asAdmin((q) =>
      q<{ seq: number }>(`SELECT seq FROM public.payment_status_history WHERE payment_id = $1 ORDER BY seq`, [chq]),
    );
    const bounceLines = (await entrySummary(multiCo, 'payment', chq)).filter((l) => l.event === `status:${chqHist[3]!.seq}`);
    expect(bounceLines.map((l) => `${l.journal} ${l.side} ${l.code} ${l.amount}`)).toEqual([
      'BQ2 Dr 3421 20000',
      'BQ2 Cr 51412 20000',
    ]);

    // Cancelling the legacy payment stays on 5141 and BQ!
    await qUser(multiCo, `SELECT app.set_payment_status_once($1, $2, 'in', 'cancelled'::app.payment_status, '2026-02-08'::date)`, [
      randomUUID(),
      legacyPay,
    ]);
    const legacyHist = await t.asAdmin((q) =>
      q<{ seq: number }>(`SELECT seq FROM public.payment_status_history WHERE payment_id = $1 ORDER BY seq`, [legacyPay]),
    );
    const legacyCancel = (await entrySummary(multiCo, 'payment', legacyPay)).filter((l) => l.event === `status:${legacyHist[1]!.seq}`);
    expect(legacyCancel.map((l) => `${l.journal} ${l.side} ${l.code} ${l.amount}`)).toEqual([
      'BQ Dr 3421 25000',
      'BQ Cr 5141 25000',
    ]);

    // Bank expense + cancel on bank1 stays on 51411 / BQ1.
    const acc6145 = (
      await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM public.ledger_accounts WHERE company_id = $1 AND code = '6145'`, [multiCo.co.companyId]))
    )[0]!.id;
    const catId = (await t.asAdmin((q) => q<{ id: string }>(`INSERT INTO public.expense_categories (company_id, name, icon) VALUES ($1, 'Frais Banque', 'receipt') RETURNING id::text`, [multiCo.co.companyId])))[0]!.id;
    await qUser(multiCo, `SELECT app.save_ledger_rule('expense_default', 'expense_category', $1, NULL, $2, true)`, [catId, acc6145]);
    const expId = (
      await qUser<{ id: string }>(multiCo, `SELECT app.propose_expense($1, 'ticket.jpg', NULL, '{"total_centimes": 5000}'::jsonb)::text AS id`, [randomUUID()], 'driver')
    )[0]!.id;
    await qUser(multiCo, `SELECT app.confirm_expense_once($1, $2, $3::jsonb)`, [
      randomUUID(),
      expId,
      JSON.stringify({ total_centimes: 5000, vat_centimes: 0, expense_date: '2026-02-09', paid_from: 'bank', bank_account_id: bank1, category_id: catId }),
    ]);
    await qUser(multiCo, `SELECT app.cancel_expense_once($1, $2, 'Erreur de saisie')`, [randomUUID(), expId]);
    expect((await entrySummary(multiCo, 'expense', expId)).map((l) => `${l.event} ${l.journal} ${l.side} ${l.code} ${l.amount}`)).toEqual([
      'confirm BQ1 Dr 6145 5000',
      'confirm BQ1 Cr 51411 5000',
      'cancel BQ1 Cr 6145 5000',
      'cancel BQ1 Dr 51411 5000',
    ]);

    // Cash movement to_bank on bank2 hits 51412!
    const regId = (await qUser<{ id: string }>(multiCo, `SELECT app.create_cash_register('Caisse Principale')::text AS id`))[0]!.id;
    await qUser(multiCo, `SELECT app.post_cash_movement_once($1, $2, 'opening', 50000, '2026-02-01'::date, NULL)`, [randomUUID(), regId]);
    const mvId = (
      await qUser<{ id: string }>(multiCo, `SELECT app.post_cash_movement_once($1, $2, 'to_bank', 10000, '2026-02-10'::date, 'Versement B2', $3)::text AS id`, [randomUUID(), regId, bank2])
    )[0]!.id;
    expect((await entrySummary(multiCo, 'cash_movement', mvId)).map((l) => `${l.journal} ${l.side} ${l.code} ${l.amount}`)).toEqual([
      'CS Dr 51412 10000',
      'CS Cr 5161 10000',
    ]);

    // Trial balance per account (level NULL) and level-4 rollup (level 4):
    // cancel_expense_once posts at app.today() (> 2026-02-28), so as of 2026-02-28:
    //   5141 = 0 (25000 - 25000); 51411 = 95000 (100000 - 5000); 51412 = 55000. Total = 150000.
    // As of today (including cancel): 51411 = 100000, 51412 = 55000, total = 155000.
    const today = (await qUser<{ d: string }>(multiCo, `SELECT app.today()::text AS d`))[0]!.d;

    const tbDetail = await qUser<{ account_code: string; closing_debit: string; closing_credit: string }>(
      multiCo,
      `SELECT account_code, closing_debit::text, closing_credit::text FROM app.ledger_trial_balance('2026-01-01'::date, $1::date, NULL) WHERE account_code LIKE '5141%' ORDER BY account_code`,
      [today],
    );
    expect(tbDetail.filter((r) => r.closing_debit !== '0' || r.closing_credit !== '0')).toEqual([
      { account_code: '51411', closing_debit: '100000', closing_credit: '0' },
      { account_code: '51412', closing_debit: '55000', closing_credit: '0' },
    ]);

    const tbL4 = await qUser<{ account_code: string; closing_debit: string; closing_credit: string }>(
      multiCo,
      `SELECT account_code, closing_debit::text, closing_credit::text FROM app.ledger_trial_balance('2026-01-01'::date, $1::date, 4) WHERE account_code = '5141'`,
      [today],
    );
    expect(tbL4).toEqual([{ account_code: '5141', closing_debit: '155000', closing_credit: '0' }]);

    // Grand livre: per bank account and in total.
    const glB1 = await qUser<{ account_code: string; closing_balance_centimes: string }>(
      multiCo,
      `SELECT account_code, closing_balance_centimes::text FROM app.ledger_bank_lines($1, '2026-01-01'::date, $2::date)`,
      [bank1, today],
    );
    expect(glB1.every((r) => r.account_code === '51411' || r.account_code === '5141')).toBe(true);
    expect(glB1.some((r) => r.account_code === '51411')).toBe(true);
    expect(glB1[0]!.closing_balance_centimes).toBe('100000');

    const glAll = await qUser<{ closing_balance_centimes: string }>(
      multiCo,
      `SELECT closing_balance_centimes::text FROM app.ledger_bank_lines(NULL, '2026-01-01'::date, $1::date)`,
      [today],
    );
    expect(glAll[0]!.closing_balance_centimes).toBe('155000');

    // Typed bank balances per account -> bank_vs_typed checks per bank & total.
    await qUser(multiCo, `SELECT app.set_bank_balance_once($1, $2::date, 100000, $3)`, [randomUUID(), today, bank1]);
    await qUser(multiCo, `SELECT app.set_bank_balance_once($1, $2::date, 55000, $3)`, [randomUUID(), today, bank2]);

    const recon = await qUser<{ r: { accounts: { bankAccountId: string | null; accountCode: string; ledgerBalanceCentimes: string; statementBalanceCentimes: string | null; typedBalanceCentimes: string | null }[]; total: { ledgerBalanceCentimes: string; statementBalanceCentimes: string; typedBalanceCentimes: string; varianceCentimes: string } } }>(
      multiCo,
      `SELECT app.ledger_bank_reconciliation($1::date) AS r`,
      [today],
    );
    const byId = new Map(recon[0]!.r.accounts.map((a) => [a.bankAccountId, a]));
    expect(byId.get(bank1)).toMatchObject({ accountCode: '51411', ledgerBalanceCentimes: '100000', statementBalanceCentimes: '100000', typedBalanceCentimes: '100000' });
    expect(byId.get(bank2)).toMatchObject({ accountCode: '51412', ledgerBalanceCentimes: '55000', statementBalanceCentimes: '65000', typedBalanceCentimes: '55000' });
    expect(recon[0]!.r.total).toMatchObject({
      ledgerBalanceCentimes: '155000',
      statementBalanceCentimes: '165000',
      typedBalanceCentimes: '155000',
      varianceCentimes: '-10000',
    });

    const checks = await qUser<{ code: string; diff_centimes: string; blocking: boolean }>(
      multiCo,
      `SELECT code, diff_centimes::text, blocking FROM app.ledger_checks($1::date)`,
      [today],
    );
    expect(checks.filter((c) => c.blocking && c.diff_centimes !== '0')).toEqual([]);
    expect(checks.find((c) => c.code === `bank_vs_typed:${bank1}`)?.diff_centimes).toBe('0');
    expect(checks.find((c) => c.code === `bank_vs_typed:${bank2}`)?.diff_centimes).toBe('0');
    expect(checks.find((c) => c.code === 'bank_vs_typed')?.diff_centimes).toBe('0');

    // Manual entry on BQ1 + reversal stays on BQ1 and 51411; ledger_entries_list cursor pagination works across BQ*.
    const feeEntry = (
      await qUser<{ id: string }>(
        multiCo,
        `SELECT app.post_ledger_entry_once($1, 'BQ1', '2026-02-11'::date, 'Frais tenue de compte', NULL, $2::jsonb, NULL)::text AS id`,
        [
          randomUUID(),
          JSON.stringify([
            { account: '6147', debit: 3000 },
            { account: '51411', credit: 3000 },
          ]),
        ],
      )
    )[0]!.id;
    const revFee = (
      await qUser<{ id: string }>(
        multiCo,
        `SELECT app.reverse_ledger_entry_once($1, $2, '2026-02-12'::date, 'Extourne frais') AS id`,
        [randomUUID(), feeEntry],
      )
    )[0]!.id;
    const revDetail = await qUser<{ e: { journal: string; lines: { account_code: string; debit_centimes: number; credit_centimes: number }[] } }>(
      multiCo,
      `SELECT app.ledger_entry($1) AS e`,
      [revFee],
    );
    expect(revDetail[0]!.e.journal).toBe('BQ1');
    expect(revDetail[0]!.e.lines.map((l) => `${l.account_code} ${l.debit_centimes}/${l.credit_centimes}`)).toEqual([
      '6147 0/3000',
      '51411 3000/0',
    ]);

    const page1 = await qUser<{ row_cursor: string; journal: string }>(
      multiCo,
      `SELECT row_cursor, journal FROM app.ledger_entries_list(NULL, '2026-01-01'::date, $1::date, NULL, 3)`,
      [today],
    );
    expect(page1).toHaveLength(3);
    const page2 = await qUser<{ row_cursor: string; journal: string }>(
      multiCo,
      `SELECT row_cursor, journal FROM app.ledger_entries_list(NULL, '2026-01-01'::date, $1::date, $2, 20)`,
      [today, page1[2]!.row_cursor],
    );
    expect(page2.length).toBeGreaterThan(0);

    // Accountant can remap 'bank' rule for a bank_account when its balance is not blocked (create a fresh 5141 sub-account).
    const bank1AccId = subAccounts.find((a) => a.code === '51411')!.id;
    const customSubId = (
      await qUser<{ id: string }>(
        multiCo,
        `SELECT app.save_ledger_account(NULL, '{"code":"514188","name":"Banque Attijari Bis"}'::jsonb)::text AS id`,
      )
    )[0]!.id;
    await qUser(multiCo, `SELECT app.save_ledger_rule('bank', 'bank_account', $1, NULL, $2, true)`, [bank1, customSubId]);
    // Restore back to 51411.
    await qUser(multiCo, `SELECT app.save_ledger_rule('bank', 'bank_account', $1, NULL, $2, true)`, [bank1, bank1AccId]);

    // Confirm an expense on bank2, deactivate bank2 -> new postings to bank2 fail,
    // while 51412 stays active and cancelling the confirmed expense still reverses onto 51412 / BQ2.
    const expB2 = (
      await qUser<{ id: string }>(multiCo, `SELECT app.propose_expense($1, 'ticket-b2.jpg', NULL, '{"total_centimes": 4000}'::jsonb)::text AS id`, [randomUUID()], 'driver')
    )[0]!.id;
    await qUser(multiCo, `SELECT app.confirm_expense_once($1, $2, $3::jsonb)`, [
      randomUUID(),
      expB2,
      JSON.stringify({ total_centimes: 4000, vat_centimes: 0, expense_date: '2026-02-13', paid_from: 'bank', bank_account_id: bank2, category_id: catId }),
    ]);
    await qUser(multiCo, `SELECT app.bank_account_deactivate_once($1, $2)`, [randomUUID(), bank2]);
    await expect(
      qUser(
        multiCo,
        `SELECT app.record_customer_payment_once($1, $2, 'transfer'::app.payment_method, 1000, '2026-02-14'::date, '{}'::jsonb, NULL, '[]'::jsonb, $3)`,
        [randomUUID(), multiCo.p.customer, bank2],
      ),
    ).rejects.toThrow();
    await qUser(multiCo, `SELECT app.cancel_expense_once($1, $2, 'Annulation après clôture compte')`, [randomUUID(), expB2]);
    expect((await entrySummary(multiCo, 'expense', expB2)).map((l) => `${l.event} ${l.journal} ${l.side} ${l.code} ${l.amount}`)).toEqual([
      'confirm BQ2 Dr 6145 4000',
      'confirm BQ2 Cr 51412 4000',
      'cancel BQ2 Cr 6145 4000',
      'cancel BQ2 Dr 51412 4000',
    ]);

    // Provisioning 9th+ accounts never overwrites technical 51419.
    for (let i = 3; i <= 10; i++) {
      await addBankAccount(multiCo, keyId, `Banque ${i}`, 'Autre Banque', String(3000 + i));
    }
    const all5141 = await t.asAdmin((q) =>
      q<{ code: string; technical: boolean }>(
        `SELECT code, technical FROM public.ledger_accounts WHERE company_id = $1 AND code LIKE '5141%' ORDER BY code`,
        [multiCo.co.companyId],
      ),
    );
    expect(all5141.find((a) => a.code === '51419')?.technical).toBe(true);
    expect(all5141.some((a) => a.code === '514110')).toBe(true);
  });

  it('preserves 1035 payroll hooks: covered_by_pay_run cash skip, 5141x exclusion in AI year-close hiding, and AI bank_vs_typed suppression', async () => {
    const regId = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`SELECT id::text AS id FROM public.cash_registers WHERE company_id = $1 ORDER BY created_at LIMIT 1`, [multiCo.co.companyId]),
      )
    )[0]!.id;

    // 1. 1035 _ledger_lines_cash_movement: payroll_advance and payroll_wage cash movements skip as covered_by_pay_run.
    const [advMove] = await t.asAdmin((q) =>
      q<{ id: string }>(
        `INSERT INTO public.cash_movements (company_id, register_id, kind, amount_centimes, occurred_on, source_type, source_id, note, created_by)
         VALUES ($1, $2, 'payroll_advance', -1000, '2026-02-15'::date, 'payroll_advance', $3, 'Avance test', $4)
         RETURNING id::text AS id`,
        [multiCo.co.companyId, regId, randomUUID(), multiCo.co.userIds.owner],
      ),
    );
    const [wageMove] = await t.asAdmin((q) =>
      q<{ id: string }>(
        `INSERT INTO public.cash_movements (company_id, register_id, kind, amount_centimes, occurred_on, source_type, source_id, note, created_by)
         VALUES ($1, $2, 'payroll_wage', -2000, '2026-02-15'::date, 'payroll_payment', $3, 'Salaire test', $4)
         RETURNING id::text AS id`,
        [multiCo.co.companyId, regId, randomUUID(), multiCo.co.userIds.owner],
      ),
    );
    const advSkip = await t.asAdmin((q) => q<{ v: { skip: string } }>(`SELECT app._ledger_lines_cash_movement($1) AS v`, [advMove!.id]));
    const wageSkip = await t.asAdmin((q) => q<{ v: { skip: string } }>(`SELECT app._ledger_lines_cash_movement($1) AS v`, [wageMove!.id]));
    expect(advSkip[0]!.v).toEqual({ skip: 'covered_by_pay_run' });
    expect(wageSkip[0]!.v).toEqual({ skip: 'covered_by_pay_run' });

    // 2. 1035 _ledger_ai_hidden_entries widened for 5141x: a pay_run entry crediting a 5141x sub-account must NOT
    // cause a year-close carry_forward entry touching that 5141x sub-account to be hidden from AI.
    const [acc51411] = await t.asAdmin((q) =>
      q<{ id: string }>(`SELECT id::text AS id FROM public.ledger_accounts WHERE company_id = $1 AND code = '51411'`, [multiCo.co.companyId]),
    );
    const [acc6171] = await t.asAdmin((q) =>
      q<{ id: string }>(`SELECT id::text AS id FROM public.ledger_accounts WHERE company_id = $1 AND code = '6171'`, [multiCo.co.companyId]),
    );
    const [acc1111] = await t.asAdmin((q) =>
      q<{ id: string }>(`SELECT id::text AS id FROM public.ledger_accounts WHERE company_id = $1 AND code = '1111'`, [multiCo.co.companyId]),
    );
    const [jOd] = await t.asAdmin((q) =>
      q<{ id: string }>(`SELECT id::text AS id FROM public.ledger_journals WHERE company_id = $1 AND code = 'OD'`, [multiCo.co.companyId]),
    );
    const [jAn] = await t.asAdmin((q) =>
      q<{ id: string }>(`SELECT id::text AS id FROM public.ledger_journals WHERE company_id = $1 AND code = 'AN'`, [multiCo.co.companyId]),
    );

    const hiddenProbe = await t.asAdmin(async (q) => {
      await q('BEGIN');
      try {
        // Insert a synthetic pay_run entry crediting 51411 + a carry_forward entry touching 51411 & 1111 (non-payroll).
        const [payEntry] = await q<{ id: string }>(
          `INSERT INTO public.ledger_entries (company_id, journal_id, entry_date, doc_date, label, origin, source_type, source_id, source_event, total_centimes)
           VALUES ($1, $2, '2026-02-15', '2026-02-15', 'Règlement paie 51411', 'auto', 'pay_run', $3, 'pay', 5000)
           RETURNING id::text AS id`,
          [multiCo.co.companyId, jOd!.id, randomUUID()],
        );
        await q(
          `INSERT INTO public.ledger_lines (company_id, entry_id, line_no, entry_date, account_id, debit_centimes, credit_centimes, label)
           VALUES ($1, $2, 1, '2026-02-15', $3, 5000, 0, 'Salaires'), ($1, $2, 2, '2026-02-15', $4, 0, 5000, 'Banque 51411')`,
          [multiCo.co.companyId, payEntry!.id, acc6171!.id, acc51411!.id],
        );
        const [anEntry] = await q<{ id: string }>(
          `INSERT INTO public.ledger_entries (company_id, journal_id, entry_date, doc_date, label, origin, source_type, source_id, source_event, total_centimes)
           VALUES ($1, $2, '2026-02-15', '2026-02-15', 'À-nouveaux banque 51411', 'carry_forward', 'year_close', $3, 'carry', 5000)
           RETURNING id::text AS id`,
          [multiCo.co.companyId, jAn!.id, randomUUID()],
        );
        await q(
          `INSERT INTO public.ledger_lines (company_id, entry_id, line_no, entry_date, account_id, debit_centimes, credit_centimes, label)
           VALUES ($1, $2, 1, '2026-02-15', $3, 5000, 0, 'Banque 51411'), ($1, $2, 2, '2026-02-15', $4, 0, 5000, 'Capital')`,
          [multiCo.co.companyId, anEntry!.id, acc51411!.id, acc1111!.id],
        );
        // Simulate AI channel + user context and check hidden list.
        await q(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true), set_config('app.ai_channel', '1', true)`, [
          multiCo.co.companyId,
          multiCo.co.userIds.owner,
        ]);
        const [res] = await q<{ h: string[] }>(`SELECT app._ledger_ai_hidden_entries($1)::text[] AS h`, [multiCo.co.companyId]);

        // 3. 1035 _ledger_checks_treasury: with a settlement event present, AI channel suppresses BOTH bank_vs_typed:<id> and bank_vs_typed.
        const checksBefore = await q<{ code: string }>(`SELECT code FROM app._ledger_checks_treasury(NULL)`);
        await q(
          `INSERT INTO public.ledger_payroll_settlement_events (company_id, source_id, source_event, kind, event_date, journal_code, label, lines, total_centimes)
           VALUES ($1, $2, 'pay', 'wages', '2026-02-15'::date, 'BQ', 'Paie', '[{},{}]'::jsonb, 5000)`,
          [multiCo.co.companyId, randomUUID()],
        );
        const checksAiWithSettlement = await q<{ code: string }>(`SELECT code FROM app._ledger_checks_treasury(NULL)`);
        await q(`SELECT set_config('app.ai_channel', '', true)`);
        const checksHumanWithSettlement = await q<{ code: string }>(`SELECT code FROM app._ledger_checks_treasury(NULL)`);
        await q('ROLLBACK');
        return {
          payEntryId: payEntry!.id,
          anEntryId: anEntry!.id,
          hidden: res!.h,
          beforeCodes: checksBefore.map((r) => r.code),
          aiCodes: checksAiWithSettlement.map((r) => r.code),
          humanCodes: checksHumanWithSettlement.map((r) => r.code),
        };
      } catch (err) {
        await q('ROLLBACK');
        throw err;
      }
    });

    expect(hiddenProbe.hidden).toContain(hiddenProbe.payEntryId);
    expect(hiddenProbe.hidden).not.toContain(hiddenProbe.anEntryId);
    expect(hiddenProbe.beforeCodes.some((c) => c.startsWith('bank_vs_typed'))).toBe(true);
    expect(hiddenProbe.aiCodes.filter((c) => c.startsWith('bank_vs_typed'))).toEqual([]);
    expect(hiddenProbe.humanCodes.some((c) => c === 'bank_vs_typed')).toBe(true);
    expect(hiddenProbe.humanCodes.some((c) => c.startsWith('bank_vs_typed:'))).toBe(true);
  });

  it('routes payroll transfers (pay-run payment, salary advance, occasional payment) from bank 2 to Cr 51412 on BQ2', async () => {
    const ctx = await seedInvoicing(t, 'Paie Multi Banque SARL');
    await qUser(ctx, `SELECT app.set_payroll_enabled(true)`);
    await t.asAdmin(async (x) => {
      await x(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable Test', '2026-11-30T09:00:00Z', 'Validation Test')
                 FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`);
    });
    const keyId = await addKey(ctx);
    const bank1 = await addBankAccount(ctx, keyId, 'Attijari Paie', 'Attijariwafa', '4101');
    const bank2 = await addBankAccount(ctx, keyId, 'CIH Paie', 'CIH Bank', '4102');
    await activateLedger(ctx, '2026-01-01');

    // Seed employee + posted 2026-01 pay run.
    const [empRow] = await t.asAdmin((x) =>
      x<{ id: string }>(
        `INSERT INTO public.employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on, active)
         VALUES ($1, 'Karim Salarié Fictif', 'p/f.jpg', 0, 'permanent', 'PR2CNSS01', 'immatricule', '2020-01-01', true)
         RETURNING id::text AS id`,
        [ctx.co.companyId],
      ),
    );
    const empId = empRow!.id;
    await qUser(ctx, `SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01', 'mois', 800000, 'manual', '2020-01-01', false, 'cdi')`, [randomUUID(), empId], 'rh');
    await qUser(ctx, `SELECT app.employee_pay_facts_set_once($1, $2, '2026-01-01', 0, 'celibataire', NULL, 'virement')`, [randomUUID(), empId], 'rh');

    const runId = (await qUser<{ id: string }>(ctx, `SELECT app.payroll_run_open_once($1, 2026, 1)::text AS id`, [randomUUID()], 'rh'))[0]!.id;
    await qUser(ctx, `SELECT app.payroll_run_compute($1)`, [runId], 'rh');
    await qUser(ctx, `SELECT app.payroll_run_check_once($1, $2)`, [randomUUID(), runId], 'owner');
    await qUser(ctx, `SELECT app.payroll_run_post_once($1, $2)`, [randomUUID(), runId], 'owner');

    // 1. Pay-run wages transfer from bank 2 -> Cr 51412 on BQ2.
    const payId = (
      await qUser<{ id: string }>(
        ctx,
        `SELECT app.payroll_run_pay_once($1, $2, 'wages', 'virement', '2026-02-05'::date, 100000, $3, NULL, 'VIR-PAIE-B2', NULL)::text AS id`,
        [randomUUID(), runId, bank2],
        'owner',
      )
    )[0]!.id;
    expect((await entrySummary(ctx, 'pay_run', payId)).map((l) => `${l.event} ${l.journal} ${l.side} ${l.code} ${l.amount}`)).toEqual([
      'pay BQ2 Dr 4432 100000',
      'pay BQ2 Cr 51412 100000',
    ]);

    // 2. Salary advance transfer from bank 2 -> Cr 51412 on BQ2.
    const advId = (
      await qUser<{ id: string }>(
        ctx,
        `SELECT app.salary_advance_give_once($1, $2, 50000, '2026-02-06'::date, 'virement', $3, NULL, 'next', NULL, 'Avance B2')::text AS id`,
        [randomUUID(), empId, bank2],
        'owner',
      )
    )[0]!.id;
    expect((await entrySummary(ctx, 'pay_run', advId)).map((l) => `${l.event} ${l.journal} ${l.side} ${l.code} ${l.amount}`)).toEqual([
      'advance BQ2 Dr 3431 50000',
      'advance BQ2 Cr 51412 50000',
    ]);

    // 3. Occasional payment transfer from bank 2 -> Cr 51412 on BQ2.
    const payeeId = (
      await qUser<{ id: string }>(
        ctx,
        `SELECT app.payroll_occasional_payee_save_once($1, NULL, 'Prestataire B2 Fictif', 'AB990011', 'Casablanca')::text AS id`,
        [randomUUID()],
        'rh',
      )
    )[0]!.id;
    const occId = (
      await qUser<{ id: string }>(
        ctx,
        `SELECT app.payroll_occasional_create_once($1, $2, '2026-02-07'::date, 100000, 'Prestation ponctuelle B2', 'virement', $3)::text AS id`,
        [randomUUID(), payeeId, bank2],
        'rh',
      )
    )[0]!.id;
    await qUser(ctx, `SELECT app.payroll_occasional_confirm_once($1, $2)`, [randomUUID(), occId], 'owner');
    const occLines = await entrySummary(ctx, 'occasional_payment', occId);
    expect(occLines.map((l) => `${l.event} ${l.journal} ${l.side} ${l.code} ${l.amount}`)).toEqual([
      'post BQ2 Dr 61351 100000',
      'post BQ2 Cr 44525 30000',
      'post BQ2 Cr 51412 70000',
    ]);

    // Confirm bank 1 was NOT credited by any of the bank 2 payroll transfers.
    const bank1Lines = await qUser<{ code: string }>(
      ctx,
      `SELECT account_code AS code FROM app.ledger_bank_lines($1, '2026-01-01'::date, '2026-12-31'::date)`,
      [bank1],
    );
    expect(bank1Lines).toEqual([]);
  });

  it('AI wall in ledger_bank_reconciliation NULLs statement, typed, unreconciled net, and variance per row and in total when payroll/occasional events exist', async () => {
    const today = (await qUser<{ d: string }>(multiCo, `SELECT app.today()::text AS d`))[0]!.d;

    type ReconRow = {
      bankAccountId: string | null;
      statementBalanceCentimes: string | null;
      typedBalanceCentimes: string | null;
      unreconciledStatementNetCentimes: string | null;
      varianceCentimes: string | null;
    };
    type ReconOut = {
      accounts: ReconRow[];
      total: {
        statementBalanceCentimes: string | null;
        typedBalanceCentimes: string | null;
        unreconciledStatementNetCentimes: string | null;
        varianceCentimes: string | null;
      };
    };

    const probe = await t.asAdmin(async (q) => {
      await q('BEGIN');
      try {
        await q(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`, [
          multiCo.co.companyId,
          multiCo.co.userIds.owner,
        ]);
        // Human sees statement/typed/unreconciled/variance before and after settlement event.
        await q(
          `INSERT INTO public.ledger_payroll_settlement_events (company_id, source_id, source_event, kind, event_date, journal_code, label, lines, total_centimes)
           VALUES ($1, $2, 'pay', 'wages', '2026-02-15'::date, 'BQ2', 'Paie AI test', '[{},{}]'::jsonb, 5000)`,
          [multiCo.co.companyId, randomUUID()],
        );
        const [humanRes] = await q<{ r: ReconOut }>(`SELECT app.ledger_bank_reconciliation($1::date) AS r`, [today]);
        await q(`SELECT set_config('app.ai_channel', '1', true)`);
        const [aiResSettlement] = await q<{ r: ReconOut }>(`SELECT app.ledger_bank_reconciliation($1::date) AS r`, [today]);
        await q('ROLLBACK');

        // Also check occasional_payment event alone triggers the same AI wall.
        await q('BEGIN');
        await q(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true), set_config('app.ai_channel', '1', true)`, [
          multiCo.co.companyId,
          multiCo.co.userIds.owner,
        ]);
        await q(
          `INSERT INTO public.ledger_occasional_payment_events (company_id, payment_id, event, event_date, label, lines, total_centimes)
           VALUES ($1, $2, 'post', '2026-02-15'::date, 'Occasionnel AI test', '[{},{}]'::jsonb, 5000)`,
          [multiCo.co.companyId, randomUUID()],
        );
        const [aiResOcc] = await q<{ r: ReconOut }>(`SELECT app.ledger_bank_reconciliation($1::date) AS r`, [today]);
        await q('ROLLBACK');

        return { human: humanRes!.r, aiSettlement: aiResSettlement!.r, aiOcc: aiResOcc!.r };
      } catch (err) {
        await q('ROLLBACK');
        throw err;
      }
    });

    // Human has non-null figures.
    expect(probe.human.total.statementBalanceCentimes).not.toBeNull();
    expect(probe.human.total.typedBalanceCentimes).not.toBeNull();
    expect(probe.human.total.unreconciledStatementNetCentimes).not.toBeNull();
    expect(probe.human.total.varianceCentimes).not.toBeNull();

    // Under AI channel (both settlement and occasional), all 4 fields are NULL per row AND in total.
    for (const aiOut of [probe.aiSettlement, probe.aiOcc]) {
      expect(aiOut.accounts.length).toBeGreaterThan(0);
      for (const row of aiOut.accounts) {
        expect(row.statementBalanceCentimes).toBeNull();
        expect(row.typedBalanceCentimes).toBeNull();
        expect(row.unreconciledStatementNetCentimes).toBeNull();
        expect(row.varianceCentimes).toBeNull();
      }
      expect(aiOut.total.statementBalanceCentimes).toBeNull();
      expect(aiOut.total.typedBalanceCentimes).toBeNull();
      expect(aiOut.total.unreconciledStatementNetCentimes).toBeNull();
      expect(aiOut.total.varianceCentimes).toBeNull();
    }
  });

  it('legacy 5141 balance stays attributed (labelled) under bank 1 after adding a second bank, with no auto entry and bank 1 variance = 0', async () => {
    const ctx = await seedInvoicing(t, 'Société Transition 5141 SARL');
    const keyId = await addKey(ctx);

    // 1. Start with a single bank account and live ledger.
    const bank1 = await addBankAccount(ctx, keyId, 'Attijari Historique', 'Attijariwafa', '5501');
    await activateLedger(ctx, '2026-01-01');

    // Post a 40 000 centimes transfer -> lands on legacy 5141 / BQ.
    const legPay = (
      await qUser<{ id: string }>(
        ctx,
        `SELECT app.record_customer_payment_once($1, $2, 'transfer'::app.payment_method, 40000, '2026-01-15'::date, '{}'::jsonb, NULL, '[]'::jsonb, $3)::text AS id`,
        [randomUUID(), ctx.p.customer, bank1],
      )
    )[0]!.id;
    expect((await entrySummary(ctx, 'payment', legPay)).map((l) => `${l.journal} ${l.side} ${l.code} ${l.amount}`)).toEqual([
      'BQ Dr 5141 40000',
      'BQ Cr 3421 40000',
    ]);

    // 2. Add a second bank account -> bank 1 gets BQ1 (carries_legacy_5141 = true) + 51411, bank 2 gets BQ2 + 51412.
    const bank2 = await addBankAccount(ctx, keyId, 'BMCE Secondaire', 'Bank of Africa', '5502');

    // No automatic entry rewritten on 5141: legacy balance on 5141 is still 40000.
    const [bal5141] = await t.asAdmin((x) =>
      x<{ bal: string }>(
        `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS bal
           FROM public.ledger_lines l
           JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
          WHERE l.company_id = $1 AND a.code = '5141'`,
        [ctx.co.companyId],
      ),
    );
    expect(bal5141!.bal).toBe('40000');

    // 3. New transfers after the switch land on 51411 (bank 1) and 51412 (bank 2).
    await qUser(
      ctx,
      `SELECT app.record_customer_payment_once($1, $2, 'transfer'::app.payment_method, 15000, '2026-02-01'::date, '{}'::jsonb, NULL, '[]'::jsonb, $3)`,
      [randomUUID(), ctx.p.customer, bank1],
    );
    await qUser(
      ctx,
      `SELECT app.record_customer_payment_once($1, $2, 'transfer'::app.payment_method, 20000, '2026-02-02'::date, '{}'::jsonb, NULL, '[]'::jsonb, $3)`,
      [randomUUID(), ctx.p.customer, bank2],
    );

    // 4. Import balanced statements matching real bank balances: bank 1 = 55000 (40000 legacy + 15000 new), bank 2 = 20000.
    await qUser(ctx, `SELECT app.bank_statement_grid_once($1, $2, '2026-01-01'::date, '2026-02-28'::date, 0, 55000, $3::jsonb, $4)`, [
      randomUUID(),
      bank1,
      JSON.stringify([
        ['2026-01-15', 'VIR CLIENT HISTO', 40000, 40000],
        ['2026-02-01', 'VIR CLIENT NOUVEAU', 15000, 55000],
      ]),
      fingerprint(),
    ]);
    await qUser(ctx, `SELECT app.bank_statement_grid_once($1, $2, '2026-02-01'::date, '2026-02-28'::date, 0, 20000, $3::jsonb, $4)`, [
      randomUUID(),
      bank2,
      JSON.stringify([['2026-02-02', 'VIR CLIENT B2', 20000, 20000]]),
      fingerprint(),
    ]);

    const today = (await qUser<{ d: string }>(ctx, `SELECT app.today()::text AS d`))[0]!.d;
    await qUser(ctx, `SELECT app.set_bank_balance_once($1, $2::date, 55000, $3)`, [randomUUID(), today, bank1]);
    await qUser(ctx, `SELECT app.set_bank_balance_once($1, $2::date, 20000, $3)`, [randomUUID(), today, bank2]);

    const recon = await qUser<{
      r: {
        accounts: {
          bankAccountId: string | null;
          accountCode: string;
          ledgerBalanceCentimes: string;
          legacyBalanceCentimes: string | null;
          legacyLabel: string | null;
          statementBalanceCentimes: string | null;
          varianceCentimes: string | null;
        }[];
        total: { ledgerBalanceCentimes: string; statementBalanceCentimes: string; varianceCentimes: string };
      };
    }>(ctx, `SELECT app.ledger_bank_reconciliation($1::date) AS r`, [today]);

    // Only the two real bank rows (no separate orphan 5141 row); bank 1 carries labelled legacy 5141 and has variance = 0!
    expect(recon[0]!.r.accounts).toHaveLength(2);
    const byId = new Map(recon[0]!.r.accounts.map((a) => [a.bankAccountId, a]));
    expect(byId.get(bank1)).toMatchObject({
      accountCode: '51411',
      ledgerBalanceCentimes: '55000',
      legacyBalanceCentimes: '40000',
      legacyLabel: 'Historique 5141 inclus',
      statementBalanceCentimes: '55000',
      varianceCentimes: '0',
    });
    expect(byId.get(bank2)).toMatchObject({
      accountCode: '51412',
      ledgerBalanceCentimes: '20000',
      legacyBalanceCentimes: null,
      legacyLabel: null,
      statementBalanceCentimes: '20000',
      varianceCentimes: '0',
    });
    expect(recon[0]!.r.total).toMatchObject({
      ledgerBalanceCentimes: '75000',
      statementBalanceCentimes: '75000',
      varianceCentimes: '0',
    });

    // bank_vs_typed:<bank1> also includes legacy 5141 so diff = 0.
    const checks = await qUser<{ code: string; diff_centimes: string }>(ctx, `SELECT code, diff_centimes::text FROM app.ledger_checks($1::date)`, [today]);
    expect(checks.find((c) => c.code === `bank_vs_typed:${bank1}`)?.diff_centimes).toBe('0');
    expect(checks.find((c) => c.code === `bank_vs_typed:${bank2}`)?.diff_centimes).toBe('0');
    expect(checks.find((c) => c.code === 'bank_vs_typed')?.diff_centimes).toBe('0');

    // ledger_bank_lines(bank1) includes legacy 5141 and matches ledger_bank_reconciliation's closing balance.
    const glB1 = await qUser<{ account_code: string; closing_balance_centimes: string }>(
      ctx,
      `SELECT account_code, closing_balance_centimes::text FROM app.ledger_bank_lines($1, '2026-01-01'::date, $2::date)`,
      [bank1, today],
    );
    expect(glB1.map((r) => r.account_code).sort()).toEqual(['5141', '51411']);
    expect(glB1[0]!.closing_balance_centimes).toBe(byId.get(bank1)!.ledgerBalanceCentimes);
    expect(glB1[0]!.closing_balance_centimes).toBe('55000');

    const glB2 = await qUser<{ account_code: string; closing_balance_centimes: string }>(
      ctx,
      `SELECT account_code, closing_balance_centimes::text FROM app.ledger_bank_lines($1, '2026-01-01'::date, $2::date)`,
      [bank2, today],
    );
    expect(glB2.map((r) => r.account_code)).toEqual(['51412']);
    expect(glB2[0]!.closing_balance_centimes).toBe(byId.get(bank2)!.ledgerBalanceCentimes);
    expect(glB2[0]!.closing_balance_centimes).toBe('20000');
  });
});

// Payroll C8 DB tests: salary advances (3431, once-and-only-once recovery, reversal restore),
// run payments (wages 4432, CNSS 4441, IR 44525) posted under source_type = 'pay_run' (bank & cash),
// reverse refusal after payment, ledger_checks clean, and AI channel isolation.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, payrollNoEarlierPay, type TestDb, type UserCtx } from '../src/testing.js';

type Json = Record<string, any>;
let t: TestDb;
let a: SeededCompany;
let b: SeededCompany;
let emp1: string;
let emp2: string;
let cashBox: string;
let bankId: string;
let advCashId: string;
let advCashDisp: string;
let advFixedId: string;
let advFixedDisp: string;
let run1: string;
let run2: string;

const as = (c: SeededCompany, role: Role, deviceId = c.deviceId): UserCtx => ({
  companyId: c.companyId, userId: c.userIds[role], deviceId,
});
const q = <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, (x) => x<T & Json>(sql, args));
const one = async <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => (await q<T>(ctx, sql, args))[0]!;
const admin = <T = Json>(sql: string, args: unknown[] = []) => t.asAdmin((x) => x<T & Json>(sql, args));
const ai = (ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, async (x) => {
  await x("SELECT set_config('app.ai_channel', '1', true)");
  return x(sql, args);
});

async function transferSession(ctx: UserCtx, revoked = false): Promise<string> {
  const hash = createHash('sha256').update(randomUUID()).digest('hex');
  // The migration wants a PIN STRICTLY newer than the last file (pin_verified_at > max(created_at), and a file's
  // created_at is clock_timestamp()). now() is the start of this statement's transaction and the clock can have
  // the same tick as the file just recorded: wait a few ms first and stamp the PIN with the real clock.
  await admin(`SELECT pg_sleep(0.005)`);
  await admin(`INSERT INTO auth.sessions (token_hash, company_id, user_id, device_id, expires_at, pin_verified_at, revoked_at)
               VALUES ($1, $2, $3, $4, clock_timestamp() + interval '1 hour', clock_timestamp(), CASE WHEN $5 THEN clock_timestamp() END)`,
    [hash, ctx.companyId, ctx.userId, ctx.deviceId, revoked]);
  return hash;
}

const withTransferSession = <T = Json>(ctx: UserCtx, hash: string, sql: string, args: unknown[]) => t.asUser(ctx, async (x) => {
  await x("SELECT set_config('app.payroll_transfer_session_hash', $1, true)", [hash]);
  return x<T & Json>(sql, args);
});

const GIVE_ADV = `SELECT app.salary_advance_give_once($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)::text AS id`;
const LIST_ADV = `SELECT app.salary_advances_list($1) AS r`;
const GET_ADV = `SELECT app.salary_advance_get($1) AS r`;
const PAY_RUN = `SELECT app.payroll_run_pay_once($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)::text AS id`;
const LIST_PAY = `SELECT app.payroll_run_payments_list($1) AS r`;

async function mkEmployee(c: SeededCompany, name: string, cnss: string, salaryCentimes: number, payMethod: 'virement' | 'especes') {
  const [row] = await admin<{ id: string }>(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on, active)
     VALUES ($1, $2, 'p/f.jpg', 0, 'permanent', $3, 'immatricule', '2020-01-01', true) RETURNING id::text AS id`,
    [c.companyId, name, cnss],
  );
  const id = row!.id;
  await q(as(c, 'rh'), `SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01', 'mois', $3, 'manual', '2020-01-01', false, 'cdi')`, [randomUUID(), id, salaryCentimes]);
  await q(as(c, 'rh'), `SELECT app.employee_pay_facts_set_once($1, $2, '2026-01-01', 0, 'celibataire', NULL, $3)`, [randomUUID(), id, payMethod]);
  return id;
}

async function openAndPostMonth(c: SeededCompany, year: number, month: number, fills: { emp: string; advances?: { ref: string; amount_centimes: number }[] }[]) {
  // 1178 guard (lead, #305): these fixtures start their payroll after January; before a run of a later month their staff
  // get "no earlier pay before Mosaid" (payrollNoEarlierPay, the Reprise des cumuls bulk action), as RH would tick it.
  if (month > 1) await payrollNoEarlierPay(t, as(c, 'rh'), year);
  const runId = (await one<{ id: string }>(as(c, 'rh'), `SELECT app.payroll_run_open_once($1, $2, $3)::text AS id`, [randomUUID(), year, month])).id;
  for (const f of fills) {
    if (f.advances) {
      await q(as(c, 'rh'), `SELECT app.payroll_run_fill_once($1, $2, $3, $4::jsonb)`, [
        randomUUID(), runId, f.emp, JSON.stringify({ advances: f.advances }),
      ]);
    }
  }
  await q(as(c, 'rh'), `SELECT app.payroll_run_compute($1)`, [runId]);
  await q(as(c, 'owner'), `SELECT app.payroll_run_check_once($1, $2)`, [randomUUID(), runId]);
  await q(as(c, 'owner'), `SELECT app.payroll_run_post_once($1, $2)`, [randomUUID(), runId]);
  return runId;
}

beforeAll(async () => {
  t = await createTestDb();
  a = await seedCompany(t, 'Société C8 paie banque fictive');
  b = await seedCompany(t, 'Société C8 autre fictive');

  // Enable payroll + live ledger on company A, sign 2026 rates.
  await q(as(a, 'owner'), 'SELECT app.set_payroll_enabled(true)');
  await t.asAdmin(async (x) => {
    await x(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable C8', '2026-11-30T09:00:00Z', 'Décision C8')
               FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`);
    const existingBox = await x<{ id: string }>(`SELECT id::text AS id FROM cash_registers WHERE company_id = $1 LIMIT 1`, [a.companyId]);
    await x(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true), set_config('app.device_id', $3, true)`,
      [a.companyId, a.userIds.owner, a.deviceId]);
    if (existingBox[0]) {
      cashBox = existingBox[0].id;
    } else {
      const [created] = await x<{ id: string }>(`SELECT app.create_cash_register('Caisse C8')::text AS id`);
      cashBox = created!.id;
    }
    await x(`SELECT app._post_cash($1, 'from_bank', 2000000, '2026-01-02', 'manual', NULL, 'Fond caisse C8')`, [cashBox]);
    const [keyRow] = await x<{ id: string }>(
      `INSERT INTO company_file_keys (id, company_id, wrapped_key) VALUES (gen_random_uuid(), $1, 'k:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA') RETURNING id::text AS id`,
      [a.companyId],
    );
    const [ba] = await x<{ id: string }>(
      `INSERT INTO bank_accounts (company_id, id, label, bank_name, rib_key_id, rib_enc, rib_last4, is_default)
       VALUES ($1, gen_random_uuid(), 'Compte Principal', 'Banque Fictive', $2,
               decode('4d53445256310000' || repeat('00', 40), 'hex'), '1296', true) RETURNING id::text AS id`,
      [a.companyId, keyRow!.id],
    );
    bankId = ba!.id;
  });

  await q(as(a, 'owner'), `SELECT app.ledger_activate_once($1, '2026-01-01', true)`, [randomUUID()]);
  emp1 = await mkEmployee(a, 'Nadia Bancaire Fictive', 'C8CNSS01', 800000, 'virement');
  emp2 = await mkEmployee(a, 'Youssef Caisse Fictif', 'C8CNSS02', 500000, 'especes');
}, 240_000);

afterAll(async () => { await t?.db.close(); });

describe('mid-month advances (3431) and once-only recovery', () => {
  it('gives an advance in cash (3431 Dr / cash Cr via covered_by_pay_run skip) and another by bank', async () => {
    const res1 = await one<{ id: string }>(as(a, 'rh'), GIVE_ADV, [
      randomUUID(), emp1, 100000, '2026-03-10', 'especes', null, cashBox, 'next', null, 'Acompte urgent',
    ]);
    advCashId = res1.id;
    const list = (await one<{ r: Json[] }>(as(a, 'rh'), LIST_ADV, [emp1])).r;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: advCashId,
      display_number: 'AV-2026-0001',
      amount_centimes: 100000,
      remaining_centimes: 100000,
      status: 'active',
    });
    advCashDisp = list[0]!.display_number;

    // Ledger entry uses source_type = 'pay_run' and balances Dr 3431 / Cr 5161 with cash_register_id tagged.
    const detail = (await one<{ r: Json }>(as(a, 'rh'), GET_ADV, [advCashId])).r;
    expect(detail.ledger_entry_id).toBeTruthy();
    const lines = await admin<{ code: string; dr: string; cr: string; st: string }>(
      `SELECT a.code, l.debit_centimes::text AS dr, l.credit_centimes::text AS cr, e.source_type AS st
         FROM ledger_lines l
         JOIN ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
         JOIN ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
        WHERE e.company_id = $1 AND e.id = $2 ORDER BY l.debit_centimes DESC`,
      [a.companyId, detail.ledger_entry_id],
    );
    expect(lines).toEqual([
      { code: '3431', dr: '100000', cr: '0', st: 'pay_run' },
      { code: '5161', dr: '0', cr: '100000', st: 'pay_run' },
    ]);

    // Fixed-installment advance by bank for emp2.
    const res2 = await one<{ id: string }>(as(a, 'owner'), GIVE_ADV, [
      randomUUID(), emp2, 120000, '2026-03-12', 'virement', bankId, null, 'fixed', 60000, null,
    ]);
    advFixedId = res2.id;
    const det2 = (await one<{ r: Json }>(as(a, 'rh'), GET_ADV, [advFixedId])).r;
    advFixedDisp = det2.display_number;
    expect(advFixedDisp).toBe('AV-2026-0002');
  });

  it('recovers an advance on the posted monthly run, and refuses recovering it a second time', async () => {
    run1 = await openAndPostMonth(a, 2026, 3, [
      { emp: emp1, advances: [{ ref: advCashDisp, amount_centimes: 100000 }] },
      { emp: emp2, advances: [{ ref: advFixedDisp, amount_centimes: 60000 }] },
    ]);

    const a1 = (await one<{ r: Json }>(as(a, 'rh'), GET_ADV, [advCashId])).r;
    expect(a1).toMatchObject({ status: 'recovered', recovered_centimes: 100000, remaining_centimes: 0 });
    expect(a1.recoveries).toHaveLength(1);

    const a2 = (await one<{ r: Json }>(as(a, 'rh'), GET_ADV, [advFixedId])).r;
    expect(a2).toMatchObject({ status: 'active', recovered_centimes: 60000, remaining_centimes: 60000 });

    // Trying to recover AV-2026-0001 again in April MUST fail with advance_exceeded without advancing counters!
    const dupRun = (await one<{ id: string }>(as(a, 'rh'), `SELECT app.payroll_run_open_once($1, 2026, 4)::text AS id`, [randomUUID()])).id;
    await q(as(a, 'rh'), `SELECT app.payroll_run_fill_once($1, $2, $3, $4::jsonb)`, [
      randomUUID(), dupRun, emp1, JSON.stringify({ advances: [{ ref: advCashDisp, amount_centimes: 100000 }] }),
    ]);
    await q(as(a, 'rh'), `SELECT app.payroll_run_compute($1)`, [dupRun]);
    await q(as(a, 'owner'), `SELECT app.payroll_run_check_once($1, $2)`, [randomUUID(), dupRun]);
    const beforeSlips = await admin<{ last_number: number }>(
      `SELECT last_number FROM document_counters WHERE company_id = $1 AND doc_type = 'payslip' AND year = 2026`, [a.companyId],
    );
    await expect(q(as(a, 'owner'), `SELECT app.payroll_run_post_once($1, $2)`, [randomUUID(), dupRun])).rejects.toThrow('advance_exceeded');
    const afterSlips = await admin<{ last_number: number }>(
      `SELECT last_number FROM document_counters WHERE company_id = $1 AND doc_type = 'payslip' AND year = 2026`, [a.companyId],
    );
    expect(afterSlips).toEqual(beforeSlips);

    // Fix April run: recover remaining 60000 of AV-2026-0002, post, then reverse to verify advance restoration.
    await q(as(a, 'rh'), `SELECT app.payroll_run_fill_once($1, $2, $3, '{}'::jsonb)`, [randomUUID(), dupRun, emp1]);
    await q(as(a, 'rh'), `SELECT app.payroll_run_fill_once($1, $2, $3, $4::jsonb)`, [
      randomUUID(), dupRun, emp2, JSON.stringify({ advances: [{ ref: advFixedDisp, amount_centimes: 60000 }] }),
    ]);
    await q(as(a, 'rh'), `SELECT app.payroll_run_compute($1)`, [dupRun]);
    await q(as(a, 'owner'), `SELECT app.payroll_run_check_once($1, $2)`, [randomUUID(), dupRun]);
    await q(as(a, 'owner'), `SELECT app.payroll_run_post_once($1, $2)`, [randomUUID(), dupRun]);
    expect((await one<{ r: Json }>(as(a, 'rh'), GET_ADV, [advFixedId])).r).toMatchObject({ status: 'recovered', remaining_centimes: 0 });

    // Reversing April restores the 60000 remaining balance on AV-2026-0002.
    await q(as(a, 'owner'), `SELECT app.payroll_run_reverse_once($1, $2, 'Correction test')`, [randomUUID(), dupRun]);
    expect((await one<{ r: Json }>(as(a, 'rh'), GET_ADV, [advFixedId])).r).toMatchObject({ status: 'active', recovered_centimes: 60000, remaining_centimes: 60000 });

    // Re-open April and recover AV-2026-0002 once and for all.
    run2 = await openAndPostMonth(a, 2026, 4, [{ emp: emp2, advances: [{ ref: advFixedDisp, amount_centimes: 60000 }] }]);
    expect((await one<{ r: Json }>(as(a, 'rh'), GET_ADV, [advFixedId])).r).toMatchObject({ status: 'recovered', remaining_centimes: 0 });
  });
});

describe('run payments (4432 / 4441 / 44525) posted under pay_run and AI wall', () => {
  it('pays net wages (bank + cash), CNSS and IR, refuses over-allocation and blocks run reversal once paid', async () => {
    const beforePay = (await one<{ r: Json }>(as(a, 'rh'), LIST_PAY, [run1])).r;
    const wDue = beforePay.totals.wages.due_centimes as number;
    const cnssDue = beforePay.totals.cnss.due_centimes as number;
    const irDue = beforePay.totals.ir.due_centimes as number;
    expect(wDue).toBeGreaterThan(0);

    const [slip] = await admin<{ id: string }>('SELECT id FROM payslips WHERE company_id = $1 AND run_id = $2 ORDER BY id LIMIT 1', [a.companyId, run1]);
    await admin("UPDATE employees SET trade = 'Couture TEST' WHERE company_id = $1", [a.companyId]);
    await admin(`INSERT INTO company_legal_details (company_id, legal_name, address, city, cnss_number)
      VALUES ($1, 'Paie TEST', 'Rue fictive', 'Rabat', '7000001')
      ON CONFLICT (company_id) DO UPDATE SET address = EXCLUDED.address, cnss_number = EXCLUDED.cnss_number`, [a.companyId]);
    const statement = "SELECT app.payroll_payslip_statement($1, $2, 'v2') AS doc";
    const reprint = async (date: string | null) => (await one<{ doc: Json }>(as(a, 'rh'), statement, [slip!.id, date])).doc;
    // A planned date on an unpaid slip does not authorize a future settlement.
    const [planned] = await admin<{ id: string; tomorrow: string }>(
      'SELECT id, (app.today() + 1)::text AS tomorrow FROM payslips WHERE company_id = $1 AND run_id = $2 AND id <> $3 LIMIT 1',
      [a.companyId, run1, slip!.id],
    );
    await expect(reprint('2026-02-28')).rejects.toThrow('invalid_input');
    const future = (await one<{ doc: Json }>(as(a, 'rh'), statement, [planned!.id, planned!.tomorrow])).doc;
    expect(future.mentions).toMatchObject({ paid_on: planned!.tomorrow, layout_version: 'v2' });
    expect(future.settlement).toEqual({ state: 'unpaid', dates: [] });
    await expect(q(as(a, 'rh'), PAY_RUN, [
      randomUUID(), run1, 'wages', 'especes', planned!.tomorrow, 1, null, cashBox, null, null,
    ])).rejects.toThrow('invalid_date');

    // A past plan is also valid, independent of the eventual cash and bank dates.
    const initial = await reprint('2026-03-28');
    expect(initial.mentions).toMatchObject({ paid_on: '2026-03-28', layout_version: 'v2' });
    expect(initial.settlement).toEqual({ state: 'unpaid', dates: [] });
    await expect(q(as(a, 'admin'), statement, [slip!.id, null])).rejects.toThrow('forbidden_role');
    await expect(ai(as(a, 'owner'), statement, [slip!.id, null])).rejects.toThrow('forbidden_role');
    await expect(q(as(a, 'rh'), statement, [randomUUID(), null])).rejects.toThrow('not_found');

    // Pay part in cash, rest by bank virement.
    const cashPart = 100000;
    const bankPart = wDue - cashPart;
    const p1 = (await one<{ id: string }>(as(a, 'rh'), PAY_RUN, [
      randomUUID(), run1, 'wages', 'especes', '2026-03-31', cashPart, null, cashBox, null, 'Paie espèces',
    ])).id;
    expect((await reprint(null)).settlement).toEqual({ state: 'partial', dates: ['2026-03-31'] });
    const p2 = (await one<{ id: string }>(as(a, 'owner'), PAY_RUN, [
      randomUUID(), run1, 'wages', 'virement', '2026-03-31', bankPart, bankId, null, 'VIR-0326', null,
    ])).id;
    // Paying 1 more centime of wages refuses with over_allocated.
    await expect(q(as(a, 'owner'), PAY_RUN, [
      randomUUID(), run1, 'wages', 'virement', '2026-03-31', 1, bankId, null, null, null,
    ])).rejects.toThrow('over_allocated');

    if (cnssDue > 0) {
      await q(as(a, 'owner'), PAY_RUN, [randomUUID(), run1, 'cnss', 'virement', '2026-04-10', cnssDue, bankId, null, 'CNSS-0326', null]);
    }
    if (irDue > 0) {
      // 1637 (CGI art. 167): the payment is rounded up to the dirham; never a dirham more, never other centimes, and
      // only the IR.
      const part = Math.floor(irDue / 200) * 100 + 1; // leaves centimes to round up
      const payIr = (amount: number) => q<{ id: string }>(as(a, 'owner'), PAY_RUN,
        [randomUUID(), run1, 'ir', 'virement', '2026-04-10', amount, bankId, null, 'IR-0326', null]);
      await payIr(part);
      const left = irDue - part;
      const up = Math.ceil(left / 100) * 100;
      const rounding = up - left;
      expect(rounding).toBeGreaterThan(0);
      await expect(payIr(up + 100)).rejects.toThrow('over_allocated');
      if (left + 1 < up) await expect(payIr(left + 1)).rejects.toThrow('over_allocated');
      const irPay = (await payIr(up))[0]!.id;
      await expect(payIr(1)).rejects.toThrow('over_allocated');
      await expect(payIr(100)).rejects.toThrow('over_allocated');
      expect(await admin(`SELECT a.code, l.debit_centimes::int AS debit, l.credit_centimes::int AS credit
                            FROM ledger_entries e JOIN ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
                            JOIN ledger_accounts a ON a.id = l.account_id
                           WHERE e.company_id = $1 AND e.source_id = $2 AND a.code IN ('44525', '61678') ORDER BY a.code`, [a.companyId, irPay]))
        .toEqual([{ code: '44525', debit: left, credit: 0 }, { code: '61678', debit: rounding, credit: 0 }]);
    }

    const afterPay = (await one<{ r: Json }>(as(a, 'rh'), LIST_PAY, [run1])).r;
    expect(afterPay.totals.wages.remaining_centimes).toBe(0);
    expect(afterPay.totals.cnss.remaining_centimes).toBe(0);
    expect(afterPay.totals.ir.remaining_centimes).toBe(0);
    // A second wage instalment on the same day is one date. Later IR / CNSS do not set the wage date.
    const settled = await reprint('2026-04-10');
    expect(settled.mentions).toEqual(initial.mentions);
    expect(settled.settlement).toEqual({ state: 'settled', dates: ['2026-03-31'] });
    const retried = (await one<{ doc: Json }>(as(a, 'rh'), statement, [planned!.id, '2026-03-31'])).doc;
    expect(retried.mentions).toEqual(future.mentions);
    expect(retried.settlement).toEqual(settled.settlement);

    // Every payment ledger entry uses source_type = 'pay_run' and balances.
    const payEntries = await admin<{ id: string; source_type: string; sum_dr: string; sum_cr: string }>(
      `SELECT e.id::text AS id, e.source_type,
              sum(l.debit_centimes)::text AS sum_dr, sum(l.credit_centimes)::text AS sum_cr
         FROM ledger_entries e
         JOIN ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
        WHERE e.company_id = $1 AND e.source_id IN ($2::uuid, $3::uuid)
        GROUP BY e.id, e.source_type`,
      [a.companyId, p1, p2],
    );
    expect(payEntries).toHaveLength(2);
    for (const e of payEntries) {
      expect(e.source_type).toBe('pay_run');
      expect(e.sum_dr).toBe(e.sum_cr);
    }

    // Reversal of a paid run is refused.
    await expect(q(as(a, 'owner'), `SELECT app.payroll_run_reverse_once($1, $2, 'Trop tard')`, [randomUUID(), run1])).rejects.toThrow('payments_exist');

    // Ledger checks (payroll_net_due, payroll_advances_open, cash:<box>) all have diff = 0 for a human caller.
    const checks = await q<{ code: string; diff_centimes: string }>(as(a, 'owner'), `SELECT code, diff_centimes::text FROM app.ledger_checks()`);
    expect(checks.find((x) => x.code === 'payroll_net_due')?.diff_centimes).toBe('0');
    expect(checks.find((x) => x.code === 'payroll_advances_open')?.diff_centimes).toBe('0');
    expect(checks.find((x) => x.code === `cash:${cashBox}`)?.diff_centimes).toBe('0');

    // AI wall hides ALL pay_run entries (advances, runs, wage/CNSS/IR payments) and payroll check rows!
    const aiEntries = await ai(as(a, 'owner'), `SELECT source_type FROM app.ledger_entries_list(NULL, '2026-01-01', '2026-12-31')`) as { source_type: string }[];
    expect(aiEntries.some((x) => x.source_type === 'pay_run')).toBe(false);
    const aiChecks = await ai(as(a, 'owner'), `SELECT code FROM app.ledger_checks()`) as { code: string }[];
    expect(aiChecks.some((x) => x.code.startsWith('payroll_'))).toBe(false);
    await expect(ai(as(a, 'owner'), LIST_ADV, [emp1])).rejects.toThrow('forbidden_role');
    await expect(ai(as(a, 'owner'), LIST_PAY, [run1])).rejects.toThrow('forbidden_role');
    await expect(q(as(b, 'owner'), LIST_PAY, [run1])).rejects.toThrow('not_found');
    await q(as(b, 'owner'), 'SELECT app.set_payroll_enabled(false)');
    await expect(q(as(b, 'owner'), LIST_PAY, [run1])).rejects.toThrow('forbidden_role');
  });

  it('AI wall proof: app._ledger_ai_hidden_entries hides wages, CNSS, IR, advances AND W4-4 occasional_payment entries; SIMT emitter code round-trips in payroll_settings', async () => {
    // Seed an occasional worker payment (W4-4 1030-1031) alongside C8 wage/CNSS/IR/advance entries on company A.
    const payeeId = (await one<{ id: string }>(as(a, 'rh'),
      `SELECT app.payroll_occasional_payee_save_once($1, NULL, 'Prestataire Wall C8', 'CD998877', 'Casablanca')::text AS id`, [randomUUID()])).id;
    const occId = (await one<{ id: string }>(as(a, 'rh'),
      `SELECT app.payroll_occasional_create_once($1, $2, '2026-03-20', 100000, 'Mission test C8', 'virement')::text AS id`, [randomUUID(), payeeId])).id;
    await q(as(a, 'owner'), `SELECT app.payroll_occasional_confirm_once($1, $2)`, [randomUUID(), occId]);
    const [occRow] = await admin<{ ledger_entry_id: string }>(`SELECT ledger_entry_id::text FROM occasional_payments WHERE id = $1`, [occId]);
    expect(occRow?.ledger_entry_id).toBeTruthy();

    const payEntryRows = await admin<{ source_type: string; ledger_entry_id: string }>(
      `SELECT e.source_type, p.ledger_entry_id::text
         FROM pay_run_payments p
         JOIN ledger_entries e ON e.company_id = p.company_id AND e.id = p.ledger_entry_id
        WHERE p.company_id = $1 AND p.run_id = $2`,
      [a.companyId, run1],
    );
    expect(payEntryRows.length).toBeGreaterThanOrEqual(4);
    const hiddenUnderAi = (await ai(as(a, 'owner'), `SELECT unnest(app._ledger_ai_hidden_entries($1))::text AS id`, [a.companyId])) as { id: string }[];
    const hiddenSet = new Set(hiddenUnderAi.map((x) => x.id));
    for (const row of payEntryRows) expect(hiddenSet.has(row.ledger_entry_id)).toBe(true);
    expect(hiddenSet.has(occRow!.ledger_entry_id)).toBe(true);
    const visibleHuman = (await q<{ ids: string[] }>(as(a, 'owner'), `SELECT app._ledger_ai_hidden_entries($1)::text[] AS ids`, [a.companyId]))[0]!.ids;
    expect(visibleHuman).toEqual([]);

    // Dedicated SIMT emitter code (1036): rejects bad format, stores valid code, preserves on NULL update, clears with ''.
    await expect(q(as(a, 'rh'),
      `SELECT app.payroll_settings_set_once($1, '2026-03-01', 191, NULL, 26, 'centime', false, NULL, NULL, NULL, NULL, NULL, NULL, 'BAD')`,
      [randomUUID()])).rejects.toThrow('invalid_input');
    await q(as(a, 'rh'),
      `SELECT app.payroll_settings_set_once($1, '2026-03-01', 191, NULL, 26, 'centime', false, NULL, NULL, NULL, NULL, NULL, NULL, 'em1234')`,
      [randomUUID()]);
    const settings1 = await q<{ valid_from: string; simt_emitter_code: string | null }>(as(a, 'rh'), `SELECT valid_from::text, simt_emitter_code FROM app.payroll_settings_list()`);
    expect(settings1.find((s) => s.valid_from === '2026-03-01')?.simt_emitter_code).toBe('EM1234');
    // Omitting p_simt_emitter_code preserves 'EM1234'.
    await q(as(a, 'rh'),
      `SELECT app.payroll_settings_set_once($1, '2026-03-01', 191, NULL, 26, 'centime', false, NULL, NULL, NULL, NULL)`,
      [randomUUID()]);
    const settings2 = await q<{ valid_from: string; simt_emitter_code: string | null }>(as(a, 'rh'), `SELECT valid_from::text, simt_emitter_code FROM app.payroll_settings_list()`);
    expect(settings2.find((s) => s.valid_from === '2026-03-01')?.simt_emitter_code).toBe('EM1234');
    // Ledger run1 already has 100% wages paid, so transfer data refuses with transfer_already_paid (1037).
    await expect(one<{ d: Json }>(as(a, 'rh'), `SELECT app._payroll_run_transfer_data($1, NULL) AS d`, [run1]))
      .rejects.toThrow('transfer_already_paid');

    // Open & post April 2026 run (unpaid) to test 1037 guards and valid_from <= app.today() RIB lookup.
    // Set an active RIB on valid_from = '2026-01-01' ('2396') AND a future-dated pay-facts row on '2099-01-01' ('9999').
    await admin(
      `UPDATE employee_pay_facts
          SET rib_last4 = '2396', rib_enc = decode('4d53445256310000' || repeat('00', 40), 'hex'),
              rib_key_id = (SELECT id FROM company_file_keys WHERE company_id = $1 LIMIT 1),
              rib_changed_at = now()
        WHERE company_id = $1 AND employee_id = $2::uuid`,
      [a.companyId, emp1],
    );
    await q(as(a, 'rh'), `SELECT app.employee_pay_facts_set_once($1, $2, '2099-01-01', 0, 'celibataire', NULL, 'virement')`, [
      randomUUID(), emp1,
    ]);
    await admin(
      `UPDATE employee_pay_facts
          SET rib_last4 = '9999', rib_enc = decode('4d53445256310000' || repeat('11', 40), 'hex'),
              rib_key_id = (SELECT id FROM company_file_keys WHERE company_id = $1 LIMIT 1),
              rib_changed_at = now()
        WHERE company_id = $1 AND employee_id = $2::uuid AND valid_from = '2099-01-01'`,
      [a.companyId, emp1],
    );

    const run3 = await openAndPostMonth(a, 2026, 5, []);
    const tdata = (await one<{ d: Json }>(as(a, 'rh'), `SELECT app._payroll_run_transfer_data($1, NULL) AS d`, [run3])).d;
    expect(tdata.simt_emitter_code).toBe('EM1234');
    const ben1 = (tdata.beneficiaries as { employee_id: string; rib_last4: string }[]).find((x) => x.employee_id === emp1);
    expect(ben1?.rib_last4).toBe('2396');

    // A second batch asks for explicit confirmation plus a real PIN.
    const rh = as(a, 'rh');
    const reissue = `SELECT app._payroll_transfer_batch_record($1, 'simt34', $2, 1, 500000, 'paie-05.txt', $3, '{}'::jsonb, true)`;
    const reissueArgs = [run3, bankId, 'b'.repeat(64)];
    const pinHash = await transferSession(rh);
    await q(as(a, 'rh'), `SELECT app._payroll_transfer_batch_record($1, 'csv', $2, 1, 500000, 'paie-05.csv', $3, '{}'::jsonb)`, [
      run3, bankId, 'a'.repeat(64),
    ]);
    await expect(q(as(a, 'rh'), `SELECT app._payroll_transfer_batch_record($1, 'simt34', $2, 1, 500000, 'paie-05.txt', $3, '{}'::jsonb)`, [
      run3, bankId, 'b'.repeat(64),
    ])).rejects.toThrow('transfer_exists');
    await expect(q(rh, reissue, reissueArgs)).rejects.toThrow('pin_required');
    await expect(withTransferSession(rh, pinHash, reissue, reissueArgs)).rejects.toThrow('pin_required');
    await expect(withTransferSession(rh, await transferSession(rh, true), reissue, reissueArgs)).rejects.toThrow('pin_required');
    await expect(withTransferSession(rh, await transferSession(as(a, 'owner')), reissue, reissueArgs)).rejects.toThrow('pin_required');
    await withTransferSession(rh, await transferSession(rh), reissue, reissueArgs);

    // After full wages payment on run3, _payroll_run_transfer_data refuses with transfer_already_paid.
    const paySummary3 = (await one<{ r: Json }>(as(a, 'rh'), LIST_PAY, [run3])).r;
    await q(as(a, 'owner'), PAY_RUN, [
      randomUUID(), run3, 'wages', 'virement', '2026-05-31', Number(paySummary3.totals.wages.due_centimes), bankId, null, 'VIR-0526', null,
    ]);
    await expect(one<{ d: Json }>(as(a, 'rh'), `SELECT app._payroll_run_transfer_data($1, NULL) AS d`, [run3]))
      .rejects.toThrow('transfer_already_paid');
  });

  it('the transfer recorder rejects a sliding renewal after the actual PIN expired', async () => {
    const run = await openAndPostMonth(a, 2026, 10, []);
    const rh = as(a, 'rh');
    const pinHash = await transferSession(rh);
    await expect(t.asAdmin(async (x) => {
      // The old batch and aged session roll back even if the recorder unexpectedly accepts.
      await x(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true),
                      set_config('app.device_id', $3, true), set_config('app.payroll_transfer_session_hash', $4, true)`,
        [rh.companyId, rh.userId, rh.deviceId, pinHash]);
      await x(`INSERT INTO payroll_transfer_batches
                 (company_id, run_id, format, bank_account_id, beneficiary_count, total_centimes, file_name, sha256, created_by, created_at)
               VALUES ($1, $2, 'csv', $3, 1, 100, 'fixture.csv', repeat('0', 64), $4, now() - interval '2 hours')`,
        [a.companyId, run, bankId, rh.userId]);
      await x(`UPDATE auth.sessions
                  SET pin_verified_at = now() - interval '61 minutes', step_up_renewed_at = now()
                WHERE token_hash = $1`, [pinHash]);
      await x('SET LOCAL ROLE app_user');
      await x(`SELECT app._payroll_transfer_batch_record($1, 'csv', $2, 1, 100, 'fixture.csv', repeat('1', 64), '{}'::jsonb, true)`,
        [run, bankId]);
      throw new Error('The recorder unexpectedly accepted the stale PIN');
    })).rejects.toThrow('pin_required');
  });

  it('re-checks unpaid wages under FOR UPDATE in _payroll_transfer_batch_record when payment lands after data read (#246)', async () => {
    const run9 = await openAndPostMonth(a, 2026, 9, []);
    const tdata = (await one<{ d: Json }>(as(a, 'rh'), `SELECT app._payroll_run_transfer_data($1, NULL) AS d`, [run9])).d;
    const bens = tdata.beneficiaries as { net_to_pay_centimes: number }[];
    const virementTotal = bens.reduce((s, b) => s + Number(b.net_to_pay_centimes), 0);
    expect(virementTotal).toBeGreaterThan(0);

    const paySummary9 = (await one<{ r: Json }>(as(a, 'rh'), LIST_PAY, [run9])).r;
    const wagesDue = Number(paySummary9.totals.wages.due_centimes);
    const cashOnlyPart = wagesDue - virementTotal;
    expect(cashOnlyPart).toBeGreaterThan(0);

    // Paying the cash-only employee leaves remaining unpaid wages == virementTotal (exact boundary -> allowed).
    await q(as(a, 'owner'), PAY_RUN, [
      randomUUID(), run9, 'wages', 'especes', '2026-09-30', cashOnlyPart, null, cashBox, null, 'Paie espèces septembre',
    ]);
    await q(as(a, 'rh'), `SELECT app._payroll_transfer_batch_record($1, 'csv', $2, $3, $4, 'paie-09.csv', $5, '{}'::jsonb)`, [
      run9, bankId, bens.length, virementTotal, 'c'.repeat(64),
    ]);

    // Recording even 1 more centime of wages drops remaining unpaid wages below virementTotal:
    // _payroll_transfer_batch_record must refuse under FOR UPDATE with transfer_already_paid (even with confirm_reissue = true)
    // and must not insert a batch row.
    await q(as(a, 'owner'), PAY_RUN, [
      randomUUID(), run9, 'wages', 'virement', '2026-09-30', 1, bankId, null, 'VIR-0926-PART', null,
    ]);
    const rh = as(a, 'rh');
    await expect(withTransferSession(rh, await transferSession(rh), `SELECT app._payroll_transfer_batch_record($1, 'csv', $2, $3, $4, 'paie-09-late.csv', $5, '{}'::jsonb, true)`, [
      run9, bankId, bens.length, virementTotal, 'd'.repeat(64),
    ])).rejects.toThrow('transfer_already_paid');

    const batches = (await one<{ r: Json[] }>(as(a, 'rh'), `SELECT app.payroll_transfer_batches_list($1) AS r`, [run9])).r;
    expect(batches).toHaveLength(1);
  });
});

// 1171 (P1-12): once a transfer file is exported (and not voided), the wages of the people in it go through the bank
// only: cash / cheque wages are refused (wages_in_transfer_file) beyond what is due to the people outside the file.
describe('P1-12: no cash or cheque wages for the people in an exported bank file', () => {
  const RECORD = `SELECT app._payroll_transfer_batch_record($1, 'csv', $2, 1, $3, $4, $5, '{}'::jsonb)::text AS id`;
  const VOID = `SELECT app.payroll_transfer_batch_void_once($1, $2, $3)::text AS id`;
  const LIST_BATCHES = `SELECT app.payroll_transfer_batches_list($1) AS r`;
  const payCount = async (run: string) => (await admin<{ n: number }>(
    `SELECT count(*)::int AS n FROM pay_run_payments WHERE company_id = $1 AND run_id = $2`, [a.companyId, run]))[0]!.n;

  it('refused after export, allowed for the person outside the file, allowed after an owner void; a voided file lets a new one be exported', async () => {
    const run6 = await openAndPostMonth(a, 2026, 6, []);
    const tdata = (await one<{ d: Json }>(as(a, 'rh'), `SELECT app._payroll_run_transfer_data($1, NULL) AS d`, [run6])).d;
    const bens = tdata.beneficiaries as { employee_id: string; net_to_pay_centimes: number }[];
    expect(bens.map((x) => x.employee_id)).toEqual([emp1]); // emp2 is paid in cash: not in the file
    const inFile = Number(bens[0]!.net_to_pay_centimes);
    const due = Number((await one<{ r: Json }>(as(a, 'rh'), LIST_PAY, [run6])).r.totals.wages.due_centimes);
    const outside = due - inFile; // emp2's net to pay
    expect(inFile).toBeGreaterThan(0);
    expect(outside).toBeGreaterThan(0);

    // Before any file: nothing changes (a cash payment of 1 centime is accepted, then counted against "outside").
    await q(as(a, 'owner'), PAY_RUN, [randomUUID(), run6, 'wages', 'especes', '2026-06-30', 1, null, cashBox, null, 'Avant fichier']);
    const batch1 = (await one<{ id: string }>(as(a, 'rh'), RECORD, [run6, bankId, inFile, 'paie-06.csv', 'c'.repeat(64)])).id;

    // After the export: cash or cheque for the people in the file is refused, nothing written.
    await expect(q(as(a, 'owner'), PAY_RUN, [randomUUID(), run6, 'wages', 'especes', '2026-06-30', inFile, null, cashBox, null, null]))
      .rejects.toThrow('wages_in_transfer_file');
    await expect(q(as(a, 'owner'), PAY_RUN, [randomUUID(), run6, 'wages', 'cheque', '2026-06-30', outside, bankId, null, 'CHQ-1', null]))
      .rejects.toThrow('wages_in_transfer_file'); // outside - 1 centime is all that is left outside the file
    expect(await payCount(run6)).toBe(1);

    // The person outside the file can still be paid in cash (exactly what is left outside the file), not one centime more.
    await q(as(a, 'owner'), PAY_RUN, [randomUUID(), run6, 'wages', 'especes', '2026-06-30', outside - 1, null, cashBox, null, 'Hors fichier']);
    await expect(q(as(a, 'owner'), PAY_RUN, [randomUUID(), run6, 'wages', 'especes', '2026-06-30', 1, null, cashBox, null, null]))
      .rejects.toThrow('wages_in_transfer_file');
    expect(await payCount(run6)).toBe(2);

    // The void: owner only, a reason, once; an unknown file is not found.
    await expect(q(as(a, 'rh'), VOID, [randomUUID(), batch1, 'Pas envoyé'])).rejects.toThrow('forbidden_role');
    await expect(q(as(a, 'owner'), VOID, [randomUUID(), batch1, '  '])).rejects.toThrow('reason_required');
    await expect(q(as(a, 'owner'), VOID, [randomUUID(), randomUUID(), 'Pas envoyé'])).rejects.toThrow('not_found');
    await expect(q(as(b, 'owner'), VOID, [randomUUID(), batch1, 'Pas envoyé'])).rejects.toThrow();
    const ev = randomUUID();
    expect((await one<{ id: string }>(as(a, 'owner'), VOID, [ev, batch1, 'Fichier jamais envoyé'])).id).toBe(batch1);
    expect((await one<{ id: string }>(as(a, 'owner'), VOID, [ev, batch1, 'Fichier jamais envoyé'])).id).toBe(batch1); // replay
    await expect(q(as(a, 'owner'), VOID, [randomUUID(), batch1, 'Encore'])).rejects.toThrow('invalid_transition');
    const listed = (await one<{ r: Json[] }>(as(a, 'rh'), LIST_BATCHES, [run6])).r;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: batch1, void_reason: 'Fichier jamais envoyé' });
    expect(listed[0]!.voided_at).toBeTruthy();
    // The void is append-only.
    await expect(admin(`UPDATE payroll_transfer_batch_voids SET reason = 'x' WHERE batch_id = $1`, [batch1])).rejects.toThrow();
    await expect(admin(`DELETE FROM payroll_transfer_batch_voids WHERE batch_id = $1`, [batch1])).rejects.toThrow();

    // A voided file does not count for transfer_exists: a new file is exported without confirm_reissue, and it blocks
    // cash for the people in it again.
    const batch2 = (await one<{ id: string }>(as(a, 'rh'), RECORD, [run6, bankId, inFile, 'paie-06-b.csv', 'd'.repeat(64)])).id;
    await expect(q(as(a, 'owner'), PAY_RUN, [randomUUID(), run6, 'wages', 'especes', '2026-06-30', 1000, null, cashBox, null, null]))
      .rejects.toThrow('wages_in_transfer_file');
    await expect(q(as(a, 'rh'), RECORD, [run6, bankId, inFile, 'paie-06-c.csv', 'e'.repeat(64)])).rejects.toThrow('transfer_exists');

    // Once every live file is voided, the person in it can be paid in cash; the bank transfer of the rest still works.
    await q(as(a, 'owner'), VOID, [randomUUID(), batch2, 'Paiement en espèces décidé']);
    await q(as(a, 'owner'), PAY_RUN, [randomUUID(), run6, 'wages', 'especes', '2026-06-30', 1000, null, cashBox, null, 'Après annulation']);
    await q(as(a, 'owner'), PAY_RUN, [randomUUID(), run6, 'wages', 'virement', '2026-06-30', inFile - 1000, bankId, null, 'VIR-0626', null]);
    const end = (await one<{ r: Json }>(as(a, 'rh'), LIST_PAY, [run6])).r;
    expect(end.totals.wages.remaining_centimes).toBe(0);
    expect(await payCount(run6)).toBe(4);
  });

  it('two live files (reissue): voiding the newest leaves the older one blocking cash and a new export; voiding both frees cash', async () => {
    const run8 = await openAndPostMonth(a, 2026, 8, []);
    const tdata = (await one<{ d: Json }>(as(a, 'rh'), `SELECT app._payroll_run_transfer_data($1, NULL) AS d`, [run8])).d;
    const inFile = (tdata.beneficiaries as { net_to_pay_centimes: number }[]).reduce((s, x) => s + Number(x.net_to_pay_centimes), 0);
    const REISSUE = `SELECT app._payroll_transfer_batch_record($1, 'csv', $2, 1, $3, $4, $5, '{}'::jsonb, true)::text AS id`;
    const older = (await one<{ id: string }>(as(a, 'rh'), RECORD, [run8, bankId, inFile, 'paie-08.csv', '1'.repeat(64)])).id;
    const rh = as(a, 'rh');
    const pinHash = await transferSession(rh);
    const [batch] = await withTransferSession<{ id: string }>(rh, pinHash, REISSUE, [run8, bankId, inFile, 'paie-08-b.csv', '2'.repeat(64)]);
    const newer = batch!.id;
    const due = Number((await one<{ r: Json }>(as(a, 'rh'), LIST_PAY, [run8])).r.totals.wages.due_centimes);
    // Everything due outside the file plus one centime of the wages in it.
    const cash = () => q(as(a, 'owner'), PAY_RUN, [randomUUID(), run8, 'wages', 'especes', '2026-08-31', due - inFile + 1, null, cashBox, null, null]);

    await q(as(a, 'owner'), VOID, [randomUUID(), newer, 'Doublon jamais envoyé']);
    await expect(cash()).rejects.toThrow('wages_in_transfer_file');
    await expect(q(as(a, 'rh'), RECORD, [run8, bankId, inFile, 'paie-08-c.csv', '3'.repeat(64)])).rejects.toThrow('transfer_exists');
    await expect(withTransferSession(rh, pinHash, REISSUE, [run8, bankId, inFile, 'paie-08-c.csv', '3'.repeat(64)]))
      .rejects.toThrow('pin_required');
    expect(await payCount(run8)).toBe(0);

    await q(as(a, 'owner'), VOID, [randomUUID(), older, 'Paiement en espèces décidé']);
    await cash();
    expect(await payCount(run8)).toBe(1);
    const listed = (await one<{ r: Json[] }>(as(a, 'rh'), LIST_BATCHES, [run8])).r;
    expect(listed.map((x) => [x.id, Boolean(x.voided_at)])).toEqual([[newer, true], [older, true]]);
  });

  it('recording the bank transfer itself stays possible while the file is live', async () => {
    const run7 = await openAndPostMonth(a, 2026, 7, []);
    const tdata = (await one<{ d: Json }>(as(a, 'rh'), `SELECT app._payroll_run_transfer_data($1, NULL) AS d`, [run7])).d;
    const inFile = (tdata.beneficiaries as { net_to_pay_centimes: number }[]).reduce((s, x) => s + Number(x.net_to_pay_centimes), 0);
    await q(as(a, 'rh'), RECORD, [run7, bankId, inFile, 'paie-07.csv', 'f'.repeat(64)]);
    await q(as(a, 'owner'), PAY_RUN, [randomUUID(), run7, 'wages', 'virement', '2026-07-31', inFile, bankId, null, 'VIR-0726', null]);
    expect(await payCount(run7)).toBe(1);
  });
});

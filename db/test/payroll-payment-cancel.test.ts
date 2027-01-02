// 1641: the owner cancels a wrong pay run payment: the entry is reversed, cash goes back, the run can be cancelled again.
// And a person paid by the day with no time gets a notice.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, payrollNoEarlierPay, type TestDb, type UserCtx } from '../src/testing.js';

type Json = Record<string, any>;
let t: TestDb;
let a: SeededCompany;
let b: SeededCompany;

const as = (c: SeededCompany, role: Role): UserCtx => ({ companyId: c.companyId, userId: c.userIds[role], deviceId: c.deviceId });
const q = <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, (x) => x<T & Json>(sql, args));
const one = async <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => (await q<T>(ctx, sql, args))[0]!;
const admin = <T = Json>(sql: string, args: unknown[] = []) => t.asAdmin((x) => x<T & Json>(sql, args));

const CANCEL = 'SELECT app.payroll_run_payment_cancel_once($1, $2, $3)::text AS id';
const REVERSE = 'SELECT app.payroll_run_reverse_once($1, $2, $3)::text AS id';
const pay = async (c: SeededCompany, run: string, kind: string, method: string, on: string, amount: number, cash: string | null = null) =>
  (await one<{ id: string }>(as(c, 'rh'), 'SELECT app.payroll_run_pay_once($1, $2, $3, $4, $5, $6, NULL, $7, NULL, NULL)::text AS id',
    [randomUUID(), run, kind, method, on, amount, cash])).id;
const cancel = (c: SeededCompany, payment: string, reason = 'Mauvais montant') => q(as(c, 'owner'), CANCEL, [randomUUID(), payment, reason]);
const listed = async (c: SeededCompany, run: string) => (await one<{ r: Json }>(as(c, 'rh'), 'SELECT app.payroll_run_payments_list($1) AS r', [run])).r;
const checks = async (c: SeededCompany) => q<{ code: string; diff: string }>(as(c, 'owner'), 'SELECT code, diff_centimes::text AS diff FROM app.ledger_checks()');
const inBox = async (c: SeededCompany, box: string) =>
  (await admin<{ s: string }>('SELECT coalesce(sum(amount_centimes), 0)::text AS s FROM cash_movements WHERE company_id = $1 AND register_id = $2', [c.companyId, box]))[0]!.s;

async function employee(c: SeededCompany, basis: 'mois' | 'jour', amount: number) {
  const [row] = await admin<{ id: string }>(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on, active)
     VALUES ($1, $2, 'p/f.jpg', 0, 'permanent', $3, 'immatricule', '2020-01-01', true) RETURNING id::text AS id`,
    [c.companyId, `Salarié ${basis} fictif`, String(100000000 + Math.floor(Math.random() * 8e8))]);
  await q(as(c, 'rh'), `SELECT app.employee_pay_terms_set_once($1, $2, '2026-01-01', $3, $4, 'manual', '2020-01-01', false, 'cdi')`,
    [randomUUID(), row!.id, basis, amount]);
  await q(as(c, 'rh'), `SELECT app.employee_pay_facts_set_once($1, $2, '2026-01-01', 0, 'celibataire', NULL, 'virement')`, [randomUUID(), row!.id]);
  return row!.id;
}

async function openRun(c: SeededCompany, month: number) {
  await payrollNoEarlierPay(t, as(c, 'rh'), 2026);
  const id = (await one<{ id: string }>(as(c, 'rh'), 'SELECT app.payroll_run_open_once($1, 2026, $2)::text AS id', [randomUUID(), month])).id;
  await q(as(c, 'rh'), 'SELECT app.payroll_run_compute($1)', [id]);
  return id;
}
async function postRun(c: SeededCompany, month: number) {
  const id = await openRun(c, month);
  await q(as(c, 'owner'), 'SELECT app.payroll_run_check_once($1, $2)', [randomUUID(), id]);
  await q(as(c, 'owner'), 'SELECT app.payroll_run_post_once($1, $2)', [randomUUID(), id]);
  return id;
}

async function cashBox(c: SeededCompany) {
  return t.asAdmin(async (x) => {
    await x(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true), set_config('app.device_id', $3, true)`,
      [c.companyId, c.userIds.owner, c.deviceId]);
    const [box] = await x<{ id: string }>(`SELECT app.create_cash_register('Caisse 1641')::text AS id`);
    await x(`SELECT app._post_cash($1, 'from_bank', 2000000, '2026-03-02', 'manual', NULL, 'Fond de caisse')`, [box!.id]);
    return box!.id;
  });
}

beforeAll(async () => {
  t = await createTestDb();
  a = await seedCompany(t, 'Société 1641 fictive');
  b = await seedCompany(t, 'Société 1641 sans comptabilité fictive');
  for (const c of [a, b]) {
    await q(as(c, 'owner'), 'SELECT app.set_payroll_enabled(true)');
    await employee(c, 'mois', 800000);
  }
}, 240_000);
afterAll(async () => { await t?.db.close(); });

describe('books on', () => {
  let box: string;
  let run: string;

  it('reverses the entry, puts the cash back and frees the run', async () => {
    await q(as(a, 'owner'), `SELECT app.ledger_activate_once($1, '2026-01-01', true)`, [randomUUID()]);
    box = await cashBox(a);
    run = await postRun(a, 3);
    const due = (await listed(a, run)).totals as Json;
    const cash = await pay(a, run, 'wages', 'especes', '2026-03-31', 100000, box);
    const bank = await pay(a, run, 'wages', 'virement', '2026-03-31', due.wages.due_centimes - 100000);
    const cnss = await pay(a, run, 'cnss', 'virement', '2026-04-10', due.cnss.due_centimes);
    const ir = await pay(a, run, 'ir', 'virement', '2026-04-10', Math.ceil(due.ir.due_centimes / 100) * 100);
    expect(await inBox(a, box)).toBe('1900000');
    await expect(q(as(a, 'owner'), REVERSE, [randomUUID(), run, 'Erreur'])).rejects.toThrow('payments_exist');

    // Who, why, whose.
    await expect(q(as(a, 'rh'), CANCEL, [randomUUID(), cash, 'Erreur'])).rejects.toThrow('forbidden_role');
    await expect(q(as(a, 'owner'), CANCEL, [randomUUID(), cash, '  '])).rejects.toThrow('reason_required');
    await expect(q(as(a, 'owner'), CANCEL, [randomUUID(), cash, 'x'.repeat(301)])).rejects.toThrow('invalid_input');
    await expect(q(as(b, 'owner'), CANCEL, [randomUUID(), cash, 'Erreur'])).rejects.toThrow('not_found');
    await expect(t.asUser(as(a, 'owner'), async (x) => {
      await x(`SELECT set_config('app.ai_channel', '1', true)`);
      return x(CANCEL, [randomUUID(), cash, 'Erreur']);
    })).rejects.toThrow('forbidden_role');

    // The same request sent twice cancels once; a second cancellation is refused.
    const event = randomUUID();
    expect((await one(as(a, 'owner'), CANCEL, [event, cash, ' Mauvais montant '])).id).toBe(cash);
    expect((await one(as(a, 'owner'), CANCEL, [event, cash, ' Mauvais montant '])).id).toBe(cash);
    await expect(cancel(a, cash)).rejects.toThrow('already_decided');
    expect(await inBox(a, box)).toBe('2000000');

    const after = await listed(a, run);
    expect(after.totals.wages).toMatchObject({ paid_centimes: due.wages.due_centimes - 100000, remaining_centimes: 100000 });
    expect((after.payments as Json[]).map((p) => p.id)).not.toContain(cash);
    expect(after.cancelled).toMatchObject([{ id: cash, amount_centimes: 100000, paid_on: '2026-03-31', cancel_reason: 'Mauvais montant' }]);
    expect((await checks(a)).filter((x) => x.diff !== '0')).toEqual([]);

    // Each payment and its cancellation net to zero on every account, on the day of the payment.
    for (const p of [bank, cnss, ir]) await cancel(a, p);
    expect(await admin(
      `SELECT l.account_id, e.entry_date FROM ledger_entries e JOIN ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
        WHERE e.company_id = $1 AND e.source_id = ANY ($2::uuid[]) GROUP BY 1, 2
       HAVING sum(l.debit_centimes - l.credit_centimes) <> 0`, [a.companyId, [cash, bank, cnss, ir]])).toEqual([]);
    expect((await admin(`SELECT count(*)::int AS n FROM ledger_entries WHERE company_id = $1 AND source_event = 'pay_cancel' AND reverses_id IS NOT NULL`,
      [a.companyId]))[0]!.n).toBe(4);
    expect((await checks(a)).filter((x) => x.diff !== '0')).toEqual([]);
    expect((await listed(a, run)).totals).toEqual(due);

    // Paid again, rightly; then all is cancelled and the run with it.
    const again = await pay(a, run, 'wages', 'virement', '2026-03-31', due.wages.due_centimes);
    await expect(q(as(a, 'owner'), REVERSE, [randomUUID(), run, 'Erreur'])).rejects.toThrow('payments_exist');
    await cancel(a, again);
    await q(as(a, 'owner'), REVERSE, [randomUUID(), run, 'Paie refaite']);
    expect((await checks(a)).filter((x) => x.diff !== '0')).toEqual([]);
  });

  it('never changes nor deletes a payment, and refuses a locked month', async () => {
    const r = await postRun(a, 4);
    const p = await pay(a, r, 'wages', 'virement', '2026-04-30', 100000);
    await expect(admin('UPDATE pay_run_payments SET amount_centimes = 1 WHERE id = $1', [p])).rejects.toThrow('immutable_row');
    await expect(admin(`UPDATE pay_run_payments SET cancelled_at = now() WHERE id = $1`, [p])).rejects.toThrow('pay_run_payments_cancel_check');
    await expect(admin('DELETE FROM pay_run_payments WHERE id = $1', [p])).rejects.toThrow('immutable_row');
    await admin(`UPDATE fiscal_periods SET status = 'locked', locked_at = now() WHERE company_id = $1 AND start_date = '2026-04-01'`, [a.companyId]);
    await expect(cancel(a, p)).rejects.toThrow('period_locked');
    await admin(`UPDATE fiscal_periods SET status = 'open', locked_at = NULL WHERE company_id = $1 AND start_date = '2026-04-01'`, [a.companyId]);
    await cancel(a, p);
    await expect(admin(`UPDATE pay_run_payments SET cancelled_at = NULL, cancelled_by = NULL, cancel_reason = NULL WHERE id = $1`, [p]))
      .rejects.toThrow('immutable_row');
  });
});

describe('books switched on later', () => {
  it('replays a payment and its cancellation, and carries nothing wrong over the start', async () => {
    const box = await cashBox(b);
    const march = await postRun(b, 3);
    const marchDue = (await listed(b, march)).totals.wages.due_centimes as number;
    await cancel(b, await pay(b, march, 'wages', 'especes', '2026-03-31', 100000, box));
    const kept = await pay(b, march, 'wages', 'virement', '2026-03-31', marchDue);
    const april = await postRun(b, 4);
    const wrong = await pay(b, april, 'wages', 'especes', '2026-04-30', 200000, box);
    await cancel(b, wrong);
    await pay(b, april, 'wages', 'especes', '2026-04-30', 300000, box);

    await q(as(b, 'owner'), `SELECT app.ledger_activate_once($1, '2026-04-01', true)`, [randomUUID()]);
    expect((await admin(`SELECT source_event FROM ledger_entries WHERE company_id = $1 AND source_id = $2 ORDER BY source_event`,
      [b.companyId, wrong])).map((x) => x.source_event)).toEqual(['pay', 'pay_cancel']);
    // 8900 waits for the accountant's opening entry, as for any company.
    expect((await checks(b)).filter((x) => x.diff !== '0').map((x) => x.code)).toEqual(['opening_account']);
    // Paid before the books start: its money is in the opening balances.
    await expect(cancel(b, kept)).rejects.toThrow('period_locked');
  });
});

describe('paid by the day with no time', () => {
  const codes = async (run: string, emp: string) => (await admin<{ warnings: Json[] }>(
    'SELECT warnings FROM pay_run_employees WHERE company_id = $1 AND run_id = $2 AND employee_id = $3', [a.companyId, run, emp]))[0]!
    .warnings.map((w) => [w.code, w.blocking]);

  it('says so, and stops once days are typed', async () => {
    const day = await employee(a, 'jour', 20000);
    const run = await openRun(a, 5);
    expect(await codes(run, day)).toContainEqual(['no_time_counted', false]);
    for (const typed of [{ full_days: 3 }, { paid_leave_days: 1 }]) {
      await q(as(a, 'rh'), 'SELECT app.payroll_run_fill_once($1, $2, $3, $4::jsonb)', [randomUUID(), run, day, JSON.stringify(typed)]);
      await q(as(a, 'rh'), 'SELECT app.payroll_run_compute($1)', [run]);
      expect((await codes(run, day)).map((x) => x[0])).not.toContain('no_time_counted');
    }
  });
});

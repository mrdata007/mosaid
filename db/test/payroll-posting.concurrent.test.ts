// Payroll C6 under parallel callers, on two connections. PGlite has one connection, so this runs only against a real
// Postgres (TEST_DATABASE_URL). Invented people.
//
// What must hold:
//   - two postings of the same company and year never share or skip a number (the counter rows queue them);
//   - lock order run -> employees: a posting takes no lock on an employees row, so it finishes while a pay terms
//     writer holds the employee; a writer that waited on the run row (its stale trigger) finds the run posted and
//     goes through, leaving the posted run alone; a posting that waited on a writer's run update sees the run back in
//     brouillon and refuses (invalid_transition). Never a deadlock.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, ledgerOn, payrollNoEarlierPay, type TestDb } from '../src/testing.js';

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('payroll posting on two connections (real Postgres)', () => {
  let t: TestDb;
  let c1: Db;
  let c2: Db;
  let pid1: number;
  let pid2: number;
  let co: SeededCompany;
  const people: string[] = [];

  const as = (role: Role) => ({ companyId: co.companyId, userId: co.userIds[role], deviceId: co.deviceId });
  const q = <T extends object>(role: Role, sql: string, args: unknown[] = []) => t.asUser(as(role), (x) => x<T>(sql, args));

  async function begin(c: Db, role: Role): Promise<void> {
    await c.exec('BEGIN');
    await c.exec('SET LOCAL ROLE app_user');
    await c.query(`SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', $3, true)`,
      [co.userIds[role], co.companyId, co.deviceId]);
  }
  async function waitUntilBlocked(pid: number): Promise<void> {
    for (let i = 0; i < 300; i++) {
      const rows = await t.db.query<{ w: string | null }>('SELECT wait_event_type AS w FROM pg_stat_activity WHERE pid = $1', [pid]);
      if (rows[0]?.w === 'Lock') return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`backend ${pid} never waited on a lock`);
  }
  const settle = (c: Db, call: Promise<unknown>): Promise<string> =>
    call.then(async () => { await c.exec('COMMIT'); return 'ok'; },
      async (e: unknown) => { await c.exec('ROLLBACK'); return e instanceof Error ? e.message : String(e); });

  /** A checked run of the month (rh prepares, the owner checks). */
  async function checkedRun(month: number): Promise<string> {
    // 1178 guard (lead, #305): this fixture starts its payroll after January; its staff had no earlier pay this year.
    await payrollNoEarlierPay(t, as('rh'), 2026);
    const [r] = await q<{ id: string }>('rh', 'SELECT app.payroll_run_open_once($1, 2026, $2)::text AS id', [randomUUID(), month]);
    await q('rh', 'SELECT app.payroll_run_compute($1)', [r!.id]);
    await q('owner', 'SELECT app.payroll_run_check_once($1, $2)', [randomUUID(), r!.id]);
    return r!.id;
  }
  const POST = 'SELECT app.payroll_run_post_once($1, $2)::text AS id';
  const TERMS = `SELECT app.employee_pay_terms_set_once($1, $2, $3::date, 'mois', $4, 'manual', NULL, false, 'cdi')`;
  const status = async (run: string) => (await t.db.query<{ s: string }>('SELECT status AS s FROM pay_runs WHERE id = $1', [run]))[0]!.s;

  beforeAll(async () => {
    t = await createTestDb();
    c1 = await openPg(t.url as string);
    c2 = await openPg(t.url as string);
    pid1 = Number((await c1.query<{ p: number }>('SELECT pg_backend_pid() AS p'))[0]?.p);
    pid2 = Number((await c2.query<{ p: number }>('SELECT pg_backend_pid() AS p'))[0]?.p);
    co = await seedCompany(t, 'Paie concurrente fictive');
    await q('owner', 'SELECT app.set_payroll_enabled(true)');
    await ledgerOn(t, co.companyId, '2026-01-01');
    await t.asAdmin((x) => x(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
                                FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`));
    for (const name of ['Salariée fictive 1', 'Salarié fictif 2']) {
      const [e] = await t.asAdmin((x) => x<{ id: string }>(
        `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, cnss_number, cnss_state, hired_on)
         VALUES ($1, $2, 'p/f.jpg', 0, $3, 'immatricule', '2019-01-01') RETURNING id::text AS id`, [co.companyId, name, `TCONC${people.length}`]));
      people.push(e!.id);
      await q('rh', TERMS, [randomUUID(), e!.id, '2026-01-01', 500000 + people.length * 100000]);
      await q('rh', `SELECT app.employee_pay_facts_set_once($1, $2, '2026-01-01', 0, 'marie', NULL, 'virement')`, [randomUUID(), e!.id]);
    }
  }, 300_000);

  afterAll(async () => {
    await c1?.close();
    await c2?.close();
    await t?.db.close();
  });

  // 0973 (cumulative IR, Fable review): a posting takes a company-and-year lock before its freshness check. April was
  // computed before March was posted, so its year to date no longer holds once March is in: the second posting waits on
  // the year lock, then refuses (stale) instead of posting April's IR without March. Computed again, it posts.
  it('two postings of the same year queue on the year lock: the second is stale, then posts; numbers 1..4, no gap', async () => {
    const [mar, apr] = [await checkedRun(3), await checkedRun(4)];
    await begin(c1, 'owner');
    await begin(c2, 'owner');
    await c1.query(POST, [randomUUID(), mar]);
    const second = settle(c2, c2.query(POST, [randomUUID(), apr]));
    await waitUntilBlocked(pid2);
    await c1.exec('COMMIT');
    expect(await second).toBe('stale');
    await q('rh', 'SELECT app.payroll_run_compute($1)', [apr]);
    await q('owner', 'SELECT app.payroll_run_check_once($1, $2)', [randomUUID(), apr]);
    await q('owner', POST, [randomUUID(), apr]);
    const aprSlip = await t.db.query<{ m: number }>(
      `SELECT (totals ->> 'ytd_months')::int AS m FROM payslips WHERE run_id = $1 LIMIT 1`, [apr]);
    expect(aprSlip).toEqual([{ m: 2 }]);
    const slips = await t.db.query<{ n: number }>('SELECT number AS n FROM payslips WHERE company_id = $1 ORDER BY number', [co.companyId]);
    expect(slips.map((r) => r.n)).toEqual([1, 2, 3, 4]);
    const runs = await t.db.query<{ n: string }>('SELECT number AS n FROM pay_runs WHERE id IN ($1, $2) ORDER BY number', [mar, apr]);
    expect(runs.map((r) => r.n)).toEqual(['PAIE-2026-0001', 'PAIE-2026-0002']);
  });

  it('a posting finishes while another transaction holds the employee row FOR UPDATE (no employee lock taken)', async () => {
    const may = await checkedRun(5);
    await c2.exec('BEGIN');
    await c2.query('SELECT 1 FROM employees WHERE id = ANY($1::uuid[]) FOR UPDATE', [people]);
    await begin(c1, 'owner');
    const posted = await Promise.race([
      c1.query(POST, [randomUUID(), may]).then(() => 'posted'),
      new Promise<string>((r) => setTimeout(() => r('blocked'), 5_000)),
    ]);
    expect(posted).toBe('posted');
    await c1.exec('COMMIT');
    await c2.exec('COMMIT');
    expect(await status(may)).toBe('valide');
  });

  it('post first, then a pay terms change of the month: the writer waits on the run, then goes through; the run stays posted', async () => {
    const jun = await checkedRun(6);
    await begin(c1, 'owner');
    await begin(c2, 'rh');
    await c1.query(POST, [randomUUID(), jun]);
    const writer = settle(c2, c2.query(TERMS, [randomUUID(), people[0], '2026-06-01', 990000]));
    await waitUntilBlocked(pid2);
    await c1.exec('COMMIT');
    expect(await writer).toBe('ok');
    expect(await status(jun)).toBe('valide');
    expect(await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM employee_pay_terms WHERE employee_id = $1 AND valid_from = '2026-06-01'`,
      [people[0]])).toEqual([{ n: 1 }]);
  });

  it('a pay terms change first, then the posting: the posting waits on the run, then refuses (invalid_transition)', async () => {
    const jul = await checkedRun(7);
    await begin(c2, 'rh');
    await begin(c1, 'owner');
    await c2.query(TERMS, [randomUUID(), people[1], '2026-07-01', 880000]);
    const posting = settle(c1, c1.query(POST, [randomUUID(), jul]));
    await waitUntilBlocked(pid1);
    await c2.exec('COMMIT');
    expect(await posting).toBe('invalid_transition');
    expect(await status(jul)).toBe('brouillon');
  });
});

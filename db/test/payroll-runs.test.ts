// Payroll C4 (0956-0958): pay runs. Open a month, fill what RH types, compute with the C3 engine, check.
// Invented people only. The golden payslips G1-G12 (plan §6) go through a real run, each from its own time source:
// monthly staff typed (manual), the day worker from validated Pointage sheets, the hourly worker from validated
// timesheet lines. Parameters are the unsigned 2026 seed of 0951; the check needs them signed (rate_unverified).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GOLDEN } from '../scripts/payroll-golden.js';
import { seedCompany, seedProduction, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, payrollNoEarlierPay, payrollRatesUnsigned, type TestDb, type UserCtx } from '../src/testing.js';
import { acceptPendingSteps } from './fixtures/steps.js';

type Json = Record<string, any>;
let t: TestDb;
let a: SeededCompany;
let b: SeededCompany;
let off: SeededCompany;
let connector: string;
let siteA: string;
let siteB: string;
const gold = new Map<string, string>(); // G id -> employee id (company a)
const named = new Map<string, string>(); // other people
let run: string; // company a, 2026-03

const as = (c: SeededCompany, role: Role, deviceId = c.deviceId): UserCtx => ({ companyId: c.companyId, userId: c.userIds[role], deviceId });
const q = <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, (x) => x<T & Json>(sql, args));
const one = async <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => (await q<T>(ctx, sql, args))[0]!;
const admin = <T = Json>(sql: string, args: unknown[] = []) => t.asAdmin((x) => x<T & Json>(sql, args));
const ai = (ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, async (x) => {
  await x("SELECT set_config('app.ai_channel', '1', true)");
  return x(sql, args);
});

const OPEN = 'SELECT app.payroll_run_open_once($1, $2, $3)::text AS id';
const FILL = 'SELECT app.payroll_run_fill_once($1, $2, $3, $4::jsonb)::text AS id';
const COMPUTE = 'SELECT app.payroll_run_compute($1) AS r';
const CHECK = 'SELECT app.payroll_run_check_once($1, $2)::text AS id';
const GET = 'SELECT app.payroll_run_get($1) AS r';
const LIST = 'SELECT * FROM app.payroll_runs_list()';
const TERMS = 'SELECT app.employee_pay_terms_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9)::text AS id';
const FACTS = 'SELECT app.employee_pay_facts_set_once($1, $2, $3, $4, $5, $6, $7)::text AS id';
const SETTINGS = 'SELECT app.payroll_settings_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)::text AS id';

// 1178 guard (lead, #305): these fixtures start their payroll after January; before a run of a later month their staff
// get "no earlier pay before Mosaid" (payrollNoEarlierPay, the Reprise des cumuls bulk action), as RH would tick it.
const open = async (ctx: UserCtx, year: number, month: number, event = randomUUID()) => {
  if (month > 1 && month <= 12) await payrollNoEarlierPay(t, ctx, year);
  return one<{ id: string }>(ctx, OPEN, [event, year, month]).then((r) => r.id);
};
const fill = (ctx: UserCtx, runId: string, emp: string, typed: Json, event = randomUUID()) =>
  one<{ id: string }>(ctx, FILL, [event, runId, emp, JSON.stringify(typed)]).then((r) => r.id);
const compute = (ctx: UserCtx, runId: string) => one<{ r: Json }>(ctx, COMPUTE, [runId]).then((r) => r.r);
const check = (ctx: UserCtx, runId: string, event = randomUUID()) => one<{ id: string }>(ctx, CHECK, [event, runId]).then((r) => r.id);
const get = (ctx: UserCtx, runId: string) => one<{ r: Json }>(ctx, GET, [runId]).then((r) => r.r);
const person = (r: Json, emp: string) => (r.people as Json[]).find((p) => p.employee_id === emp)!;
const terms = (ctx: UserCtx, emp: string, from: string, basis: string, amount: number, source: string, seniority: string | null = null) =>
  q(ctx, TERMS, [randomUUID(), emp, from, basis, amount, source, seniority, false, 'cdi']);
const facts = (ctx: UserCtx, emp: string, from: string, dependents: number, address: string | null = null) =>
  q(ctx, FACTS, [randomUUID(), emp, from, dependents, 'marie', address, 'virement']);
const status = (runId: string) => admin<{ status: string; stale_reason: string | null }>(
  'SELECT status, stale_reason FROM pay_runs WHERE id = $1', [runId]).then(([r]) => r!);

let cnssSeq = 0;
async function employee(c: SeededCompany, name: string, extra: Json = {}): Promise<string> {
  const cnss = extra.cnss === false ? null : `TCNSS${String(++cnssSeq).padStart(4, '0')}`;
  const [row] = await admin<{ id: string }>(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state,
                            hired_on, left_on, active, pay_basis)
     VALUES ($1, $2, 'p/face.jpg', 0, $3, $4, CASE WHEN $4::text IS NULL THEN 'a_immatriculer' ELSE 'immatricule' END, $5, $6, $7, $8)
     RETURNING id::text AS id`,
    [c.companyId, name, extra.worker_kind ?? 'permanent', cnss, extra.hired_on ?? '2015-01-01', extra.left_on ?? null,
      extra.active ?? true, extra.pay_basis ?? null]);
  return row!.id;
}

async function site(c: SeededCompany, name: string): Promise<string> {
  return (await one<{ id: string }>(as(c, 'owner'),
    `SELECT app.create_chantier_once($1, NULL, $2, NULL, '{}'::jsonb, 'suivi', ARRAY['Gros œuvre'])::text AS id`, [randomUUID(), name])).id;
}

type Day = { emp: string; state: 'present' | 'demi' | 'absent'; ot?: number; minutes?: number };
/** One roll-call sheet, written as the migration login, then signed and validated unless left brouillon. */
async function sheet(c: SeededCompany, project: string, date: string, days: Day[], to: 'brouillon' | 'signe' | 'valide' = 'valide') {
  const owner = c.userIds.owner;
  return t.asAdmin(async (x) => {
    const [s] = await x<{ id: string }>(
      `INSERT INTO attendance_sheets (company_id, project_id, work_date, client_event_id, created_by, updated_by)
       VALUES ($1, $2, $3, gen_random_uuid(), $4, $4) RETURNING id::text AS id`, [c.companyId, project, date, owner]);
    const ids: string[] = [];
    for (const d of days) {
      const [row] = await x<{ id: string }>(
        `INSERT INTO attendance_days (company_id, sheet_id, project_id, work_date, employee_id, state, minutes, overtime_minutes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id::text AS id`,
        [c.companyId, s!.id, project, date, d.emp, d.state, d.minutes ?? null, d.ot ?? 0, owner]);
      ids.push(row!.id);
    }
    if (to !== 'brouillon') {
      await x(`UPDATE attendance_sheets SET status = 'signe', signed_by = $2, signed_at = now(), head_count = $3 WHERE id = $1`, [s!.id, owner, days.length]);
    }
    if (to === 'valide') {
      await x(`UPDATE attendance_sheets SET status = 'valide', validated_by = $2, validated_at = now() WHERE id = $1`, [s!.id, owner]);
    }
    return { sheet: s!.id, days: ids };
  });
}
/** A signed sheet validated by the office. */
async function validateSheet(c: SeededCompany, sheetId: string) {
  await admin(`UPDATE attendance_sheets SET status = 'valide', validated_by = $2, validated_at = now() WHERE id = $1`, [sheetId, c.userIds.owner]);
}
async function timesheet(c: SeededCompany, project: string, emp: string, date: string, minutes: number, validated = true) {
  const owner = c.userIds.owner;
  const [row] = await admin<{ id: string }>(
    `INSERT INTO timesheet_lines (company_id, employee_id, project_id, work_date, minutes, hourly_cost_centimes, status, validated_by, validated_at, created_by)
     VALUES ($1, $2, $3, $4, $5, 0, $6, $7, $8, $9) RETURNING id::text AS id`,
    [c.companyId, emp, project, date, minutes, validated ? 'validated' : 'draft', validated ? owner : null, validated ? new Date() : null, owner]);
  return row!.id;
}
const march = (day: number) => `2026-03-${String(day).padStart(2, '0')}`;

beforeAll(async () => {
  t = await createTestDb();
  await payrollRatesUnsigned(t); // the gate before any evidence; 1640 itself: db/test/payroll-open.test.ts
  a = await seedCompany(t, 'Paie runs fictive A');
  b = await seedCompany(t, 'Paie runs fictive B');
  off = await seedCompany(t, 'Paie runs éteinte');
  await q(as(a, 'owner'), 'SELECT app.set_payroll_enabled(true)');
  await q(as(b, 'owner'), 'SELECT app.set_payroll_enabled(true)');
  // 0972: a Marches company has payroll from its plan; its owner switches it off (was: off until switched on).
  await q(as(off, 'owner'), 'SELECT app.set_payroll_enabled(false)');
  const [device] = await admin<{ id: string }>(
    `INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by, kind)
     VALUES ($1, 'Connecteur de test', $2, $2, 'connector') RETURNING id::text AS id`, [a.companyId, a.userIds.owner]);
  connector = device!.id;
  siteA = await site(a, 'Chantier fictif paie A');
  siteB = await site(b, 'Chantier fictif paie B');

  // The twelve golden people, each with pay terms and pay facts from January 2026 (in effect in March).
  const rh = as(a, 'rh');
  for (const g of GOLDEN) {
    const emp = await employee(a, `${g.id} fictif`);
    gold.set(g.id, emp);
    const i = g.inputs as Json;
    const [amount, source] = i.pay_basis === 'mois' ? [i.base_monthly_centimes, 'manual']
      : i.pay_basis === 'jour' ? [i.day_rate_centimes, 'attendance'] : [i.hourly_rate_centimes, 'timesheets'];
    await terms(rh, emp, '2026-01-01', i.pay_basis, amount, source, i.seniority_start ?? null);
    await facts(rh, emp, '2026-01-01', i.dependents ?? 0);
  }
  // G10 (BTP day worker): 22 full days, 2 half-days, 8 h overtime on one day, all on validated sheets; one more day
  // counted then reversed by a correction (the app.attendance_month rule: it does not count).
  const g10 = gold.get('G10')!;
  for (let d = 2; d <= 23; d++) await sheet(a, siteA, march(d), [{ emp: g10, state: 'present', ot: d === 5 ? 480 : 0 }]);
  for (const d of [24, 25]) await sheet(a, siteA, march(d), [{ emp: g10, state: 'demi' }]);
  const wrong = await sheet(a, siteA, march(26), [{ emp: g10, state: 'present', ot: 120 }]);
  await admin(`INSERT INTO attendance_days (company_id, sheet_id, project_id, work_date, employee_id, state, overtime_minutes, entry,
                                            reverses_day_id, reason, created_by)
               VALUES ($1, $2, $3, $4, $5, 'present', 120, 'reversal', $6, 'Erreur de saisie', $7)`,
    [a.companyId, wrong.sheet, siteA, march(26), g10, wrong.days[0], a.userIds.owner]);
  // G11 (hourly): 205 h of validated timesheet lines on 25 distinct days (191 h + the 14 h of overtime RH splits);
  // a line of another month and a line of February do not count.
  const g11 = gold.get('G11')!;
  for (let d = 2; d <= 26; d++) await timesheet(a, siteA, g11, march(d), 492);
  await timesheet(a, siteA, g11, '2026-02-27', 480);
  await timesheet(a, siteA, g11, '2026-04-01', 480);

  // People the run lists without paying, and people it never lists.
  named.set('noTerms', await employee(a, 'Sans conditions fictif'));
  named.set('tacheron', await employee(a, 'Tâcheron fictif', { worker_kind: 'tacheron', pay_basis: 'tache' }));
  named.set('leftFeb', await employee(a, 'Parti en février fictif', { left_on: '2026-02-10', active: false }));
  named.set('leftLong', await employee(a, 'Parti depuis longtemps fictif', { left_on: '2025-06-01', active: false }));
  named.set('future', await employee(a, 'Conditions futures fictif'));
  await terms(rh, named.get('future')!, '2026-04-01', 'mois', 900000, 'manual');
  named.set('hiredLater', await employee(a, 'Embauché en avril fictif', { hired_on: '2026-04-10' }));
}, 300_000);

afterAll(async () => { await t?.db.close(); });

describe('tables and wall', () => {
  it('pay_runs and pay_run_employees: forced RLS, owner app_owner, nothing granted, a payroll policy with the AI term', async () => {
    for (const table of ['pay_runs', 'pay_run_employees']) {
      await expect(q(as(a, 'owner'), `SELECT count(*) FROM public.${table}`)).rejects.toMatchObject({ code: '42501' });
      expect(await admin(`SELECT c.relforcerowsecurity AS forced, c.relrowsecurity AS enabled, pg_get_userbyid(c.relowner) AS owner
                            FROM pg_class c WHERE c.oid = $1::regclass`, [`public.${table}`]))
        .toEqual([{ forced: true, enabled: true, owner: 'app_owner' }]);
      const [pol] = await admin<{ expr: string; roles: string }>(
        `SELECT string_agg(coalesce(qual, '') || ' ' || coalesce(with_check, ''), ' ') AS expr, string_agg(roles::text, ',') AS roles
           FROM pg_policies WHERE schemaname = 'public' AND tablename = $1`, [table]);
      expect(pol!.roles).toBe('{app_owner}');
      expect(pol!.expr).toMatch(/payroll\.view/);
      expect(pol!.expr).toMatch(/payroll\.prepare/);
      expect(pol!.expr).toMatch(/_payroll_ai_channel/);
      expect(pol!.expr).toMatch(/payroll_enabled/);
    }
    // app._payroll_compute stays out of app_user's reach; the run functions are the only door.
    expect(await admin(`SELECT has_function_privilege('app_user', 'app._payroll_compute(jsonb,jsonb)', 'EXECUTE') AS ok`)).toEqual([{ ok: false }]);
    for (const fn of ['app._payroll_run_build(uuid,uuid)', 'app._payroll_run_params(integer,integer)', 'app._payroll_profile(uuid,uuid,date)',
      'app._payroll_run_fresh(uuid)', 'app._payroll_run_sync(uuid)']) {
      expect(await admin(`SELECT has_function_privilege('app_user', $1, 'EXECUTE') AS ok`, [fn]), fn).toEqual([{ ok: false }]);
    }
  });
});

describe('a month run for the golden payslips', () => {
  it('opens once per month (replay safe), and lists people left out with their reason', async () => {
    const event = randomUUID();
    run = await open(as(a, 'rh'), 2026, 3, event);
    expect(await open(as(a, 'rh'), 2026, 3, event)).toBe(run);
    await expect(open(as(a, 'owner'), 2026, 3)).rejects.toThrow('run_exists');
    await expect(open(as(a, 'rh'), 2026, 13)).rejects.toThrow('invalid_input');
    const r = await get(as(a, 'rh'), run);
    expect(r).toMatchObject({ year: 2026, month: 3, kind: 'principal', status: 'brouillon', fresh: false,
      warnings: [{ code: 'not_computed', blocking: true }] });
    const reasons = Object.fromEntries((r.people as Json[]).map((p) => [p.employee_id, p.excluded_reason]));
    for (const g of GOLDEN) expect([g.id, reasons[gold.get(g.id)!]]).toEqual([g.id, null]);
    expect(reasons[named.get('noTerms')!]).toBe('no_pay_terms');
    expect(reasons[named.get('tacheron')!]).toBe('piece_work');
    expect(reasons[named.get('leftFeb')!]).toBe('left_before_month');
    // Terms dated from April never reach March.
    expect(reasons[named.get('future')!]).toBe('no_pay_terms');
    expect(named.get('leftLong')! in reasons).toBe(false);
    expect(named.get('hiredLater')! in reasons).toBe(false);
  });

  it('fills what RH types for the month; a replay returns the same row', async () => {
    const rh = as(a, 'rh');
    const event = randomUUID();
    const typed = { advances: [{ ref: 'avance-test-1', amount_centimes: 50000 }] };
    const row = await fill(rh, run, gold.get('G10')!, typed, event);
    expect(await fill(rh, run, gold.get('G10')!, typed, event)).toBe(row);
    await expect(fill(rh, run, gold.get('G10')!, { advances: [] }, event)).rejects.toThrow('invalid_event');
    await fill(rh, run, gold.get('G11')!, { overtime_minutes: { day: 600, night: 240 } });
    await fill(rh, run, gold.get('G12')!, { absence_days: 3 });
    await expect(fill(rh, run, gold.get('G12')!, { absence_days: 1.25 })).rejects.toThrow('invalid_input');
    await expect(fill(rh, run, gold.get('G12')!, { unknown_key: 1 })).rejects.toThrow('invalid_input');
    await expect(fill(rh, run, gold.get('G12')!, { time_source_override: 'manual' })).rejects.toThrow('invalid_input');
    await expect(fill(rh, run, named.get('hiredLater')!, {})).rejects.toThrow('not_found');
    // Typed time the person's source would ignore is refused, never kept and dropped.
    await expect(fill(rh, run, gold.get('G10')!, { full_days: 30 })).rejects.toThrow('payroll_input_invalid');
    await expect(fill(rh, run, gold.get('G11')!, { days_declared: 30 })).rejects.toThrow('payroll_input_invalid');
    await expect(fill(rh, run, gold.get('G2')!, { worked_minutes: 600 })).rejects.toThrow('payroll_input_invalid');
  });

  it('computes G1–G12 through the run to the centime (plan §6)', async () => {
    expect(await compute(as(a, 'rh'), run)).toEqual({ included: 12, excluded: 4, blocking: 0 });
    const r = await get(as(a, 'rh'), run);
    expect(r.fresh).toBe(true);
    for (const g of GOLDEN) {
      const p = person(r, gold.get(g.id)!);
      const tt = p.totals as Record<string, number>;
      const e = g.expected;
      expect({
        id: g.id, gross: tt.gross_centimes, cnss: tt.cnss_employee_centimes, amo: tt.amo_employee_centimes, fraisPro: tt.frais_pro_centimes,
        netTaxable: tt.net_taxable_centimes, ir: tt.ir_centimes, net: tt.net_centimes, netToPay: tt.net_to_pay_centimes,
        cnssEmployer: tt.cnss_employer_centimes, familyAllowances: tt.family_allowances_centimes, amoEmployer: tt.amo_employer_centimes,
        tfp: tt.tfp_centimes, employerTotal: tt.employer_total_centimes,
      }).toEqual({
        id: g.id, gross: e.gross, cnss: e.cnss, amo: e.amo, fraisPro: e.fraisPro, netTaxable: e.netTaxable, ir: e.ir, net: e.net,
        netToPay: e.netToPay, cnssEmployer: e.cnssEmployer, familyAllowances: e.familyAllowances, amoEmployer: e.amoEmployer,
        tfp: e.tfp, employerTotal: e.employerTotal,
      });
      for (const [rubric, amount] of Object.entries(e.gains)) {
        expect([g.id, rubric, (p.lines as Json[]).filter((l) => l.rubric === rubric).reduce((s, l) => s + l.gain_centimes, 0)])
          .toEqual([g.id, rubric, amount]);
      }
      if (e.daysDeclared !== undefined) expect([g.id, tt.days_declared]).toEqual([g.id, e.daysDeclared]);
      expect([g.id, p.warnings]).toEqual([g.id, []]);
    }
    // Each person's time came from their own source.
    const g10 = person(r, gold.get('G10')!);
    expect(g10.source.time).toMatchObject({ kind: 'attendance', full_days: 22, half_days: 2, overtime_minutes: 480, rows: 26 });
    expect(g10.inputs).toMatchObject({ full_days: 22, half_days: 2, overtime_minutes: { day: 480 } });
    const g11 = person(r, gold.get('G11')!);
    expect(g11.source.time).toMatchObject({ kind: 'timesheets', minutes: 205 * 60, days: 25, rows: 25 });
    // Hourly staff (D1/E4, 0970): declared days = normal hours × 26 / 191 (art. 238), never hours / 8 (23,9) nor the
    // 25 distinct dates: the run passes no days_declared, the engine derives 191 h → 26.
    expect(g11.inputs).toMatchObject({ worked_minutes: 191 * 60, overtime_minutes: { day: 600, night: 240 } });
    expect(g11.inputs.days_declared).toBeUndefined();
    expect(g11.totals.days_declared).toBe(26);
    expect(person(r, gold.get('G2')!).source.time).toEqual({ kind: 'manual' });
    const list = await q(as(a, 'rh'), LIST);
    expect(list).toHaveLength(1);
    // bigint: a string from pg, a number from PGlite.
    expect({ ...list[0], gross_centimes: Number(list[0]!.gross_centimes) }).toMatchObject({ year: 2026, month: 3, status: 'brouillon',
      stale: false, people: 16, included: 12, gross_centimes: GOLDEN.reduce((s, g) => s + g.expected.gross, 0) });
  });

  it('stores what the engine used, so the run is reproducible from its snapshot alone', async () => {
    const [run0] = await admin<{ s: Json }>('SELECT params_snapshot AS s FROM pay_runs WHERE id = $1', [run]);
    const snap = run0!.s;
    expect(snap.month).toBe('2026-03');
    expect(snap.legal.every((l: Json) => l.valid_from === '2026-01-01' && l.valid_to === '2026-12-31' && l.code.startsWith('payroll.'))).toBe(true);
    expect(Object.keys(snap.p_params)).toContain('payroll.cnss_capped');
    expect(snap.p_params.settings).toEqual({});
    const rows = await admin<{ inputs: Json; result: Json; s: Json }>(
      'SELECT inputs, result, params_snapshot AS s FROM pay_run_employees WHERE run_id = $1 AND excluded_reason IS NULL', [run]);
    expect(rows).toHaveLength(12);
    for (const row of rows) {
      expect(row.s.choices).toEqual({
        ir_rounding: 'centime', line_rounding: 'half_away_from_zero', declared_half_days: 'round_up',
        seniority_order: 'overtime_then_seniority', seniority_step: 'anniversary_month', monthly_hours: 191,
        hours_per_day: 8, absence_divisor_days: 26, amo_solidarity_only: false, cnss_hours_rounding: 'nearest',
      });
      expect(row.s.legal.map((l: Json) => l.code)).toEqual([...row.s.params_used].sort());
      const [again] = await admin<{ r: Json }>('SELECT app._payroll_compute($1::jsonb, $2::jsonb) AS r',
        [JSON.stringify(row.inputs), JSON.stringify(snap.p_params)]);
      expect({ lines: again!.r.lines, totals: again!.r.totals, warnings: again!.r.warnings }).toEqual(row.result);
    }
  });

  it('check: payroll.check only, not the preparer unless owner, and never with an unsigned rate', async () => {
    // rh prepares but does not hold payroll.check (plan §5.1).
    await expect(check(as(a, 'rh'), run)).rejects.toThrow('forbidden_role');
    // Every 2026 rate is still unsigned: the check is blocked and says which.
    await expect(check(as(a, 'owner'), run)).rejects.toThrow('run_blocked');
    const w = (await get(as(a, 'rh'), run)).warnings as Json[];
    expect(w.map((x) => x.code)).toEqual(['rate_unverified']);
    expect(w[0]!.detail).toEqual(expect.arrayContaining(['payroll.cnss_capped', 'payroll.ir_brackets', 'payroll.smig']));
    // 1175 R4: the unsigned exempt allowance ceilings are not in the run's parameters at all (never "unverified").
    expect(w[0]!.detail).not.toContain('payroll.exempt_allowances');
    // Signed here: every row this run used. The exempt allowance row stays unsigned: signing it adds it to the month's
    // parameters, which makes a computed run stale (db/test/payroll-real-payslip-rules.test.ts).
    await admin(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
                   FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'
                    AND code <> 'payroll.exempt_allowances'`);
    expect((await get(as(a, 'rh'), run)).warnings).toEqual([]);
    // The rh who prepared, now given payroll.check, still may not check their own run.
    await admin(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'payroll.check')`, [a.companyId, a.roleIds.rh]);
    await expect(check(as(a, 'rh'), run)).rejects.toThrow('self_decision');
    const event = randomUUID();
    expect(await check(as(a, 'owner'), run, event)).toBe(run);
    expect(await check(as(a, 'owner'), run, event)).toBe(run);
    await expect(check(as(a, 'owner'), run)).rejects.toThrow('already_decided');
    expect(await get(as(a, 'rh'), run)).toMatchObject({ status: 'verifie', checked_by: a.userIds.owner, self_checked: false, fresh: true });
  });

  it('a checked run is frozen: its rows and its snapshot cannot change, even for the migration login', async () => {
    await expect(admin(`UPDATE pay_run_employees SET typed = '{}' WHERE run_id = $1`, [run])).rejects.toThrow('immutable_row');
    await expect(admin(`UPDATE pay_runs SET params_snapshot = '{}' WHERE id = $1`, [run])).rejects.toThrow('immutable_row');
    await expect(admin(`DELETE FROM pay_run_employees WHERE run_id = $1`, [run])).rejects.toThrow('immutable_row');
    await expect(admin(`DELETE FROM pay_runs WHERE id = $1`, [run])).rejects.toThrow('immutable_row');
    await expect(admin(`UPDATE pay_runs SET status = 'annule' WHERE id = $1`, [run])).rejects.toThrow('immutable_row');
    // The move to valide (C6) carries the checked snapshot, compute, check and stale columns as they are.
    for (const change of [`params_snapshot = params_snapshot || '{"x": 1}'`, 'computed_at = computed_at - interval \'1 day\'',
      'computed_by = checked_by', 'checked_at = checked_at - interval \'1 day\'', 'checked_by = computed_by', 'self_checked = true']) {
      await expect(admin(`UPDATE pay_runs SET status = 'valide', ${change} WHERE id = $1`, [run]), change).rejects.toThrow('immutable_row');
    }
    // C6 (0959): the move carries the posting columns (number, posted_by, posted_at), never the bare status.
    await expect(admin(`UPDATE pay_runs SET status = 'valide' WHERE id = $1`, [run])).rejects.toThrow('immutable_row');
    // The move with them is allowed (rolled back here: C6 owns it).
    const probe = new Error('rollback probe');
    let moved = '';
    await expect(t.asAdmin(async (x) => {
      const [row] = await x<{ status: string }>(
        `UPDATE pay_runs SET status = 'valide', number = 'PAIE-2026-9999', posted_by = checked_by, posted_at = now() WHERE id = $1 RETURNING status`, [run]);
      moved = row!.status;
      throw probe;
    })).rejects.toBe(probe);
    expect(moved).toBe('valide');
    expect(await status(run)).toEqual({ status: 'verifie', stale_reason: null });
  });

  it('changes that do not touch the month leave a checked run alone', async () => {
    const rh = as(a, 'rh');
    // Pay terms dated after the run month, settings of a later month, a pay-facts update that changes neither the
    // dependents nor the pay method: no stale flag.
    await terms(rh, gold.get('G3')!, '2026-04-01', 'mois', 700000, 'manual');
    await q(rh, SETTINGS, [randomUUID(), '2026-05-01', null, null, null, null, false, 300, 600, null, null]);
    await facts(rh, gold.get('G2')!, '2026-01-01', 0, '7 rue fictive, Fès');
    await facts(rh, gold.get('G2')!, '2026-03-01', 0);
    expect(await status(run)).toEqual({ status: 'verifie', stale_reason: null });
    expect((await get(rh, run)).fresh).toBe(true);
  });

  it('a pay terms change of the month after the check flags the run stale and sends it back to brouillon', async () => {
    const rh = as(a, 'rh');
    await terms(rh, gold.get('G2')!, '2026-03-01', 'mois', 510000, 'manual');
    expect(await status(run)).toEqual({ status: 'brouillon', stale_reason: 'employee_pay_terms' });
    const r = await get(rh, run);
    expect(r).toMatchObject({ status: 'brouillon', checked_by: null, fresh: false });
    expect((r.warnings as Json[])[0]).toEqual({ code: 'stale', blocking: true, detail: 'employee_pay_terms' });
    // The preview is still the checked one: nothing was recomputed silently.
    expect(person(r, gold.get('G2')!).totals.gross_centimes).toBe(500000);
    await expect(check(as(a, 'owner'), run)).rejects.toThrow('stale');
    await compute(rh, run);
    const after = await get(rh, run);
    expect(after.fresh).toBe(true);
    expect(person(after, gold.get('G2')!).totals.gross_centimes).toBe(510000);
    expect(person(after, gold.get('G3')!).totals.gross_centimes).toBe(650000);
    await check(as(a, 'owner'), run);
    expect(await status(run)).toEqual({ status: 'verifie', stale_reason: null });
  });

  it('dependents and company settings of the month flag the run too; typed input reopens it', async () => {
    const rh = as(a, 'rh');
    await facts(rh, gold.get('G6')!, '2026-02-01', 2);
    expect(await status(run)).toEqual({ status: 'brouillon', stale_reason: 'employee_pay_facts' });
    await compute(rh, run);
    await check(as(a, 'owner'), run);
    await q(rh, SETTINGS, [randomUUID(), '2026-02-01', null, null, 30, null, false, null, null, null, null]);
    expect(await status(run)).toEqual({ status: 'brouillon', stale_reason: 'payroll_settings' });
    await compute(rh, run);
    // G12's three unpaid days now use the company's divisor of 30.
    const r = await get(rh, run);
    expect((person(r, gold.get('G12')!).lines as Json[]).find((l) => l.rubric === 'absence')!.gain_centimes).toBe(-78000);
    await check(as(a, 'owner'), run);
    await fill(rh, run, gold.get('G12')!, { absence_days: 2 });
    expect(await status(run)).toEqual({ status: 'brouillon', stale_reason: 'typed_input' });
    // An attendance correction is not a payroll write: the run is not flagged, but the check sees it.
    await compute(rh, run);
    const late = await sheet(a, siteA, march(27), [{ emp: gold.get('G10')!, state: 'present' }]);
    expect(late.days).toHaveLength(1);
    expect((await get(rh, run)).fresh).toBe(false);
    await expect(check(as(a, 'owner'), run)).rejects.toThrow('stale');
    await compute(rh, run);
    expect(person(await get(rh, run), gold.get('G10')!).inputs.full_days).toBe(23);
    await check(as(a, 'owner'), run);
  });

  it('keeps a masked history of the run rows', async () => {
    const audit = await admin<{ new_row: Json }>(
      `SELECT new_row FROM audit_log WHERE table_name = 'pay_run_employees' AND company_id = $1 AND action = 'update' LIMIT 20`, [a.companyId]);
    expect(audit.length).toBeGreaterThan(0);
    for (const r of audit) {
      expect(r.new_row).toMatchObject({ typed: '[masqué]', inputs: '[masqué]', result: '[masqué]', source: '[masqué]', params_snapshot: '[masqué]' });
    }
  });
});

describe('time sources and warnings (company B, April 2026)', () => {
  let r4: string;
  const emp: Record<string, string> = {};
  let draftSheet = '';

  beforeAll(async () => {
    const rh = as(b, 'rh');
    emp.day = await employee(b, 'Journalier fictif B');
    emp.hourly = await employee(b, 'Horaire fictif B');
    emp.hourlyAtt = await employee(b, 'Horaire pointé fictif B');
    emp.noCnss = await employee(b, 'Sans CNSS fictif B', { cnss: false });
    emp.switched = await employee(b, 'Passé en saisie fictif B');
    emp.dayTs = await employee(b, 'Journalier sur feuilles de temps fictif B');
    emp.joiner = await employee(b, 'Mensuel arrivé le 15 fictif B', { hired_on: '2026-04-15' });
    emp.monthlyAtt = await employee(b, 'Mensuel pointé fictif B');
    emp.hourlyBig = await employee(b, 'Horaire 200 h fictif B');
    await terms(rh, emp.day!, '2026-01-01', 'jour', 20000, 'attendance');
    await terms(rh, emp.hourly!, '2026-01-01', 'heure', 2500, 'timesheets');
    await terms(rh, emp.hourlyAtt!, '2026-01-01', 'heure', 2500, 'attendance');
    await terms(rh, emp.noCnss!, '2026-01-01', 'mois', 500000, 'manual');
    await terms(rh, emp.switched!, '2026-01-01', 'jour', 20000, 'attendance');
    await terms(rh, emp.dayTs!, '2026-01-01', 'jour', 20000, 'timesheets');
    await terms(rh, emp.joiner!, '2026-04-01', 'mois', 500000, 'manual');
    await terms(rh, emp.monthlyAtt!, '2026-01-01', 'mois', 500000, 'attendance');
    await terms(rh, emp.hourlyBig!, '2026-01-01', 'heure', 2500, 'timesheets');
    for (const e of Object.values(emp)) await facts(rh, e, '2026-01-01', 0);
    // People left out who worked anyway (the BTP case): no pay terms but on a validated roll call; made inactive but
    // with validated timesheet lines; and one whose only day was reversed (nothing to flag).
    emp.noTermsWorker = await employee(b, 'Ouvrier sans conditions fictif B');
    emp.inactiveTs = await employee(b, 'Inactif avec heures fictif B', { active: false });
    emp.reversedOnly = await employee(b, 'Jour annulé fictif B');
    await sheet(b, siteB, '2026-04-01', [{ emp: emp.day!, state: 'present', ot: 90 }, { emp: emp.switched!, state: 'present' },
      { emp: emp.noTermsWorker!, state: 'present' }, { emp: emp.monthlyAtt!, state: 'absent' }]);
    const s2 = await sheet(b, siteB, '2026-04-02', [{ emp: emp.day!, state: 'demi' }, { emp: emp.reversedOnly!, state: 'present' },
      { emp: emp.monthlyAtt!, state: 'present', ot: 60 }]);
    await admin(`INSERT INTO attendance_days (company_id, sheet_id, project_id, work_date, employee_id, state, entry, reverses_day_id, reason, created_by)
                 VALUES ($1, $2, $3, '2026-04-02', $4, 'present', 'reversal', $5, 'Pas venu', $6)`,
      [b.companyId, s2.sheet, siteB, emp.reversedOnly, s2.days[1], b.userIds.owner]);
    draftSheet = (await sheet(b, siteB, '2026-04-03', [{ emp: emp.day!, state: 'present' }, { emp: emp.switched!, state: 'present' }], 'signe')).sheet;
    await timesheet(b, siteB, emp.hourly!, '2026-04-01', 300);
    await timesheet(b, siteB, emp.hourly!, '2026-04-01', 240);
    await timesheet(b, siteB, emp.hourly!, '2026-04-02', 480);
    await timesheet(b, siteB, emp.hourly!, '2026-04-03', 120, false);
    await timesheet(b, siteB, emp.dayTs!, '2026-04-01', 30);
    await timesheet(b, siteB, emp.inactiveTs!, '2026-04-02', 240);
    // 200 h on 10 days, no overtime typed (191 h a month).
    for (let d = 1; d <= 10; d++) await timesheet(b, siteB, emp.hourlyBig!, `2026-04-${String(d).padStart(2, '0')}`, 1200);
    r4 = await open(rh, 2026, 4);
  });

  it('refuses at fill what the person\'s source or pay basis would ignore', async () => {
    const rh = as(b, 'rh');
    const bad: [string, Json][] = [
      [emp.day!, { full_days: 3 }], [emp.day!, { days_declared: 3 }], [emp.day!, { absence_days: 1 }],
      [emp.day!, { overtime_minutes: { day: 10 } }], [emp.dayTs!, { full_days: 1 }], [emp.hourly!, { worked_minutes: 600 }],
      [emp.noCnss!, { full_days: 2 }], [emp.noCnss!, { worked_minutes: 600 }], [emp.noTermsWorker!, { full_days: 1 }],
      [emp.noTermsWorker!, { advances: [{ ref: 'a', amount_centimes: 100 }] }],
    ];
    for (const [e, typed] of bad) await expect(fill(rh, r4, e, typed), JSON.stringify(typed)).rejects.toThrow('payroll_input_invalid');
    await fill(rh, r4, emp.noCnss!, { days_declared: 20 });
    await fill(rh, r4, emp.noCnss!, {});
  });

  it('reads each person from their single source and lists what blocks the check', async () => {
    const rh = as(b, 'rh');
    await fill(rh, r4, emp.day!, { overtime_minutes: { night: 30 } });
    await fill(rh, r4, emp.switched!, { time_source_override: 'manual', override_reason: 'Fiche du 3 avril perdue', full_days: 2 });
    await fill(rh, r4, emp.hourlyBig!, { paid_leave_days: 1.5 });
    // W4-3 (1020): the monthly joiner no longer blocks (prorated): 5 people blocked, was 6.
    expect(await compute(rh, r4)).toMatchObject({ blocking: 5 });
    const r = await get(rh, r4);
    const day = person(r, emp.day!);
    // 1 full + 1 half on validated sheets; the signed (not validated) sheet does not count but blocks.
    expect(day.inputs).toMatchObject({ full_days: 1, half_days: 1, overtime_minutes: { day: 60, night: 30 } });
    expect(day.warnings).toContainEqual({ code: 'sheet_unvalidated', blocking: true });
    const hourly = person(r, emp.hourly!);
    // D1/E4: 17 h × 26 / 191 = 2,31 → 2 declared days, from the engine (no days_declared in the inputs).
    expect(hourly.inputs).toMatchObject({ worked_minutes: 1020 });
    expect(hourly.inputs.days_declared).toBeUndefined();
    expect(hourly.totals.days_declared).toBe(2);
    expect(hourly.source.time).toMatchObject({ kind: 'timesheets', rows: 3, minutes: 1020, days: 2 });
    expect(hourly.warnings).toContainEqual({ code: 'timesheet_unvalidated', blocking: true });
    expect(person(r, emp.hourlyAtt!).warnings).toContainEqual({ code: 'time_source_unsupported', blocking: true });
    // A day worker on timesheets is never paid a day per line: blocking, typed for the run instead.
    const dayTs = person(r, emp.dayTs!);
    expect(dayTs.warnings).toContainEqual({ code: 'time_source_unsupported', blocking: true });
    expect(dayTs.inputs.full_days).toBeUndefined();
    expect(dayTs.totals.gross_centimes).toBe(0);
    expect(person(r, emp.noCnss!).warnings).toContainEqual({ code: 'no_cnss_number', blocking: true });
    // Monthly staff joining on the 15th: W4-3 (1020, C8/E3) prorates the month instead of blocking (was blocking until
    // RH typed the days and acknowledged). 15-30 April, Monday to Saturday = 14 working days: 26 − 14 = 12 days of
    // absence; 5 000,00 × 12 / 26 = 2 307,69 → paid 2 692,31; 14 declared days.
    const joiner = person(r, emp.joiner!);
    expect(joiner.warnings).toEqual([{ code: 'entered_in_month', blocking: false }]);
    expect(joiner.inputs.absence_days).toBe(12);
    expect(joiner.source.partial_month).toEqual({ from: '2026-04-15', to: '2026-04-30', working_days: 14, missed_days: 12, paid_days: 14,
      month_days: 26, absence_days: 12 });
    expect(joiner.totals).toMatchObject({ gross_centimes: 269231, days_declared: 14 });
    // Monthly staff on Pointage: absences are not read, but they are counted for RH.
    expect(person(r, emp.monthlyAtt!).warnings).toEqual([{ code: 'attendance_absences', blocking: false, detail: 1 }]);
    expect(person(r, emp.monthlyAtt!).inputs.overtime_minutes).toEqual({ day: 60 });
    // 200 h validated, no overtime typed: a hint; the paid days follow the half-day rule (1,5 rounds up by default).
    // D1/E4: 200 h × 26 / 191 = 27,2 → 27, + 2 paid days, capped at 26 (was 10 dates + 2 = 12).
    const big = person(r, emp.hourlyBig!);
    expect(big.warnings).toEqual([{ code: 'overtime_not_typed', blocking: false, detail: 540 }]);
    expect(big.inputs).toMatchObject({ worked_minutes: 12000 });
    expect(big.totals.days_declared).toBe(26);
    const sw = person(r, emp.switched!);
    expect(sw.source.time).toEqual({ kind: 'manual' });
    expect(sw.inputs).toMatchObject({ full_days: 2, half_days: 0 });
    expect(sw.warnings).toContainEqual({ code: 'time_source_overridden', blocking: false, detail: 'attendance' });
    expect(sw.warnings.some((w: Json) => w.blocking)).toBe(false);
    // People left out who worked: flagged, never dropped silently; a reversed day is no work.
    expect(person(r, emp.noTermsWorker!)).toMatchObject({ excluded_reason: 'no_pay_terms',
      warnings: [{ code: 'excluded_has_time', blocking: true, detail: { attendance_days: 1, timesheet_lines: 0 } }] });
    expect(person(r, emp.inactiveTs!)).toMatchObject({ excluded_reason: 'inactive',
      warnings: [{ code: 'excluded_has_time', blocking: true, detail: { attendance_days: 0, timesheet_lines: 1 } }] });
    expect(person(r, emp.reversedOnly!)).toMatchObject({ excluded_reason: 'no_pay_terms', warnings: [] });
    expect(r.warnings).toEqual(expect.arrayContaining([
      { code: 'people_blocked', blocking: true, detail: 5 }, { code: 'excluded_has_time', blocking: true, detail: 2 }]));
    await expect(check(as(b, 'owner'), r4)).rejects.toThrow('run_blocked');
  });

  it('clears each block the way the plan says: validate, acknowledge, switch to manual, give terms', async () => {
    const rh = as(b, 'rh');
    await validateSheet(b, draftSheet);
    await admin(`UPDATE timesheet_lines SET status = 'validated', validated_by = $2, validated_at = now() WHERE company_id = $1 AND status = 'draft'`,
      [b.companyId, b.userIds.owner]);
    await fill(rh, r4, emp.noCnss!, { cnss_missing_ack: true });
    await fill(rh, r4, emp.hourlyAtt!, { time_source_override: 'manual', override_reason: 'Pas de minutes au pointage', worked_minutes: 6000 });
    await fill(rh, r4, emp.dayTs!, { time_source_override: 'manual', override_reason: 'Une demi-heure saisie, pas un jour', full_days: 0, half_days: 1 });
    await fill(rh, r4, emp.joiner!, { absence_days: 12, partial_month_ack: true });
    await fill(rh, r4, emp.inactiveTs!, { excluded_time_ack: true });
    await terms(rh, emp.noTermsWorker!, '2026-04-01', 'jour', 18000, 'attendance');
    await fill(rh, r4, emp.day!, { overtime_minutes: { night: 200 } });
    await compute(rh, r4);
    let r = await get(rh, r4);
    expect(person(r, emp.day!).warnings).toEqual([{ code: 'overtime_moved_exceeds', blocking: true }]);
    await fill(rh, r4, emp.day!, { overtime_minutes: { night: 30 } });
    await compute(rh, r4);
    r = await get(rh, r4);
    expect(person(r, emp.day!).inputs).toMatchObject({ full_days: 2, half_days: 1 });
    // D1/E4: 19 h × 26 / 191 = 2,59 → 3.
    expect(person(r, emp.hourly!).inputs).toMatchObject({ worked_minutes: 1140 });
    expect(person(r, emp.hourly!).totals.days_declared).toBe(3);
    expect(person(r, emp.noCnss!).warnings).toEqual([{ code: 'no_cnss_number', blocking: false }]);
    expect(person(r, emp.dayTs!).inputs).toMatchObject({ full_days: 0, half_days: 1 });
    expect(person(r, emp.joiner!).warnings).toEqual([{ code: 'entered_in_month', blocking: false }]);
    expect(person(r, emp.noTermsWorker!)).toMatchObject({ excluded_reason: null, inputs: { full_days: 1, half_days: 0 } });
    expect(person(r, emp.inactiveTs!).warnings).toEqual([{ code: 'excluded_has_time', blocking: false, detail: { attendance_days: 0, timesheet_lines: 1 } }]);
    expect(r.warnings).toEqual([]);
    await check(as(b, 'owner'), r4);
  });

  it('a month whose legal rates are not loaded refuses to compute: parameter_missing, never another year', async () => {
    const rh = as(b, 'rh');
    for (const [y, m] of [[2028, 1], [2025, 12]] as const) {
      const r = await open(rh, y, m);
      await expect(compute(rh, r)).rejects.toThrow('parameter_missing');
      expect(await get(rh, r)).toMatchObject({ status: 'brouillon', computed_at: null, warnings: [{ code: 'not_computed', blocking: true }] });
      await expect(check(as(b, 'owner'), r)).rejects.toThrow('stale');
    }
  });
});

describe('cancelling a draft', () => {
  const CANCEL = 'SELECT app.payroll_run_cancel_once($1, $2)::text AS id';
  it('a draft opened by mistake is cancelled (audited) and frees the month; a checked run is not', async () => {
    const rh = as(a, 'rh');
    const r = await open(rh, 2026, 8);
    for (const role of ['admin', 'finance'] as const) await expect(q(as(a, role), CANCEL, [randomUUID(), r]), role).rejects.toThrow('forbidden_role');
    const event = randomUUID();
    expect((await one<{ id: string }>(rh, CANCEL, [event, r])).id).toBe(r);
    expect((await one<{ id: string }>(rh, CANCEL, [event, r])).id).toBe(r);
    expect(await status(r)).toEqual({ status: 'annule', stale_reason: null });
    await expect(q(rh, CANCEL, [randomUUID(), r])).rejects.toThrow('already_decided');
    await expect(compute(rh, r)).rejects.toThrow('immutable_row');
    await expect(fill(rh, r, gold.get('G1')!, {})).rejects.toThrow('immutable_row');
    const again = await open(rh, 2026, 8);
    expect(again).not.toBe(r);
    expect(await admin(`SELECT action, old_row ->> 'status' AS was, new_row ->> 'status' AS now FROM audit_log
                         WHERE table_name = 'pay_runs' AND row_id = $1 AND action = 'update'`, [r]))
      .toEqual([{ action: 'update', was: 'brouillon', now: 'annule' }]);
    // The golden run is checked: only a draft can be cancelled.
    await expect(q(rh, CANCEL, [randomUUID(), run])).rejects.toThrow('already_decided');
  });
});

describe('typed rubrics', () => {
  it('a variable line never takes a system code; prime_imposable and company rubrics are typed with their own flags', async () => {
    const rh = as(a, 'rh');
    const r = await open(rh, 2026, 6);
    const emp = gold.get('G2')!;
    for (const code of ['cnss', 'base', 'hs_day', 'hs_new', 'ir', 'avance', 'amo_employer', 'anciennete', 'conge_paye', 'arrondi_net']) {
      await expect(fill(rh, r, emp, { variables: [{ rubric: code, amount_centimes: 1000 }] }), code).rejects.toThrow('rubric_reserved');
      await expect(fill(rh, r, emp, { refunds: [{ rubric: code, amount_centimes: 1000 }] }), code).rejects.toThrow('rubric_reserved');
    }
    await expect(fill(rh, r, emp, { variables: [{ rubric: 'prime_inconnue', amount_centimes: 1000 }] })).rejects.toThrow('not_found');
    // An inactive rubric is refused. The seeded exempt allowances ship active since 1175 (ceilings loaded): one is
    // switched off for this check, then on again.
    await admin(`UPDATE pay_rubrics SET active = false WHERE company_id = $1 AND code = 'indemnite_transport'`, [a.companyId]);
    await expect(fill(rh, r, emp, { variables: [{ rubric: 'indemnite_transport', amount_centimes: 1000 }] })).rejects.toThrow('invalid_input');
    await admin(`UPDATE pay_rubrics SET active = true WHERE company_id = $1 AND code = 'indemnite_transport'`, [a.companyId]);
    await expect(fill(rh, r, emp, { refunds: [{ rubric: 'prime_imposable', amount_centimes: 1000 }] })).rejects.toThrow('invalid_input');
    await expect(fill(rh, r, emp, { variables: [{ rubric: 'prime_imposable', amount_centimes: 0 }] })).rejects.toThrow('invalid_input');
    // 0974 seeds remboursement_frais as a system refund rubric (typeable, active): only the company gain is added here.
    await admin(`INSERT INTO pay_rubrics (company_id, code, label_fr, label_ar, kind, in_cnss_base, in_ir_base, in_seniority_base, system, position)
                 VALUES ($1, 'prime_chantier_exo', 'Prime fictive exonérée', 'منحة', 'gain', false, false, false, false, 500)`, [a.companyId]);
    await fill(rh, r, emp, {
      variables: [{ rubric: 'prime_imposable', amount_centimes: 100000 }, { rubric: 'prime_chantier_exo', amount_centimes: 20000 }],
      refunds: [{ rubric: 'remboursement_frais', amount_centimes: 5000 }],
    });
    await compute(rh, r);
    const p = person(await get(rh, r), emp);
    // D6 (0969/0970): the overtime-base flag comes from the rubric too (prime_imposable seeded true).
    expect(p.inputs.variables).toEqual([
      { rubric: 'prime_imposable', amount_centimes: 100000, in_cnss_base: true, in_ir_base: true, in_seniority_base: false, in_overtime_base: true },
      { rubric: 'prime_chantier_exo', amount_centimes: 20000, in_cnss_base: false, in_ir_base: false, in_seniority_base: false, in_overtime_base: false },
    ]);
    expect(p.totals).toMatchObject({ gross_centimes: 630000, gross_taxable_centimes: 610000, refunds_centimes: 5000 });
    // A rubric turned off after the fill blocks the person at the next compute instead of being dropped silently.
    await admin(`UPDATE pay_rubrics SET active = false WHERE company_id = $1 AND code = 'prime_chantier_exo'`, [a.companyId]);
    await compute(rh, r);
    expect(person(await get(rh, r), emp).warnings).toContainEqual({ code: 'rubric_unusable', blocking: true, detail: 'prime_chantier_exo' });
  });
});

// docs/reviews/accountant-research-impacts-2026-11-30.md §1 through a real run (0968-0970). Company H, May 2026.
describe('law fixes in a run (2026-11-30): D1 setting, E5, C9', () => {
  let h: SeededCompany;
  let siteH: string;
  let r5: string;
  const emp: Record<string, string> = {};
  const may = (d: number) => `2026-05-${String(d).padStart(2, '0')}`;
  const april = (d: number) => `2026-04-${String(d).padStart(2, '0')}`;
  const codes = (p: Json) => (p.warnings as Json[]).map((w) => w.code);

  beforeAll(async () => {
    h = await seedCompany(t, 'Paie lois fictive H');
    await q(as(h, 'owner'), 'SELECT app.set_payroll_enabled(true)');
    siteH = await site(h, 'Chantier fictif paie H');
    const rh = as(h, 'rh');
    emp.dayFew = await employee(h, 'Journalier 5 jours en avril fictif H');
    emp.dayMany = await employee(h, 'Journalier 13 jours en avril fictif H');
    emp.hourlyFew = await employee(h, 'Horaire 3 jours en avril fictif H');
    emp.manualDay = await employee(h, 'Journalier saisi fictif H');
    emp.monthly = await employee(h, 'Mensuel fictif H');
    await terms(rh, emp.dayFew!, '2026-01-01', 'jour', 20000, 'attendance');
    await terms(rh, emp.dayMany!, '2026-01-01', 'jour', 20000, 'attendance');
    await terms(rh, emp.hourlyFew!, '2026-01-01', 'heure', 2000, 'timesheets');
    await terms(rh, emp.manualDay!, '2026-01-01', 'jour', 20000, 'manual');
    await terms(rh, emp.monthly!, '2026-01-01', 'mois', 600000, 'manual');
    for (const e of Object.values(emp)) await facts(rh, e, '2026-01-01', 0);
    // April (the month before): 13 validated days for dayMany, 5 for dayFew; 3 timesheet dates for hourlyFew.
    for (let d = 1; d <= 13; d++) {
      await sheet(h, siteH, april(d), [{ emp: emp.dayMany!, state: 'present' }, ...(d <= 5 ? [{ emp: emp.dayFew!, state: 'present' as const }] : [])]);
    }
    for (const d of [6, 7, 8]) await timesheet(h, siteH, emp.hourlyFew!, april(d), 480);
    // May: 2 days each on the roll call; 96 h of timesheets (12 dates × 8 h) for hourlyFew.
    for (const d of [4, 5]) await sheet(h, siteH, may(d), [{ emp: emp.dayMany!, state: 'present' }, { emp: emp.dayFew!, state: 'present' }]);
    for (let d = 4; d <= 15; d++) await timesheet(h, siteH, emp.hourlyFew!, may(d), 480);
    r5 = await open(rh, 2026, 5);
  });

  it('E5: RH types worked holiday days (halves only); their +100 % is money, never a declared day', async () => {
    const rh = as(h, 'rh');
    await expect(fill(rh, r5, emp.dayMany!, { worked_holiday_days: 1.25 })).rejects.toThrow('invalid_input');
    await expect(fill(rh, r5, emp.dayMany!, { worked_holiday_days: 32 })).rejects.toThrow('invalid_input');
    await fill(rh, r5, emp.dayMany!, { worked_holiday_days: 1 });
    await compute(rh, r5);
    const p = person(await get(rh, r5), emp.dayMany!);
    expect(p.inputs).toMatchObject({ full_days: 2, worked_holiday_days: 1 });
    expect((p.lines as Json[]).find((l) => l.rubric === 'jour_ferie_travaille')).toMatchObject({ gain_centimes: 20000, rate_bp: 10000 });
    expect(p.totals).toMatchObject({ gross_centimes: 60000, days_declared: 2 });
    expect(codes(p)).not.toContain('holiday_pay_eligibility');
  });

  it('C9: paid holiday days for a day / hourly worker with fewer than 13 days last month: a non-blocking hint', async () => {
    const rh = as(h, 'rh');
    for (const e of [emp.dayFew!, emp.dayMany!, emp.hourlyFew!, emp.manualDay!, emp.monthly!]) {
      await fill(rh, r5, e, e === emp.manualDay ? { full_days: 20, paid_holiday_days: 1 } : { paid_holiday_days: 1 });
    }
    await compute(rh, r5);
    const r = await get(rh, r5);
    expect(person(r, emp.dayFew!).warnings).toEqual([{ code: 'holiday_pay_eligibility', blocking: false,
      detail: { previous_month_days: 5, minimum_days: 13 } }]);
    expect(person(r, emp.hourlyFew!).warnings).toEqual([{ code: 'holiday_pay_eligibility', blocking: false,
      detail: { previous_month_days: 3, minimum_days: 13 } }]);
    // 13 days last month: eligible. Typed time has no dates (no hint). Monthly staff: the holiday is in the salary.
    for (const e of [emp.dayMany!, emp.manualDay!, emp.monthly!]) expect(codes(person(r, e))).not.toContain('holiday_pay_eligibility');
    // Never blocking: the run's warnings stay empty.
    expect(r.warnings).toEqual([]);
    // D1/E4 in the run: 96 h × 26 / 191 = 13,07 → 13, + 1 paid holiday = 14 (the 12 dates would have given 13).
    expect(person(r, emp.hourlyFew!).totals.days_declared).toBe(14);
  });

  it('D1: the company picks the rounding of hours into days (cnss_hours_rounding), stored in its settings', async () => {
    const rh = as(h, 'rh');
    const set12 = 'SELECT app.payroll_settings_set_once($1, $2, NULL, NULL, NULL, NULL, false, NULL, NULL, NULL, NULL, $3)::text AS id';
    await expect(q(rh, set12, [randomUUID(), '2026-05-01', 'down'])).rejects.toThrow('invalid_input');
    await q(rh, set12, [randomUUID(), '2026-05-01', 'up']);
    expect(await q(rh, 'SELECT valid_from::text, cnss_hours_rounding FROM app.payroll_settings_list()'))
      .toEqual([{ valid_from: '2026-05-01', cnss_hours_rounding: 'up' }]);
    // The settings change flags the computed run (0958 / 0960 stale trigger compares the settings profile).
    expect(await status(r5)).toMatchObject({ stale_reason: 'payroll_settings' });
    await compute(rh, r5);
    const p = person(await get(rh, r5), emp.hourlyFew!);
    expect(p.choices).toMatchObject({ cnss_hours_rounding: 'up' });
    expect(p.totals.days_declared).toBe(15); // 13,07 → 14, + 1
    // A save that does not send the choice never wipes it: an 11-argument call (before the choice existed) or a NULL keeps
    // the month's value, and a new month's row inherits the latest earlier value. Sending 'nearest' goes back to it.
    const list = () => q(rh, 'SELECT valid_from::text, cnss_hours_rounding FROM app.payroll_settings_list()');
    await q(rh, SETTINGS, [randomUUID(), '2026-05-01', null, null, null, null, false, null, null, null, null]);
    await q(rh, set12, [randomUUID(), '2026-05-01', null]);
    expect(await list()).toEqual([{ valid_from: '2026-05-01', cnss_hours_rounding: 'up' }]);
    await q(rh, SETTINGS, [randomUUID(), '2026-07-01', '190', null, null, null, false, null, null, null, null]);
    expect(await list()).toEqual([{ valid_from: '2026-07-01', cnss_hours_rounding: 'up' }, { valid_from: '2026-05-01', cnss_hours_rounding: 'up' }]);
    await q(rh, set12, [randomUUID(), '2026-07-01', 'nearest']);
    expect((await list())[0]).toEqual({ valid_from: '2026-07-01', cnss_hours_rounding: 'nearest' });
  });
});


describe('rights, switch and AI wall', () => {
  const calls = (): [string, unknown[]][] => [
    [OPEN, [randomUUID(), 2026, 9]], [FILL, [randomUUID(), run, gold.get('G1')!, '{}']], [COMPUTE, [run]],
    [CHECK, [randomUUID(), run]], [GET, [run]], [LIST, []],
  ];

  it('admin, finance, the read-only accountant and workers get nothing; another company gets not_found', async () => {
    for (const role of ['admin', 'finance', 'comptable_lecture', 'worker'] as const) {
      for (const [sql, args] of calls()) await expect(q(as(a, role), sql, args), `${role}: ${sql}`).rejects.toThrow('forbidden_role');
    }
    await expect(get(as(b, 'owner'), run)).rejects.toThrow('not_found');
    await expect(compute(as(b, 'owner'), run)).rejects.toThrow('not_found');
    await expect(fill(as(b, 'owner'), run, gold.get('G1')!, {})).rejects.toThrow('not_found');
    await expect(check(as(b, 'owner'), run)).rejects.toThrow('not_found');
    expect((await q(as(b, 'owner'), LIST)).map((x) => x.id)).not.toContain(run);
  });

  it('the switch off refuses even the owner; an AI channel or a connector is refused before any right is read', async () => {
    for (const [sql, args] of calls()) {
      await expect(q(as(off, 'owner'), sql, args), sql).rejects.toThrow('forbidden_role');
      await expect(ai(as(a, 'owner'), sql, args), sql).rejects.toThrow('forbidden_role');
      await expect(q(as(a, 'owner', connector), sql, args), sql).rejects.toThrow('forbidden_role');
    }
  });

  it('the row policy is a second lock: app_owner sees no run row under an AI channel', async () => {
    const count = async (setup: string[]) => {
      let n = -1;
      const probe = new Error('rollback probe');
      await expect(t.asAdmin(async (x) => {
        await x("SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true), set_config('app.device_id', $3, true)",
          [a.companyId, a.userIds.owner, a.deviceId]);
        for (const s of setup) await x(s);
        await x('SET LOCAL ROLE app_owner');
        const [r] = await x<{ n: number }>('SELECT (SELECT count(*) FROM pay_runs) + (SELECT count(*) FROM pay_run_employees) AS n');
        n = Number(r!.n);
        throw probe;
      })).rejects.toBe(probe);
      return n;
    };
    expect(await count([])).toBeGreaterThan(10);
    expect(await count(["SELECT set_config('app.ai_channel', '1', true)"])).toBe(0);
  });
});

it('the January roll-call gross follows the current day rate while January payroll keeps its dated rate', async () => {
  const owner = as(a, 'owner');
  const rh = as(a, 'rh');
  const emp = await employee(a, 'Journalier historique fictif', { worker_kind: 'journalier' });
  await terms(rh, emp, '2026-01-01', 'jour', 12_000, 'attendance');
  await sheet(a, siteA, '2026-01-15', [{ emp, state: 'present' }]);

  const januaryRollCall = () => one<{ full_days: number; gross: number }>(owner,
    `SELECT full_days, gross_centimes::int AS gross
       FROM app.attendance_month(2026, 1, $1) WHERE employee_id = $2`, [siteA, emp]);
  expect(await januaryRollCall()).toEqual({ full_days: 1, gross: 12_000 });

  await terms(rh, emp, '2026-02-01', 'jour', 18_000, 'attendance');
  expect(await one(owner, 'SELECT day_rate_centimes::int AS rate FROM public.employee_day_rates WHERE id = $1', [emp]))
    .toEqual({ rate: 18_000 });
  expect(await januaryRollCall()).toEqual({ full_days: 1, gross: 18_000 });
  expect(await admin(
    `SELECT (app._payroll_profile($1, $2, '2026-01-01')->'terms'->>'amount_centimes')::int AS rate`,
    [a.companyId, emp],
  )).toEqual([{ rate: 12_000 }]);
});

it('project actuals use validated attendance rates and exclude overlapping timesheet cost on that site and day', async () => {
  const owner = as(a, 'owner');
  const rh = as(a, 'rh');
  const project = await site(a, 'Chantier fictif coût du pointage');
  const otherProject = await site(a, 'Chantier fictif sans pointage');
  const daily = await employee(a, 'Journalier fictif pour le coût', { worker_kind: 'journalier' });
  const monthly = await employee(a, 'Mensuel fictif pour le coût');
  await terms(rh, daily, '2026-01-01', 'jour', 12_000, 'attendance');
  await terms(rh, daily, '2026-02-01', 'jour', 18_000, 'attendance');
  await terms(rh, monthly, '2026-01-01', 'mois', 500_000, 'manual');
  await q(owner, 'SELECT app.save_employee($1::jsonb)', [JSON.stringify({ id: monthly, day_rate_centimes: 25_000 })]);
  await q(owner, 'SELECT app.set_employee_hourly_cost($1, $2)', [daily, 4_000]);

  const january = await sheet(a, project, '2026-01-15', [{ emp: daily, state: 'present' }]);
  await sheet(a, project, '2026-02-12', [{ emp: daily, state: 'demi' }, { emp: monthly, state: 'present' }]);
  await sheet(a, project, '2026-02-13', [{ emp: daily, state: 'present' }], 'brouillon');
  await sheet(a, project, '2026-02-14', [{ emp: daily, state: 'absent' }]);

  const log = async (target: string, date: string, minutes: number) => (await one<{ id: string }>(owner,
    'SELECT app.timesheet_log_once($1, $2, $3, NULL, $4, $5, NULL)::text AS id',
    [randomUUID(), daily, target, date, minutes])).id;
  const ids = [
    await log(project, '2026-01-15', 60),
    await log(project, '2026-02-13', 60),
    await log(project, '2026-02-14', 30),
    await log(otherProject, '2026-01-15', 60),
  ];
  await q(owner, 'SELECT app.timesheet_validate($1::uuid[])', [ids]);

  const actualSql = 'SELECT labour_centimes::int AS labour, total_cost_centimes::int AS total FROM app.project_actuals($1)';
  const actual = (target: string, ctx = owner) => one<{ labour: number; total: number }>(ctx, actualSql, [target]);
  // 12,000 January + 9,000 February half-day + 25,000 card fallback + 6,000 non-overlapping timesheets.
  expect(await actual(project)).toEqual({ labour: 52_000, total: 52_000 });
  const [lot] = await admin<{ id: string }>('SELECT id FROM project_lots WHERE project_id = $1', [project]);
  for (const line of [ids[0], ids[1]]) {
    await q(owner, "SELECT app.assign_cost_lot($1, 'timesheet_line', $2, $3)", [project, line, lot!.id]);
  }
  const lotCosts = async () => (await one<{ report: { lots: { actualCentimes: number }[]; totalCentimes: number; unassignedCentimes: number } }>(owner,
    'SELECT app.chantier_costs_by_lot($1) AS report', [project])).report;
  expect(await lotCosts()).toMatchObject({ lots: [{ actualCentimes: 4_000 }], totalCentimes: 52_000, unassignedCentimes: 48_000 });
  expect(await actual(otherProject)).toEqual({ labour: 4_000, total: 4_000 });
  const { value } = await one<{ value: { actual: Json } }>(owner, 'SELECT app.project_sheet($1) AS value', [project]);
  expect(value.actual).toMatchObject({ labourCentimes: 52_000, timesheetLabourCentimes: 6_000, stepLabourCentimes: 0,
    attendanceLabourCentimes: 46_000, timesheetMinutes: 150 });

  const role = await one<{ id: string }>(owner, "SELECT app.create_role('Analyse de chantier')::text AS id");
  await q(owner, "SELECT app.set_role_permissions($1, '{costs.view,sites.view,sites.view_all}')", [role.id]);
  const analyst = await one<{ id: string }>(owner,
    "SELECT app.create_member('Analyste fictif', '+212600000873', $1, $2)::text AS id",
    [role.id, `file:${randomUUID()}`]);
  const analystCtx = { ...owner, userId: analyst.id };
  await expect(q(analystCtx, LIST)).rejects.toThrow('forbidden_role');
  await expect(q(analystCtx, 'SELECT * FROM app.project_attendance_pay_rates')).rejects.toThrow('permission denied');
  expect(await actual(project, analystCtx)).toEqual({ labour: 52_000, total: 52_000 });
  const connectorOwner = as(a, 'owner', connector);
  await expect(ai(owner, actualSql, [project])).rejects.toThrow('forbidden_role');
  await expect(actual(project, connectorOwner)).rejects.toThrow('forbidden_role');
  await expect(ai(owner, 'SELECT app.project_sheet($1)', [project])).rejects.toThrow('forbidden_role');
  await expect(q(connectorOwner, 'SELECT app.project_sheet($1)', [project])).rejects.toThrow('forbidden_role');

  const { id: ordinaryProject } = await one<{ id: string }>(owner,
    "SELECT app.create_project('Projet hors chantier fictif', 'placeholder:web')::text AS id");
  const ordinaryLine = await log(ordinaryProject, '2026-01-15', 60);
  await q(owner, 'SELECT app.timesheet_validate($1::uuid[])', [[ordinaryLine]]);
  expect(await ai(owner, actualSql, [ordinaryProject])).toEqual([{ labour: 4_000, total: 4_000 }]);
  expect(await actual(ordinaryProject, connectorOwner)).toEqual({ labour: 4_000, total: 4_000 });
  await expect(actual(project, as(b, 'owner'))).rejects.toThrow('not_found');

  await q(owner, "SELECT app.correct_attendance_day_once($1, $2, 'absent', NULL, NULL, $3)",
    [randomUUID(), january.days[0], 'Correction du pointage']);
  expect(await actual(project, analystCtx)).toEqual({ labour: 44_000, total: 44_000 });
  expect(await lotCosts()).toMatchObject({ lots: [{ actualCentimes: 8_000 }], totalCentimes: 44_000, unassignedCentimes: 36_000 });
});


it('freezes production costs by Casablanca day and replaces only the payable day on the same site', async () => {
  const owner = as(a, 'owner');
  const project = await site(a, 'Chantier du travail de nuit');
  const prod = await seedProduction(t, a.companyId);
  await terms(as(a, 'rh'), prod.e1, '2026-04-01', 'jour', 12_000, 'attendance');
  await q(owner, 'SELECT app.set_employee_hourly_cost($1, $2)', [prod.e1, 6_001]);
  await sheet(a, project, '2026-04-10', [{ emp: prod.e1, state: 'present' }]);

  const create = async (target: string | null) => (await one<{ id: string }>(owner,
    'SELECT app.create_production_run($1, 1, $2)::text AS id', [prod.product, target])).id;
  const log = async (run: string, start: string, finish: string) => {
    for (const [kind, at] of [['start', start], ['finish', finish]]) {
      await q(as(a, 'worker'), 'SELECT app.record_step_event($1, $2, $3, $4, $5::app.step_event_kind, $6::timestamptz)',
        [randomUUID(), run, prod.s1, prod.e1, kind, at]);
    }
    await acceptPendingSteps(t, as(a, 'office'), run);
  };
  const night = await create(project);
  await log(night, '2026-04-10T22:30:00Z', '2026-04-10T23:30:00Z');
  const actual = (target = project) => one(owner, `SELECT labour_centimes::int AS labour, step_labour_centimes::int AS production,
    attendance_labour_centimes::int AS attendance, labour_minutes::int AS minutes FROM app.project_actuals($1)`, [target]);
  const expected = { labour: 15_000, production: 3_000, attendance: 12_000, minutes: 60 };
  expect(await actual()).toEqual(expected);

  await q(owner, 'SELECT app.close_production_run($1)', [night]);
  expect(await admin('SELECT labour_centimes::int AS labour, daily_labour FROM run_step_totals WHERE run_id = $1', [night]))
    .toEqual([{ labour: 6_001, daily_labour: { '2026-04-10': 3_001, '2026-04-11': 3_000 } }]);
  expect(await actual()).toEqual(expected);

  // An older close stored only the aggregate. Its recorded day weights are 3,001:3,000.
  // The frozen 6,003 cents allocate to 3,002:3,001.
  const legacyProject = await site(a, 'Chantier historique du travail de nuit');
  await sheet(a, legacyProject, '2026-04-12', [{ emp: prod.e1, state: 'present' }]);
  const legacy = await create(legacyProject);
  await log(legacy, '2026-04-12T22:30:00Z', '2026-04-12T23:30:00Z');
  await t.asAdmin(async (x) => {
    await x(`INSERT INTO run_step_totals (company_id, run_id, step_id, employee_id, minutes, labour_centimes)
             VALUES ($1, $2, $3, $4, 60, 6003)`, [a.companyId, legacy, prod.s1, prod.e1]);
    await x(`UPDATE production_runs SET status = 'closed', closed_by = $2, closed_at = now()
              WHERE id = $1`, [legacy, owner.userId]);
  });
  const expectedLegacy = { ...expected, labour: 15_001, production: 3_001 };
  expect(await actual(legacyProject)).toEqual(expectedLegacy);

  // Later-recorded jobs overlap each original interval. The live run is split by the overlap
  // rules. The new closure keeps its day snapshot and the old closure uses its historical weights.
  const later = await create(null);
  await log(later, '2026-04-10T22:30:00Z', '2026-04-10T23:30:00Z');
  await log(later, '2026-04-12T22:30:00Z', '2026-04-12T23:30:00Z');
  expect(await one(owner, 'SELECT minutes::int, labour_centimes::int AS labour FROM app.run_step_minutes($1)', [later]))
    .toEqual({ minutes: 60, labour: 6_002 });
  expect(await actual()).toEqual(expected);
  expect(await actual(legacyProject)).toEqual(expectedLegacy);
});


it.each(['monthly terms', 'no payroll terms'] as const)('keeps prior work-month card rates with %s', async (kind) => {
  const company = kind === 'monthly terms' ? a : off;
  const owner = as(company, 'owner');
  const earliest = await site(company, 'Chantier fictif avant historique');
  const previous = await site(company, 'Chantier fictif du mois précédent');
  const current = await site(company, 'Chantier fictif du mois en cours');
  const emp = await employee(company, 'Ouvrier fictif au tarif de carte');
  const dates = await one<{ earliest: string; previous: string; current: string }>(owner, `
    SELECT (date_trunc('month', now() AT TIME ZONE 'Africa/Casablanca') - interval '2 months')::date::text AS earliest,
           (date_trunc('month', now() AT TIME ZONE 'Africa/Casablanca') - interval '1 month')::date::text AS previous,
           date_trunc('month', now() AT TIME ZONE 'Africa/Casablanca')::date::text AS current`);
  if (kind === 'monthly terms') await terms(as(company, 'rh'), emp, dates.previous, 'mois', 450_000, 'manual');

  const setRate = (rate: number) => q(owner, 'SELECT app.save_employee($1::jsonb)',
    [JSON.stringify({ id: emp, day_rate_centimes: rate })]);
  await setRate(9_000);
  // Move the first recorded card rate into the preceding month without changing the server clock.
  // The guard also lets this fixture exercise the same monetary assertion on the old schema.
  if ((await admin<{ enabled: boolean }>(
    "SELECT to_regclass('app.project_attendance_card_rates') IS NOT NULL AS enabled"))[0]!.enabled) {
    expect(await admin(`
      UPDATE app.project_attendance_card_rates SET valid_from = $3
       WHERE company_id = $1 AND employee_id = $2 AND valid_from = $4
       RETURNING day_rate_centimes::int AS rate`, [company.companyId, emp, dates.previous, dates.current]))
      .toEqual([{ rate: 9_000 }]);
  }
  await sheet(company, earliest, dates.earliest, [{ emp, state: 'present' }]);
  await sheet(company, previous, dates.previous, [{ emp, state: 'present' }]);
  const actual = (project: string) => one<{ labour: number }>(owner,
    'SELECT labour_centimes::int AS labour FROM app.project_actuals($1)', [project]);
  expect(await actual(previous)).toEqual({ labour: 9_000 });

  await setRate(15_000);
  await sheet(company, current, dates.current, [{ emp, state: 'present' }]);
  expect(await actual(previous)).toEqual({ labour: 9_000 });
  expect(await actual(earliest)).toEqual({ labour: 9_000 });
  expect(await actual(current)).toEqual({ labour: 15_000 });
});

async function cardRateFixture() {
  const company = off; // Payroll is disabled; these employees have no dated pay terms.
  const owner = as(company, 'owner');
  const emp = await employee(company, 'Ouvrier fictif au premier tarif de carte');
  const dates = await one<{ current: string; prior: string; first: string; before: string }>(owner, `
    WITH month AS (SELECT date_trunc('month', now() AT TIME ZONE 'Africa/Casablanca') AS starts)
    SELECT starts::date::text AS current, (starts - interval '1 month')::date::text AS prior,
           (starts - interval '2 months')::date::text AS first, (starts - interval '3 months')::date::text AS before
      FROM month`);
  const set = (rate: number | null) => q(owner, 'SELECT app.save_employee($1::jsonb)',
    [JSON.stringify({ id: emp, day_rate_centimes: rate })]);
  // The normal setter writes the current month. Move that row to model a prior month or a
  // migration backfill without changing the DB clock or bypassing the employee write path.
  const moveCurrent = async (date: string, rate: number | null) => {
    expect(await admin(`
      UPDATE app.project_attendance_card_rates SET valid_from = $3
       WHERE company_id = $1 AND employee_id = $2 AND valid_from = $4
       RETURNING day_rate_centimes::int AS rate`, [company.companyId, emp, date, dates.current]))
      .toEqual([{ rate }]);
  };
  const validateDay = async (date: string) => {
    const project = await site(company, `Chantier fictif au premier tarif ${date}`);
    await sheet(company, project, date, [{ emp, state: 'present' }]);
    return () => one<{ labour: number }>(owner,
      'SELECT labour_centimes::int AS labour FROM app.project_actuals($1)', [project]);
  };
  return { dates, set, moveCurrent, validateDay };
}

it('first positive card rate prices the preceding month for a new employee with a blank rate', async () => {
  const { dates, set, moveCurrent, validateDay } = await cardRateFixture();
  await moveCurrent(dates.prior, null);
  const labour = await validateDay(dates.prior);
  expect(await labour()).toEqual({ labour: 0 });
  await set(9_000);
  expect(await labour()).toEqual({ labour: 9_000 });
});

it('first positive card rate prices attendance following a blank 2000 backfill', async () => {
  const { dates, set, moveCurrent, validateDay } = await cardRateFixture();
  await moveCurrent('2000-01-01', null);
  const labour = await validateDay(dates.first);
  expect(await labour()).toEqual({ labour: 0 });
  await set(9_000);
  expect(await labour()).toEqual({ labour: 9_000 });
});

it('first positive card rate prices earlier zero-rate days and a later clearing stays unpriced', async () => {
  const { dates, set, moveCurrent, validateDay } = await cardRateFixture();
  await set(0);
  await moveCurrent(dates.before, 0);
  await set(9_000);
  await moveCurrent(dates.first, 9_000);
  await set(null);
  await moveCurrent(dates.prior, null);
  const earlierZero = await validateDay(dates.before);
  const firstPositive = await validateDay(dates.first);
  const cleared = await validateDay(dates.prior);
  expect(await cleared()).toEqual({ labour: 0 });

  await set(18_000);
  const current = await validateDay(dates.current);
  expect(await current()).toEqual({ labour: 18_000 });
  expect(await cleared()).toEqual({ labour: 0 });
  expect(await firstPositive()).toEqual({ labour: 9_000 });
  expect(await earlierZero()).toEqual({ labour: 9_000 });
});

it.each([
  { label: 'uneven recorded costs with a tied remainder', hourly: 100, frozen: 102, minutes: [60, 60, 180], expected: [21, 20, 61] },
  { label: 'zero recorded costs', hourly: 0, frozen: 100, minutes: [60, 60, 60], expected: [34, 33, 33] },
])('allocates a three-day legacy freeze by largest remainder with $label', async ({ hourly, frozen, minutes, expected }) => {
  const owner = as(a, 'owner');
  const project = await site(a, 'Chantier de production historique sur trois jours');
  const prod = await seedProduction(t, a.companyId);
  await terms(as(a, 'rh'), prod.e1, '2026-04-01', 'jour', 12_000, 'attendance');
  await q(owner, 'SELECT app.set_employee_hourly_cost($1, $2)', [prod.e1, hourly]);
  const { id: run } = await one<{ id: string }>(owner,
    'SELECT app.create_production_run($1, 1, $2)::text AS id', [prod.product, project]);

  const dates = ['2026-04-15', '2026-04-16', '2026-04-17'];
  for (const [idx, date] of dates.entries()) {
    const start = Date.parse(`${date}T08:00:00Z`);
    for (const [kind, at] of [['start', start], ['finish', start + minutes[idx]! * 60_000]] as const) {
      await q(as(a, 'worker'), 'SELECT app.record_step_event($1, $2, $3, $4, $5::app.step_event_kind, $6::timestamptz)',
        [randomUUID(), run, prod.s1, prod.e1, kind, new Date(at).toISOString()]);
    }
  }
  await acceptPendingSteps(t, as(a, 'office'), run);

  await t.asAdmin(async (x) => {
    await x(`INSERT INTO run_step_totals (company_id, run_id, step_id, employee_id, minutes, labour_centimes)
             VALUES ($1, $2, $3, $4, $5, $6)`,
      [a.companyId, run, prod.s1, prod.e1, minutes.reduce((sum, m) => sum + m, 0), frozen]);
    await x(`UPDATE production_runs SET status = 'closed', closed_by = $2, closed_at = now() WHERE id = $1`, [run, owner.userId]);
  });

  const actual = () => one<{ production: number; attendance: number; labour: number }>(owner, `
    SELECT step_labour_centimes::int AS production, attendance_labour_centimes::int AS attendance,
           labour_centimes::int AS labour FROM app.project_actuals($1)`, [project]);
  expect(await actual()).toEqual({ production: frozen, attendance: 0, labour: frozen });

  const allocation: number[] = [];
  for (const [idx, date] of dates.entries()) {
    const day = await sheet(a, project, date, [{ emp: prod.e1, state: 'present' }]);
    const cost = await actual();
    expect(cost).toEqual({ production: frozen - expected[idx]!, attendance: 12_000, labour: frozen - expected[idx]! + 12_000 });
    allocation.push(frozen - cost.production);
    if (idx < dates.length - 1) {
      await q(owner, "SELECT app.correct_attendance_day_once($1, $2, 'absent', NULL, NULL, $3)",
        [randomUUID(), day.days[0], 'Correction fictive']);
      expect(await actual()).toEqual({ production: frozen, attendance: 0, labour: frozen });
    }
  }
  expect(allocation).toEqual(expected);
  expect(allocation.reduce((sum, n) => sum + n, 0)).toBe(frozen);
});

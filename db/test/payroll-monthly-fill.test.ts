// Payroll W4-3 (1020): the monthly fill. Partial months of monthly staff (C8/E3), daily presence for day workers on
// timesheets (E2), CNSS declared days with half days and the 26-day cap (C12/E1). MONEY: every golden below is hand
// arithmetic with the unsigned 2026 seed of 0951 (signed in beforeAll: a check and a posting need it), 0 dependents
// unless said. Rules (plan §6): CNSS 4,48 % × min(gross, 6 000); AMO 2,26 %; frais professionnels 35 % up to
// 78 000 DH a year, else 25 %, cap 35 000; IR on the year to date (0973); employer CNSS 8,98 % (capped), AF 6,40 %,
// AMO 4,11 %, TFP 1,60 %; every line rounded to the centime, half away from zero.
// April 2026: the 1st is a Wednesday; Sundays 5, 12, 19, 26.
// Each test fails on main (e831e156): no proration (entered_in_month blocks, a whole month is paid), daily presence
// refused (time_mode is invalid_input, a day worker on timesheets is time_source_unsupported), no 26-day cap.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, expectLedgerClean, ledgerOn, payrollNoEarlierPay, type TestDb, type UserCtx } from '../src/testing.js';

type Json = Record<string, any>;
let t: TestDb;
let m: SeededCompany; // April goldens, the daily presence and the cap
let y: SeededCompany; // joining in April, then the year to date of May and June (posted)
let z: SeededCompany; // a company that changed the absence divisor
let site: string;

const as = (c: SeededCompany, role: Role): UserCtx => ({ companyId: c.companyId, userId: c.userIds[role], deviceId: c.deviceId });
const q = <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, (x) => x<T & Json>(sql, args));
const one = async <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => (await q<T>(ctx, sql, args))[0]!;
const admin = <T = Json>(sql: string, args: unknown[] = []) => t.asAdmin((x) => x<T & Json>(sql, args));

// 1178 guard (lead, #305): these fixtures start their payroll after January; before a run of a later month their staff
// get "no earlier pay before Mosaid" (payrollNoEarlierPay, the Reprise des cumuls bulk action), as RH would tick it.
const open = async (ctx: UserCtx, year: number, month: number) => {
  if (month > 1) await payrollNoEarlierPay(t, ctx, year);
  return one<{ id: string }>(ctx, 'SELECT app.payroll_run_open_once($1, $2, $3)::text AS id', [randomUUID(), year, month]).then((r) => r.id);
};
const fill = (ctx: UserCtx, runId: string, emp: string, typed: Json) =>
  q(ctx, 'SELECT app.payroll_run_fill_once($1, $2, $3, $4::jsonb)::text AS id', [randomUUID(), runId, emp, JSON.stringify(typed)]);
const compute = (ctx: UserCtx, runId: string) => one<{ r: Json }>(ctx, 'SELECT app.payroll_run_compute($1) AS r', [runId]).then((r) => r.r);
const get = (ctx: UserCtx, runId: string) => one<{ r: Json }>(ctx, 'SELECT app.payroll_run_get($1) AS r', [runId]).then((r) => r.r);
const check = (ctx: UserCtx, runId: string) => q(ctx, 'SELECT app.payroll_run_check_once($1, $2)::text AS id', [randomUUID(), runId]);
const post = (ctx: UserCtx, runId: string) => q(ctx, 'SELECT app.payroll_run_post_once($1, $2)::text AS id', [randomUUID(), runId]);
const person = (r: Json, emp: string) => (r.people as Json[]).find((p) => p.employee_id === emp)!;
const terms = (c: SeededCompany, emp: string, basis: string, amount: number, source: string) =>
  q(as(c, 'rh'), 'SELECT app.employee_pay_terms_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9)::text AS id',
    [randomUUID(), emp, '2026-01-01', basis, amount, source, null, false, 'cdi']);
const facts = (c: SeededCompany, emp: string, dependents: number) =>
  q(as(c, 'rh'), 'SELECT app.employee_pay_facts_set_once($1, $2, $3, $4, $5, $6, $7)::text AS id',
    [randomUUID(), emp, '2026-01-01', dependents, 'marie', null, 'virement']);

let cnssSeq = 0;
async function employee(c: SeededCompany, name: string, hiredOn = '2015-01-01', leftOn: string | null = null): Promise<string> {
  const [row] = await admin<{ id: string }>(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state,
                            hired_on, left_on, active)
     VALUES ($1, $2, 'p/face.jpg', 0, 'permanent', $3, 'immatricule', $4, $5, true) RETURNING id::text AS id`,
    [c.companyId, name, `TFILL${String(++cnssSeq).padStart(4, '0')}`, hiredOn, leftOn]);
  return row!.id;
}
/** A person with pay terms and pay facts from January 2026. */
async function paid(c: SeededCompany, name: string, basis: string, amount: number, source: string,
  opts: { hiredOn?: string; leftOn?: string; dependents?: number } = {}): Promise<string> {
  const emp = await employee(c, name, opts.hiredOn, opts.leftOn ?? null);
  await terms(c, emp, basis, amount, source);
  await facts(c, emp, opts.dependents ?? 0);
  return emp;
}
async function timesheet(c: SeededCompany, emp: string, date: string, minutes: number, project = site) {
  await admin(
    `INSERT INTO timesheet_lines (company_id, employee_id, project_id, work_date, minutes, hourly_cost_centimes, status, validated_by, validated_at, created_by)
     VALUES ($1, $2, $3, $4, $5, 0, 'validated', $6, now(), $6)`, [c.companyId, emp, project, date, minutes, c.userIds.owner]);
}
const april = (d: number) => `2026-04-${String(d).padStart(2, '0')}`;

/** The figures of one payslip that the goldens fix. */
function figures(p: Json) {
  const tt = p.totals as Record<string, number>;
  return {
    gross: tt.gross_centimes, cnss: tt.cnss_employee_centimes, amo: tt.amo_employee_centimes, fraisPro: tt.frais_pro_centimes,
    netTaxable: tt.net_taxable_centimes, ir: tt.ir_centimes, net: tt.net_centimes, employerTotal: tt.employer_total_centimes,
    days: tt.days_declared,
  };
}
const gain = (p: Json, rubric: string) => (p.lines as Json[]).filter((l) => l.rubric === rubric).reduce((s, l) => s + l.gain_centimes, 0);

const people: Record<string, string> = {};

beforeAll(async () => {
  t = await createTestDb();
  m = await seedCompany(t, 'Paie mois partiel fictive M');
  y = await seedCompany(t, 'Paie cumul arrivée fictive Y');
  z = await seedCompany(t, 'Paie diviseur 30 fictive Z');
  for (const c of [m, y, z]) await q(as(c, 'owner'), 'SELECT app.set_payroll_enabled(true)');
  await ledgerOn(t, y.companyId, '2026-01-01');
  // The accountant signs the 2026 rates (a check and a posting need them signed).
  await admin(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
                 FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`);
  site = (await one<{ id: string }>(as(m, 'owner'),
    `SELECT app.create_chantier_once($1, NULL, $2, NULL, '{}'::jsonb, 'suivi', ARRAY['Gros œuvre'])::text AS id`,
    [randomUUID(), 'Atelier fictif paie M'])).id;
  const other = (await one<{ id: string }>(as(m, 'owner'),
    `SELECT app.create_chantier_once($1, NULL, $2, NULL, '{}'::jsonb, 'suivi', ARRAY['Gros œuvre'])::text AS id`,
    [randomUUID(), 'Second atelier fictif paie M'])).id;

  // Company m, April 2026.
  people.leaver = await paid(m, 'Mensuelle partie le 20 fictive', 'mois', 1560000, 'manual', { leftOn: '2026-04-20', dependents: 1 });
  people.day = await paid(m, 'Journalier présence fictif', 'jour', 15000, 'timesheets');
  people.hourly = await paid(m, 'Horaire 120 h fictif', 'heure', 2500, 'timesheets', { hiredOn: '2026-04-10' });
  people.halves = await paid(m, 'Journalier demi-journées fictif', 'jour', 15000, 'timesheets');
  people.daySwitchless = await paid(m, 'Journalier sans bascule fictif', 'jour', 15000, 'timesheets');
  people.dayTyped = await paid(m, 'Journalier saisi 27 jours fictif', 'jour', 15000, 'manual');
  people.monthTyped = await paid(m, 'Mensuel jours déclarés saisis fictif', 'mois', 500000, 'manual');
  // Daily presence golden: 21 dates of 8 h, one of them 10 h (2 h above a working day), and one date of 4 h (a half
  // day: not above half of 8 h) = 21,5 days.
  const fullDates = [1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 13, 14, 15, 16, 17, 18, 20, 21, 22, 23, 24];
  for (const d of fullDates) await timesheet(m, people.day!, april(d), d === 8 ? 600 : 480);
  await timesheet(m, people.day!, april(25), 240);
  // Hourly golden: 15 dates of 8 h = 120 h, from the hiring day.
  for (const d of [10, 11, 13, 14, 15, 16, 17, 18, 20, 21, 22, 23, 24, 25, 27]) await timesheet(m, people.hourly!, april(d), 480);
  // Half days: 1 April 4 h + 4 h on two projects (one date = one full day), 2 April 2 h and 3 April 4 h (two half days),
  // 4 April 4 h 01 (above half a day: full).
  await timesheet(m, people.halves!, april(1), 240);
  await timesheet(m, people.halves!, april(1), 240, other);
  await timesheet(m, people.halves!, april(2), 120);
  await timesheet(m, people.halves!, april(3), 240);
  await timesheet(m, people.halves!, april(4), 241);
  await timesheet(m, people.daySwitchless!, april(1), 480);

  // Company y: joins on 10 April 2026, 13 000,00 a month.
  people.joiner = await paid(y, 'Mensuelle arrivée le 10 fictive', 'mois', 1300000, 'manual', { hiredOn: '2026-04-10' });

  // Company z: the absence divisor set to 30 days.
  await q(as(z, 'owner'), 'SELECT app.payroll_settings_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)::text AS id',
    [randomUUID(), '2026-01-01', null, null, 30, null, false, null, null, null, null, null, null]);
  people.zJoiner = await paid(z, 'Mensuel arrivé le 10 fictif Z', 'mois', 1300000, 'manual', { hiredOn: '2026-04-10' });
}, 300_000);

afterAll(async () => { await t?.db.close(); });

describe('goldens: joining on the 10th, leaving on the 20th, 21,5 days present, hourly 120 h (April 2026)', () => {
  let runM: string;
  let runY: string;

  beforeAll(async () => {
    runM = await open(as(m, 'rh'), 2026, 4);
    runY = await open(as(y, 'rh'), 2026, 4);
    await fill(as(m, 'rh'), runM, people.day!, { time_mode: 'daily_presence' });
    await fill(as(m, 'rh'), runM, people.halves!, { time_mode: 'daily_presence' });
    await fill(as(m, 'rh'), runM, people.dayTyped!, { full_days: 27 });
    await fill(as(m, 'rh'), runM, people.monthTyped!, { days_declared: 30 });
    await compute(as(m, 'rh'), runM);
    await compute(as(y, 'rh'), runY);
  });

  it('joining on the 10th: 18 working days of 26, paid 13 000,00 × 18 / 26 = 9 000,00', async () => {
    const p = person(await get(as(y, 'rh'), runY), people.joiner!);
    // 10-30 April = 21 days, Sundays 12, 19, 26 → 18 working days; 26 − 18 = 8 days outside the contract, paid as
    // absence: 13 000,00 × 8 / 26 = 4 000,00 → gross 9 000,00.
    // CNSS 6 000 × 4,48 % = 268,80. AMO 9 000 × 2,26 % = 203,40. FP: 9 000 × 12 = 108 000 > 78 000 → 25 % = 27 000 / 12
    // = 2 250,00. SNI = 9 000 − 268,80 − 203,40 − 2 250 = 6 277,80; × 12 = 75 333,60 → 20 %: 15 066,72 − 10 000 =
    // 5 066,72 / 12 = 422,226… → 422,23. Net = 9 000 − 268,80 − 203,40 − 422,23 = 8 105,57.
    // Employer: 538,80 + 576,00 + 369,90 + 144,00 = 1 628,70. Declared days 26 − 8 = 18.
    expect(p.inputs.absence_days).toBe(8);
    expect(p.source.partial_month).toEqual({ from: '2026-04-10', to: '2026-04-30', working_days: 18, missed_days: 8, paid_days: 18,
      month_days: 26, absence_days: 8 });
    expect(figures(p)).toEqual({ gross: 900000, cnss: 26880, amo: 20340, fraisPro: 225000, netTaxable: 627780, ir: 42223,
      net: 810557, employerTotal: 162870, days: 18 });
    expect(gain(p, 'base')).toBe(1300000);
    expect(gain(p, 'absence')).toBe(-400000);
    expect(p.warnings).toEqual([{ code: 'entered_in_month', blocking: false }]);
  });

  it('leaving on the 20th: 17 working days of 26, paid 15 600,00 × 17 / 26 = 10 200,00, the leaving month regularises', async () => {
    const p = person(await get(as(m, 'rh'), runM), people.leaver!);
    // 1-20 April = 20 days, Sundays 5, 12, 19 → 17 working days; 26 − 17 = 9: 15 600,00 × 9 / 26 = 5 400,00 → gross
    // 10 200,00. CNSS 268,80. AMO 10 200 × 2,26 % = 230,52. FP 25 % (122 400 > 78 000) = 2 550,00, but the leaving
    // month regularises to the annual cap prorated by the year's declared days (1175 R1b, Ali 2026-12-02): this is the
    // only payslip of the year in Mosaid, 17 days: 35 000 × 17 / 312 = 1 907,0513 → 1 907,05 (was 2 550,00).
    // SNI = 10 200 − 268,80 − 230,52 − 1 907,05 = 7 793,63; × 12 = 93 523,56 → 30 %: 28 057,068 − 18 000 = 10 057,068;
    // − 600 (1 dependent) = 9 457,068; / 12 = 788,089 → 788,09.
    // Net = 10 200 − 268,80 − 230,52 − 788,09 = 8 912,59. Employer: 538,80 + 652,80 + 419,22 + 163,20 = 1 774,02.
    expect(p.inputs).toMatchObject({ absence_days: 9, leaving: true });
    expect(p.source.partial_month).toEqual({ from: '2026-04-01', to: '2026-04-20', working_days: 17, missed_days: 9, paid_days: 17,
      month_days: 26, absence_days: 9 });
    expect(figures(p)).toEqual({ gross: 1020000, cnss: 26880, amo: 23052, fraisPro: 190705, netTaxable: 779363, ir: 78809,
      net: 891259, employerTotal: 177402, days: 17 });
    expect(p.totals.ir_regularisation).toBe(1);
    expect(p.warnings).toEqual([{ code: 'left_in_month', blocking: false }]);
  });

  it('21,5 days present (daily presence): 21 full dates, one date of 4 h, 2 h above a working day as overtime', async () => {
    const p = person(await get(as(m, 'rh'), runM), people.day!);
    // 150,00 × 21,5 = 3 225,00. Hourly rate 150 / 8 = 18,75; 2 h × 18,75 × 1,25 = 46,875 → 46,88. Gross 3 271,88.
    // CNSS 3 271,88 × 4,48 % = 146,580… → 146,58. AMO × 2,26 % = 73,944… → 73,94. FP 35 % (39 262,56 ≤ 78 000):
    // 13 741,896 / 12 = 1 145,158 → 1 145,16. SNI = 3 271,88 − 146,58 − 73,94 − 1 145,16 = 1 906,20; × 12 = 22 874,40
    // → IR 0. Net = 3 271,88 − 146,58 − 73,94 = 3 051,36.
    // Employer: 293,81 (293,814…) + 209,40 (209,400…) + 134,47 (134,474…) + 52,35 (52,350…) = 690,03.
    // Declared days: 21 + 1 half → 21,5, an odd half rounds up → 22.
    expect(p.inputs).toMatchObject({ full_days: 21, half_days: 1, overtime_minutes: { day: 120 } });
    expect(p.inputs.days_declared).toBeUndefined();
    expect(p.source.time).toMatchObject({ kind: 'timesheets', mode: 'daily_presence', rows: 22, days: 22, minutes: 21 * 480 + 120 + 240,
      full_days: 21, half_days: 1, overtime_minutes: 120 });
    expect(figures(p)).toEqual({ gross: 327188, cnss: 14658, amo: 7394, fraisPro: 114516, netTaxable: 190620, ir: 0,
      net: 305136, employerTotal: 69003, days: 22 });
    expect(gain(p, 'days')).toBe(322500);
    expect(gain(p, 'hs_day')).toBe(4688);
    expect(p.warnings).toEqual([]);
  });

  it('hourly 120 h: paid for the hours (no proration), 120 × 26 / 191 = 16,3 → 16 declared days', async () => {
    const p = person(await get(as(m, 'rh'), runM), people.hourly!);
    // 120 h × 25,00 = 3 000,00. CNSS 134,40. AMO 67,80. FP 35 %: 12 600 / 12 = 1 050,00. SNI = 1 747,80 → IR 0.
    // Net 2 797,80. Employer: 269,40 + 192,00 + 123,30 + 48,00 = 632,70.
    expect(p.inputs).toMatchObject({ worked_minutes: 7200 });
    expect(p.inputs.absence_days).toBeUndefined();
    expect(p.source.partial_month).toBeUndefined();
    expect(figures(p)).toEqual({ gross: 300000, cnss: 13440, amo: 6780, fraisPro: 105000, netTaxable: 174780, ir: 0,
      net: 279780, employerTotal: 63270, days: 16 });
    expect(p.warnings).toEqual([{ code: 'entered_in_month', blocking: false }]);
  });
});

describe('daily presence (E2) and declared days (C12/E1)', () => {
  let run: string;
  beforeAll(async () => {
    run = (await admin<{ id: string }>(`SELECT id::text FROM pay_runs WHERE company_id = $1 AND year = 2026 AND month = 4`, [m.companyId]))[0]!.id;
  });

  it('one date is one day whatever the projects; up to half a working day is a half day; two half days = one declared day', async () => {
    const p = person(await get(as(m, 'rh'), run), people.halves!);
    // 1 April 4 h + 4 h → full; 2 April 2 h and 3 April 4 h → two halves; 4 April 4 h 01 → full: 2 + 2 × 0,5 = 3 days.
    expect(p.inputs).toMatchObject({ full_days: 2, half_days: 2 });
    expect(p.inputs.overtime_minutes).toBeUndefined();
    expect(p.source.time).toMatchObject({ mode: 'daily_presence', rows: 5, days: 4, full_days: 2, half_days: 2, overtime_minutes: 0 });
    expect(gain(p, 'days')).toBe(45000);
    expect(p.totals.days_declared).toBe(3);
  });

  it('without the switch a day worker on timesheets is still refused, never paid a day per line', async () => {
    const p = person(await get(as(m, 'rh'), run), people.daySwitchless!);
    expect(p.warnings).toContainEqual({ code: 'time_source_unsupported', blocking: true });
    expect(p.inputs.full_days).toBeUndefined();
    expect(p.totals.gross_centimes).toBe(0);
  });

  it('the switch is for a day worker on timesheets only, and its day bucket is never typed', async () => {
    const rh = as(m, 'rh');
    await expect(fill(rh, run, people.day!, { time_mode: 'heures' })).rejects.toThrow('invalid_input');
    await expect(fill(rh, run, people.monthTyped!, { time_mode: 'daily_presence' })).rejects.toThrow('payroll_input_invalid');
    await expect(fill(rh, run, people.dayTyped!, { time_mode: 'daily_presence' })).rejects.toThrow('payroll_input_invalid');
    await expect(fill(rh, run, people.day!, { time_mode: 'daily_presence', time_source_override: 'manual', override_reason: 'Feuilles perdues' }))
      .rejects.toThrow('payroll_input_invalid');
    await expect(fill(rh, run, people.day!, { time_mode: 'daily_presence', overtime_minutes: { day: 60 } })).rejects.toThrow('payroll_input_invalid');
    // RH moves one of the two overtime hours to the night bucket: taken from the total.
    await fill(rh, run, people.day!, { time_mode: 'daily_presence', overtime_minutes: { night: 60 } });
    await compute(rh, run);
    let p = person(await get(rh, run), people.day!);
    expect(p.inputs.overtime_minutes).toEqual({ day: 60, night: 60 });
    await fill(rh, run, people.day!, { time_mode: 'daily_presence', overtime_minutes: { night: 180 } });
    await compute(rh, run);
    p = person(await get(rh, run), people.day!);
    expect(p.warnings).toEqual([{ code: 'overtime_moved_exceeds', blocking: true }]);
    await fill(rh, run, people.day!, { time_mode: 'daily_presence' });
    await compute(rh, run);
    expect(figures(person(await get(rh, run), people.day!)).gross).toBe(327188);
  });

  it('declared days are capped at 26: 27 typed days of a day worker, 30 typed declared days', async () => {
    const r = await get(as(m, 'rh'), run);
    const day = person(r, people.dayTyped!);
    // 27 × 150,00 = 4 050,00 paid; 27 declared days → 26.
    expect(day.inputs).toMatchObject({ full_days: 27, half_days: 0, days_declared: 26 });
    expect(gain(day, 'days')).toBe(405000);
    expect(day.totals.days_declared).toBe(26);
    expect(day.warnings).toEqual([{ code: 'declared_days_capped', blocking: false, detail: 27 }]);
    const month = person(r, people.monthTyped!);
    expect(month.inputs.days_declared).toBe(26);
    expect(month.totals.days_declared).toBe(26);
    expect(month.warnings).toEqual([{ code: 'declared_days_capped', blocking: false, detail: 30 }]);
  });

  it('the stored preview is what a compute writes again (fresh), and checks', async () => {
    const r = await get(as(m, 'rh'), run);
    expect(r.fresh).toBe(true);
    const blocked = (r.people as Json[]).filter((p) => (p.warnings as Json[]).some((w) => w.blocking)).map((p) => p.employee_id);
    expect(blocked).toEqual([people.daySwitchless]);
  });
});

describe('partial month: hand count (partial_month_ack) and a company with another absence divisor', () => {
  it('another absence divisor cannot give min(26, working days) / 26: blocking until RH counts the month by hand', async () => {
    const rh = as(z, 'rh');
    const run = await open(rh, 2026, 4);
    await compute(rh, run);
    let p = person(await get(rh, run), people.zJoiner!);
    expect(p.warnings).toEqual([
      { code: 'partial_month_divisor', blocking: true, detail: { absence_divisor_days: 30, month_days: 26 } },
      { code: 'entered_in_month', blocking: false }]);
    expect(p.inputs.absence_days).toBeUndefined();
    // RH types the unpaid days and says so: the 0957 way, no proration on top (13 000 × 9 / 30 = 3 900,00).
    await fill(rh, run, people.zJoiner!, { absence_days: 9, partial_month_ack: true });
    await compute(rh, run);
    p = person(await get(rh, run), people.zJoiner!);
    expect(p.warnings).toEqual([{ code: 'entered_in_month', blocking: false }]);
    expect(p.inputs.absence_days).toBe(9);
    expect(p.source.partial_month).toBeUndefined();
    expect(gain(p, 'absence')).toBe(-390000);
  });
});

describe('the year to date stays right with a prorated first month (joining in April, posted April-June)', () => {
  const yRun = async (month: number) =>
    (await admin<{ id: string }>(`SELECT id::text FROM pay_runs WHERE company_id = $1 AND year = 2026 AND month = $2 AND status <> 'annule'`,
      [y.companyId, month]))[0]?.id;
  const postMonth = async (month: number) => {
    const rh = as(y, 'rh');
    const id = (await yRun(month)) ?? await open(rh, 2026, month);
    await compute(rh, id);
    await check(as(y, 'owner'), id);
    await post(as(y, 'owner'), id);
    return id;
  };

  it('April 9 000,00 then May and June 13 000,00: the cumulative IR of 0973 on the prorated year to date', async () => {
    await postMonth(4);
    const slip = async (month: number) => (await admin<{ t: Json; days: number }>(
      `SELECT totals AS t, days_declared::int AS days FROM payslips WHERE company_id = $1 AND employee_id = $2 AND year = 2026 AND month = $3
          AND status = 'valide'`, [y.companyId, people.joiner, month]))[0]!;
    expect((await slip(4)).t).toMatchObject({ gross_centimes: 900000, ir_centimes: 42223, ytd_months: 1 });
    expect((await slip(4)).days).toBe(18);

    // May: the year to date is April's prorated payslip.
    // CNSS 268,80. AMO 13 000 × 2,26 % = 293,80. FP: G_cum = 22 000, × 12 = 264 000 > 78 000 × 2 → 25 %:
    // min(66 000, 35 000 × 2) / 12 = 5 500,00 − 2 250,00 = 3 250,00. SNI = 13 000 − 268,80 − 293,80 − 3 250 = 9 187,40.
    // S_cum = 6 277,80 + 9 187,40 = 15 465,20; A = × 12 / 2 = 92 791,20 → 30 %: 27 837,36 − 18 000 = 9 837,36;
    // due = × 2 / 12 = 1 639,56; IR = 1 639,56 − 422,23 = 1 217,33 (month × 12 alone would give 1 290,38).
    // Net = 13 000 − 268,80 − 293,80 − 1 217,33 = 11 220,07. Employer: 538,80 + 832,00 + 534,30 + 208,00 = 2 113,10.
    const may = await open(as(y, 'rh'), 2026, 5);
    await compute(as(y, 'rh'), may);
    const pm = person(await get(as(y, 'rh'), may), people.joiner!);
    expect(pm.inputs.ytd).toEqual({ months: 1, gross_taxable_centimes: 900000, frais_pro_centimes: 225000,
      net_taxable_centimes: 627780, family_annual_sum_centimes: 0, ir_centimes: 42223, days_declared: 18 });
    expect(pm.inputs.absence_days).toBeUndefined();
    expect(pm.source.partial_month).toBeUndefined();
    expect(figures(pm)).toEqual({ gross: 1300000, cnss: 26880, amo: 29380, fraisPro: 325000, netTaxable: 918740, ir: 121733,
      net: 1122007, employerTotal: 211310, days: 26 });
    expect(pm.warnings).toEqual([]);
    await postMonth(5);

    // June: G_cum = 35 000, × 12 = 420 000 → 25 %: min(35 000 × 25 % = 8 750,00, monthly cap 2 916,66 × 3 = 8 749,98
    // (1175 R1: 35 000 / 12 cut to the centime)) = 8 749,98 − 5 500,00 = 3 249,98.
    // SNI 9 187,42; S_cum = 24 652,62; A = × 12 / 3 = 98 610,48 → 30 %: 29 583,144 − 18 000 = 11 583,144;
    // due = × 3 / 12 = 2 895,786 → 2 895,79; IR = 2 895,79 − 1 639,56 = 1 256,23.
    // Net = 13 000 − 268,80 − 293,80 − 1 256,23 = 11 181,17.
    const june = await postMonth(6);
    const pj = person(await get(as(y, 'rh'), june), people.joiner!);
    expect(pj.inputs.ytd).toMatchObject({ months: 2, gross_taxable_centimes: 2200000, frais_pro_centimes: 550000,
      net_taxable_centimes: 1546520, ir_centimes: 163956, days_declared: 44 });
    expect(figures(pj)).toMatchObject({ gross: 1300000, fraisPro: 324998, netTaxable: 918742, ir: 125623, net: 1118117, days: 26 });
    expect(pj.totals).toMatchObject({ ytd_months: 3, ytd_ir_centimes: 289579, ytd_days_declared: 70 });
    await expectLedgerClean(t, as(y, 'owner'));
  });
});

// For W4-2 (#252, C23): the gérant's "assujetti CNSS" switch lives in the pay terms (#252's column). The run passes
// cnss_subject = false to the engine and never warns about a missing CNSS number for that person (lead: not even a
// notice every month). Before #252 the terms
// carry no such key, so this test puts it there by wrapping app._payroll_profile in this test database only (restored
// after). Fails on main: no cnss_subject input, no_cnss_number blocks.
describe('W4-2 hook: a person not subject to CNSS', () => {
  it('gets cnss_subject = false in the inputs and no no_cnss_number at all; anyone else still blocks', async () => {
    const insert = async (name: string) => (await admin<{ id: string }>(
      `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on, active)
       VALUES ($1, $2, 'p/face.jpg', 0, 'permanent', NULL, 'a_immatriculer', '2015-01-01', true) RETURNING id::text AS id`, [z.companyId, name]))[0]!.id;
    const gerant = await insert('Gérant non assujetti fictif Z');
    const other = await insert('Salarié sans n° CNSS fictif Z');
    for (const e of [gerant, other]) {
      await terms(z, e, 'mois', 2000000, 'manual');
      await facts(z, e, 0);
    }
    const [orig] = await admin<{ def: string }>(`SELECT pg_get_functiondef('app._payroll_profile(uuid,uuid,date)'::regprocedure) AS def`);
    await admin(orig!.def.replace(/FUNCTION app\._payroll_profile\(/, 'FUNCTION app._payroll_profile_w43(').replace(/^CREATE OR REPLACE/, 'CREATE'));
    await admin(`CREATE OR REPLACE FUNCTION app._payroll_profile(p_company uuid, p_employee uuid, p_month date) RETURNS jsonb
                   LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $f$
                 DECLARE v jsonb := app._payroll_profile_w43(p_company, p_employee, p_month);
                 BEGIN
                   PERFORM app._payroll_wall();
                   IF p_employee = '${gerant}'::uuid AND v -> 'terms' <> 'null'::jsonb THEN
                     v := jsonb_set(v, '{terms,cnss_subject}', 'false'::jsonb);
                   END IF;
                   RETURN v;
                 END $f$`);
    try {
      const rh = as(z, 'rh');
      // 1178 guard (lead, #305): the two people are added after April's run may already be open; no earlier pay.
      await payrollNoEarlierPay(t, rh, 2026);
      const run = (await admin<{ id: string }>(`SELECT id::text FROM pay_runs WHERE company_id = $1 AND year = 2026 AND month = 4 AND status <> 'annule'`,
        [z.companyId]))[0]?.id ?? await open(rh, 2026, 4);
      await compute(rh, run);
      const r = await get(rh, run);
      const g = person(r, gerant);
      expect(g.inputs.cnss_subject).toBe(false);
      expect(g.warnings).toEqual([]);
      const o = person(r, other);
      expect(o.inputs.cnss_subject).toBeUndefined();
      expect(o.warnings).toEqual([{ code: 'no_cnss_number', blocking: true }]);
    } finally {
      await admin(orig!.def);
      await admin('DROP FUNCTION app._payroll_profile_w43(uuid, uuid, date)');
    }
  });
});

// Fable review of #253 (MUST 1, MUST 2, SHOULD), company f, 13 000,00 a month, 0 dependents, manual time.
// November 2026 and February 2026 both start on a Sunday: 25 and 24 working days (Monday to Saturday).
describe('Fable review: never more days taken off than missed; typed absence on top of a proration', () => {
  let f: SeededCompany;
  const who: Record<string, string> = {};
  let feb: string;
  let nov: string;

  beforeAll(async () => {
    f = await seedCompany(t, 'Paie mois partiel revue fictive F');
    await q(as(f, 'owner'), 'SELECT app.set_payroll_enabled(true)');
    who.nov2 = await paid(f, 'Mensuelle entrée lundi 2 novembre fictive', 'mois', 1300000, 'manual', { hiredOn: '2026-11-02' });
    who.feb2 = await paid(f, 'Mensuel entré lundi 2 février fictif', 'mois', 1300000, 'manual', { hiredOn: '2026-02-02' });
    who.feb10 = await paid(f, 'Mensuelle entrée le 10 février fictive', 'mois', 1300000, 'manual', { hiredOn: '2026-02-10' });
    who.typedAbs = await paid(f, 'Mensuel entré le 10 février, absence saisie fictif', 'mois', 1300000, 'manual', { hiredOn: '2026-02-10' });
    who.typedDays = await paid(f, 'Mensuelle entrée le 10 février, jours saisis fictive', 'mois', 1300000, 'manual', { hiredOn: '2026-02-10' });
    feb = await open(as(f, 'rh'), 2026, 2);
    nov = await open(as(f, 'rh'), 2026, 11);
    await fill(as(f, 'rh'), feb, who.typedAbs!, { absence_days: 2 });
    await fill(as(f, 'rh'), feb, who.typedDays!, { days_declared: 15 });
    await compute(as(f, 'rh'), feb);
    await compute(as(f, 'rh'), nov);
  });

  // A whole month of 13 000,00, first payslip of the year: CNSS 268,80; AMO 293,80; FP 25 % (156 000 > 78 000):
  // 3 250 capped at 35 000 / 12 cut to the centime = 2 916,66 (1175 R1); SNI = 13 000 − 268,80 − 293,80 − 2 916,66 =
  // 9 520,74; monthly scale (1175 R3) 34 %: 3 237,0516 − 1 833,33 = 1 403,7216 → 1 403,72.
  // Net = 13 000 − 268,80 − 293,80 − 1 403,72 = 11 033,68. Employer: 538,80 + 832,00 + 534,30 + 208,00 = 2 113,10.
  const whole = { gross: 1300000, cnss: 26880, amo: 29380, fraisPro: 291666, netTaxable: 952074, ir: 140372, net: 1103368,
    employerTotal: 211310, days: 26 };

  it('hired Monday 2 November 2026: 25 working days, none missed, paid the whole month (was 25/26)', async () => {
    const p = person(await get(as(f, 'rh'), nov), who.nov2!);
    expect(p.inputs.absence_days).toBeUndefined();
    expect(p.source.partial_month).toEqual({ from: '2026-11-02', to: '2026-11-30', working_days: 25, missed_days: 0, paid_days: 26,
      month_days: 26, absence_days: 0 });
    expect(figures(p)).toEqual(whole);
    expect(p.warnings).toEqual([{ code: 'entered_in_month', blocking: false }]);
  });

  it('hired Monday 2 February 2026: 24 working days, none missed, paid the whole month (was 24/26)', async () => {
    const p = person(await get(as(f, 'rh'), feb), who.feb2!);
    expect(p.inputs.absence_days).toBeUndefined();
    expect(p.source.partial_month).toMatchObject({ working_days: 24, missed_days: 0, paid_days: 26, absence_days: 0 });
    expect(figures(p)).toEqual(whole);
  });

  it('joined Tuesday 10 February 2026: 7 days missed (2-7 and 9 February), 7/26 taken off, not 26 − 17 = 9', async () => {
    const p = person(await get(as(f, 'rh'), feb), who.feb10!);
    // 13 000 × 7 / 26 = 3 500,00 → gross 9 500,00. CNSS 268,80. AMO 9 500 × 2,26 % = 214,70. FP 25 % (114 000 > 78 000):
    // 28 500 / 12 = 2 375,00. SNI = 9 500 − 268,80 − 214,70 − 2 375 = 6 641,50; × 12 = 79 698,00 → 20 %: 15 939,60 −
    // 10 000 = 5 939,60 / 12 = 494,966… → 494,97. Net = 9 500 − 268,80 − 214,70 − 494,97 = 8 521,53.
    // Employer: 538,80 + 608,00 + 390,45 + 152,00 = 1 689,25. Declared days 26 − 7 = 19.
    expect(p.inputs.absence_days).toBe(7);
    expect(p.source.partial_month).toEqual({ from: '2026-02-10', to: '2026-02-28', working_days: 17, missed_days: 7, paid_days: 19,
      month_days: 26, absence_days: 7 });
    expect(figures(p)).toEqual({ gross: 950000, cnss: 26880, amo: 21470, fraisPro: 237500, netTaxable: 664150, ir: 49497,
      net: 852153, employerTotal: 168925, days: 19 });
    expect(gain(p, 'absence')).toBe(-350000);
  });

  it('typed absence on top of a proration blocks until RH confirms the typed days are the whole deduction', async () => {
    const rh = as(f, 'rh');
    let p = person(await get(rh, feb), who.typedAbs!);
    expect(p.inputs.absence_days).toBe(9);
    expect(p.warnings).toEqual([
      { code: 'partial_month_and_absence', blocking: true, detail: { prorated: 7, typed: 2, total: 9 } },
      { code: 'entered_in_month', blocking: false }]);
    await fill(rh, feb, who.typedAbs!, { absence_days: 2, partial_month_ack: true });
    await compute(rh, feb);
    p = person(await get(rh, feb), who.typedAbs!);
    expect(p.inputs.absence_days).toBe(2);
    expect(p.source.partial_month).toBeUndefined();
    expect(p.warnings).toEqual([{ code: 'entered_in_month', blocking: false }]);
  });

  it('declared days typed for a prorated person win, with a notice saying what the proration counted', async () => {
    const p = person(await get(as(f, 'rh'), feb), who.typedDays!);
    expect(p.inputs).toMatchObject({ absence_days: 7, days_declared: 15 });
    expect(p.totals.days_declared).toBe(15);
    expect(p.warnings).toEqual([{ code: 'entered_in_month', blocking: false },
      { code: 'declared_days_override', blocking: false, detail: { typed: 15, computed: 19 } }]);
  });
});

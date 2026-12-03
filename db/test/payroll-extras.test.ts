// W4-2 Payroll extras (1010-1011, MONEY): the gérant on a confidential profile posting to 61715 with an "assujetti CNSS"
// switch (C23), the seniority reference date and its anniversary month (C11 / D5), a worked public holiday is money
// only (E5). Invented people only. Every figure is hand-computed below (centimes in the code, DH in the comments) with
// the 2026 seed of 0951: CNSS 4,48 % / 8,98 % capped at 6 000, AMO 2,26 % / 4,11 %, AF 6,40 %, TFP 1,60 %, frais
// professionnels 35 % up to 78 000 a year else 25 %, cap 35 000 a year, barème CGI art. 73-I (37 % − 27 400 above
// 180 000), seniority 5 % after 2 years, 10 % after 5.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GOLDEN } from '../scripts/payroll-golden.js';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, ledgerOn, payrollNoEarlierPay, type TestDb, type UserCtx } from '../src/testing.js';

type Json = Record<string, any>;
interface Line { rubric: string; kind: string; gain_centimes: number; deduction_centimes: number; employer_centimes: number; base_centimes: number | null; rate_bp: number | null; quantity: number | null }
interface Result { lines: Line[]; totals: Record<string, number>; warnings: { code: string }[] }

let t: TestDb;
let a: SeededCompany;
let params2026: Json;

const as = (co: SeededCompany, role: Role): UserCtx => ({ companyId: co.companyId, userId: co.userIds[role], deviceId: co.deviceId });
const q = <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => t.asUser(ctx, (x) => x<T & Json>(sql, args));
const one = async <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => (await q<T>(ctx, sql, args))[0]!;
const admin = <T = Json>(sql: string, args: unknown[] = []) => t.asAdmin((x) => x<T & Json>(sql, args));

const TERMS9 = 'SELECT app.employee_pay_terms_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9)::text AS id';
const TERMS11 = 'SELECT app.employee_pay_terms_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)::text AS id';
const FACTS = 'SELECT app.employee_pay_facts_set_once($1, $2, $3, $4, $5, $6, $7)::text AS id';
const PROFILE = 'SELECT app.employee_pay_profile($1) AS p';
const OPEN = 'SELECT app.payroll_run_open_once($1, $2, $3)::text AS id';
const COMPUTE = 'SELECT app.payroll_run_compute($1) AS r';
const CHECK = 'SELECT app.payroll_run_check_once($1, $2)::text AS id';
const GET = 'SELECT app.payroll_run_get($1) AS r';
const POST = 'SELECT app.payroll_run_post_once($1, $2)::text AS id';

const compute = async (inputs: Json): Promise<Result> =>
  (await admin<{ r: Result }>('SELECT app._payroll_compute($1::jsonb, $2::jsonb) AS r', [JSON.stringify(inputs), JSON.stringify(params2026)]))[0]!.r;
const line = (r: Result, rubric: string) => r.lines.find((l) => l.rubric === rubric);
const monthly = (base: number, month: number, extra: Json = {}) =>
  ({ period: { year: 2026, month }, pay_basis: 'mois', base_monthly_centimes: base, ...extra });
const CNSS_RUBRICS = ['cnss', 'amo', 'cnss_employer', 'allocations_familiales', 'amo_employer', 'tfp'];

let cnssSeq = 0;
async function employee(co: SeededCompany, name: string, hiredOn = '2015-01-01', cnss: string | null = `TEXT${String(++cnssSeq).padStart(4, '0')}`): Promise<string> {
  const [row] = await admin<{ id: string }>(
    `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on)
     VALUES ($1, $2, 'p/face.jpg', 0, 'permanent', $3, CASE WHEN $3::text IS NULL THEN 'a_immatriculer' ELSE 'immatricule' END, $4)
     RETURNING id::text AS id`, [co.companyId, name, cnss, hiredOn]);
  return row!.id;
}
const terms = (emp: string, amount: number, extra: { from?: string; seniority?: string | null; profile?: string | null; cnss?: boolean | null } = {}) =>
  [randomUUID(), emp, extra.from ?? '2026-01-01', 'mois', amount, 'manual', extra.seniority ?? null, false, 'cdi', extra.profile ?? null, extra.cnss ?? null];
const profile = (ctx: UserCtx, emp: string) => one<{ p: Json }>(ctx, PROFILE, [emp]).then((r) => r.p);

beforeAll(async () => {
  t = await createTestDb();
  a = await seedCompany(t, 'Paie extras fictive');
  await q(as(a, 'owner'), 'SELECT app.set_payroll_enabled(true)');
  await ledgerOn(t, a.companyId, '2026-01-01');
  await admin(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-11-30T09:00:00Z', 'Lettre fictive')
                 FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`);
  const [row] = await admin<{ p: Json }>(
    `SELECT jsonb_object_agg(code, value) AS p FROM legal_parameters
      WHERE code LIKE 'payroll.%' AND daterange(valid_from, valid_to, '[]') @> DATE '2026-03-31'`);
  params2026 = row!.p;
}, 300_000);
afterAll(async () => { await t?.db.close(); });

describe('C23 engine: the gérant outside the CNSS (1011)', () => {
  it('golden gérant 20 000,00 outside the CNSS: no CNSS / AMO / AF / TFP line, 0 declared day, IR as any salary', async () => {
    // Gross 20 000,00. CNSS 0, AMO 0 (not affiliated).
    // FP 25 % (20 000 × 12 = 240 000 > 78 000): 25 % × 20 000 = 5 000 > monthly cap 35 000 ÷ 12 cut to the centime
    // (1175 R1) = 2 916,66. SNI = 20 000 − 2 916,66 = 17 083,34. IR on the monthly scale (1175 R3): 17 083,34 × 37 %
    // − 2 283,33 = 4 037,5058 -> 4 037,51. Net = 20 000 − 4 037,51 = 15 962,49; to pay 15 963,00 ("Arrondies" 0,51,
    // 1175 R2). Employer 0. Declared days 0.
    const r = await compute(monthly(2_000_000, 3, { cnss_subject: false }));
    expect(r.totals).toMatchObject({
      gross_centimes: 2_000_000, cnss_gross_centimes: 0, cnss_base_centimes: 0, cnss_employee_centimes: 0, amo_employee_centimes: 0,
      frais_pro_centimes: 291_666, net_taxable_centimes: 1_708_334, ir_centimes: 403_751, net_centimes: 1_596_249,
      net_to_pay_centimes: 1_596_300, net_rounding_centimes: 51, cnss_employer_centimes: 0, family_allowances_centimes: 0, amo_employer_centimes: 0,
      tfp_centimes: 0, employer_total_centimes: 0, days_declared: 0, cnss_subject: 0,
    });
    expect(r.lines.filter((l) => CNSS_RUBRICS.includes(l.rubric))).toEqual([]);
    expect(r.lines.map((l) => l.rubric)).toEqual(['base', 'ir', 'arrondi_net']);
  });

  it('golden gérant 20 000,00 assujetti CNSS: the ordinary payslip, and true is the same as absent', async () => {
    // CNSS 6 000 × 4,48 % = 268,80. AMO 20 000 × 2,26 % = 452,00. FP 2 916,66 (as above).
    // SNI = 20 000 − 268,80 − 452,00 − 2 916,66 = 16 362,54. IR = 16 362,54 × 37 % − 2 283,33 = 3 770,8098 -> 3 770,81.
    // Net = 20 000 − 268,80 − 452,00 − 3 770,81 = 15 508,39 (to pay 15 509,00).
    // Employer 538,80 + 1 280,00 + 822,00 + 320,00 = 2 960,80. Declared days 26.
    const on = await compute(monthly(2_000_000, 3, { cnss_subject: true }));
    expect(on.totals).toMatchObject({
      cnss_employee_centimes: 26_880, amo_employee_centimes: 45_200, frais_pro_centimes: 291_666, net_taxable_centimes: 1_636_254,
      ir_centimes: 377_081, net_centimes: 1_550_839, net_to_pay_centimes: 1_550_900, employer_total_centimes: 296_080, days_declared: 26,
    });
    expect(on.totals).not.toHaveProperty('cnss_subject');
    expect(await compute(monthly(2_000_000, 3))).toEqual(on);
    // The 12 golden payslips are unchanged (no cnss_subject key, same totals as their golden expectations).
    for (const g of GOLDEN) {
      const r = await compute(g.inputs as Json);
      expect(r.totals, g.id).not.toHaveProperty('cnss_subject');
      expect(r.totals.net_to_pay_centimes, g.id).toBe(g.expected.netToPay);
    }
  });

  it('off: typed declared days and a day worker\'s days are never declared; a wrong switch is refused', async () => {
    // G10 day worker outside the CNSS (23 days): 0 declared, no CNSS line, still paid his 3 637,50 gross.
    const g10 = await compute({ ...(GOLDEN[9]!.inputs as Json), cnss_subject: false });
    expect(g10.totals).toMatchObject({ gross_centimes: GOLDEN[9]!.expected.gross, days_declared: 0, employer_total_centimes: 0 });
    expect((await compute(monthly(500_000, 3, { cnss_subject: false, days_declared: 26 }))).totals.days_declared).toBe(0);
    await expect(compute(monthly(500_000, 3, { cnss_subject: 'non' }))).rejects.toThrow(/payroll_input_invalid/);
  });
});

describe('C11 / D5 engine: the seniority reference date, whole anniversary month', () => {
  it('the step applies to the whole month of the anniversary of the reference date, not the hire date', async () => {
    // Reference date 2021-06-20 (the hire date is not an input of the engine). May 2026: 4 full years -> 5 % of
    // 10 000,00 = 500,00. June 2026 (the anniversary month, the 20th not reached at the 1st): 5 years -> 10 % =
    // 1 000,00 for the WHOLE month. July 2026: still 10 %.
    const at = (month: number) => compute(monthly(1_000_000, month, { seniority_start: '2021-06-20' }));
    expect(line(await at(5), 'anciennete')).toMatchObject({ quantity: 4, rate_bp: 500, gain_centimes: 50_000 });
    expect(line(await at(6), 'anciennete')).toMatchObject({ quantity: 5, rate_bp: 1000, gain_centimes: 100_000 });
    expect(line(await at(7), 'anciennete')).toMatchObject({ quantity: 5, rate_bp: 1000, gain_centimes: 100_000 });
  });
});

describe('E5 engine: a worked public holiday is money, never a declared day', () => {
  it('day worker: a worked holiday adds +100 % and no day; a paid holiday not worked adds one day', async () => {
    // G10 (150,00 a day, 23 days) who worked 2 public holidays among his days and was paid 1 holiday not worked:
    // + 2 × 150,00 × 100 % = 300,00 (money only) and + 1 × 150,00 (jour férié payé, one declared day): 24 days, not 26.
    const r = await compute({ ...(GOLDEN[9]!.inputs as Json), worked_holiday_days: 2, paid_holiday_days: 1 });
    expect(line(r, 'jour_ferie_travaille')).toMatchObject({ quantity: 2, rate_bp: 10000, gain_centimes: 30_000 });
    expect(line(r, 'jour_ferie_paye')).toMatchObject({ quantity: 1, gain_centimes: 15_000 });
    expect(r.totals.days_declared).toBe(24);
    expect(r.totals.gross_centimes).toBe(GOLDEN[9]!.expected.gross + 30_000 + 15_000);
  });
});

describe('C23 pay terms: owner-only gérant, kept switch, run profile (1010)', () => {
  let gerant: string;
  let staff: string;

  beforeAll(async () => {
    gerant = await employee(a, 'Gérant fictif', '2015-01-01', null);
    staff = await employee(a, 'Salariée fictive');
  });

  it('only the owner makes someone gérant or writes a gérant\'s pay; RH keeps writing everyone else', async () => {
    await expect(q(as(a, 'rh'), TERMS11, terms(gerant, 2_000_000, { profile: 'gerant', cnss: false }))).rejects.toThrow('forbidden_role');
    await q(as(a, 'owner'), TERMS11, terms(gerant, 2_000_000, { profile: 'gerant', cnss: false }));
    // RH cannot change his pay, nor turn him back into a salaried row.
    await expect(q(as(a, 'rh'), TERMS9, terms(gerant, 2_100_000).slice(0, 9))).rejects.toThrow('forbidden_role');
    await expect(q(as(a, 'rh'), TERMS11, terms(gerant, 2_000_000, { profile: 'salarie' }))).rejects.toThrow('forbidden_role');
    await q(as(a, 'rh'), TERMS9, terms(staff, 500_000).slice(0, 9));
    expect((await profile(as(a, 'rh'), staff)).terms[0]).toMatchObject({ pay_profile: 'salarie', cnss_subject: true });
  });

  it('a save without the profile or the switch keeps them (same month, and a new month inherits)', async () => {
    const owner = as(a, 'owner');
    await q(owner, TERMS9, terms(gerant, 2_000_000).slice(0, 9));
    await q(owner, TERMS9, terms(gerant, 2_050_000, { from: '2026-02-01' }).slice(0, 9));
    const p = await profile(owner, gerant);
    expect(p.terms.map((r: Json) => [r.valid_from, r.amount_centimes, r.pay_profile, r.cnss_subject])).toEqual([
      ['2026-02-01', 2_050_000, 'gerant', false], ['2026-01-01', 2_000_000, 'gerant', false],
    ]);
  });

  it('a salaried row is always subject to the CNSS; an unknown profile is refused', async () => {
    await expect(q(as(a, 'owner'), TERMS11, terms(staff, 500_000, { profile: 'salarie', cnss: false }))).rejects.toThrow('invalid_input');
    await expect(q(as(a, 'owner'), TERMS11, terms(staff, 500_000, { profile: 'associe' }))).rejects.toThrow('invalid_input');
    // The switch alone (profile kept: salaried) is refused too, never silently ignored.
    await expect(q(as(a, 'owner'), TERMS11, terms(staff, 500_000, { cnss: false }))).rejects.toThrow('invalid_input');
    await expect(admin(`UPDATE employee_pay_terms SET cnss_subject = false WHERE employee_id = $1`, [staff])).rejects.toThrow(/check/);
  });

  it('the run profile names the gérant and his switch; everyone else keeps the exact shape', async () => {
    const [g] = await admin<{ p: Json }>('SELECT app._payroll_profile($1, $2, $3) AS p', [a.companyId, gerant, '2026-03-01']);
    expect(g!.p.terms).toMatchObject({ pay_profile: 'gerant', cnss_subject: false, amount_centimes: 2_050_000 });
    const [s] = await admin<{ p: Json }>('SELECT app._payroll_profile($1, $2, $3) AS p', [a.companyId, staff, '2026-03-01']);
    expect(Object.keys(s!.p.terms).sort()).toEqual(['amount_centimes', 'cimr_member', 'contract_kind', 'pay_basis', 'seniority_start', 'time_source']);
  });
});

describe('C23 posting: the gérant\'s pay on 61715 (1010)', () => {
  const accounts = (entryId: string) => admin<{ code: string; dr: number; cr: number }>(
    `SELECT a.code, sum(l.debit_centimes)::int AS dr, sum(l.credit_centimes)::int AS cr
       FROM ledger_lines l JOIN ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
      WHERE l.entry_id = $1 GROUP BY a.code ORDER BY a.code`, [entryId]);

  it('a gérant assujetti CNSS and one employee: gains split 61715 / 61711, the entry balanced to the centime', async () => {
    const co = await seedCompany(t, 'Paie gérant fictive');
    await q(as(co, 'owner'), 'SELECT app.set_payroll_enabled(true)');
    await ledgerOn(t, co.companyId, '2026-01-01');
    const g = await employee(co, 'Gérant assujetti fictif');
    const s = await employee(co, 'Employé G2 fictif');
    await q(as(co, 'owner'), TERMS11, terms(g, 2_000_000, { profile: 'gerant', cnss: true }));
    await q(as(co, 'rh'), TERMS9, terms(s, 500_000).slice(0, 9));
    for (const e of [g, s]) await q(as(co, 'owner'), FACTS, [randomUUID(), e, '2026-01-01', 0, 'marie', null, 'virement']);
    // 1178 guard (lead, #305): this fixture starts its payroll after January; its staff had no earlier pay this year.
    await payrollNoEarlierPay(t, as(co, 'rh'), 2026);
    const run = (await one<{ id: string }>(as(co, 'rh'), OPEN, [randomUUID(), 2026, 3])).id;
    await one(as(co, 'rh'), COMPUTE, [run]);
    const r = (await one<{ r: Json }>(as(co, 'rh'), GET, [run])).r;
    expect(r.people.find((p: Json) => p.employee_id === g).source.profile.terms).toMatchObject({ pay_profile: 'gerant', cnss_subject: true });
    await q(as(co, 'owner'), CHECK, [randomUUID(), run]);
    await one(as(co, 'owner'), POST, [randomUUID(), run]);
    const [entry] = await admin<{ id: string }>(
      `SELECT id::text FROM ledger_entries WHERE company_id = $1 AND source_type = 'pay_run' AND source_id = $2 AND source_event = 'post'`,
      [co.companyId, run]);
    // Gérant 20 000,00 (above): net 15 508,39 paid 15 509,00 ("Arrondies" 0,61, a gain of the gérant: 61715), IR 3 770,81,
    // employee CNSS + AMO 720,80, employer 2 960,80.
    // G2 5 000,00 (plan §6): net 4 663,00 (whole: no rounding), IR 0, employee CNSS + AMO 224,00 + 113,00 = 337,00,
    // employer 1 054,50.
    // Dr 61715 20 000,61 · 61711 5 000,00 · 61741 2 960,80 + 1 054,50 = 4 015,30 (CNSS, AF, AMO, TFP all on 61741).
    // Cr 4441 720,80 + 337,00 + 2 960,80 + 1 054,50 = 5 073,10 · 44525 3 770,81 · 4432 15 509,00 + 4 663,00 = 20 172,00.
    // Dr 29 015,91 = Cr 29 015,91.
    expect(await accounts(entry!.id)).toEqual([
      { code: '4432', dr: 0, cr: 2_017_200 },
      { code: '4441', dr: 0, cr: 507_310 },
      { code: '44525', dr: 0, cr: 377_081 },
      { code: '61711', dr: 500_000, cr: 0 },
      { code: '61715', dr: 2_000_061, cr: 0 },
      { code: '61741', dr: 401_530, cr: 0 },
    ]);
    // The payslip lines keep their rubric's key (what kind of pay); only the run's entry uses payroll_management.
    const keys = await admin<{ k: string }>(
      `SELECT DISTINCT pl.ledger_key AS k FROM payslip_lines pl JOIN payslips p ON p.company_id = pl.company_id AND p.id = pl.payslip_id
        WHERE p.run_id = $1 AND p.employee_id = $2 AND pl.kind = 'gain'`, [run, g]);
    expect(keys.map((x) => x.k)).toEqual(['payroll_wages']);
  });

  it('a gérant outside the CNSS posts with no CNSS line: the run passes his switch to the engine (W4-3 1020)', async () => {
    // #252 wrote this case as run_blocked while the run did not carry cnss_subject; #253's 1020 run build passes
    // terms.cnss_subject = false to the engine, so the payslip follows the switch and posts (the flip #252 announced).
    const co = await seedCompany(t, 'Paie gérant hors CNSS fictive');
    await q(as(co, 'owner'), 'SELECT app.set_payroll_enabled(true)');
    const g = await employee(co, 'Gérant non assujetti fictif');
    await q(as(co, 'owner'), TERMS11, terms(g, 2_000_000, { profile: 'gerant', cnss: false }));
    await q(as(co, 'owner'), FACTS, [randomUUID(), g, '2026-01-01', 0, 'marie', null, 'virement']);
    // 1178 guard (lead, #305): this fixture starts its payroll after January; its staff had no earlier pay this year.
    await payrollNoEarlierPay(t, as(co, 'owner'), 2026);
    const run = (await one<{ id: string }>(as(co, 'owner'), OPEN, [randomUUID(), 2026, 3])).id;
    await one(as(co, 'owner'), COMPUTE, [run]);
    await q(as(co, 'owner'), CHECK, [randomUUID(), run]);
    await one(as(co, 'owner'), POST, [randomUUID(), run]);
    expect((await admin<{ status: string }>('SELECT status FROM pay_runs WHERE id = $1', [run]))[0]!.status).toBe('valide');
    // Golden gérant outside the CNSS (above): net 15 962,49 paid 15 963,00, IR 4 037,51, no employer charge,
    // totals.cnss_subject = 0.
    const [slip] = await admin<{ id: string; totals: Json }>('SELECT id::text, totals FROM payslips WHERE run_id = $1', [run]);
    expect(slip!.totals).toMatchObject({ cnss_subject: 0, net_to_pay_centimes: 1_596_300, ir_centimes: 403_751, employer_total_centimes: 0 });
    const cnss = await admin<{ n: number }>(
      `SELECT count(*)::int AS n FROM payslip_lines WHERE payslip_id = $1 AND rubric_code = ANY($2::text[])
          AND (deduction_centimes <> 0 OR employer_centimes <> 0)`, [slip!.id, CNSS_RUBRICS]);
    expect(cnss[0]!.n).toBe(0);
  });

  it('the 1010 guard stays behind the run: a payslip whose CNSS does not follow the switch is refused (run_blocked)', async () => {
    // Through the app, the posting's freshness check (a fresh compute must equal the checked preview, 'stale') comes
    // first, so only the engine and the run disagreeing could reach the guard. It is proved on a posted gérant outside
    // the CNSS whose payslip marker (totals.cnss_subject = 0) is removed by hand under the triggers, then the run's
    // ledger lines are asked for again: run_blocked, detail cnss_subject:<number>. One admin transaction, rolled back.
    const co = await seedCompany(t, 'Paie gérant switch incohérent fictive');
    await q(as(co, 'owner'), 'SELECT app.set_payroll_enabled(true)');
    const g = await employee(co, 'Gérant incohérent fictif');
    await q(as(co, 'owner'), TERMS11, terms(g, 2_000_000, { profile: 'gerant', cnss: false }));
    await q(as(co, 'owner'), FACTS, [randomUUID(), g, '2026-01-01', 0, 'marie', null, 'virement']);
    // 1178 guard (lead, #305): this fixture starts its payroll after January; its staff had no earlier pay this year.
    await payrollNoEarlierPay(t, as(co, 'owner'), 2026);
    const run = (await one<{ id: string }>(as(co, 'owner'), OPEN, [randomUUID(), 2026, 3])).id;
    await one(as(co, 'owner'), COMPUTE, [run]);
    await q(as(co, 'owner'), CHECK, [randomUUID(), run]);
    await one(as(co, 'owner'), POST, [randomUUID(), run]);
    const forged = t.asAdmin(async (x) => {
      await x('SET LOCAL session_replication_role = replica');
      await x(`UPDATE payslips SET totals = totals - 'cnss_subject' WHERE run_id = $1`, [run]);
      await x(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`, [co.companyId, co.userIds.owner]);
      await x('SELECT app._payroll_run_ledger_lines($1)', [run]);
    });
    await expect(forged).rejects.toThrow('run_blocked');
    // The posted payslip kept its marker (the forgery was rolled back) and its lines pass the guard.
    expect((await admin<{ v: string }>(`SELECT totals ->> 'cnss_subject' AS v FROM payslips WHERE run_id = $1`, [run]))[0]!.v).toBe('0');
    await t.asAdmin(async (x) => {
      await x(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`, [co.companyId, co.userIds.owner]);
      await x('SELECT app._payroll_run_ledger_lines($1)', [run]);
    });
  });
});

describe('Fable review of #252: every rule key resolves at posting, ledger off or not', () => {
  it('a gérant run whose payroll_management rule is missing is refused (rule_missing) with the ledger off; nothing stays', async () => {
    const co = await seedCompany(t, 'Paie gérant sans règle fictive');
    await q(as(co, 'owner'), 'SELECT app.set_payroll_enabled(true)');
    const g = await employee(co, 'Gérant sans compte fictif');
    await q(as(co, 'owner'), TERMS11, terms(g, 2_000_000, { profile: 'gerant', cnss: true }));
    await q(as(co, 'owner'), FACTS, [randomUUID(), g, '2026-01-01', 0, 'marie', null, 'virement']);
    await admin(`DELETE FROM ledger_account_rules WHERE company_id = $1 AND key = 'payroll_management'`, [co.companyId]);
    // 1178 guard (lead, #305): this fixture starts its payroll after January; its staff had no earlier pay this year.
    await payrollNoEarlierPay(t, as(co, 'owner'), 2026);
    const run = (await one<{ id: string }>(as(co, 'owner'), OPEN, [randomUUID(), 2026, 3])).id;
    await one(as(co, 'owner'), COMPUTE, [run]);
    await q(as(co, 'owner'), CHECK, [randomUUID(), run]);
    await expect(one(as(co, 'owner'), POST, [randomUUID(), run])).rejects.toThrow('rule_missing');
    expect((await admin<{ status: string }>('SELECT status FROM pay_runs WHERE id = $1', [run]))[0]!.status).toBe('verifie');
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM payslips WHERE run_id = $1', [run]))[0]!.n).toBe(0);
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM ledger_pay_run_events WHERE run_id = $1', [run]))[0]!.n).toBe(0);
  });
});

describe('C11 / D5 run: the run reads the reference date, never the hire date', () => {
  it('hired 2015, reference date 2021-06-20: June 2026 pays 10 % (5 years), not the 15 % of the hire date', async () => {
    const co = await seedCompany(t, 'Paie ancienneté fictive');
    await q(as(co, 'owner'), 'SELECT app.set_payroll_enabled(true)');
    const e = await employee(co, 'Reprise d\'ancienneté fictive', '2015-01-01');
    await q(as(co, 'rh'), TERMS9, terms(e, 1_000_000, { seniority: '2021-06-20' }).slice(0, 9));
    // 1178 guard (lead, #305): this fixture starts its payroll after January; its staff had no earlier pay this year.
    await payrollNoEarlierPay(t, as(co, 'rh'), 2026);
    const run = (await one<{ id: string }>(as(co, 'rh'), OPEN, [randomUUID(), 2026, 6])).id;
    await one(as(co, 'rh'), COMPUTE, [run]);
    const p = (await one<{ r: Json }>(as(co, 'rh'), GET, [run])).r.people.find((x: Json) => x.employee_id === e);
    // 10 % of 10 000,00 = 1 000,00 for the whole of June (the anniversary month).
    expect(p.lines.find((l: Json) => l.rubric === 'anciennete')).toMatchObject({ quantity: 5, rate_bp: 1000, gain_centimes: 100_000 });
  });
});

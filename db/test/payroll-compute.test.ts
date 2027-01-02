// Payroll C3: app._payroll_compute against the golden payslips of plan §6 (to the centime), its edge cases, its
// switches (plan §8 questions), its purity and its grants, plus the accountant's workbook (live formulas only).
// Invented people only. Parameters are the unsigned 2026 seed of 0951, read once and passed in.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BAREME, BAREME_FIRST_ROW, buildWorkbook, CASE_ROWS, CASES_SHEET, caseColumn, caseRow, CHECK_ROWS, evaluate, GOLDEN,
  PARAM_ROWS, PARAMS_SHEET, SENIORITY, SENIORITY_FIRST_ROW, WORKBOOK_PATH, workbookCells,
} from '../scripts/payroll-golden.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, payrollRatesUnsigned, type TestDb } from '../src/testing.js';

type Json = Record<string, any>;
interface Line {
  rubric: string; kind: string; quantity: number | null; unit: string | null; base_centimes: number | null;
  rate_bp: number | null; gain_centimes: number; deduction_centimes: number; employer_centimes: number; position: number;
}
interface Result { lines: Line[]; totals: Record<string, number>; warnings: { code: string; blocking: boolean }[]; params_used: string[]; choices: Json }

let t: TestDb;
let company: SeededCompany;
let params2026: Json;

beforeAll(async () => {
  t = await createTestDb();
  await payrollRatesUnsigned(t); // the gate before any evidence; 1640 itself: db/test/payroll-open.test.ts
  company = await seedCompany(t, 'Atelier fictif paie');
  const [row] = await t.asAdmin((q) => q<{ p: Json }>(
    `SELECT jsonb_object_agg(code, value) AS p FROM legal_parameters
      WHERE code LIKE 'payroll.%' AND daterange(valid_from, valid_to, '[]') @> DATE '2026-03-31'`,
  ));
  params2026 = row!.p;
}, 240_000);
afterAll(async () => { await t?.db.close(); });

const compute = async (inputs: Json, params: Json = params2026): Promise<Result> => {
  const [row] = await t.asAdmin((q) => q<{ r: Result }>('SELECT app._payroll_compute($1::jsonb, $2::jsonb) AS r',
    [JSON.stringify(inputs), JSON.stringify(params)]));
  return row!.r;
};
const withSettings = (settings: Json) => ({ ...params2026, settings });
const gain = (r: Result, rubric: string) => r.lines.filter((l) => l.rubric === rubric).reduce((s, l) => s + l.gain_centimes, 0);
const line = (r: Result, rubric: string) => r.lines.find((l) => l.rubric === rubric);
const period = { year: 2026, month: 3 };
/** Body of a company-facing payroll function (C2 on): it calls the AI wall or the payroll guard. */
const WALLED = 'app\\._payroll_(wall|guard)\\(';
const monthly = (base: number, extra: Json = {}) => ({ period, pay_basis: 'mois', base_monthly_centimes: base, ...extra });

function expectConsistent(r: Result) {
  const sum = (k: 'gain_centimes' | 'deduction_centimes' | 'employer_centimes', kinds: string[]) =>
    r.lines.filter((l) => kinds.includes(l.kind)).reduce((s, l) => s + l[k], 0);
  const tt = r.totals;
  // 1175 R2: the "Arrondies" line is a gain AFTER the net (not in the gross); the net to pay includes it.
  const rounding = r.lines.filter((l) => l.rubric === 'arrondi_net').reduce((s, l) => s + l.gain_centimes, 0);
  expect(rounding).toBe(tt.net_rounding_centimes);
  expect(sum('gain_centimes', ['gain']) - rounding).toBe(tt.gross_centimes);
  expect(sum('deduction_centimes', ['deduction'])).toBe(
    tt.cnss_employee_centimes! + tt.amo_employee_centimes! + tt.cimr_employee_centimes! + tt.ir_centimes! + tt.advances_centimes!);
  expect(sum('employer_centimes', ['employer'])).toBe(tt.employer_total_centimes);
  expect(tt.net_centimes).toBe(tt.gross_centimes! - tt.cnss_employee_centimes! - tt.amo_employee_centimes! - tt.cimr_employee_centimes! - tt.ir_centimes!);
  expect(tt.net_to_pay_centimes).toBe(tt.net_centimes! - tt.advances_centimes! + tt.refunds_centimes! + rounding);
  expect(rounding).toBeGreaterThanOrEqual(0);
  expect(rounding).toBeLessThan(100);
  if (tt.net_to_pay_centimes! > 0) expect(tt.net_to_pay_centimes! % 100).toBe(0);
  expect(r.lines.map((l) => l.position)).toEqual(r.lines.map((_, i) => i + 1));
  for (const l of r.lines) {
    for (const k of ['gain_centimes', 'deduction_centimes', 'employer_centimes'] as const) expect(Number.isInteger(l[k])).toBe(true);
  }
}

describe('golden payslips G1–G12 (plan §6), to the centime', () => {
  for (const g of GOLDEN) {
    it(`${g.id} — ${g.title}`, async () => {
      const r = await compute(g.inputs);
      const e = g.expected;
      expect({
        gross: r.totals.gross_centimes, cnss: r.totals.cnss_employee_centimes, amo: r.totals.amo_employee_centimes,
        fraisPro: r.totals.frais_pro_centimes, netTaxable: r.totals.net_taxable_centimes, ir: r.totals.ir_centimes,
        net: r.totals.net_centimes, netToPay: r.totals.net_to_pay_centimes, cnssEmployer: r.totals.cnss_employer_centimes,
        familyAllowances: r.totals.family_allowances_centimes, amoEmployer: r.totals.amo_employer_centimes,
        tfp: r.totals.tfp_centimes, employerTotal: r.totals.employer_total_centimes,
      }).toEqual({
        gross: e.gross, cnss: e.cnss, amo: e.amo, fraisPro: e.fraisPro, netTaxable: e.netTaxable, ir: e.ir, net: e.net,
        netToPay: e.netToPay, cnssEmployer: e.cnssEmployer, familyAllowances: e.familyAllowances, amoEmployer: e.amoEmployer,
        tfp: e.tfp, employerTotal: e.employerTotal,
      });
      for (const [rubric, amount] of Object.entries(e.gains)) expect(gain(r, rubric), rubric).toBe(amount);
      if (e.daysDeclared !== undefined) expect(r.totals.days_declared).toBe(e.daysDeclared);
      expect(r.warnings).toEqual([]);
      expectConsistent(r);
    });
  }

  it('G4 nets less than G3: the frais-pro threshold of the text, not a smoothed rule', async () => {
    const [g3, g4] = [await compute(GOLDEN[2]!.inputs), await compute(GOLDEN[3]!.inputs)];
    expect(g3.totals.frais_pro_rate_bp).toBe(3500);
    expect(g4.totals.frais_pro_rate_bp).toBe(2500);
    expect(g4.totals.net_centimes!).toBeLessThan(g3.totals.net_centimes!);
  });

  it('G8 caps the frais professionnels at 35 000 DH a year and G9 the family reduction at 6 people', async () => {
    const g8 = await compute(GOLDEN[7]!.inputs);
    expect(line(g8, 'anciennete')).toMatchObject({ base_centimes: 1500000, rate_bp: 1000, quantity: 6, gain_centimes: 150000 });
    const g9 = await compute(GOLDEN[8]!.inputs);
    expect(g9.totals.family_reduction_annual_centimes).toBe(360000);
  });

  it('G10 and G11 split overtime and seniority into their own lines', async () => {
    const g10 = await compute(GOLDEN[9]!.inputs);
    expect(line(g10, 'days')).toMatchObject({ quantity: 23, base_centimes: 15000, gain_centimes: 345000 });
    expect(line(g10, 'hs_day')).toMatchObject({ quantity: 8, rate_bp: 2500, base_centimes: 1875, gain_centimes: 18750 });
    expect(line(g10, 'avance')).toMatchObject({ deduction_centimes: 50000, ref: 'avance-test-1' });
    const g11 = await compute(GOLDEN[10]!.inputs);
    expect(line(g11, 'anciennete')).toMatchObject({ base_centimes: 419000, rate_bp: 500, gain_centimes: 20950 });
    expect(line(g11, 'hs_night')).toMatchObject({ quantity: 4, rate_bp: 5000, gain_centimes: 12000 });
  });
});

describe('edge cases', () => {
  it('zero hours: an hourly worker with no time gets an all-zero payslip', async () => {
    const r = await compute({ period, pay_basis: 'heure', hourly_rate_centimes: 2000, worked_minutes: 0 });
    for (const k of ['gross_centimes', 'cnss_employee_centimes', 'amo_employee_centimes', 'ir_centimes', 'net_to_pay_centimes',
      'employer_total_centimes', 'days_declared']) expect(r.totals[k], k).toBe(0);
    expect(r.warnings).toEqual([]);
    expectConsistent(r);
  });

  it('CNSS ceiling: exactly 6 000,00 is the full base; one centime more changes nothing', async () => {
    const at = await compute(monthly(600000));
    expect(at.totals.cnss_base_centimes).toBe(600000);
    expect(at.totals.cnss_employee_centimes).toBe(26880);
    expect(at.totals.cnss_employer_centimes).toBe(53880);
    const over = await compute(monthly(600001));
    expect(over.totals.cnss_base_centimes).toBe(600000);
    expect(over.totals.cnss_employee_centimes).toBe(26880);
    expect(over.totals.amo_employee_centimes).toBe(13560); // AMO has no ceiling: 6 000,01 × 2,26 % = 135,600226
    const under = await compute(monthly(599900));
    expect(under.totals.cnss_employee_centimes).toBe(26876); // 5 999,00 × 4,48 % = 268,7552
  });

  it('IR bracket boundaries: each upper limit is inclusive and the barème is continuous', async () => {
    const bareme = async (annual: number) => {
      const [row] = await t.asAdmin((q) => q<{ v: string }>('SELECT app._payroll_ir_bareme($1::numeric, $2::jsonb)::text AS v',
        [annual, JSON.stringify(params2026['payroll.ir_brackets'].bands)]));
      return Number(row!.v);
    };
    expect(await bareme(4000000)).toBe(0);
    expect(await bareme(4000001)).toBeCloseTo(0.1, 10);
    expect(await bareme(6000000)).toBe(200000);    // 10 % band: 6 000 000 × 10 % − 400 000
    expect(await bareme(6000001)).toBeCloseTo(200000.2, 10);
    expect(await bareme(8000000)).toBe(600000);
    expect(await bareme(10000000)).toBe(1200000);
    expect(await bareme(18000000)).toBe(3920000);
    expect(await bareme(18000001)).toBeCloseTo(3920000.37, 10);
    expect(await bareme(0)).toBe(0);
    expect(await bareme(-500)).toBe(0);
  });

  it('family reduction: 600 DH per person, capped at 6 people / 3 600 DH; never below zero tax', async () => {
    const fam = async (dependents: number) => (await compute(monthly(4000000, { dependents }))).totals;
    expect((await fam(5)).family_reduction_annual_centimes).toBe(300000);
    expect((await fam(6)).family_reduction_annual_centimes).toBe(360000);
    expect((await fam(7)).family_reduction_annual_centimes).toBe(360000);
    expect((await fam(12)).ir_centimes).toBe((await fam(6)).ir_centimes);
    expect((await fam(6)).ir_centimes).toBe(1070357); // = G9 (1175 R1 + R3: was 1 070 356)
  });

  it('variable gains follow their rubric flags; refunds and advances stay outside the gross', async () => {
    const r = await compute(monthly(500000, {
      variables: [
        { rubric: 'prime_imposable', amount_centimes: 100000, in_cnss_base: true, in_ir_base: true, in_seniority_base: false },
        { rubric: 'indemnite_exoneree', amount_centimes: 20000, in_cnss_base: false, in_ir_base: false, in_seniority_base: false },
      ],
      refunds: [{ rubric: 'remboursement_frais', amount_centimes: 5000 }],
      advances: [{ ref: 'a1', amount_centimes: 30000 }, { ref: 'a2', amount_centimes: 10000 }],
    }));
    expect(r.totals.gross_centimes).toBe(620000);
    expect(r.totals.cnss_gross_centimes).toBe(600000);
    expect(r.totals.gross_taxable_centimes).toBe(600000);
    expect(r.totals.amo_employee_centimes).toBe(13560);
    expect(r.totals.advances_centimes).toBe(40000);
    expect(r.totals.refunds_centimes).toBe(5000);
    expect(line(r, 'remboursement_frais')).toMatchObject({ kind: 'refund', gain_centimes: 5000 });
    expectConsistent(r);
  });

  it('warnings: under the SMIG, more than 26 declared days, negative net to pay (blocking)', async () => {
    expect((await compute(monthly(300000))).warnings).toEqual([{ code: 'below_smig', blocking: false }]);
    expect((await compute(monthly(342272))).warnings).toEqual([]); // exactly the SMIG (G1)
    const days = await compute({ period, pay_basis: 'jour', day_rate_centimes: 15000, full_days: 27 });
    expect(days.totals.days_declared).toBe(27);
    expect(days.warnings).toEqual([{ code: 'declared_days_over', blocking: false }]);
    const neg = await compute(monthly(500000, { advances: [{ ref: 'big', amount_centimes: 500000 }] }));
    expect(neg.totals.net_to_pay_centimes).toBe(-33700);
    expect(neg.warnings).toEqual([{ code: 'negative_net_to_pay', blocking: true }]);
  });

  it('paid days of a day worker add day-rate lines and declared days; monthly staff are unchanged', async () => {
    const r = await compute({ ...GOLDEN[9]!.inputs, paid_holiday_days: 1, paid_leave_days: 2 });
    expect(gain(r, 'jour_ferie_paye')).toBe(15000);
    expect(gain(r, 'conge_paye')).toBe(30000);
    expect(r.totals.days_declared).toBe(26);
    const m = await compute(monthly(500000, { paid_leave_days: 3 }));
    expect(m.totals.gross_centimes).toBe(500000);
    expect(m.totals.days_declared).toBe(26);
  });

  it('a whole absent month cannot make the base negative', async () => {
    const r = await compute(monthly(780000, { absence_days: 27 }));
    expect(r.totals.gross_centimes).toBe(0);
    expect(r.warnings).toContainEqual({ code: 'absence_exceeds_month', blocking: false });
  });
});

describe('the accountant’s switches (plan §8), defaults as in plan §2.2', () => {
  it('reports the choices it used', async () => {
    const r = await compute(GOLDEN[0]!.inputs);
    expect(r.choices).toEqual({
      ir_rounding: 'centime', line_rounding: 'half_away_from_zero', declared_half_days: 'round_up',
      seniority_order: 'overtime_then_seniority', seniority_step: 'anniversary_month', monthly_hours: 191,
      hours_per_day: 8, absence_divisor_days: 26, amo_solidarity_only: false, cnss_hours_rounding: 'nearest',
    });
  });

  it('ir_rounding art167: annual base to the upper ten dirhams, monthly IR to the upper dirham', async () => {
    const r = await compute(GOLDEN[2]!.inputs, withSettings({ ir_rounding: 'art167' }));
    // SNI 3 809,30 × 12 = 45 711,60 → 45 720,00; × 10 % − 4 000 = 572,00; ÷ 12 = 47,666… → 48,00
    expect(r.totals.ir_annual_base_centimes).toBe(4572000);
    expect(r.totals.ir_centimes).toBe(4800);
    expect(r.params_used).toContain('payroll.ir_payment_rounding');
  });

  // D7 (2026-11-30 research §1): a payslip line is never truncated, so 'down' is gone (see 'law fixes' below).
  it('line_rounding up rounds every line up (AMO 77,353… → 77,36)', async () => {
    const up = await compute(GOLDEN[0]!.inputs, withSettings({ line_rounding: 'up' }));
    expect(up.totals.amo_employee_centimes).toBe(7736);
  });

  it('absence_divisor_days 30 and hours_per_day 10 come from the company settings', async () => {
    const g12 = await compute(GOLDEN[11]!.inputs, withSettings({ absence_divisor_days: 30 }));
    expect(gain(g12, 'absence')).toBe(-78000);
    const g10 = await compute(GOLDEN[9]!.inputs, withSettings({ hours_per_day: 10 }));
    expect(gain(g10, 'hs_day')).toBe(15000);
  });

  it('seniority_order seniority_then_overtime: overtime on the rate with seniority, seniority on base only', async () => {
    const r = await compute(GOLDEN[10]!.inputs, withSettings({ seniority_order: 'seniority_then_overtime' }));
    expect(gain(r, 'hs_day')).toBe(26250);   // 10 h × 20 × 1,25 × 1,05
    expect(gain(r, 'hs_night')).toBe(12600); // 4 h × 20 × 1,5 × 1,05
    expect(gain(r, 'anciennete')).toBe(19100); // 3 820 × 5 %
    expectConsistent(r);
  });

  it('seniority_step: the step applies in the anniversary month, or the month after', async () => {
    const inputs = monthly(1000000, { seniority_start: '2024-03-15' });
    expect((await compute(inputs)).totals.seniority_rate_bp).toBe(500);
    const after = await compute(inputs, withSettings({ seniority_step: 'month_after' }));
    expect(after.totals.seniority_rate_bp).toBe(0);
    expect((await compute({ ...inputs, period: { year: 2026, month: 2 } })).totals.seniority_rate_bp).toBe(0);
    expect((await compute({ ...inputs, seniority_start: '2027-01-01' })).totals.seniority_years).toBe(0);
  });

  it('declared_half_days: an odd half-day rounds up by default, down when asked', async () => {
    const inputs = { ...GOLDEN[9]!.inputs, half_days: 3 };
    expect((await compute(inputs)).totals.days_declared).toBe(24);
    expect((await compute(inputs, withSettings({ declared_half_days: 'round_down' }))).totals.days_declared).toBe(23);
    expect((await compute({ ...inputs, days_declared: 20 })).totals.days_declared).toBe(20);
  });

  it('amo_solidarity_only: no employee AMO, employer pays the 1,85 % solidarity part only', async () => {
    const r = await compute(GOLDEN[1]!.inputs, withSettings({ amo_solidarity_only: true }));
    expect(r.totals.amo_employee_centimes).toBe(0);
    expect(r.totals.amo_employer_centimes).toBe(9250);
    expect(line(r, 'amo')).toBeUndefined();
    expectConsistent(r);
  });

  it('CIMR: company rates from settings, deductible from the taxable salary; a member without rates blocks', async () => {
    const r = await compute({ ...GOLDEN[1]!.inputs, cimr_member: true },
      withSettings({ cimr_employee_bp: 300, cimr_employer_bp: 390 }));
    expect(r.totals.cimr_employee_centimes).toBe(15000);
    expect(r.totals.cimr_employer_centimes).toBe(19500);
    expect(r.totals.net_taxable_centimes).toBe(276300);
    expect(r.totals.net_centimes).toBe(500000 - 22400 - 11300 - 15000);
    expectConsistent(r);
    const missing = await compute({ ...GOLDEN[1]!.inputs, cimr_member: true });
    expect(missing.warnings).toEqual([{ code: 'cimr_rate_missing', blocking: true }]);
  });
});

describe('rates are data, the function is pure and walled', () => {
  it('a changed rate in the parameters changes the payslip (no rate in the code)', async () => {
    const params = { ...params2026, 'payroll.cnss_capped': { ...params2026['payroll.cnss_capped'], employee_bp: 500 } };
    expect((await compute(GOLDEN[1]!.inputs, params)).totals.cnss_employee_centimes).toBe(25000);
    const smig = { ...params2026, 'payroll.smig': { hourly_centimes: 2000 } };
    expect((await compute(GOLDEN[0]!.inputs, smig)).warnings).toEqual([{ code: 'below_smig', blocking: false }]);
  });

  it('lists the parameter rows it used (for params_snapshot)', async () => {
    // G11 is hourly: its CNSS declared days read the 191 h = 26 days row (D1/E4, 0968).
    const r = await compute(GOLDEN[10]!.inputs);
    expect(r.params_used).toEqual([
      'payroll.amo', 'payroll.calculation_defaults', 'payroll.cnss_capped', 'payroll.cnss_hourly_days', 'payroll.declared_days_warning',
      'payroll.deductible_contributions', 'payroll.family_allowances', 'payroll.family_reduction', 'payroll.ir_brackets',
      'payroll.monthly_hours', 'payroll.overtime', 'payroll.professional_expenses', 'payroll.seniority', 'payroll.smig', 'payroll.tfp',
    ]);
    for (const code of r.params_used) expect(params2026[code], code).toBeDefined();
  });

  it('refuses a missing parameter, bad inputs and piece work', async () => {
    const { ['payroll.cnss_capped']: _drop, ...noCnss } = params2026;
    await expect(compute(GOLDEN[0]!.inputs, noCnss)).rejects.toThrow(/parameter_missing/);
    const { ['payroll.calculation_defaults']: _d, ...noDefaults } = params2026;
    await expect(compute(GOLDEN[0]!.inputs, noDefaults)).rejects.toThrow(/parameter_missing/);
    await expect(compute(GOLDEN[0]!.inputs, withSettings({ line_rounding: 'banker' }))).rejects.toThrow(/parameter_invalid/);
    await expect(compute(monthly(-1))).rejects.toThrow(/payroll_input_invalid/);
    await expect(compute(monthly(100000.5))).rejects.toThrow(/payroll_input_invalid/);
    await expect(compute({ pay_basis: 'mois', base_monthly_centimes: 1 })).rejects.toThrow(/payroll_input_invalid/);
    await expect(compute({ period, pay_basis: 'tache' })).rejects.toThrow(/payroll_basis_unsupported/);
    await expect(compute(monthly(1, { overtime_minutes: { sunday: 60 } }))).rejects.toThrow(/payroll_input_invalid/);
    await expect(compute(monthly(1, { variables: [{ rubric: 'x', amount_centimes: 1 }] }))).rejects.toThrow(/payroll_input_invalid/);
    await expect(compute(monthly(1, { seniority_start: '01/02/2020' }))).rejects.toThrow(/payroll_input_invalid/);
  });

  it('is IMMUTABLE (not STRICT: NULL must raise) with a pinned search_path, deterministic, and not executable by app_user', async () => {
    const rows = await t.asAdmin((q) => q<{ name: string; vol: string; strict: boolean; config: string[] | null; user_exec: boolean; owner: string }>(
      `SELECT p.proname AS name, p.provolatile AS vol, p.proisstrict AS strict, p.proconfig AS config,
              has_function_privilege('app_user', p.oid, 'EXECUTE') AS user_exec, pg_get_userbyid(p.proowner) AS owner
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND p.proname LIKE '\\_payroll\\_%' AND p.proname NOT IN ('_payroll_wall', '_payroll_ai_channel')
          AND p.prosrc !~ $1
        ORDER BY 1`, [WALLED]));
    // Every pure app._payroll_* function: the engine and its helpers, plus the two pure rubric-code lists (C2, C4).
    // The company-facing payroll functions (C2 on) start with the wall, which reads a setting: never part of the engine.
    expect(rows.map((r) => r.name)).toEqual(['_payroll_bool', '_payroll_compute', '_payroll_in', '_payroll_ir_bareme', '_payroll_ir_bareme_monthly', '_payroll_line',
      '_payroll_param', '_payroll_param_num', '_payroll_round', '_payroll_rubric_seed', '_payroll_setting', '_payroll_setting_num',
      '_payroll_typed_rubric_allowed']);
    for (const r of rows) {
      expect(r.vol, r.name).toBe('i');
      expect(r.user_exec, r.name).toBe(false);
      expect(r.owner, r.name).toBe('app_owner');
      expect(r.config, r.name).toEqual(['search_path=app, public, pg_temp']);
    }
    const strict = Object.fromEntries(rows.map((r) => [r.name, r.strict]));
    expect(strict._payroll_compute).toBe(false);
    expect(strict._payroll_round).toBe(true);
    expect(strict._payroll_ir_bareme).toBe(true);
    const [a, b] = [await compute(GOLDEN[7]!.inputs), await compute(GOLDEN[7]!.inputs)];
    expect(a).toEqual(b);
    await expect(t.asUser({ userId: company.userIds.owner, companyId: company.companyId }, (q) =>
      q('SELECT app._payroll_compute($1::jsonb, $2::jsonb)', [JSON.stringify(GOLDEN[0]!.inputs), JSON.stringify(params2026)]),
    )).rejects.toThrow(/permission denied/);
  });

  it('reads no table: its body names no relation', async () => {
    const [row] = await t.asAdmin((q) => q<{ src: string; walled: string[] }>(
      `SELECT string_agg(prosrc, ' ') FILTER (WHERE prosrc !~ $1) AS src,
              array_agg(proname::text ORDER BY proname) FILTER (WHERE prosrc ~ $1) AS walled
         FROM pg_proc WHERE proname LIKE '\\_payroll\\_%' AND proname NOT IN ('_payroll_wall', '_payroll_ai_channel')`, [WALLED]));
    expect(row!.src).not.toMatch(/\b(public|legal_parameters|employees|companies|now|current_date|clock_timestamp|current_setting)\b/i);
    // The pure functions never call a walled one (it reads a setting and the company's tables).
    expect(row!.walled.length).toBeGreaterThan(0);
    for (const name of row!.walled) expect(row!.src, name).not.toMatch(new RegExp(`\\b${name}\\b`));
  });
});

describe('the golden workbook (docs/payroll/golden-payslips-2026.xlsx)', () => {
  it('its parameter sheet holds the seeded 2026 values', () => {
    for (const [label, value, path] of PARAM_ROWS) {
      const [code, key] = [path.split('.').slice(0, 2).join('.'), path.split('.')[2]!];
      const seeded = Number(params2026[code][key]);
      const expected = key.endsWith('_bp') ? seeded / 10000 : key.endsWith('_centimes') ? seeded / 100 : seeded;
      expect(value, label).toBe(expected);
    }
    BAREME.forEach(([upTo, rate, deduction], i) => {
      const band = params2026['payroll.ir_brackets'].bands[i];
      expect([upTo, rate, deduction]).toEqual([
        band.up_to_centimes === null ? null : band.up_to_centimes / 100, band.rate_bp / 10000, band.deduction_centimes / 100]);
    });
    expect(SENIORITY).toEqual(params2026['payroll.seniority'].bands.map((b: Json) => [b.years, b.rate_bp / 10000]));
    expect(BAREME_FIRST_ROW).toBeLessThan(SENIORITY_FIRST_ROW);
  });

  it('every computed cell is a live formula and reproduces the plan figures of G1–G12', () => {
    const cells = workbookCells();
    const keys: [string, keyof (typeof GOLDEN)[number]['expected']][] = [
      ['gross', 'gross'], ['cnss', 'cnss'], ['amo', 'amo'], ['fraisPro', 'fraisPro'], ['netTaxable', 'netTaxable'], ['ir', 'ir'],
      ['net', 'net'], ['netToPay', 'netToPay'], ['cnssEmployer', 'cnssEmployer'], ['familyAllowances', 'familyAllowances'],
      ['amoEmployer', 'amoEmployer'], ['tfp', 'tfp'], ['employerTotal', 'employerTotal'],
    ];
    GOLDEN.forEach((g, i) => {
      const c = caseColumn(i);
      CASE_ROWS.forEach((row, j) => {
        const cell = cells.get(`${CASES_SHEET}!${c}${j + 3}`);
        if (row.input) expect(typeof cell, `${g.id} ${row.key}`).toBe('number');
        else expect(cell, `${g.id} ${row.key}`).toHaveProperty('f');
      });
      for (const [rowKey, exp] of keys) {
        const got = Math.round(evaluate(cells, CASES_SHEET, `${c}${caseRow(rowKey)}`) * 100);
        expect(got, `${g.id} ${rowKey}`).toBe(g.expected[exp]);
      }
      expect(evaluate(cells, CASES_SHEET, `${c}${CHECK_ROWS.diffNet}`), g.id).toBe(0);
      expect(evaluate(cells, CASES_SHEET, `${c}${CHECK_ROWS.diffEmployer}`), g.id).toBe(0);
    });
    expect(cells.get(`${PARAMS_SHEET}!B2`)).toBe(0.0448);
  });

  it('the committed file is the generated one (npx tsx scripts/payroll-golden.ts)', () => {
    expect(readFileSync(WORKBOOK_PATH).equals(buildWorkbook())).toBe(true);
  });
});

describe('Fable review fixes (M1, S1–S7)', () => {
  const raw = async (inputs: string | null, params: string | null) =>
    t.asAdmin((q) => q<{ r: Result | null }>('SELECT app._payroll_compute($1::jsonb, $2::jsonb) AS r', [inputs, params]));

  it('M1: NULL or empty parameters (month whose rates are not loaded) raise, never a NULL payslip', async () => {
    const inputs = JSON.stringify(GOLDEN[0]!.inputs);
    await expect(raw(inputs, null)).rejects.toThrow(/parameter_missing/);
    await expect(raw(inputs, 'null')).rejects.toThrow(/parameter_missing/);
    await expect(raw(inputs, '{}')).rejects.toThrow(/parameter_missing/);
    // what the C4 caller will build for a month with no legal_parameters rows (e.g. January 2028)
    const [row] = await t.asAdmin((q) => q<{ p: Json | null }>(
      `SELECT jsonb_object_agg(code, value) AS p FROM legal_parameters
        WHERE code LIKE 'payroll.%' AND daterange(valid_from, valid_to, '[]') @> DATE '2028-01-31'`));
    expect(row!.p).toBeNull();
    await expect(raw(inputs, null)).rejects.toThrow(/parameter_missing/);
    await expect(raw(null, JSON.stringify(params2026))).rejects.toThrow(/payroll_input_invalid/);
    await expect(raw('[]', JSON.stringify(params2026))).rejects.toThrow(/payroll_input_invalid/);
    await expect(raw(inputs, '[1]')).rejects.toThrow(/parameter_invalid/);
  });

  it('S1: CIMR rates must be numbers between 0 and 10 000 bp', async () => {
    const member = { ...GOLDEN[1]!.inputs, cimr_member: true };
    await expect(compute(member, withSettings({ cimr_employee_bp: -300, cimr_employer_bp: 390 }))).rejects.toThrow(/parameter_invalid/);
    await expect(compute(member, withSettings({ cimr_employee_bp: 300, cimr_employer_bp: 10001 }))).rejects.toThrow(/parameter_invalid/);
    await expect(compute(member, withSettings({ cimr_employee_bp: '300', cimr_employer_bp: 390 }))).rejects.toThrow(/parameter_invalid/);
    expect((await compute(member, withSettings({ cimr_employee_bp: 0, cimr_employer_bp: 10000 }))).totals.cimr_employer_centimes).toBe(500000);
    expect((await compute(member, withSettings({ cimr_employee_bp: null, cimr_employer_bp: null }))).warnings)
      .toEqual([{ code: 'cimr_rate_missing', blocking: true }]);
  });

  it('S2: boolean inputs and settings must be JSON booleans', async () => {
    for (const v of ['oui', 'yes', 'true', 1]) {
      await expect(compute({ ...GOLDEN[1]!.inputs, cimr_member: v })).rejects.toThrow(/payroll_input_invalid/);
      await expect(compute(GOLDEN[1]!.inputs, withSettings({ amo_solidarity_only: v }))).rejects.toThrow(/parameter_invalid/);
    }
    const badDeductible = { ...params2026, 'payroll.deductible_contributions': { ...params2026['payroll.deductible_contributions'], employee_cnss: 'yes' } };
    await expect(compute(GOLDEN[1]!.inputs, badDeductible)).rejects.toThrow(/parameter_invalid/);
    await expect(compute(GOLDEN[1]!.inputs, withSettings({ annualize_month: 'true' }))).rejects.toThrow(/parameter_invalid/);
    expect((await compute({ ...GOLDEN[1]!.inputs, cimr_member: false })).totals.net_centimes).toBe(466300);
  });

  it('S3: art167 with a zero rounding step is parameter_invalid, not a division by zero', async () => {
    for (const key of ['base_round_up_centimes', 'remittance_round_up_centimes']) {
      const params = { ...params2026, settings: { ir_rounding: 'art167' },
        'payroll.ir_payment_rounding': { ...params2026['payroll.ir_payment_rounding'], [key]: 0 } };
      await expect(compute(GOLDEN[2]!.inputs, params)).rejects.toThrow(/parameter_invalid/);
    }
  });

  it('S6: an impossible seniority start date is refused', async () => {
    for (const d of ['2023-02-31', '2023-13-01', '2023-00-10', '2023-04-31', '2023-02-29', '0000-01-01']) {
      await expect(compute(monthly(500000, { seniority_start: d })), d).rejects.toThrow(/payroll_input_invalid/);
    }
    expect((await compute(monthly(500000, { seniority_start: '2024-02-29' }))).totals.seniority_years).toBe(2);
  });

  it('S7: a negative taxable gross warns (non-blocking)', async () => {
    const r = await compute(monthly(100000, { variables: [
      { rubric: 'trop_percu', amount_centimes: -200000, in_cnss_base: true, in_ir_base: true, in_seniority_base: false }] }));
    expect(r.totals.gross_taxable_centimes).toBe(-100000);
    expect(r.totals.ir_centimes).toBe(0);
    expect(r.totals.frais_pro_centimes).toBe(0);
    expect(r.warnings).toContainEqual({ code: 'negative_taxable_base', blocking: false });
    expect(r.warnings.find((w) => w.code === 'negative_taxable_base')!.blocking).toBe(false);
  });
});

// docs/reviews/accountant-research-impacts-2026-11-30.md §1 ("law says so"). Each test fails on 0955 (main before 0968).
describe('law fixes (2026-11-30): D1/E4, D6, D7, E5', () => {
  const hourly = (minutes: number, extra: Json = {}) => ({ period, pay_basis: 'heure', hourly_rate_centimes: 2000, worked_minutes: minutes, ...extra });
  const days = async (inputs: Json, params?: Json) => (await compute(inputs, params)).totals.days_declared;

  it('D1/E4: an hourly worker declares min(26, round(normal hours × 26 / 191)) days, never hours ÷ 8', async () => {
    expect(await days(hourly(191 * 60))).toBe(26);   // was 24 (191 ÷ 8 = 23,9 → 24)
    expect(await days(hourly(96 * 60))).toBe(13);    // 96 × 26 / 191 = 13,07 → 13 (was 12)
    expect(await days(hourly(100 * 60))).toBe(14);   // 13,61 → 14 (nearest)
    expect(await days(hourly(0))).toBe(0);
    expect(await days(hourly(220 * 60))).toBe(26);   // capped at 26
    // 'up' (company setting): 13,07 → 14; 191 h stays 26.
    expect(await days(hourly(96 * 60), withSettings({ cnss_hours_rounding: 'up' }))).toBe(14);
    expect(await days(hourly(191 * 60), withSettings({ cnss_hours_rounding: 'up' }))).toBe(26);
    // Overtime minutes never count toward days; paid days typed are added (half-day rule), then capped.
    expect(await days(hourly(96 * 60, { overtime_minutes: { day: 1200, night: 600 } }))).toBe(13);
    expect(await days(hourly(96 * 60, { paid_leave_days: 1.5 }))).toBe(15);
    expect(await days(hourly(191 * 60, { paid_leave_days: 2 }))).toBe(26);
    // A figure typed by RH (manual time) still wins.
    expect(await days(hourly(96 * 60, { days_declared: 12 }))).toBe(12);
    const r = await compute(hourly(96 * 60));
    expect(r.choices.cnss_hours_rounding).toBe('nearest');
    expect(r.params_used).toContain('payroll.cnss_hourly_days');
    expect((await compute(hourly(96 * 60), withSettings({ cnss_hours_rounding: 'up' }))).choices.cnss_hours_rounding).toBe('up');
    for (const bad of ['down', 'banker', 1]) {
      await expect(compute(hourly(60), withSettings({ cnss_hours_rounding: bad })), String(bad)).rejects.toThrow(/parameter_invalid/);
    }
    // The 191 / 26 are data (payroll.cnss_hourly_days), never constants.
    const p = { ...params2026, 'payroll.cnss_hourly_days': { monthly_hours: 182, monthly_days: 26 } };
    expect(await days(hourly(91 * 60), p)).toBe(13);
    const { ['payroll.cnss_hourly_days']: _x, ...without } = params2026;
    await expect(compute(hourly(60), without)).rejects.toThrow(/parameter_missing/);
  });

  it('D1: monthly staff (26 − absence days) and day workers (days + half days) are unchanged', async () => {
    expect(await days(monthly(500000, { absence_days: 3 }))).toBe(23);
    expect(await days(monthly(500000))).toBe(26);
    const g10 = await compute(GOLDEN[9]!.inputs);
    expect(g10.totals.days_declared).toBe(23);
    expect(g10.params_used).not.toContain('payroll.cnss_hourly_days');
  });

  it('D6: overtime is paid on (base + accessories flagged in_overtime_base) ÷ 191 (art. 202)', async () => {
    const prime = (flag?: boolean) => ({ rubric: 'prime_imposable', amount_centimes: 100000, in_cnss_base: true, in_ir_base: true,
      in_seniority_base: false, ...(flag === undefined ? {} : { in_overtime_base: flag }) });
    // Monthly 5 000,00 + flagged prime 1 000,00, 10 h at +25 %: 6 000 ÷ 191 × 1,25 × 10 = 392,670… → 392,67.
    const r = await compute(monthly(500000, { overtime_minutes: { day: 600 }, variables: [prime(true)] }));
    expect(line(r, 'hs_day')).toMatchObject({ quantity: 10, rate_bp: 2500, base_centimes: 3141, gain_centimes: 39267 });
    expect(r.totals.gross_centimes).toBe(500000 + 39267 + 100000);
    expectConsistent(r);
    // Not flagged (or flag absent): base only, 5 000 ÷ 191 × 1,25 × 10 = 327,225… → 327,23.
    for (const v of [prime(false), prime()]) {
      expect(gain(await compute(monthly(500000, { overtime_minutes: { day: 600 }, variables: [v] })), 'hs_day')).toBe(32723);
    }
    // Hourly G11 + a flagged 191,00 prime: + 1,00 an hour. HS25 10 h × 21 × 1,25 = 262,50; HS50 4 h × 21 × 1,5 = 126,00;
    // seniority 5 % on base + overtime (the prime is not in its base): (3 820 + 262,50 + 126,00) × 5 % = 210,425 → 210,43.
    const g11 = await compute({ ...GOLDEN[10]!.inputs, variables: [{ ...prime(true), amount_centimes: 19100 }] });
    expect(gain(g11, 'hs_day')).toBe(26250);
    expect(gain(g11, 'hs_night')).toBe(12600);
    expect(gain(g11, 'anciennete')).toBe(21043);
    expectConsistent(g11);
    // Day worker G10 + flagged 382,00: + 2,00 an hour → 8 h × 20,75 × 1,25 = 207,50 (was 187,50).
    const g10 = await compute({ ...GOLDEN[9]!.inputs, variables: [{ ...prime(true), amount_centimes: 38200 }] });
    expect(gain(g10, 'hs_day')).toBe(20750);
    // A negative flagged line (a correction) never lowers the rate under the base: still 327,23, not 5 000 − 1 000.
    const neg = await compute(monthly(500000, { overtime_minutes: { day: 600 }, variables: [{ ...prime(true), amount_centimes: -100000 }] }));
    expect(line(neg, 'hs_day')).toMatchObject({ base_centimes: 2618, gain_centimes: 32723 });
    // The flag must be a JSON boolean.
    await expect(compute(monthly(500000, { variables: [{ ...prime(), in_overtime_base: 'oui' }] }))).rejects.toThrow(/payroll_input_invalid/);
  });

  it('D7: line_rounding down (truncation) is refused; half away from zero stays the default and up stays', async () => {
    await expect(compute(GOLDEN[0]!.inputs, withSettings({ line_rounding: 'down' }))).rejects.toThrow(/parameter_invalid/);
    await expect(compute(GOLDEN[0]!.inputs, { ...params2026,
      'payroll.calculation_defaults': { ...params2026['payroll.calculation_defaults'], line_rounding: 'down' } })).rejects.toThrow(/parameter_invalid/);
    expect((await compute(GOLDEN[0]!.inputs)).totals.cnss_employee_centimes).toBe(15334);
    expect((await compute(GOLDEN[0]!.inputs, withSettings({ line_rounding: 'up' }))).totals.cnss_employee_centimes).toBe(15334);
    expect(params2026['payroll.calculation_defaults'].line_rounding).toBe('half_away_from_zero');
  });

  it('E5: a worked public holiday adds its +100 % to money only, never a declared CNSS day', async () => {
    // Day worker G10 (23 declared days) who worked one public holiday among his 22 days: + 150,00, still 23 days.
    const g10 = await compute({ ...GOLDEN[9]!.inputs, worked_holiday_days: 1 });
    expect(line(g10, 'jour_ferie_travaille')).toMatchObject({ kind: 'gain', quantity: 1, unit: 'day', base_centimes: 15000,
      rate_bp: 10000, gain_centimes: 15000 });
    expect(g10.totals.gross_centimes).toBe(GOLDEN[9]!.expected.gross + 15000);
    expect(g10.totals.days_declared).toBe(23);
    expect(g10.params_used).toContain('payroll.public_holidays');
    expectConsistent(g10);
    // A paid holiday NOT worked is a declared day (art. 217-220): 24.
    expect(await days({ ...GOLDEN[9]!.inputs, paid_holiday_days: 1 })).toBe(24);
    // Hourly 96 h: + 8 h × 20,00 = 160,00, still 13 days.
    const h = await compute(hourly(96 * 60, { worked_holiday_days: 1 }));
    expect(gain(h, 'jour_ferie_travaille')).toBe(16000);
    expect(h.totals.days_declared).toBe(13);
    // Monthly 7 800,00: + 7 800 ÷ 26 = 300,00, still 26 days; in the seniority base like any pay for work.
    const m = await compute(monthly(780000, { worked_holiday_days: 1, seniority_start: '2020-01-01' }));
    expect(gain(m, 'jour_ferie_travaille')).toBe(30000);
    expect(m.totals.days_declared).toBe(26);
    expect(line(m, 'anciennete')).toMatchObject({ base_centimes: 810000 });
    // The +100 % is data (payroll.public_holidays).
    const p = { ...params2026, 'payroll.public_holidays': { ...params2026['payroll.public_holidays'], worked_majoration_bp: 5000 } };
    expect(gain(await compute({ ...GOLDEN[9]!.inputs, worked_holiday_days: 2 }, p), 'jour_ferie_travaille')).toBe(15000);
    await expect(compute({ ...GOLDEN[9]!.inputs, worked_holiday_days: -1 })).rejects.toThrow(/payroll_input_invalid/);
  });
});

// Decision C7 (docs/reviews/accountant-research-impacts-2026-11-30.md §2): cumulative month-to-date IR with automatic
// regularisation in December and in the leaving month (0973). Each case fails on main (0968: no year to date, no
// regularisation). Every figure below is hand-computed (centimes in the code, DH in the comments; 2026 seed rates:
// CNSS 4,48 % capped 6 000, AMO 2,26 %, frais pro 35 % / 25 % at 78 000 a year, cap 35 000, barème art. 73-I).
// 'ytd' is built here exactly as the run builds it (0973 app._payroll_run_build): the sums of the earlier payslips'
// stored totals.
describe('C7: cumulative month-to-date IR, regularised in December and on leaving (0973)', () => {
  type Month = { month: number; inputs: Json };
  const ytdOf = (done: Result[]): Json => ({
    months: done.length,
    gross_taxable_centimes: done.reduce((s, r) => s + r.totals.gross_taxable_centimes!, 0),
    frais_pro_centimes: done.reduce((s, r) => s + r.totals.frais_pro_centimes!, 0),
    net_taxable_centimes: done.reduce((s, r) => s + r.totals.net_taxable_centimes!, 0),
    family_annual_sum_centimes: done.reduce((s, r) => s + r.totals.family_reduction_annual_centimes!, 0),
    ir_centimes: done.reduce((s, r) => s + r.totals.ir_centimes!, 0),
    days_declared: done.reduce((s, r) => s + r.totals.days_declared!, 0),
  });
  /** One person's year: each month gets the year to date of the months before it. */
  const year = async (months: Month[], params?: Json): Promise<Result[]> => {
    const done: Result[] = [];
    for (const m of months) {
      done.push(await compute({ ...m.inputs, period: { year: 2026, month: m.month }, ytd: ytdOf(done) }, params));
    }
    return done;
  };
  const at = (base: number, extra: Json = {}) => (month: number): Month => ({ month, inputs: monthly(base, extra) });
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const irs = (rs: Result[]) => rs.map((r) => r.totals.ir_centimes!);
  /** The totals of the 0968 monthly method (no ytd input, i.e. N = 1), C7 keys left out. */
  const monthOnly = (r: Result) => Object.fromEntries(Object.entries(r.totals).filter(([k]) => !k.startsWith('ytd_') && k !== 'ir_regularisation'));

  it('A1 steady 11 000,00 for 12 months (G7): every payslip equals the monthly method, December = the annual tax', async () => {
    // G7: CNSS 268,80, AMO 248,60, FP 25 % = 2 750,00, SNI 7 732,60 → 92 791,20 a year; barème 30 %: 27 837,36 − 18 000
    // = 9 837,36 a year, ÷ 12 = 819,78 exactly. Month N: S_cum = N × 7 732,60, A = S_cum × 12 / N = 92 791,20 every
    // month, IR_due = 9 837,36 × N / 12 = N × 819,78, so each month withholds 819,78: no regression.
    const rs = await year(range(1, 12).map(at(1100000)));
    expect(irs(rs)).toEqual(Array(12).fill(81978));
    const old = await compute({ ...monthly(1100000), period: { year: 2026, month: 3 } });
    for (const r of rs) {
      expect(monthOnly(r)).toEqual(monthOnly(old));
      expect(r.lines).toEqual(old.lines);
      expectConsistent(r);
    }
    const dec = rs[11]!.totals;
    expect(dec).toMatchObject({ ytd_months: 12, ytd_gross_taxable_centimes: 13200000, ytd_frais_pro_centimes: 3300000,
      ytd_net_taxable_centimes: 9279120, ytd_ir_due_centimes: 983736, ytd_ir_centimes: 983736, ytd_days_declared: 312,
      ir_regularisation: 1, ir_annual_base_centimes: 9279120, ir_annual_centimes: 983736 });
    expect(rs[10]!.totals.ir_regularisation).toBe(0);
  });

  it('A2 steady 8 000,00, 3 dependents (G6): centimes spread so the year adds up to the annual tax exactly', async () => {
    // G6: SNI 5 550,40. 1175 R3, the monthly scale of the real payslips: 5 550,40 × 20 % − 833,33 (10 000 / 12 cut to
    // the centime) − 150,00 (3 × 600 / 12) = 126,75 exactly, every month: the year = 1 521,00 (the annual barème would
    // give 1 520,96: before 1175 the cumulative method spread 126,75 / 126,74 to land on it).
    const rs = await year(range(1, 12).map(at(800000, { dependents: 3 })));
    expect(irs(rs)).toEqual(Array(12).fill(12675));
    expect(irs(rs).reduce((s, x) => s + x, 0)).toBe(152100);
    // The family reduction counts month by month: 12 × 1 800,00 a year.
    expect(rs[11]!.totals.ytd_family_annual_sum_centimes).toBe(12 * 180000);
    expect(rs[0]!.totals.ir_centimes).toBe((await compute(GOLDEN[5]!.inputs)).totals.ir_centimes); // month 1 = G6
  });

  it('A3 mid-year raise 8 000,00 → 11 000,00 in July: July catches the year up, December lands on the annual tax', async () => {
    // Jan–Jun 8 000,00, no dependent: SNI 5 550,40; 1175 R3 monthly scale 1 110,08 − 833,33 = 276,75 a month exactly
    // (annual equivalent 13 320,96 − 12 × 833,33 = 3 321,00): 6 × 276,75 = 1 660,50 withheld.
    // July 11 000,00: FP rate: G_cum = 48 000 + 11 000 = 59 000 × 12 / 7 = 101 142,86 > 78 000 → 25 %, FP_cum =
    // 14 750,00, July FP 2 750,00; SNI 7 732,60; S_cum = 6 × 5 550,40 + 7 732,60 = 41 035,00; A = 41 035 × 12 / 7 =
    // 70 345,7143; 20 %: 14 069,1429 − 12 × 833,33 = 4 069,1829; due = × 7 / 12 = 2 373,6900 → 2 373,69;
    // July IR = 2 373,69 − 1 660,50 = 713,19 (the monthly method would say 819,78).
    // December: S_cum = 6 × 5 550,40 + 6 × 7 732,60 = 79 698,00 = A; 20 %: 15 939,60 − 9 999,96 = 5 939,64 for the year,
    // withheld to November 5 226,45 → December 713,19; the year = 5 939,64 exactly (1175 R3: 5 939,60 on the annual barème).
    const rs = await year([...range(1, 6).map(at(800000)), ...range(7, 12).map(at(1100000))]);
    expect(irs(rs)).toEqual([...Array(6).fill(27675), ...Array(6).fill(71319)]);
    expect(rs[6]!.totals).toMatchObject({ ytd_months: 7, frais_pro_rate_bp: 2500, frais_pro_centimes: 275000,
      ytd_net_taxable_centimes: 4103500, ir_regularisation: 0 });
    expect(rs[11]!.totals).toMatchObject({ ytd_net_taxable_centimes: 7969800, ir_annual_base_centimes: 7969800,
      ytd_ir_due_centimes: 593964, ytd_ir_centimes: 593964 });
    expect((await compute({ ...monthly(1100000), period: { year: 2026, month: 7 } })).totals.ir_centimes).toBe(81978);
  });

  it('A4 December regularisation: pay falls to 5 000,00 in July; the over-withheld IR is carried, then paid back', async () => {
    // Jan–Jun 11 000,00: 6 × 819,78 = 4 918,68 withheld. Jul–Dec 5 000,00 (G2): SNI 3 413,00 (FP 25 %: the year to
    // date stays above 78 000 annualised, e.g. July 71 000 × 12 / 7 = 121 714,29).
    // July: S_cum = 46 395,60 + 3 413,00 = 49 808,60; A = × 12 / 7 = 85 386,1714; 30 %: 25 615,8514 − 18 000 =
    // 7 615,8514 × 7 / 12 = 4 442,58 due < 4 918,68 withheld → −476,10, an ordinary month: 0, carried.
    // November: S_cum = 46 395,60 + 5 × 3 413,00 = 63 460,60; A = × 12 / 11 = 69 229,7455; 20 %: 13 845,9491 − 12 ×
    // 833,33 (1175 R3) = 3 845,9891 × 11 / 12 = 3 525,49 due → −1 393,19 → 0.
    // December: S_cum = 46 395,60 + 6 × 3 413,00 = 66 873,60 = A; 20 %: 13 374,72 − 9 999,96 = 3 374,76 due for the
    // year; IR = 3 374,76 − 4 918,68 = −1 543,92, paid back: net = 5 000 − 224,00 − 113,00 + 1 543,92 = 6 206,92.
    const rs = await year([...range(1, 6).map(at(1100000)), ...range(7, 12).map(at(500000))]);
    expect(irs(rs)).toEqual([...Array(6).fill(81978), 0, 0, 0, 0, 0, -154392]);
    const dec = rs[11]!;
    expect(dec.totals).toMatchObject({ ir_regularisation: 1, net_centimes: 620692, ytd_ir_due_centimes: 337476,
      ytd_ir_centimes: 337476, ytd_net_taxable_centimes: 6687360 });
    expect(line(dec, 'ir')).toMatchObject({ kind: 'deduction', deduction_centimes: -154392 });
    expect(rs[10]!.totals).toMatchObject({ ir_centimes: 0, ir_regularisation: 0, ytd_ir_centimes: 491868 });
    expectConsistent(dec);
  });

  it('A5 leaving in July after 10 days: the leaving month pays back what the year to date no longer owes', async () => {
    // Jan–Jun 11 000,00 (819,78 × 6 = 4 918,68 withheld). July: 16 days unpaid (divisor 26): 11 000 × 16 / 26 =
    // 6 769,2308 → 6 769,23; gross 4 230,77; CNSS 189,5385 → 189,54; AMO 95,6154 → 95,62.
    // FP: G_cum = 66 000 + 4 230,77 = 70 230,77 (× 12 / 7 = 120 395,61 > 78 000 → 25 %); FP_cum = min(17 557,6925,
    // 35 000 × 7 / 12 = 20 416,67) → 17 557,69; July FP = 17 557,69 − 16 500,00 = 1 057,69.
    // SNI = 4 230,77 − 189,54 − 95,62 − 1 057,69 = 2 887,92; S_cum = 46 395,60 + 2 887,92 = 49 283,52; A = × 12 / 7 =
    // 84 486,0343; 30 %: 25 345,8103 − 18 000 = 7 345,8103; due = × 7 / 12 = 4 285,0560 → 4 285,06.
    // Leaving: IR = 4 285,06 − 4 918,68 = −633,62 (paid back). The same month without leaving withholds 0.
    const months = [...range(1, 6).map(at(1100000)), { month: 7, inputs: monthly(1100000, { absence_days: 16, leaving: true }) }];
    const rs = await year(months);
    const jul = rs[6]!;
    expect(jul.totals).toMatchObject({ gross_centimes: 423077, cnss_employee_centimes: 18954, amo_employee_centimes: 9562,
      frais_pro_centimes: 105769, net_taxable_centimes: 288792, ytd_ir_due_centimes: 428505.6, ir_centimes: -63362,
      ir_regularisation: 1, net_centimes: 423077 - 18954 - 9562 + 63362 });
    expectConsistent(jul);
    const stay = await year([...range(1, 6).map(at(1100000)), { month: 7, inputs: monthly(1100000, { absence_days: 16 }) }]);
    expect(stay[6]!.totals).toMatchObject({ ir_centimes: 0, ir_regularisation: 0 });
  });

  it('art. 167 rounding on the year to date: the upper dirham of what this payslip withholds', async () => {
    // G6 with art167. Month 1: A = 66 604,80 → 66 610,00; 20 %: 13 322 − 12 × 833,33 (1175 R3) = 3 322,04 − 1 800 =
    // 1 522,04 a year; ÷ 12 = 126,8367 → 127,00. Month 2: same A; due = 1 522,04 × 2 / 12 = 253,6733; − 127,00 =
    // 126,6733 → 127,00.
    const p = withSettings({ ir_rounding: 'art167' });
    const rs = await year(range(1, 2).map(at(800000, { dependents: 3 })), p);
    expect(irs(rs)).toEqual([12700, 12700]);
    expect(rs[1]!.totals).toMatchObject({ ir_annual_base_centimes: 6661000, ir_annual_centimes: 152204, ytd_ir_centimes: 25400 });
  });

  it('refuses a year to date that does not fit: wrong shape, a fraction, more months than the year has had', async () => {
    const ytd = { months: 1, gross_taxable_centimes: 1, frais_pro_centimes: 0, net_taxable_centimes: 0,
      family_annual_sum_centimes: 0, ir_centimes: 0, days_declared: 0 };
    const m = (y: unknown, month = 2) => compute({ ...monthly(500000), period: { year: 2026, month }, ytd: y });
    for (const bad of [[], 'x', { ...ytd, months: 2 }, { ...ytd, months: -1 }, { ...ytd, ir_centimes: 1.5 },
      { ...ytd, gross_taxable_centimes: '1' }, { ...ytd, net_taxable_centimes: 0.5 }, { ...ytd, extra: 1 },
      { ...ytd, ir_centimes: undefined }]) {
      await expect(m(bad), JSON.stringify(bad)).rejects.toThrow(/payroll_input_invalid/);
    }
    await expect(m(ytd, 1)).rejects.toThrow(/payroll_input_invalid/);
    await expect(compute(monthly(500000, { leaving: 'oui' }))).rejects.toThrow(/payroll_input_invalid/);
    // Below-zero taxable sums are allowed (a correction), whole centimes.
    expect((await m({ ...ytd, gross_taxable_centimes: -100, net_taxable_centimes: -100 })).totals.ytd_months).toBe(2);
  });
});

// Decisions D3 / D4 / D2 (docs/reviews/accountant-research-impacts-2026-11-30.md §2) in the engine (0974). Each case
// fails on main (no CIMR product, no exempt ceilings, no insurance line). Fictitious people; the CIMR rates are a
// fictitious adhesion contract (each company types its own); the exempt-allowance ceilings below are TEST VALUES, not
// the law: the real ones (arrêté 1314-25) are not loaded, which the last case shows (parameter_missing).
describe('D3 / D4 / D2: CIMR products, exempt allowances, health insurance, refunds (0974)', () => {
  const g7 = (extra: Json = {}) => monthly(1100000, extra); // 11 000,00: CNSS 268,80, AMO 248,60, FP 25 % = 2 750,00
  const cimr = (product: string | null, employeeBp: number, employerBp: number) =>
    withSettings({ cimr_employee_bp: employeeBp, cimr_employer_bp: employerBp, ...(product ? { cimr_product: product } : {}) });
  const deductionsAdd = (r: Result) => {
    const tt = r.totals;
    expect(r.lines.filter((l) => l.kind === 'deduction').reduce((s, l) => s + l.deduction_centimes, 0)).toBe(
      tt.cnss_employee_centimes! + tt.amo_employee_centimes! + tt.insurance_employee_centimes! + tt.cimr_employee_centimes!
      + tt.ir_centimes! + tt.advances_centimes!);
    expect(tt.net_centimes).toBe(tt.gross_centimes! - tt.cnss_employee_centimes! - tt.amo_employee_centimes!
      - tt.insurance_employee_centimes! - tt.cimr_employee_centimes! - tt.ir_centimes!);
    // 1175 R2: + the "Arrondies" line (net to pay rounded up to the whole dirham).
    expect(tt.net_to_pay_centimes).toBe(tt.net_centimes! - tt.advances_centimes! + tt.refunds_centimes! + tt.net_rounding_centimes!);
    expect(tt.net_to_pay_centimes! % 100).toBe(0);
  };

  it('B1 CIMR Al Kamil, 6 % / 7,8 %, on the whole taxable gross', async () => {
    // Base 11 000,00: employee 660,00, employer 858,00. Cap: (11 000 − 268,80 − 248,60 − 2 750) × 50 % = 3 866,30 >
    // 660,00, so all of it is deductible. SNI = 11 000 − 268,80 − 248,60 − 660,00 − 2 750,00 = 7 072,60 → 84 871,20 a
    // year; 30 %: 25 461,36 − 18 000 = 7 461,36 ÷ 12 = 621,78. Net = 11 000 − 268,80 − 248,60 − 660,00 − 621,78 = 9 200,82.
    const r = await compute(g7({ cimr_member: true }), cimr('al_kamil', 600, 780));
    expect(r.totals).toMatchObject({ cimr_employee_centimes: 66000, cimr_employer_centimes: 85800, cimr_deductible_centimes: 66000,
      net_taxable_centimes: 707260, ir_centimes: 62178, net_centimes: 920082 });
    expect(line(r, 'cimr')).toMatchObject({ base_centimes: 1100000, rate_bp: 600, deduction_centimes: 66000 });
    expect(r.choices.cimr_product).toBe('al_kamil');
    // Not set = Al Kamil (the base before 0974).
    expect((await compute(g7({ cimr_member: true }), cimr(null, 600, 780))).totals.cimr_employee_centimes).toBe(66000);
    deductionsAdd(r);
  });

  it('B2 CIMR Al Mounassib above 6 000,00: only the part above the CNSS ceiling', async () => {
    // Base 11 000 − 6 000 = 5 000,00: employee 300,00, employer 390,00. SNI = 11 000 − 268,80 − 248,60 − 300,00 − 2 750,00
    // = 7 432,60 → 89 191,20; 30 %: 26 757,36 − 18 000 = 8 757,36 ÷ 12 = 729,78. Net = 11 000 − 517,40 − 300,00 − 729,78
    // = 9 452,82.
    const r = await compute(g7({ cimr_member: true }), cimr('al_mounassib', 600, 780));
    expect(r.totals).toMatchObject({ cimr_employee_centimes: 30000, cimr_employer_centimes: 39000, cimr_deductible_centimes: 30000,
      net_taxable_centimes: 743260, ir_centimes: 72978, net_centimes: 945282 });
    expect(line(r, 'cimr')).toMatchObject({ base_centimes: 500000, deduction_centimes: 30000 });
    expect(line(r, 'cimr_employer')).toMatchObject({ base_centimes: 500000, employer_centimes: 39000 });
    expect(r.choices.cimr_product).toBe('al_mounassib');
    // The threshold is the CNSS ceiling row, never a second figure: a ceiling of 8 000 gives a base of 3 000,00.
    const p = { ...cimr('al_mounassib', 600, 780), 'payroll.cnss_capped': { ...params2026['payroll.cnss_capped'], monthly_ceiling_centimes: 800000 } };
    expect((await compute(g7({ cimr_member: true }), p)).totals.cimr_employee_centimes).toBe(18000);
    deductionsAdd(r);
  });

  it('B3 CIMR Al Mounassib at or below 6 000,00: nothing to contribute', async () => {
    // G2, 5 000,00: base max(5 000 − 6 000, 0) = 0 → no CIMR line, the payslip is G2's (net 4 663,00). 6 000,00: base 0.
    // 6 000,01: base 0,01 × 6 % = 0,0006 → 0,00.
    const r = await compute({ ...GOLDEN[1]!.inputs, cimr_member: true }, cimr('al_mounassib', 600, 780));
    expect(r.totals).toMatchObject({ cimr_employee_centimes: 0, cimr_employer_centimes: 0, net_centimes: 466300, ir_centimes: 0 });
    expect(line(r, 'cimr')).toBeUndefined();
    expect(r.choices.cimr_product).toBe('al_mounassib');
    expect(r.warnings).toEqual([]);
    for (const base of [600000, 600001]) {
      expect((await compute(monthly(base, { cimr_member: true }), cimr('al_mounassib', 600, 780))).totals.cimr_employee_centimes).toBe(0);
    }
    await expect(compute(g7({ cimr_member: true }), cimr('mounassib', 600, 780))).rejects.toThrow(/parameter_invalid/);
    await expect(compute(g7({ cimr_member: true }), withSettings({ cimr_employee_bp: 600, cimr_employer_bp: 780, cimr_product: 1 })))
      .rejects.toThrow(/parameter_invalid/);
  });

  it('B4 the 50 % cap bites: a 40 % contract (fictitious) on 11 000,00', async () => {
    // CIMR employee 4 400,00 (withheld in full). Net taxable before CIMR = 11 000 − 268,80 − 248,60 − 2 750,00 =
    // 7 732,60; 50 % = 3 866,30 deductible, not 4 400,00. SNI = 7 732,60 − 3 866,30 = 3 866,30 → 46 395,60; 10 %:
    // 4 639,56 − 4 000 = 639,56 ÷ 12 = 53,2967 → 53,30 (without the cap: SNI 3 332,60 → 39 991,20 → IR 0).
    // Net = 11 000 − 268,80 − 248,60 − 4 400,00 − 53,30 = 6 029,30.
    const r = await compute(g7({ cimr_member: true }), cimr('al_kamil', 4000, 4000));
    expect(r.totals).toMatchObject({ cimr_employee_centimes: 440000, cimr_deductible_centimes: 386630, net_taxable_centimes: 386630,
      ir_centimes: 5330, net_centimes: 602930, cimr_employer_centimes: 440000 });
    expect(r.params_used).toContain('payroll.cimr_deduction');
    deductionsAdd(r);
  });

  it('B5 a flat exempt allowance above its ceilings: the excess enters the IR and CNSS bases', async () => {
    // TEST ceilings (not the law): transport IR 500,00 a month, CNSS 300,00 a month. 11 000,00 + transport 800,00:
    // gross 11 800,00; IR-exempt 500,00 → taxable gross 11 300,00; CNSS-exempt 300,00 → CNSS gross 11 500,00.
    // CNSS 268,80 (ceiling); AMO 11 500 × 2,26 % = 259,90; FP 11 300 × 12 = 135 600 > 78 000 → 25 % = 2 825,00.
    // SNI = 11 300 − 268,80 − 259,90 − 2 825,00 = 7 946,30 → 95 355,60; 30 %: 28 606,68 − 18 000 = 10 606,68 ÷ 12 =
    // 883,89. Net = 11 800 − 268,80 − 259,90 − 883,89 = 10 387,41.
    // Employer: CNSS 538,80; AF 11 500 × 6,40 % = 736,00; AMO 11 500 × 4,11 % = 472,65; TFP 11 500 × 1,60 % = 184,00
    // = 1 931,45.
    const p = { ...params2026, 'payroll.exempt_allowances': { transport: { ir_monthly_ceiling_centimes: 50000, cnss_monthly_ceiling_centimes: 30000 } } };
    const transport = (amount: number) => ({ rubric: 'indemnite_transport', amount_centimes: amount, in_cnss_base: false, in_ir_base: false,
      in_seniority_base: false, in_overtime_base: false, exempt_code: 'transport' });
    const r = await compute(g7({ variables: [transport(80000)] }), p);
    expect(r.totals).toMatchObject({ gross_centimes: 1180000, gross_taxable_centimes: 1130000, cnss_gross_centimes: 1150000,
      cnss_employee_centimes: 26880, amo_employee_centimes: 25990, frais_pro_centimes: 282500, net_taxable_centimes: 794630,
      ir_centimes: 88389, net_centimes: 1038741, employer_total_centimes: 193145, ir_exempt_centimes: 50000, cnss_exempt_centimes: 30000 });
    expect(line(r, 'indemnite_transport')).toMatchObject({ kind: 'gain', gain_centimes: 80000, exempt_code: 'transport',
      ir_exempt_centimes: 50000, cnss_exempt_centimes: 30000 });
    expect(r.params_used).toContain('payroll.exempt_allowances');
    expectConsistent(r);
    // Under the ceilings: fully exempt, the bases are G7's. Two lines in a month share one monthly ceiling.
    const under = await compute(g7({ variables: [transport(20000)] }), p);
    expect(under.totals).toMatchObject({ gross_taxable_centimes: 1100000, cnss_gross_centimes: 1100000, ir_exempt_centimes: 20000, cnss_exempt_centimes: 20000 });
    const two = await compute(g7({ variables: [transport(40000), transport(40000)] }), p);
    expect(two.totals).toMatchObject({ gross_taxable_centimes: 1130000, cnss_gross_centimes: 1150000, ir_exempt_centimes: 50000 });
    // An exempt allowance is outside every base by its rubric; a flagged one is refused.
    await expect(compute(g7({ variables: [{ ...transport(100), in_ir_base: true }] }), p)).rejects.toThrow(/payroll_input_invalid/);
    await expect(compute(g7({ variables: [{ ...transport(100), exempt_code: 'Transport!' }] }), p)).rejects.toThrow(/payroll_input_invalid/);
  });

  it('B5 the 2026 ceilings (arrêté 1314-25, 1175) are loaded UNSIGNED; without the row: parameter_missing', async () => {
    // 1175 R4: the row exists (Ali signs it on live); a run leaves it out until signed (db/test/payroll-real-payslip-rules).
    const [row] = await t.asAdmin((q) => q<{ n: number; signed: number }>(
      `SELECT count(*)::int AS n, count(s.code)::int + count(p.verified_at)::int AS signed
         FROM legal_parameters p LEFT JOIN legal_parameter_signoffs s ON s.code = p.code AND s.valid_from = p.valid_from
        WHERE p.code = 'payroll.exempt_allowances' AND p.valid_from = '2026-01-01'`));
    expect(row).toEqual({ n: 1, signed: 0 });
    const { ['payroll.exempt_allowances']: _ceilings, ...without } = params2026;
    await expect(compute(g7({ variables: [{ rubric: 'indemnite_transport', amount_centimes: 80000, in_cnss_base: false, in_ir_base: false,
      in_seniority_base: false, exempt_code: 'transport' }] }), without)).rejects.toThrow(/parameter_missing/);
  });

  it('B6 health insurance share deductible, an expense refund after the net', async () => {
    // 11 000,00, insurance 200,00, refund 350,00. SNI = 11 000 − 268,80 − 248,60 − 200,00 − 2 750,00 = 7 532,60 →
    // 90 391,20; 30 %: 27 117,36 − 18 000 = 9 117,36 ÷ 12 = 759,78. Net = 11 000 − 268,80 − 248,60 − 200,00 − 759,78
    // = 9 522,82; to pay + 350,00 = 9 872,82, rounded up to 9 873,00 ("Arrondies" 0,18, 1175 R2). The refund is in no
    // base (gross, CNSS and taxable stay 11 000,00).
    const r = await compute(g7({ insurance: [{ rubric: 'assurance_sante', amount_centimes: 20000 }],
      refunds: [{ rubric: 'remboursement_frais', amount_centimes: 35000 }] }));
    expect(r.totals).toMatchObject({ gross_centimes: 1100000, cnss_gross_centimes: 1100000, gross_taxable_centimes: 1100000,
      insurance_employee_centimes: 20000, insurance_deductible_centimes: 20000, net_taxable_centimes: 753260, ir_centimes: 75978,
      net_centimes: 952282, refunds_centimes: 35000, net_to_pay_centimes: 987300, net_rounding_centimes: 18 });
    expect(line(r, 'assurance_sante')).toMatchObject({ kind: 'deduction', deduction_centimes: 20000 });
    expect(line(r, 'remboursement_frais')).toMatchObject({ kind: 'refund', gain_centimes: 35000 });
    deductionsAdd(r);
    // With CIMR, the 50 % cap is taken on the net taxable after the insurance share: (7 732,60 − 200) × 50 % = 3 766,30.
    const c = await compute(g7({ cimr_member: true, insurance: [{ rubric: 'assurance_sante', amount_centimes: 20000 }] }),
      cimr('al_kamil', 4000, 4000));
    expect(c.totals.cimr_deductible_centimes).toBe(376630);
    await expect(compute(g7({ insurance: [{ rubric: 'assurance_sante', amount_centimes: -1 }] }))).rejects.toThrow(/payroll_input_invalid/);
    await expect(compute(g7({ insurance: { rubric: 'x' } }))).rejects.toThrow(/payroll_input_invalid/);
  });
});

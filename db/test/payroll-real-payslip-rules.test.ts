// app._payroll_compute against the rules seen on real, accepted Moroccan payslips (November 2026; the rules only, every
// amount here is INVENTED, none is taken from a real payslip). Each test is one observed rule. Where Mosaid already
// does what the real rules say the
// test is a normal one; where it differed the test states the REAL rule with its DIFF number. Ali decided on 2026-12-02
// that Mosaid follows the real payslips on all seven: 1175 (engine, ceilings row, rounding rubric) and 1176 (typed per
// day) turned every DIFF test from it.fails into a normal test. What Mosaid did before, for the record:
//   DIFF-1  frais professionnels cap: the real payslip truncates 35 000 / 12 to 2 916,66; Mosaid rounds to 2 916,67
//           (1011_payroll_engine_cnss_subject.sql:547-549, half away from zero on annual cap × N / 12).
//   DIFF-2  net to pay: the real payslip rounds the net UP to the whole dirham with a gain line "Arrondies"; Mosaid pays
//           the net to the centime, no rounding line (1011:656; PDF api/src/pdf/payslip.ts:324 prints net_to_pay).
//   DIFF-3  IR 37 % bracket: the real payslip takes 37 % of the monthly net taxable minus 2 283,33 (the monthly
//           deduction, 27 400 / 12 cut to the centime); Mosaid applies the annual barème (deduction 27 400,00) to
//           net taxable × 12 and divides by 12 (1011:580-611, 0951 ir_brackets): 1 centime apart when 37 % of the net
//           taxable has a fraction between 0,5 and 0,83 of a centime.
//   DIFF-4  exempt allowances (panier, transport, représentation): no 2026 ceiling row is loaded
//           (0974_payroll_cimr_exempt_insurance.sql:11-17), so the engine refuses them (parameter_missing, 1011:446);
//           the real payslip pays them exempt.
//   DIFF-5  représentation exempt within 10 % of the base salary: Mosaid's ceilings are fixed monthly amounts only
//           (1011:451-454), never a share of the base.
//   DIFF-6  allowances shown as days × daily amount (invented here: panier 31,00 × 26, transport 19,17 × 26 = 498,42):
//           a variable line carried its amount only, no quantity or daily rate (1011:458).
//   DIFF-7  base salary shown on 26 days: the monthly base line carries no quantity (1011:283); the 26 declared days are
//           right (days_declared), only the line does not say them.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany } from '../src/seed.js';
import { createTestDb, expectLedgerClean, ledgerOn, payrollNoEarlierPay, payrollRatesUnsigned, type TestDb } from '../src/testing.js';

type Json = Record<string, any>;
interface Line {
  rubric: string; kind: string; quantity: number | null; unit: string | null; base_centimes: number | null;
  rate_bp: number | null; gain_centimes: number; deduction_centimes: number; employer_centimes: number; position: number;
}
interface Result { lines: Line[]; totals: Record<string, number>; warnings: { code: string; blocking: boolean }[] }

let t: TestDb;
let params2026: Json;

beforeAll(async () => {
  t = await createTestDb();
  await payrollRatesUnsigned(t); // the gate before any evidence; 1640 itself: db/test/payroll-open.test.ts
  await seedCompany(t, 'Atelier fictif bulletins');
  const [row] = await t.asAdmin((q) => q<{ p: Json }>(
    `SELECT jsonb_object_agg(code, value) AS p FROM legal_parameters
      WHERE code LIKE 'payroll.%' AND daterange(valid_from, valid_to, '[]') @> DATE '2026-11-30'`,
  ));
  params2026 = row!.p;
}, 240_000);
afterAll(async () => { await t?.db.close(); });

const compute = async (inputs: Json, params: Json = params2026): Promise<Result> => {
  const [row] = await t.asAdmin((q) => q<{ r: Result }>('SELECT app._payroll_compute($1::jsonb, $2::jsonb) AS r',
    [JSON.stringify(inputs), JSON.stringify(params)]));
  return row!.r;
};
const line = (r: Result, rubric: string) => r.lines.find((l) => l.rubric === rubric);

// November 2026, first payslip of the year in the engine's eyes (no year to date): the month alone, N = 1.
const period = { year: 2026, month: 11 };
/** 3 completed years at the end of November 2026: seniority band 2-5 years, 5 %. */
const SENIORITY_START = '2023-06-01';

/** TEST ceilings, NOT the law (no 2026 row is loaded, DIFF-4): high enough for the allowances below to be fully exempt. */
const TEST_CEILINGS = {
  panier: { ir_monthly_ceiling_centimes: 100000, cnss_monthly_ceiling_centimes: 100000 },
  transport: { ir_monthly_ceiling_centimes: 50000, cnss_monthly_ceiling_centimes: 50000 },
  // 10 % of the base salary (DIFF-5, 1175 R5: a share of the base; before 1175 only a fixed amount, 2 401,50, fitted).
  representation: { ir_base_salary_bp: 1000, cnss_base_salary_bp: 1000 },
};
const withCeilings = () => ({ ...params2026, 'payroll.exempt_allowances': TEST_CEILINGS });

const exempt = (rubric: string, code: string, amount: number) => ({
  rubric, amount_centimes: amount, in_cnss_base: false, in_ir_base: false, in_seniority_base: false, in_overtime_base: false,
  exempt_code: code,
});
/** Days × daily amount, the layout of the real rules (invented amounts): panier 31,00 × 26, transport 19,17 × 26 = 498,42. */
const perDay = (rubric: string, code: string, days: number, daily: number) =>
  ({ ...exempt(rubric, code, days * daily), days, daily_amount_centimes: daily });
const PANIER = perDay('prime_panier', 'panier', 26, 3100);
const TRANSPORT = perDay('indemnite_transport', 'transport', 26, 1917);
/** Représentation 92,36 × 26 = 2 401,36, within 10 % of the base 24 015,00 (2 401,50). */
const REPRESENTATION = perDay('indemnite_representation', 'representation', 26, 9236);

// LOW: base 4 200,00 on 26 days, seniority 5 % = 210,00, panier 806,00 + transport 498,42.
//   taxable gross 4 410,00; CNSS 4 410,00 × 4,48 % = 197,568 → 197,57; AMO 4 410,00 × 2,26 % = 99,666 → 99,67;
//   frais pro 35 % (4 410 × 12 = 52 920 ≤ 78 000) = 1 543,50; net taxable 4 410 − 197,57 − 99,67 − 1 543,50 = 2 569,26
//   (30 831,12 a year: 0 % bracket) → IR 0. Gross 4 410,00 + 806,00 + 498,42 = 5 714,42;
//   net 5 714,42 − 197,57 − 99,67 = 5 417,18 → net to pay under the real rules 5 418,00, "Arrondies" 0,82.
const LOW = { period, pay_basis: 'mois', base_monthly_centimes: 420000, seniority_start: SENIORITY_START, dependents: 0,
  variables: [PANIER, TRANSPORT] };
// HIGH (a gérant paid as a salaried employee, CNSS and AMO like anyone): base 24 015,00, seniority 5 % = 1 200,75,
//   représentation 2 401,36, panier 806,00, transport 498,42. Taxable gross 25 215,75; CNSS on 6 000,00 = 268,80;
//   AMO 25 215,75 × 2,26 % = 569,875… → 569,88 (no ceiling); frais pro 25 % = 6 303,94 > cap.
//   Mosaid: cap 2 916,67; net taxable 25 215,75 − 268,80 − 569,88 − 2 916,67 = 21 460,40; IR (257 524,80 × 37 % −
//   27 400) / 12 = 5 657,0147 → 5 657,01; gross 28 921,53; net 28 921,53 − 268,80 − 569,88 − 5 657,01 = 22 425,84.
//   Under the real rules: cap 2 916,66; net taxable 21 460,41; IR 21 460,41 × 37 % − 2 283,33 = 5 657,0217 → 5 657,02;
//   net 22 425,83 → net to pay 22 426,00, "Arrondies" 0,17.
const HIGH = { period, pay_basis: 'mois', base_monthly_centimes: 2401500, seniority_start: SENIORITY_START, dependents: 0,
  variables: [REPRESENTATION, PANIER, TRANSPORT] };

/** The rounding of the net under the real rules: up to the whole dirham. */
const roundUpDirham = (c: number) => Math.ceil(c / 100) * 100;

describe('rules Mosaid already follows', () => {
  it('26 declared days, seniority 5 % of the base, CNSS 4,48 % on the gross up to 6 000,00, AMO 2,26 % with no ceiling', async () => {
    const low = await compute(LOW, withCeilings());
    expect(low.totals.days_declared).toBe(26);
    expect(line(low, 'base')).toMatchObject({ gain_centimes: 420000 });
    expect(line(low, 'anciennete')).toMatchObject({ rate_bp: 500, base_centimes: 420000, gain_centimes: 21000 });
    expect(line(low, 'cnss')).toMatchObject({ base_centimes: 441000, rate_bp: 448, deduction_centimes: 19757 });
    expect(line(low, 'amo')).toMatchObject({ base_centimes: 441000, rate_bp: 226, deduction_centimes: 9967 });

    const high = await compute(HIGH, withCeilings());
    expect(high.totals.days_declared).toBe(26);
    expect(line(high, 'anciennete')).toMatchObject({ rate_bp: 500, gain_centimes: 120075 });
    expect(line(high, 'cnss')).toMatchObject({ base_centimes: 600000, deduction_centimes: 26880 });
    expect(line(high, 'amo')).toMatchObject({ base_centimes: 2521575, deduction_centimes: 56988 });
  });

  it('frais professionnels 35 % for a low salary; IR 0 under the first bracket; the net to the centime', async () => {
    const r = await compute(LOW, withCeilings());
    expect(r.totals).toMatchObject({
      gross_centimes: 571442, gross_taxable_centimes: 441000, cnss_gross_centimes: 441000, frais_pro_rate_bp: 3500,
      frais_pro_centimes: 154350, net_taxable_centimes: 256926, ir_centimes: 0, net_centimes: 541718,
    });
  });

  it('panier, transport and représentation are in the gross and outside the CNSS and IR bases (within their ceilings)', async () => {
    const r = await compute(HIGH, withCeilings());
    expect(r.totals).toMatchObject({
      gross_centimes: 2892153, gross_taxable_centimes: 2521575, cnss_gross_centimes: 2521575,
      ir_exempt_centimes: 240136 + 80600 + 49842, cnss_exempt_centimes: 240136 + 80600 + 49842,
    });
    expect(line(r, 'indemnite_transport')).toMatchObject({ gain_centimes: 49842, ir_exempt_centimes: 49842 });
  });

  it('a high salary: 25 % frais pro capped, 37 % bracket (under the real rules since DIFF-1 and DIFF-3)', async () => {
    // Before 1175 Mosaid gave 2 916,67 / 21 460,40 / 5 657,01 / 22 425,84 (see the header).
    const r = await compute(HIGH, withCeilings());
    expect(r.totals).toMatchObject({
      frais_pro_rate_bp: 2500, frais_pro_centimes: 291666, net_taxable_centimes: 2146041, ir_centimes: 565702, net_centimes: 2242583,
      net_to_pay_centimes: 2242600, net_rounding_centimes: 17,
    });
    expect(r.totals.ir_annual_base_centimes).toBe(2146041 * 12);
  });

  it('a gérant on the payroll is a normal salaried employee: CNSS and AMO lines, declared days', async () => {
    const r = await compute(HIGH, withCeilings());
    expect(r.totals.cnss_subject).toBeUndefined();
    expect(r.lines.map((l) => l.rubric)).toEqual(expect.arrayContaining(['cnss', 'amo', 'cnss_employer', 'amo_employer']));
  });
});

describe('real payslip rules Mosaid now follows (DIFF-1..7, 1175: Ali 2026-12-02)', () => {
  it('DIFF-1 frais professionnels cap = 35 000 / 12 TRUNCATED: 2 916,66 a month (Mosaid: 2 916,67)', async () => {
    const r = await compute(HIGH, withCeilings());
    expect(r.totals.frais_pro_centimes).toBe(291666);
    expect(r.totals.net_taxable_centimes).toBe(2146041);
  });

  it('DIFF-2 net to pay rounded UP to the whole dirham with an "Arrondies" gain line (low salary: + 0,82)', async () => {
    const r = await compute(LOW, withCeilings());
    expect(r.totals.net_to_pay_centimes).toBe(roundUpDirham(541718));
    expect(r.lines.find((l) => /arrondi/i.test(l.rubric))).toMatchObject({ kind: 'gain', gain_centimes: 82 });
  });

  it('DIFF-2 net to pay rounded UP for the high salary too (net 22 425,83 → 22 426,00, "Arrondies" 0,17)', async () => {
    const r = await compute(HIGH, withCeilings());
    expect(r.totals.net_to_pay_centimes! % 100).toBe(0);
    expect(r.totals.net_to_pay_centimes).toBe(roundUpDirham(r.totals.net_centimes!));
  });

  it('DIFF-3 IR 37 % bracket = net taxable × 37 % − 2 283,33 (monthly deduction), to the centime', async () => {
    const r = await compute(HIGH, withCeilings());
    const s = r.totals.net_taxable_centimes!;
    // On Mosaid's own net taxable (21 460,40): 7 940,348 − 2 283,33 = 5 657,018 → 5 657,02 (Mosaid 5 657,01).
    expect(Math.round((s * 37) / 100 - 228333)).toBe(565702);
    expect(r.totals.ir_centimes).toBe(Math.round((s * 37) / 100 - 228333));
  });

  it('DIFF-4 panier and transport are paid exempt with the 2026 legal parameters as loaded (Mosaid: parameter_missing)', async () => {
    const r = await compute(LOW);
    expect(r.totals.ir_exempt_centimes).toBe(80600 + 49842);
  });

  it('DIFF-5 représentation is exempt only up to 10 % of the base salary (base 20 000,00: 2 000,00 of 2 100,00)', async () => {
    const r = await compute({ period, pay_basis: 'mois', base_monthly_centimes: 2000000, variables: [exempt('indemnite_representation',
      'representation', 210000)] }, withCeilings());
    expect(r.totals.ir_exempt_centimes).toBe(200000);
  });

  it('DIFF-6 an allowance line shows days × daily amount (panier 26 × 31,00; transport 26 × 19,17 = 498,42)', async () => {
    const r = await compute(LOW, withCeilings());
    expect(line(r, 'prime_panier')).toMatchObject({ quantity: 26, unit: 'day', base_centimes: 3100, gain_centimes: 80600 });
    expect(line(r, 'indemnite_transport')).toMatchObject({ quantity: 26, unit: 'day', base_centimes: 1917, gain_centimes: 49842 });
  });

  it('DIFF-7 the base salary line says its 26 days', async () => {
    const r = await compute(LOW, withCeilings());
    expect(line(r, 'base')).toMatchObject({ quantity: 26, unit: 'day', gain_centimes: 420000 });
  });
});

describe('1175 / 1176 around the real rules (invented amounts)', () => {
  it('R5 the lowest ceiling form applies; per day = days × amount, SMIG hours per day = days × hours × payroll.smig', async () => {
    const p = (ceilings: Json) => ({ ...params2026, 'payroll.exempt_allowances': { panier: ceilings } });
    const panier = (days: number, daily: number) => [perDay('prime_panier', 'panier', days, daily)];
    // TEST forms (not the law): CNSS 2 × 17,92 = 35,84 a day × 26 = 931,84; IR 40,00 a day × 26 = 1 040,00: 26 × 38,00 = 988,00 is IR-exempt
    // in full and CNSS-exempt up to 931,84 (56,16 back into the CNSS base).
    const r = await compute({ ...LOW, variables: panier(26, 3800) }, p({ ir_daily_ceiling_centimes: 4000, cnss_daily_smig_hours: 2 }));
    expect(r.totals).toMatchObject({ ir_exempt_centimes: 98800, cnss_exempt_centimes: 93184, cnss_gross_centimes: 441000 + 5616,
      gross_taxable_centimes: 441000 });
    // Days come from the line: 10 days × 40,00 = 400,00 of 10 × 50,00.
    const ten = await compute({ ...LOW, variables: panier(10, 5000) }, p({ ir_daily_ceiling_centimes: 4000, cnss_monthly_ceiling_centimes: 100000 }));
    expect(ten.totals).toMatchObject({ ir_exempt_centimes: 40000, cnss_exempt_centimes: 50000 });
    // Without days on the line: the period's days (26 for monthly staff with no absence); two forms: the lowest.
    const flat = await compute({ ...LOW, variables: [exempt('prime_panier', 'panier', 120000)] },
      p({ ir_daily_ceiling_centimes: 4000, ir_monthly_ceiling_centimes: 90000, cnss_monthly_ceiling_centimes: 0 }));
    expect(flat.totals).toMatchObject({ ir_exempt_centimes: 90000, cnss_exempt_centimes: 0 });
    expect(line(flat, 'prime_panier')).toMatchObject({ quantity: null, unit: null, base_centimes: null, gain_centimes: 120000 });
    const flatDays = await compute({ ...LOW, variables: [exempt('prime_panier', 'panier', 120000)] },
      p({ ir_daily_ceiling_centimes: 4000, cnss_monthly_ceiling_centimes: 0 }));
    expect(flatDays.totals.ir_exempt_centimes).toBe(26 * 4000);
    // No form for one of IR / CNSS: parameter_missing, never an exemption guessed; a negative form is refused.
    await expect(compute({ ...LOW, variables: panier(26, 3000) }, p({ ir_daily_ceiling_centimes: 4000 }))).rejects.toThrow(/parameter_missing/);
    await expect(compute({ ...LOW, variables: panier(26, 3000) }, p({ ir_daily_ceiling_centimes: -1, cnss_daily_smig_hours: 2 })))
      .rejects.toThrow(/parameter_invalid/);
  });

  it('1624 without days on the line, paid leave and paid holidays do not raise the per-day ceiling', async () => {
    const p = { ...params2026, 'payroll.exempt_allowances': { panier: { ir_daily_smig_hours: 2, cnss_daily_smig_hours: 2 } } };
    const variables = [exempt('prime_panier', 'panier', 100000)];
    // Monthly: 26 - 6 days of leave = 20 worked: 20 x 35,84 = 716,80 (931,84 before 1624); the rest is taxable.
    const month = await compute({ ...LOW, paid_leave_days: 6, variables }, p);
    expect(month.totals).toMatchObject({ ir_exempt_centimes: 71680, cnss_exempt_centimes: 71680,
      cnss_gross_centimes: 441000 + 28320, gross_taxable_centimes: 441000 + 28320 });
    // Day worker: 20 days worked, 4,5 of leave, 1 holiday: the ceiling is the 20 days; the CNSS still gets them all.
    const day = await compute({ period, pay_basis: 'jour', day_rate_centimes: 15000, full_days: 20, half_days: 0,
      paid_leave_days: 4.5, paid_holiday_days: 1, dependents: 0, variables }, p);
    expect(day.totals).toMatchObject({ ir_exempt_centimes: 71680, cnss_exempt_centimes: 71680, days_declared: 26 });
    // More leave than days: a 0 ceiling, never a negative one. Days typed on the line are kept as typed.
    const none = await compute({ ...LOW, paid_leave_days: 30, variables }, p);
    expect(none.totals).toMatchObject({ ir_exempt_centimes: 0, cnss_exempt_centimes: 0 });
    const typed = await compute({ ...LOW, paid_leave_days: 6, variables: [perDay('prime_panier', 'panier', 26, 3100)] }, p);
    expect(typed.totals).toMatchObject({ ir_exempt_centimes: 80600, cnss_exempt_centimes: 80600 });
  });

  it('R5 two per-day lines of one exempt code share ONE ceiling built from their days added up (Fable review)', async () => {
    // 2026 forms: 2 × 17,92 = 35,84 a day, IR and CNSS. Panier 10 days + 16 days at 31,00 = 310,00 + 496,00 = 806,00;
    // ceiling 26 × 35,84 = 931,84: all of it exempt. (Each line's own days would give 10 × 35,84 = 358,40 then 16 × 35,84
    // = 573,44 − 310,00 used = 263,44 < 496,00: 232,56 wrongly taxed.)
    const p = { ...params2026, 'payroll.exempt_allowances': { panier: { ir_daily_smig_hours: 2, cnss_daily_smig_hours: 2 } } };
    const r = await compute({ ...LOW, variables: [perDay('prime_panier', 'panier', 10, 3100), perDay('prime_panier', 'panier', 16, 3100)] }, p);
    expect(r.totals).toMatchObject({ ir_exempt_centimes: 80600, cnss_exempt_centimes: 80600, gross_taxable_centimes: 441000 });
    // The sum is capped at 31 days: 20 + 20 days at 1,00 = 40,00; ceiling 31 × 35,84 = 1 111,04 > 40,00 (all exempt).
    const many = await compute({ ...LOW, variables: [perDay('prime_panier', 'panier', 20, 100), perDay('prime_panier', 'panier', 20, 100)] }, p);
    expect(many.totals.ir_exempt_centimes).toBe(4000);
  });

  it('R5 hourly staff: a per-day ceiling needs the days on the line (named refusal), never a 0 ceiling', async () => {
    const p = { ...params2026, 'payroll.exempt_allowances': { panier: { ir_daily_smig_hours: 2, cnss_daily_smig_hours: 2 },
      transport: { ir_monthly_ceiling_centimes: 50000, cnss_monthly_ceiling_centimes: 50000 } } };
    const hourly = (variables: Json[]) => ({ period, pay_basis: 'heure', hourly_rate_centimes: 2000, worked_minutes: 191 * 60, variables });
    const refused = await compute(hourly([exempt('prime_panier', 'panier', 20000)]), p).then(() => null, (e: { message: string; detail?: string }) => e);
    expect(refused).toMatchObject({ message: expect.stringMatching(/payroll_input_invalid/), detail: 'variables.days_required' });
    // With its days: 20 × 35,84 = 716,80 ≥ 20 × 30,00 = 600,00, all exempt.
    const ok = await compute(hourly([perDay('prime_panier', 'panier', 20, 3000)]), p);
    expect(ok.totals.ir_exempt_centimes).toBe(60000);
    // A fixed monthly ceiling needs no days.
    expect((await compute(hourly([exempt('indemnite_transport', 'transport', 40000)]), p)).totals.ir_exempt_centimes).toBe(40000);
  });

  it('R6 a per-day line must add up: days × daily amount = amount; days above 0, at most 31, halves only', async () => {
    const bad: Json[] = [
      { ...PANIER, amount_centimes: 80601 },
      { ...PANIER, days: 0, amount_centimes: 0 },
      { ...PANIER, days: 32, amount_centimes: 32 * 3100 },
      { ...PANIER, days: 25.3, amount_centimes: 75900 },
      { ...PANIER, daily_amount_centimes: null },
      { ...PANIER, daily_amount_centimes: 30.5 },
      { ...PANIER, days: '26' },
    ];
    for (const v of bad) await expect(compute({ ...LOW, variables: [v] }, withCeilings()), JSON.stringify(v)).rejects.toThrow(/payroll_input_invalid/);
    const half = await compute({ ...LOW, variables: [perDay('prime_panier', 'panier', 25.5, 3100)] }, withCeilings());
    expect(line(half, 'prime_panier')).toMatchObject({ quantity: 25.5, unit: 'day', base_centimes: 3100, gain_centimes: 79050 });
    // A taxable variable typed per day says its days too.
    const prime = { rubric: 'prime_imposable', amount_centimes: 26 * 1000, days: 26, daily_amount_centimes: 1000, in_cnss_base: true,
      in_ir_base: true, in_seniority_base: false };
    expect(line(await compute({ ...LOW, variables: [prime] }, withCeilings()), 'prime_imposable'))
      .toMatchObject({ quantity: 26, unit: 'day', base_centimes: 1000, gain_centimes: 26000 });
  });

  it('R2 the rounding: none on a whole net, none at or below zero, after advances and refunds, in no base', async () => {
    // A net that is already whole (G2, 5 000,00): no line, net to pay = net.
    const whole = await compute({ period, pay_basis: 'mois', base_monthly_centimes: 500000 });
    expect(whole.totals).toMatchObject({ net_centimes: 466300, net_to_pay_centimes: 466300, net_rounding_centimes: 0 });
    expect(whole.lines.some((l) => l.rubric === 'arrondi_net')).toBe(false);
    // Advance 100,00 and refund 0,50 on LOW (net 5 417,18): 5 317,68 → 5 318,00, "Arrondies" 0,32.
    const r = await compute({ ...LOW, advances: [{ ref: 'a-1', amount_centimes: 10000 }],
      refunds: [{ rubric: 'remboursement_frais', amount_centimes: 50 }] }, withCeilings());
    expect(r.totals).toMatchObject({ gross_centimes: 571442, net_centimes: 541718, net_to_pay_centimes: 531800, net_rounding_centimes: 32,
      cnss_gross_centimes: 441000, gross_taxable_centimes: 441000 });
    const rubrics = r.lines.map((l) => l.rubric);
    expect(rubrics.indexOf('arrondi_net')).toBeGreaterThan(rubrics.indexOf('remboursement_frais'));
    expect(rubrics.indexOf('arrondi_net')).toBeLessThan(rubrics.indexOf('cnss_employer'));
    // An advance above the net: nothing is rounded, the blocking warning stays.
    const neg = await compute({ ...LOW, advances: [{ ref: 'a-2', amount_centimes: 600000 }] }, withCeilings());
    expect(neg.totals).toMatchObject({ net_to_pay_centimes: 541718 - 600000, net_rounding_centimes: 0 });
    expect(neg.warnings).toContainEqual({ code: 'negative_net_to_pay', blocking: true });
  });
});

describe('a run with the 2026 exempt allowance ceilings: refused until signed, then paid exempt and posted balanced', () => {
  type Ctx = { companyId: string; userId: string; deviceId: string };
  let co: Awaited<ReturnType<typeof seedCompany>>;
  const as = (role: 'owner' | 'rh'): Ctx => ({ companyId: co.companyId, userId: co.userIds[role], deviceId: co.deviceId });
  const q = <T = Json>(ctx: Ctx, sql: string, args: unknown[] = []) => t.asUser(ctx, (x) => x<T & Json>(sql, args));
  const admin = <T = Json>(sql: string, args: unknown[] = []) => t.asAdmin((x) => x<T & Json>(sql, args));
  let emp: string;
  let run: string;

  it('typed per day; the unsigned row is left out of the run: parameter_missing, as before 1175', async () => {
    co = await seedCompany(t, 'Atelier fictif bulletins run');
    await q(as('owner'), 'SELECT app.set_payroll_enabled(true)');
    await ledgerOn(t, co.companyId, '2026-01-01');
    // The rubrics a company gets: the three exempt allowances active (1175), the rounding rubric on the wages.
    expect(await q(as('rh'), `SELECT code, active, ledger_key FROM app.pay_rubrics_list()
                               WHERE code IN ('indemnite_transport', 'prime_panier', 'indemnite_representation', 'arrondi_net') ORDER BY code`))
      .toEqual([
        { code: 'arrondi_net', active: true, ledger_key: 'payroll_wages' },
        { code: 'indemnite_representation', active: true, ledger_key: 'payroll_allowances' },
        { code: 'indemnite_transport', active: true, ledger_key: 'payroll_allowances' },
        { code: 'prime_panier', active: true, ledger_key: 'payroll_allowances' },
      ]);
    const [e] = await admin<{ id: string }>(
      `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on)
       VALUES ($1, 'Ouvrier fictif bulletins', 'p/face.jpg', 0, 'permanent', 'TREAL0001', 'immatricule', '2020-01-01') RETURNING id::text AS id`,
      [co.companyId]);
    emp = e!.id;
    await q(as('rh'), 'SELECT app.employee_pay_terms_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [randomUUID(), emp, '2026-01-01', 'mois', 420000, 'manual', SENIORITY_START, false, 'cdi']);
    await q(as('rh'), 'SELECT app.employee_pay_facts_set_once($1, $2, $3, $4, $5, $6, $7)',
      [randomUUID(), emp, '2026-01-01', 0, 'celibataire', null, 'virement']);
    // 1178 guard (lead, #305): this fixture starts its payroll after January; its staff had no earlier pay this year.
    await payrollNoEarlierPay(t, as('owner'), 2026);
    run = (await q<{ id: string }>(as('rh'), 'SELECT app.payroll_run_open_once($1, 2026, 11)::text AS id', [randomUUID()]))[0]!.id;
    const fill = (typed: Json) => q(as('rh'), 'SELECT app.payroll_run_fill_once($1, $2, $3, $4::jsonb)', [randomUUID(), run, emp, JSON.stringify(typed)]);
    // RH never types the rounding (a system code).
    await expect(fill({ variables: [{ rubric: 'arrondi_net', amount_centimes: 50 }] })).rejects.toThrow('rubric_reserved');
    // Per day (1176): 4 keys that add up; refunds stay rubric + amount.
    await expect(fill({ variables: [{ rubric: 'prime_panier', amount_centimes: 80601, days: 26, daily_amount_centimes: 3100 }] }))
      .rejects.toThrow('invalid_input');
    await expect(fill({ variables: [{ rubric: 'prime_panier', amount_centimes: 80600, days: 26 }] })).rejects.toThrow('invalid_input');
    await expect(fill({ refunds: [{ rubric: 'remboursement_frais', amount_centimes: 80600, days: 26, daily_amount_centimes: 3100 }] }))
      .rejects.toThrow('invalid_input');
    await fill({ variables: [
      { rubric: 'prime_panier', amount_centimes: 80600, days: 26, daily_amount_centimes: 3100 },
      { rubric: 'indemnite_transport', amount_centimes: 49842, days: 26, daily_amount_centimes: 1917 },
    ] });
    // The run's parameters leave the unsigned ceilings out: the engine refuses the allowances, as before 1175.
    await expect(q(as('rh'), 'SELECT app.payroll_run_compute($1)', [run])).rejects.toThrow(/parameter_missing/);
  });

  it('once signed: exempt, lines as days × daily amount, net to pay rounded up; the posted entry balances to the centime', async () => {
    await admin(`SELECT app.admin_verify_legal_parameter(code, valid_from, 'Comptable fictif', '2026-12-02T09:00:00Z', 'Lettre fictive')
                   FROM legal_parameters WHERE code LIKE 'payroll.%' AND valid_from = '2026-01-01'`);
    await q(as('rh'), 'SELECT app.payroll_run_compute($1)', [run]);
    const r = (await q<{ r: Json }>(as('rh'), 'SELECT app.payroll_run_get($1) AS r', [run]))[0]!.r;
    const p = (r.people as Json[]).find((x) => x.employee_id === emp)!;
    // LOW through the run: the 2026 row's ceilings (panier 2 × SMIG hourly = 35,84 a day, IR and CNSS; transport 500,00)
    // cover both.
    expect(p.totals).toMatchObject({ gross_centimes: 571442, gross_taxable_centimes: 441000, cnss_gross_centimes: 441000,
      ir_exempt_centimes: 130442, cnss_exempt_centimes: 130442, net_centimes: 541718, net_to_pay_centimes: 541800, net_rounding_centimes: 82 });
    const lines = p.lines as Line[];
    expect(lines.find((l) => l.rubric === 'base')).toMatchObject({ quantity: 26, unit: 'day', gain_centimes: 420000 });
    expect(lines.find((l) => l.rubric === 'prime_panier')).toMatchObject({ quantity: 26, unit: 'day', base_centimes: 3100, gain_centimes: 80600 });
    expect(lines.find((l) => l.rubric === 'indemnite_transport')).toMatchObject({ quantity: 26, base_centimes: 1917, gain_centimes: 49842 });
    expect(lines.find((l) => l.rubric === 'arrondi_net')).toMatchObject({ kind: 'gain', gain_centimes: 82 });
    expect(r.warnings).toEqual([]);
    await q(as('owner'), 'SELECT app.payroll_run_check_once($1, $2)', [randomUUID(), run]);
    await q(as('owner'), 'SELECT app.payroll_run_post_once($1, $2)', [randomUUID(), run]);
    const [slip] = await admin<{ ntp: number; net: number; arr: number; qty: string }>(
      `SELECT p.net_to_pay_centimes::int AS ntp, p.net_centimes::int AS net,
              (SELECT gain_centimes::int FROM payslip_lines l WHERE l.payslip_id = p.id AND l.rubric_code = 'arrondi_net') AS arr,
              (SELECT quantity::text || ' × ' || base_centimes::text FROM payslip_lines l
                WHERE l.payslip_id = p.id AND l.rubric_code = 'prime_panier') AS qty
         FROM payslips p WHERE p.run_id = $1`, [run]);
    expect(slip).toEqual({ ntp: 541800, net: 541718, arr: 82, qty: '26 × 3100' });
    // The entry: Dr wages 4 410,00 + 0,82 (61711), allowances 1 304,42 (61713), employer (61741); Cr the net owed
    // 5 418,00 (4432, exactly the net to pay the bank file pays), CNSS (4441). Balanced to the centime.
    const acc = await admin<{ code: string; dr: number; cr: number }>(
      `SELECT a.code, sum(l.debit_centimes)::int AS dr, sum(l.credit_centimes)::int AS cr
         FROM ledger_entries e JOIN ledger_lines l ON l.entry_id = e.id
         JOIN ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
        WHERE e.company_id = $1 AND e.source_type = 'pay_run' AND e.source_id = $2 AND e.source_event = 'post'
        GROUP BY a.code ORDER BY a.code`, [co.companyId, run]);
    expect(acc.find((x) => x.code === '4432')).toEqual({ code: '4432', dr: 0, cr: 541800 });
    expect(acc.find((x) => x.code === '61711')).toEqual({ code: '61711', dr: 441082, cr: 0 });
    expect(acc.find((x) => x.code === '61713')).toEqual({ code: '61713', dr: 130442, cr: 0 });
    expect(acc.reduce((s, x) => s + x.dr, 0)).toBe(acc.reduce((s, x) => s + x.cr, 0));
    await expectLedgerClean(t, as('owner'));
  });
});

// R1b (Ali, 2026-12-02): the year ends on the exact annual frais professionnels cap (35 000,00 for a full year, as the
// état 9421 shows) by the December / leaving-month regularisation of the cumulative calculation. Invented amounts.
describe('R1b the frais professionnels cap is regularised to the annual cap in December and the leaving month', () => {
  const ytdOf = (done: Result[]): Json => ({
    months: done.length,
    gross_taxable_centimes: done.reduce((s, r) => s + r.totals.gross_taxable_centimes!, 0),
    frais_pro_centimes: done.reduce((s, r) => s + r.totals.frais_pro_centimes!, 0),
    net_taxable_centimes: done.reduce((s, r) => s + r.totals.net_taxable_centimes!, 0),
    family_annual_sum_centimes: done.reduce((s, r) => s + r.totals.family_reduction_annual_centimes!, 0),
    ir_centimes: done.reduce((s, r) => s + r.totals.ir_centimes!, 0),
    days_declared: done.reduce((s, r) => s + r.totals.days_declared!, 0),
  });
  const year = async (months: { month: number; inputs: Json }[]): Promise<Result[]> => {
    const done: Result[] = [];
    for (const m of months) done.push(await compute({ ...m.inputs, period: { year: 2026, month: m.month }, ytd: ytdOf(done) }));
    return done;
  };
  const monthly = (base: number, extra: Json = {}) => ({ pay_basis: 'mois', base_monthly_centimes: base, dependents: 0, ...extra });
  const fp = (rs: Result[]) => rs.map((r) => r.totals.frais_pro_centimes!);
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

  it('a full year at the cap: 11 × 2 916,66 then December 2 916,74 = 35 000,00; net taxable and IR follow', async () => {
    // 40 000,00 a month: 25 % = 10 000,00 > the cap every month. CNSS 268,80, AMO 904,00.
    const rs = await year(range(1, 12).map((month) => ({ month, inputs: monthly(4000000) })));
    expect(fp(rs)).toEqual([...Array(11).fill(291666), 291674]);
    const dec = rs[11]!.totals;
    expect(dec.ytd_frais_pro_centimes).toBe(3500000);
    expect(dec.net_taxable_centimes).toBe(4000000 - 26880 - 90400 - 291674);
    // The year: 12 × (40 000 − 268,80 − 904,00) − 35 000 = 430 926,40 net taxable; IR on the monthly scale:
    // 430 926,40 × 37 % − 12 × 2 283,33 = 132 042,808 for the year; withheld to the centime, December absorbs it.
    expect(dec.ytd_net_taxable_centimes).toBe(12 * (4000000 - 26880 - 90400) - 3500000);
    expect(dec.ytd_ir_due_centimes).toBeCloseTo(13204280.8, 6);
    expect(dec.ytd_ir_centimes).toBe(13204281);
    expect(rs.reduce((s, r) => s + r.totals.ir_centimes!, 0)).toBe(13204281);
    expect(rs.reduce((s, r) => s + r.totals.net_taxable_centimes!, 0)).toBe(dec.ytd_net_taxable_centimes);
  });

  it('a mid-year hire above the cap: the annual cap prorated by months (6 / 12), whatever the days', async () => {
    // Hired mid-July (13 unpaid days of 26: 13 declared), 15 000,00 a month: 25 % = 3 750,00 > 2 916,66.
    // Cumulative: July 1 875,00 (under the cap), August 5 625,00, then 2 916,66 × N: 8 749,98, 11 666,64, 14 583,30.
    // December: 6 months; 35 000 × 6 / 12 = 17 500,00; December 17 500,00 − 14 583,30 = 2 916,70.
    const rs = await year([{ month: 7, inputs: monthly(1500000, { absence_days: 13 }) },
      ...range(8, 12).map((month) => ({ month, inputs: monthly(1500000) }))]);
    expect(rs.map((r) => r.totals.days_declared)).toEqual([13, 26, 26, 26, 26, 26]);
    expect(fp(rs)).toEqual([187500, 375000, 312498, 291666, 291666, 291670]);
    expect(rs[5]!.totals.ytd_frais_pro_centimes).toBe(1750000);
  });

  it('a half-time person (13 days a month, 6 000,00) keeps 2 100,00 every month, December included (no days cut)', async () => {
    // 6 000 × 12 = 72 000 ≤ 78 000: 35 % = 2 100,00 < 2 916,66; December's cap (35 000,00) does not bite either.
    const rs = await year(range(1, 12).map((month) => ({ month, inputs: monthly(600000, { days_declared: 13 }) })));
    expect(rs.every((r) => r.totals.days_declared === 13)).toBe(true);
    expect(fp(rs)).toEqual(Array(12).fill(210000));
  });

  it('a capped earner with 12 unpaid days of absence still ends the year on 35 000,00', async () => {
    // March: 40 000 − 40 000 × 12 / 26 = 21 538,46; 25 % = 5 384,62 > 2 916,66: every month at the cap, December 2 916,74.
    const rs = await year(range(1, 12).map((month) => ({ month, inputs: monthly(4000000, month === 3 ? { absence_days: 12 } : {}) })));
    expect(rs[2]!.totals.days_declared).toBe(14);
    expect(fp(rs)).toEqual([...Array(11).fill(291666), 291674]);
    expect(rs[11]!.totals.ytd_frais_pro_centimes).toBe(3500000);
  });

  it('a gérant outside the CNSS (no declared day) at 40 000,00 for 12 months also ends on 35 000,00', async () => {
    const rs = await year(range(1, 12).map((month) => ({ month, inputs: monthly(4000000, { cnss_subject: false }) })));
    expect(rs.every((r) => r.totals.days_declared === 0)).toBe(true);
    expect(fp(rs)).toEqual([...Array(11).fill(291666), 291674]);
    expect(rs[11]!.totals.ytd_frais_pro_centimes).toBe(3500000);
  });

  it('a leaver in June is regularised in June: 35 000 × 6 / 12 = 17 500,00', async () => {
    const rs = await year([...range(1, 5).map((month) => ({ month, inputs: monthly(4000000) })),
      { month: 6, inputs: monthly(4000000, { leaving: true }) }]);
    expect(fp(rs)).toEqual([...Array(5).fill(291666), 291670]);
    expect(rs[5]!.totals).toMatchObject({ ytd_frais_pro_centimes: 1750000, ir_regularisation: 1 });
  });

  it('a person below the cap is unaffected: 8 000,00 a month, 2 000,00 of frais pro every month, December included', async () => {
    const rs = await year(range(1, 12).map((month) => ({ month, inputs: monthly(800000) })));
    expect(fp(rs)).toEqual(Array(12).fill(200000));
  });
});

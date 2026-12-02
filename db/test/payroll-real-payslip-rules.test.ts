// app._payroll_compute against the rules seen on real, accepted Moroccan payslips (November 2026; the rules only, every
// amount here is INVENTED). Each test is one observed rule. Where Mosaid already does what the real payslip does the
// test is a normal one; where it differs the test states the REAL rule and is marked it.fails with its DIFF number, so
// the difference is on record without changing the signed legal parameters or the engine (the lead decides with Ali):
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
//   DIFF-6  allowances shown as days × daily amount (panier 30,00 × 26, transport 19,23 × 26 = 499,98): a variable
//           line carries its amount only, no quantity or daily rate (1011:458), so the payslip cannot print "26 × 30,00".
//   DIFF-7  base salary shown on 26 days: the monthly base line carries no quantity (1011:283); the 26 declared days are
//           right (days_declared), only the line does not say them.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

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
  // 10 % of the high salary's base (24 015,00): a fixed amount is all the engine can hold (DIFF-5).
  representation: { ir_monthly_ceiling_centimes: 240150, cnss_monthly_ceiling_centimes: 240150 },
};
const withCeilings = () => ({ ...params2026, 'payroll.exempt_allowances': TEST_CEILINGS });

const exempt = (rubric: string, code: string, amount: number) => ({
  rubric, amount_centimes: amount, in_cnss_base: false, in_ir_base: false, in_seniority_base: false, in_overtime_base: false,
  exempt_code: code,
});
/** Days × daily amount, as the real payslip shows them: panier 30,00 × 26, transport 19,23 × 26 = 499,98. */
const PANIER = exempt('prime_panier', 'panier', 26 * 3000);
const TRANSPORT = exempt('indemnite_transport', 'transport', 26 * 1923);
/** Représentation 92,36 × 26 = 2 401,36, within 10 % of the base 24 015,00 (2 401,50). */
const REPRESENTATION = exempt('indemnite_representation', 'representation', 26 * 9236);

// LOW: base 4 200,00 on 26 days, seniority 5 % = 210,00, panier 780,00 + transport 499,98.
//   taxable gross 4 410,00; CNSS 4 410,00 × 4,48 % = 197,568 → 197,57; AMO 4 410,00 × 2,26 % = 99,666 → 99,67;
//   frais pro 35 % (4 410 × 12 = 52 920 ≤ 78 000) = 1 543,50; net taxable 4 410 − 197,57 − 99,67 − 1 543,50 = 2 569,26
//   (30 831,12 a year: 0 % bracket) → IR 0. Gross 4 410,00 + 780,00 + 499,98 = 5 689,98;
//   net 5 689,98 − 197,57 − 99,67 = 5 392,74 → real net to pay 5 393,00, "Arrondies" 0,26.
const LOW = { period, pay_basis: 'mois', base_monthly_centimes: 420000, seniority_start: SENIORITY_START, dependents: 0,
  variables: [PANIER, TRANSPORT] };
// HIGH (a gérant paid as a salaried employee, CNSS and AMO like anyone): base 24 015,00, seniority 5 % = 1 200,75,
//   représentation 2 401,36, panier 780,00, transport 499,98. Taxable gross 25 215,75; CNSS on 6 000,00 = 268,80;
//   AMO 25 215,75 × 2,26 % = 569,875… → 569,88 (no ceiling); frais pro 25 % = 6 303,94 > cap.
//   Mosaid: cap 2 916,67; net taxable 25 215,75 − 268,80 − 569,88 − 2 916,67 = 21 460,40; IR (257 524,80 × 37 % −
//   27 400) / 12 = 5 657,0147 → 5 657,01; gross 28 897,09; net 28 897,09 − 268,80 − 569,88 − 5 657,01 = 22 401,40.
//   Real: cap 2 916,66; net taxable 21 460,41; IR 21 460,41 × 37 % − 2 283,33 = 5 657,0217 → 5 657,02;
//   net 22 401,39 → net to pay 22 402,00, "Arrondies" 0,61.
const HIGH = { period, pay_basis: 'mois', base_monthly_centimes: 2401500, seniority_start: SENIORITY_START, dependents: 0,
  variables: [REPRESENTATION, PANIER, TRANSPORT] };

/** The real payslip's rounding of the net: up to the whole dirham. */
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
      gross_centimes: 568998, gross_taxable_centimes: 441000, cnss_gross_centimes: 441000, frais_pro_rate_bp: 3500,
      frais_pro_centimes: 154350, net_taxable_centimes: 256926, ir_centimes: 0, net_centimes: 539274,
    });
  });

  it('panier, transport and représentation are in the gross and outside the CNSS and IR bases (within their ceilings)', async () => {
    const r = await compute(HIGH, withCeilings());
    expect(r.totals).toMatchObject({
      gross_centimes: 2889709, gross_taxable_centimes: 2521575, cnss_gross_centimes: 2521575,
      ir_exempt_centimes: 240136 + 78000 + 49998, cnss_exempt_centimes: 240136 + 78000 + 49998,
    });
    expect(line(r, 'indemnite_transport')).toMatchObject({ gain_centimes: 49998, ir_exempt_centimes: 49998 });
  });

  it('a high salary: 25 % frais pro capped, 37 % bracket (Mosaid figures, see DIFF-1 and DIFF-3)', async () => {
    const r = await compute(HIGH, withCeilings());
    expect(r.totals).toMatchObject({
      frais_pro_rate_bp: 2500, frais_pro_centimes: 291667, net_taxable_centimes: 2146040, ir_centimes: 565701, net_centimes: 2240140,
    });
    expect(r.totals.ir_annual_base_centimes).toBe(2146040 * 12);
  });

  it('a gérant on the payroll is a normal salaried employee: CNSS and AMO lines, declared days', async () => {
    const r = await compute(HIGH, withCeilings());
    expect(r.totals.cnss_subject).toBeUndefined();
    expect(r.lines.map((l) => l.rubric)).toEqual(expect.arrayContaining(['cnss', 'amo', 'cnss_employer', 'amo_employer']));
  });
});

describe('real payslip rules where Mosaid differs (it.fails: the lead decides with Ali)', () => {
  it.fails('DIFF-1 frais professionnels cap = 35 000 / 12 TRUNCATED: 2 916,66 a month (Mosaid: 2 916,67)', async () => {
    const r = await compute(HIGH, withCeilings());
    expect(r.totals.frais_pro_centimes).toBe(291666);
    expect(r.totals.net_taxable_centimes).toBe(2146041);
  });

  it.fails('DIFF-2 net to pay rounded UP to the whole dirham with an "Arrondies" gain line (low salary: + 0,26)', async () => {
    const r = await compute(LOW, withCeilings());
    expect(r.totals.net_to_pay_centimes).toBe(roundUpDirham(539274));
    expect(r.lines.find((l) => /arrondi/i.test(l.rubric))).toMatchObject({ kind: 'gain', gain_centimes: 26 });
  });

  it.fails('DIFF-2 net to pay rounded UP for the high salary too (real net 22 401,39 → 22 402,00, "Arrondies" 0,61)', async () => {
    const r = await compute(HIGH, withCeilings());
    expect(r.totals.net_to_pay_centimes! % 100).toBe(0);
    expect(r.totals.net_to_pay_centimes).toBe(roundUpDirham(r.totals.net_centimes!));
  });

  it.fails('DIFF-3 IR 37 % bracket = net taxable × 37 % − 2 283,33 (monthly deduction), to the centime', async () => {
    const r = await compute(HIGH, withCeilings());
    const s = r.totals.net_taxable_centimes!;
    // On Mosaid's own net taxable (21 460,40): 7 940,348 − 2 283,33 = 5 657,018 → 5 657,02 (Mosaid 5 657,01).
    expect(Math.round((s * 37) / 100 - 228333)).toBe(565702);
    expect(r.totals.ir_centimes).toBe(Math.round((s * 37) / 100 - 228333));
  });

  it.fails('DIFF-4 panier and transport are paid exempt with the 2026 legal parameters as loaded (Mosaid: parameter_missing)', async () => {
    const r = await compute(LOW);
    expect(r.totals.ir_exempt_centimes).toBe(78000 + 49998);
  });

  it.fails('DIFF-5 représentation is exempt only up to 10 % of the base salary (base 20 000,00: 2 000,00 of 2 100,00)', async () => {
    const r = await compute({ period, pay_basis: 'mois', base_monthly_centimes: 2000000, variables: [exempt('indemnite_representation',
      'representation', 210000)] }, withCeilings());
    expect(r.totals.ir_exempt_centimes).toBe(200000);
  });

  it.fails('DIFF-6 an allowance line shows days × daily amount (panier 26 × 30,00; transport 26 × 19,23 = 499,98)', async () => {
    const r = await compute(LOW, withCeilings());
    expect(line(r, 'prime_panier')).toMatchObject({ quantity: 26, unit: 'day', base_centimes: 3000, gain_centimes: 78000 });
    expect(line(r, 'indemnite_transport')).toMatchObject({ quantity: 26, unit: 'day', base_centimes: 1923, gain_centimes: 49998 });
  });

  it.fails('DIFF-7 the base salary line says its 26 days', async () => {
    const r = await compute(LOW, withCeilings());
    expect(line(r, 'base')).toMatchObject({ quantity: 26, unit: 'day', gain_centimes: 420000 });
  });
});

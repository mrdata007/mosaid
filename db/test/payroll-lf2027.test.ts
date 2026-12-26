// Loi de finances 2027 (n° 60-26, BO 7568 bis of 2026-12-11, art. 7), rows of 1586. A December 2026 payslip keeps the
// 2026 figures, a January 2027 one takes the new ones. Invented people only; every figure is hand-computed (DH in the
// comments, centimes in the code).
// 2027: barème art. 247-XXXXVII-1 (0 up to 60 000; 10 % to 80 000; 20 % to 100 000; 34 % to 180 000; 37 % above, so
// monthly deductions 500 / 1 166,66 / 2 333,33 / 2 783,33), frais professionnels 45 % capped at 35 000 a year (art. 59-I),
// 700 per person up to 4 200 (art. 74-I), occasional withholding 28 % (art. 247-XXXXVIII).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, payrollNoEarlierPay, type TestDb, type UserCtx } from '../src/testing.js';

type Json = Record<string, any>;

let t: TestDb;
let a: SeededCompany;

const as = (co: SeededCompany, role: Role): UserCtx => ({ companyId: co.companyId, userId: co.userIds[role], deviceId: co.deviceId });
const one = async <T = Json>(ctx: UserCtx, sql: string, args: unknown[] = []) => (await t.asUser(ctx, (x) => x<T & Json>(sql, args)))[0]!;
const admin = <T = Json>(sql: string, args: unknown[] = []) => t.asAdmin((x) => x<T & Json>(sql, args));

const paramsOn = async (day: string): Promise<Json> => (await admin<{ p: Json }>(
  `SELECT jsonb_object_agg(code, value) AS p FROM legal_parameters
    WHERE code LIKE 'payroll.%' AND daterange(valid_from, valid_to, '[]') @> $1::date`, [day]))[0]!.p;

const slip = async (year: number, month: number, gross: number, dependents = 0, cimr?: { employee: number; employer: number }): Promise<Json> => {
  const inputs = { period: { year, month }, pay_basis: 'mois', base_monthly_centimes: gross, dependents, ...(cimr ? { cimr_member: true } : {}) };
  const params = await paramsOn(`${year}-${String(month).padStart(2, '0')}-01`);
  if (cimr) params.settings = { cimr_employee_bp: cimr.employee, cimr_employer_bp: cimr.employer };
  return (await admin<{ r: Json }>('SELECT app._payroll_compute($1::jsonb, $2::jsonb) AS r',
    [JSON.stringify(inputs), JSON.stringify(params)]))[0]!.r;
};

beforeAll(async () => {
  t = await createTestDb();
  a = await seedCompany(t, 'Paie 2027 fictive');
  await one(as(a, 'owner'), 'SELECT app.set_payroll_enabled(true)');
}, 300_000);
afterAll(async () => { await t?.db.close(); });

describe('loi de finances 2027: the rows', () => {
  it('2027 carries the same codes as 2026 plus the group pension limits (1625), unsigned; nothing is loaded for 2028', async () => {
    const before = await paramsOn('2026-12-31');
    const after = await paramsOn('2027-01-01');
    expect(Object.keys(after).sort()).toEqual([...Object.keys(before), 'payroll.group_pension'].sort());
    expect(await paramsOn('2027-12-31')).toEqual(after);
    expect(await paramsOn('2028-01-01')).toBeNull();
    expect((await admin('SELECT code FROM legal_parameters WHERE valid_from = \'2027-01-01\' AND verified_at IS NOT NULL'))).toEqual([]);
  });

  it('only four rows change their figures; the others are carried over and say so', async () => {
    const before = await paramsOn('2026-12-31');
    const after = await paramsOn('2027-01-01');
    const changed = ['payroll.family_reduction', 'payroll.ir_brackets', 'payroll.occasional_withholding', 'payroll.professional_expenses'];
    for (const code of Object.keys(before)) {
      if (changed.includes(code)) {
        expect(after[code].source_status, code).toBe('confirmed');
      } else {
        expect(after[code], code).toEqual({ ...before[code], source_status: 'carried_over' });
      }
    }
    expect(after['payroll.ir_brackets'].bands).toEqual([
      { up_to_centimes: 6_000_000, rate_bp: 0, deduction_centimes: 0 },
      { up_to_centimes: 8_000_000, rate_bp: 1000, deduction_centimes: 600_000 },
      { up_to_centimes: 10_000_000, rate_bp: 2000, deduction_centimes: 1_400_000 },
      { up_to_centimes: 18_000_000, rate_bp: 3400, deduction_centimes: 2_800_000 },
      { up_to_centimes: null, rate_bp: 3700, deduction_centimes: 3_340_000 },
    ]);
    expect(after['payroll.professional_expenses']).toMatchObject({ lower_income_bp: 4500, higher_income_bp: 4500, annual_cap_centimes: 3_500_000 });
    expect(after['payroll.family_reduction']).toMatchObject({
      annual_per_person_centimes: 70_000, annual_cap_centimes: 420_000, maximum_people: 6, child_annual_income_limit_centimes: 6_000_000,
    });
    expect(after['payroll.occasional_withholding']).toMatchObject({ rate_bp: 2800, liberatory: false });
  });
});

describe('December 2026 unchanged, January 2027 on the new law', () => {
  // gross, dependants, [frais pro, net taxable, IR, net] in December 2026, then in January 2027.
  // 10 000: CNSS 268,80, AMO 226,00. 2026: FP 25 % = 2 500,00, SNI 7 005,20, IR × 30 % − 1 500 = 601,56.
  //   2027: FP 45 % = 4 500,00 capped at 2 916,66, SNI 6 588,54, × 10 % − 500 = 158,85.
  // 5 000: CNSS 224,00, AMO 113,00. 2027: FP 2 250,00, SNI 2 413,00, under 5 000 a month: no IR.
  // 11 000: CNSS 268,80, AMO 248,60. 2027: FP 2 916,66, SNI 7 565,94, × 20 % − 1 166,66 = 346,53.
  // 12 000: CNSS 268,80, AMO 271,20. 2027: FP 2 916,66, SNI 8 543,34, × 34 % − 2 333,33 = 571,41.
  // 30 000: CNSS 268,80, AMO 678,00. 2027: FP 2 916,66, SNI 26 136,54, × 37 % − 2 783,33 = 6 887,19.
  it.each([
    [500_000, 0, 0],
    [1_000_000, 15_885, 934_635],
    [1_100_000, 34_653, 1_013_607],
    [1_200_000, 57_141, 1_088_859],
    [3_000_000, 688_719, 2_216_601],
  ])('January 2027, gross %i centimes: IR %i', async (gross, ir, net) => {
    const r = await slip(2027, 1, gross);
    expect(r.totals.ir_centimes).toBe(ir);
    if (net) expect(r.totals.net_centimes).toBe(net);
  });

  it('the 10 000 DH example: 8 903,64 in December 2026, 9 346,35 in January 2027', async () => {
    const jan = await slip(2027, 1, 1_000_000);
    expect(jan.totals).toMatchObject({ frais_pro_centimes: 291_666, net_taxable_centimes: 658_854, ir_centimes: 15_885, net_centimes: 934_635 });
  });

  it('three dependants: 175,00 a month in 2027 (700 a year each)', async () => {
    const r = await slip(2027, 1, 1_000_000, 3);
    expect(r.totals.ir_centimes).toBe(0);       // 158,85 − 175,00
    expect((await slip(2027, 1, 1_200_000, 3)).totals.ir_centimes).toBe(39_641);  // 571,41 − 175,00
    expect((await slip(2027, 1, 1_200_000, 7)).totals.ir_centimes).toBe(22_141);  // 6 people, 4 200 a year: 571,41 − 350,00
  });

  // 1625. 11 000: net taxable before the pension 7 565,94 (above); 18 % = 1 361,87.
  it('group pension: at most 18 % is deducted from January 2027, 50 % until December 2026', async () => {
    // 15 % of 11 000 = 1 650,00 withheld; 1 361,87 deducted: SNI 6 204,07, x 10 % - 500 = 120,41.
    // Net = 11 000 - 268,80 - 248,60 - 1 650,00 - 120,41 = 8 712,19.
    const jan = await slip(2027, 1, 1_100_000, 0, { employee: 1500, employer: 1200 });
    expect(jan.totals).toMatchObject({ cimr_employee_centimes: 165_000, cimr_deductible_centimes: 136_187,
      net_taxable_centimes: 620_407, ir_centimes: 12_041, net_centimes: 871_219 });
    expect(jan.params_used).toContain('payroll.group_pension');
    expect(jan.params_used).not.toContain('payroll.cimr_deduction');
    const dec = await slip(2026, 12, 1_100_000, 0, { employee: 1500, employer: 1200 });
    expect(dec.totals.cimr_deductible_centimes).toBe(165_000);
    expect(dec.params_used).toContain('payroll.cimr_deduction');
    // A usual contract (6 %) stays under the limit: all of it is deducted.
    expect((await slip(2027, 1, 1_100_000, 0, { employee: 600, employer: 780 })).totals.cimr_deductible_centimes).toBe(66_000);
  });

  it('group pension: the payslip says when the employer pays more than 18 %, from January 2027', async () => {
    const codes = async (year: number, month: number, employer: number) =>
      (await slip(year, month, 1_100_000, 0, { employee: 0, employer })).warnings.map((w: Json) => w.code);
    expect(await codes(2027, 1, 1200)).toEqual([]);                               // 1 320,00
    expect(await codes(2027, 1, 1500)).toEqual(['employer_pension_over_limit']);  // 1 650,00
    expect(await codes(2026, 12, 1500)).toEqual([]);
  });

  it('real pay runs: the month of the run picks the law', async () => {
    const [emp] = await admin<{ id: string }>(
      `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, worker_kind, cnss_number, cnss_state, hired_on)
       VALUES ($1, 'Salarié fictif', 'p/face.jpg', 0, 'permanent', 'T2027001', 'immatricule', '2015-01-01') RETURNING id::text AS id`,
      [a.companyId]);
    const rh = as(a, 'rh');
    await one(rh, 'SELECT app.employee_pay_terms_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9) AS id',
      [randomUUID(), emp!.id, '2026-01-01', 'mois', 1_000_000, 'manual', null, false, 'cdi']);
    const run = async (year: number, month: number) => {
      if (month > 1) await payrollNoEarlierPay(t, rh, year);
      const { id } = await one<{ id: string }>(rh, 'SELECT app.payroll_run_open_once($1, $2, $3)::text AS id', [randomUUID(), year, month]);
      await one(rh, 'SELECT app.payroll_run_compute($1) AS r', [id]);
      const { r } = await one<{ r: Json }>(rh, 'SELECT app.payroll_run_get($1) AS r', [id]);
      return (r.people as Json[]).find((p) => p.employee_id === emp!.id)!.totals;
    };
    // December 2026 on the 2026 rows: IR 601,56.
    expect(await run(2026, 12)).toMatchObject({ frais_pro_centimes: 250_000, ir_centimes: 60_156, net_centimes: 890_364 });
    expect(await run(2027, 1)).toMatchObject({ frais_pro_centimes: 291_666, ir_centimes: 15_885, net_centimes: 934_635 });
  });
});

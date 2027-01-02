import { afterAll, beforeAll, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
let company: SeededCompany;
const code = 'test_legal_figure';
const fixture = {
  value: { test: true, units: 1 },
  source: 'https://example.invalid/test-figure',
};

beforeAll(async () => {
  t = await createTestDb();
  company = await seedCompany(t, 'Essai paramètres');
});
afterAll(async () => {
  await t?.db.close();
});

const asApp = <T>(sql: string, params?: unknown[]) =>
  t.asUser({ userId: company.userIds.worker, companyId: company.companyId }, (q) => q<T>(sql, params));

const insert = (parameterCode: string, from: string, to: string | null, signed: boolean, value = fixture.value) =>
  t.asAdmin((q) =>
    q(
      `SELECT app.admin_set_legal_parameter($1, $2, $3, $4, $5, '2026-01-01',
          CASE WHEN $6::boolean THEN 'Expert-comptable fictif' END,
          CASE WHEN $6 THEN '2026-01-15T12:00:00Z'::timestamptz END,
          CASE WHEN $6 THEN 'test-signed-document' END)`,
      [parameterCode, from, to, JSON.stringify(value), fixture.source, signed],
    ),
  );

it('ships the unsigned cheque wording gate and exactly the 2026 payroll parameters from the approved sources', async () => {
  // Independent figures from payroll §2. Amounts are centimes, contribution rates are basis points.
  const cleiss = 'https://www.cleiss.fr/docs/cotisations/maroc.html';
  const cgi = 'https://www.finances.gov.ma/Publication/dgi/2025/CGI-2026-FR.pdf';
  const circular = 'https://www.finances.gov.ma/Publication/dgi/2026/NC737LF2026.pdf';
  const labour = 'https://adala.justice.gov.ma/api/uploads/2024/04/30/code%20du%20travail-1714463246806.pdf';
  const smig = 'https://fr.hespress.com/454613-salaire-minimum-lexecutif-acte-une-hausse-de-5-en-2026-dans-lagricole-et-le-non-agricole.html';
  const plan = 'https://github.com/mrdata007/mosaid/blob/b04adcafaf5658320350d3a3ac3b0e4b23f9815f/docs/superpowers/specs/2026-11-30-payroll-architecture.md';
  const cnssDays = 'https://easy-pointages.ma/guide-damancom-cnss';
  const plafonds = 'https://github.com/mrdata007/mosaid/blob/main/docs/reviews/arrete-1314-25-plafonds-v2-ali.md';
  const sourceDates: Record<string, string> = {
    [cleiss]: '2024-01-01', [cgi]: '2026-01-05', [circular]: '2026-02-27', [labour]: '2011-10-26',
    [smig]: '2025-12-18', [cnssDays]: '2026-11-30', [plan]: '2026-11-30', [plafonds]: '2026-12-01',
  };
  const expected: Record<string, [string, string, object]> = {
    cnss_short_term: [cleiss, 'secondary', { employee_bp: 52, employer_bp: 105, ipe_employee_bp: 19, ipe_employer_bp: 38 }],
    cnss_long_term: [cleiss, 'secondary', { employee_bp: 396, employer_bp: 793 }],
    cnss_capped: [cleiss, 'secondary', { employee_bp: 448, employer_bp: 898, monthly_ceiling_centimes: 600000 }],
    family_allowances: [cleiss, 'secondary', { employer_bp: 640 }],
    amo: [cleiss, 'secondary', { employee_bp: 226, employer_bp: 411, employer_base_bp: 226, solidarity_bp: 185 }],
    tfp: [cleiss, 'secondary', { employer_bp: 160 }],
    ir_brackets: [cgi, 'confirmed', { bands: [
      { up_to_centimes: 4000000, rate_bp: 0, deduction_centimes: 0 },
      { up_to_centimes: 6000000, rate_bp: 1000, deduction_centimes: 400000 },
      { up_to_centimes: 8000000, rate_bp: 2000, deduction_centimes: 1000000 },
      { up_to_centimes: 10000000, rate_bp: 3000, deduction_centimes: 1800000 },
      { up_to_centimes: 18000000, rate_bp: 3400, deduction_centimes: 2200000 },
      { up_to_centimes: null, rate_bp: 3700, deduction_centimes: 2740000 },
    ] }],
    professional_expenses: [cgi, 'confirmed', {
      annual_threshold_centimes: 7800000, lower_income_bp: 3500, higher_income_bp: 2500, annual_cap_centimes: 3500000,
    }],
    deductible_contributions: [cgi, 'confirmed', { employee_cnss: true, employee_amo: true, qualifying_retirement: true }],
    family_reduction: [cgi, 'confirmed', {
      annual_per_person_centimes: 60000, annual_cap_centimes: 360000, maximum_people: 6,
      child_max_age: 27, qualifying_disability_waives_age_limit: true, child_annual_income_limit_centimes: 4000000, effective_months_after_change: 1,
    }],
    cimr_deduction: [circular, 'confirmed', { net_taxable_salary_cap_bp: 5000 }],
    seniority: [labour, 'confirmed', { bands: [
      { years: 2, rate_bp: 500 }, { years: 5, rate_bp: 1000 }, { years: 12, rate_bp: 1500 },
      { years: 20, rate_bp: 2000 }, { years: 25, rate_bp: 2500 },
    ] }],
    overtime: [labour, 'confirmed', {
      day_start_hour: 6, night_start_hour: 21, day_bp: 2500, night_bp: 5000, rest_day_bp: 5000, rest_night_bp: 10000,
    }],
    working_time: [labour, 'confirmed', { annual_hours: 2288, weekly_hours: 44 }],
    monthly_hours: [cleiss, 'secondary', { hours: 191 }],
    smig: [smig, 'secondary', { hourly_centimes: 1792 }],
    ir_remittance: [cgi, 'confirmed', { months_after_payment: 1 }],
    annual_declaration: [cgi, 'confirmed', { before_month: 3, before_day: 1 }],
    ir_payment_rounding: [cgi, 'confirmed', { base_round_up_centimes: 1000, remittance_round_up_centimes: 100, monthly_payslip_application: 'unconfirmed' }],
    pay_book_retention: [labour, 'confirmed', { minimum_years: 2 }],
    pay_frequency: [labour, 'confirmed', { workers_min_per_month: 2, workers_max_interval_days: 16, employees_min_per_month: 1 }],
    declared_days_warning: [cnssDays, 'unconfirmed', { monthly_days: 26 }],
    // 0968 (2026-11-30 research §1, D1/E4, E5, C9): Code du travail arts. 238 and 217-226, read in the research only.
    cnss_hourly_days: [labour, 'secondary', { monthly_hours: 191, monthly_days: 26 }],
    public_holidays: [labour, 'secondary', { worked_majoration_bp: 10000, previous_month_min_days: 13 }],
    // W4-4 (1030): CGI 2026 art. 58-II-C and 73-II-G-1°, people who are not staff (the flat 30 % withholding).
    occasional_withholding: [cgi, 'confirmed', {
      rate_bp: 3000, base: 'gross_without_deduction', liberatory: false, articles: 'CGI art. 58-II-C, art. 73-II-G-1°',
    }],
    // 1175 (Ali 2026-12-02): the exempt allowance ceilings of arrêté 1314-25 as settled by Ali, unsigned.
    exempt_allowances: [plafonds, 'secondary', {
      panier: { ir_daily_smig_hours: 2, cnss_daily_smig_hours: 2 },
      transport: { ir_monthly_ceiling_centimes: 50000, cnss_monthly_ceiling_centimes: 50000 },
      representation: { ir_base_salary_bp: 1000, cnss_base_salary_bp: 1000 },
      legal_source: 'Arrêté 1314-25 (BO 7443) art. 3, 9, 12; DGI note de service 16/2017 (panier, IR)',
    }],
    calculation_defaults: [plan, 'house_default', {
      ir_rounding: 'centime', annualize_month: true, line_rounding: 'half_away_from_zero',
      hours_per_day: 8, absence_divisor_days: 26, declared_half_days: 'round_up',
    }],
  };
  const rows = await t.asAdmin((q) => q<{
    code: string; value: Record<string, unknown>; source_url: string; source_date: string; valid_from: string; valid_to: string | null; unsigned: boolean;
  }>(`SELECT code, value, source_url, source_date::text, valid_from::text, valid_to::text,
           num_nonnulls(verified_by, verified_at, verified_doc) = 0 AS unsigned
      FROM public.legal_parameters WHERE valid_from < '2027-01-01' ORDER BY code`)); // 2027 rows: payroll-lf2027.test.ts
  const [chequeWords, ...payrollRows] = rows;
  expect(chequeWords).toEqual({
    code: 'cheque_words_ar_confirmed', value: { speller: '0990' }, valid_from: '2026-12-01', valid_to: null,
    source_url: 'https://github.com/mrdata007/mosaid/blob/main/docs/reviews/cheque-mots-arabe-echantillon.md',
    source_date: '2026-12-01', unsigned: true,
  });
  expect(payrollRows.map((r) => r.code)).toEqual(Object.keys(expected).map((name) => 'payroll.' + name).sort());
  for (const row of payrollRows) {
    const [url, sourceStatus, value] = expected[row.code.slice('payroll.'.length)]!;
    expect(row).toMatchObject({
      source_url: url, source_date: sourceDates[url], valid_from: '2026-01-01', valid_to: '2026-12-31', unsigned: true,
    });
    expect(row.value).toEqual({ ...value, source_status: sourceStatus });
  }
  // No rate carries an accountant's signature; 1640 opened them by the owner's decision (payroll-open.test.ts).
  expect(await t.asAdmin((q) => q("SELECT 1 FROM public.legal_parameter_signoffs WHERE kind = 'accountant'"))).toEqual([]);
  await expect(asApp("SELECT * FROM app.legal_parameter('payroll.ir_brackets', '2028-01-01')")).rejects.toThrow('parameter_missing');
});

it('returns the row in force for the requested date', async () => {
  const laterValue = { test: true, units: 2 };
  await insert(code, '2026-01-01', '2026-06-30', true);
  await insert(code, '2026-07-01', null, false, laterValue);

  for (const [on, validFrom, signed, value] of [
    ['2026-03-15', '2026-01-01', true, fixture.value],
    ['2026-06-30', '2026-01-01', true, fixture.value],
    ['2026-07-01', '2026-07-01', false, laterValue],
    ['2026-09-01', '2026-07-01', false, laterValue],
  ] as const) {
    await expect(
      asApp('SELECT valid_from::text, value, verified_at IS NOT NULL AS signed FROM app.legal_parameter($1, $2)', [code, on]),
    ).resolves.toEqual([{ valid_from: validFrom, value, signed }]);
  }
  await expect(asApp('SELECT value FROM app.legal_parameter_verified($1, $2)', [code, '2026-03-15'])).resolves.toEqual([
    { value: fixture.value },
  ]);
  await expect(asApp('SELECT * FROM app.legal_parameter_verified($1, $2)', [code, '2026-09-01'])).rejects.toThrow('rate_unverified');
  for (const reader of ['legal_parameter', 'legal_parameter_verified']) {
    await expect(asApp(`SELECT * FROM app.${reader}($1, $2)`, [code, '2025-12-31'])).rejects.toThrow('parameter_missing');
  }
});

it('rejects a shared boundary day and permits the same dates for another code', async () => {
  const otherCode = 'test_legal_overlap';
  await insert(otherCode, '2026-06-01', '2026-06-30', false);
  await expect(insert(otherCode, '2026-06-30', '2026-07-01', false)).rejects.toMatchObject({ code: '23P01' });
  await expect(insert('test_legal_independent', '2026-06-30', '2026-07-01', false)).resolves.toBeDefined();
});

it('blocks app writes and blocks even the administrator from changing or removing rows', async () => {
  await insert('test_legal_immutable', '2026-01-01', null, false);
  const fakeInsert = `INSERT INTO public.legal_parameters (code, valid_from, value, source_url, source_date)
                      VALUES ('test_unauthorized', '2026-01-01', '{"test":true}', 'https://example.invalid', '2026-01-01')`;
  const mutations = [
    "UPDATE public.legal_parameters SET verified_at = now() WHERE code = 'test_legal_immutable'",
    "DELETE FROM public.legal_parameters WHERE code = 'test_legal_immutable'",
    'TRUNCATE public.legal_parameters CASCADE',
  ];
  for (const sql of [fakeInsert, 'TRUNCATE public.legal_parameters', ...mutations]) {
    await expect(asApp(sql)).rejects.toMatchObject({ code: '42501' });
  }
  await expect(
    asApp(`SELECT app.admin_set_legal_parameter('test_unauthorized', '2026-01-01', NULL,
           '{"test":true}', 'https://example.invalid', '2026-01-01', NULL, NULL, NULL)`),
  ).rejects.toMatchObject({ code: '42501' });
  for (const sql of mutations) {
    await expect(t.asAdmin((q) => q(sql))).rejects.toThrow('immutable_row');
  }
  // PostgreSQL checks 0951's referencing table before firing the 0260 BEFORE TRUNCATE trigger.
  await expect(t.asAdmin((q) => q('TRUNCATE public.legal_parameters'))).rejects.toMatchObject({ code: '0A000' });
});

it('binds a signature to one immutable rate and period, and keeps both lookup functions consistent', async () => {
  const signoffCode = 'test_signoff_period';
  await insert(signoffCode, '2026-01-01', '2026-06-30', false);
  await insert(signoffCode, '2026-07-01', null, false);
  const sign = (from: string, doc: string) => t.asAdmin((q) => q(
    "SELECT app.admin_verify_legal_parameter($1, $2, 'Test accountant', '2026-07-15T12:00Z', $3)", [signoffCode, from, doc],
  ));
  await expect(sign('2026-03-01', 'test-review')).rejects.toThrow('parameter_missing');
  await sign('2026-01-01', 'test-review');
  await sign('2026-01-01', 'test-review');
  await expect(sign('2026-01-01', 'different-review')).rejects.toThrow('parameter_already_verified');
  for (const reader of ['legal_parameter', 'legal_parameter_verified']) {
    await expect(asApp(`SELECT value, verified_by, verified_doc FROM app.${reader}($1, '2026-06-30')`, [signoffCode]))
      .resolves.toEqual([{ value: fixture.value, verified_by: 'Test accountant', verified_doc: 'test-review' }]);
  }
  await expect(asApp("SELECT * FROM app.legal_parameter_verified($1, '2026-07-01')", [signoffCode])).rejects.toThrow('rate_unverified');
  expect(await t.asAdmin((q) => q('SELECT verified_at FROM public.legal_parameters WHERE code = $1', [signoffCode])))
    .toEqual([{ verified_at: null }, { verified_at: null }]);
  expect(await t.asAdmin((q) => q('SELECT count(*)::int AS n FROM public.legal_parameter_signoffs WHERE code = $1', [signoffCode])))
    .toEqual([{ n: 1 }]);
});

it('keeps the original signed rate authoritative and its supporting evidence immutable', async () => {
  const signed = 'test_original_signature';
  await insert(signed, '2026-01-01', null, true);
  const sign = (signer: string) => t.asAdmin((q) => q(
    "SELECT app.admin_verify_legal_parameter($1, '2026-01-01', $2, '2026-01-15T12:00Z', 'test-signed-document')", [signed, signer],
  ));
  await sign('Expert-comptable fictif');
  await expect(sign('Different signer')).rejects.toThrow('parameter_already_verified');
  expect(await t.asAdmin((q) => q('SELECT code FROM public.legal_parameter_signoffs WHERE code = $1', [signed]))).toEqual([]);
});

it('allows only the admin entry point to attest and prevents changing or erasing an attestation', async () => {
  const key = 'test_signoff_protection';
  await insert(key, '2026-01-01', null, false);
  const sign = "SELECT app.admin_verify_legal_parameter($1, '2026-01-01', 'Test accountant', '2026-01-02T00:00Z', 'test-doc')";
  await expect(asApp(sign, [key])).rejects.toMatchObject({ code: '42501' });
  await expect(t.asAdmin((q) => q("SELECT app.admin_verify_legal_parameter($1, '2026-01-01', ' ', now(), 'test-doc')", [key])))
    .rejects.toMatchObject({ code: '23514' });
  await t.asAdmin((q) => q(sign, [key]));
  const mutations = [
    "UPDATE public.legal_parameter_signoffs SET verified_doc = 'different' WHERE code = 'test_signoff_protection'",
    "DELETE FROM public.legal_parameter_signoffs WHERE code = 'test_signoff_protection'",
    'TRUNCATE public.legal_parameter_signoffs',
  ];
  for (const sql of mutations) {
    await expect(asApp(sql)).rejects.toMatchObject({ code: '42501' });
    await expect(t.asAdmin((q) => q(sql))).rejects.toThrow('immutable_row');
  }
  await expect(asApp('SELECT * FROM public.legal_parameter_signoffs')).rejects.toMatchObject({ code: '42501' });
  await expect(asApp("INSERT INTO public.legal_parameter_signoffs VALUES ($1, '2026-01-01', 'Person', now(), 'doc')", [key]))
    .rejects.toMatchObject({ code: '42501' });
  const protection = await t.asAdmin((q) => q(`
    SELECT c.relrowsecurity AND c.relforcerowsecurity AS forced, c.relowner = 'app_owner'::regrole AS owned,
           p.polroles = ARRAY['app_owner'::regrole::oid] AS only_owner_policy
      FROM pg_class c JOIN pg_policy p ON p.polrelid = c.oid
     WHERE c.oid = 'public.legal_parameter_signoffs'::regclass`));
  expect(protection).toEqual([{ forced: true, owned: true, only_owner_policy: true }]);
  const appGrants = await t.asAdmin((q) => q(`
    SELECT rolname FROM pg_roles WHERE rolname IN ('app_user', 'app_auth', 'app_staff') AND
      (has_table_privilege(oid, 'public.legal_parameter_signoffs', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') OR
       has_function_privilege(oid, 'app.admin_verify_legal_parameter(text,date,text,timestamptz,text)', 'EXECUTE'))`));
  expect(appGrants).toEqual([]);
});

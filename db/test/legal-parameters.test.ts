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

it('ships no values and returns the row in force for the requested date', async () => {
  expect(await t.asAdmin((q) => q('SELECT code FROM public.legal_parameters'))).toEqual([]);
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
    'TRUNCATE public.legal_parameters',
  ];
  for (const sql of [fakeInsert, ...mutations]) {
    await expect(asApp(sql)).rejects.toMatchObject({ code: '42501' });
  }
  await expect(
    asApp(`SELECT app.admin_set_legal_parameter('test_unauthorized', '2026-01-01', NULL,
           '{"test":true}', 'https://example.invalid', '2026-01-01', NULL, NULL, NULL)`),
  ).rejects.toMatchObject({ code: '42501' });
  for (const sql of mutations) {
    await expect(t.asAdmin((q) => q(sql))).rejects.toThrow('immutable_row');
  }
});

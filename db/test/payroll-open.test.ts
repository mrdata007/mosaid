// 1640: payroll opened by the owner's decision, without an accountant. The record never says an accountant signed.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
let company: SeededCompany;
beforeAll(async () => {
  t = await createTestDb();
  company = await seedCompany(t, 'Essai ouverture paie');
});
afterAll(async () => {
  await t?.db.close();
});

const asApp = <T>(sql: string, params?: unknown[]) =>
  t.asUser({ userId: company.userIds.worker, companyId: company.companyId }, (q) => q<T>(sql, params));

it('opens every payroll rate of 2026 and 2027 as the owner\'s decision, and nothing else', async () => {
  const closed = await t.asAdmin((q) => q<{ code: string }>(
    `SELECT p.code FROM legal_parameters p WHERE NOT EXISTS (
       SELECT 1 FROM legal_parameter_signoffs s WHERE s.code = p.code AND s.valid_from = p.valid_from)`));
  expect(closed).toEqual([{ code: 'cheque_words_ar_confirmed' }]);
  const evidence = await t.asAdmin((q) => q(
    `SELECT DISTINCT kind, verified_by, verified_doc FROM legal_parameter_signoffs`));
  expect(evidence).toEqual([{
    kind: 'owner_decision', verified_by: 'Propriétaire de Mosaid (pas un expert-comptable)',
    verified_doc: expect.stringContaining('Taux non contrôlés par un expert-comptable'),
  }]);
  for (const day of ['2026-12-31', '2027-01-31']) {
    await expect(asApp("SELECT verified_by FROM app.legal_parameter_verified('payroll.amo', $1)", [day]))
      .resolves.toEqual([{ verified_by: 'Propriétaire de Mosaid (pas un expert-comptable)' }]);
  }
});

it('a rate added later stays closed until it has its own evidence', async () => {
  await t.asAdmin((q) => q(`SELECT app.admin_set_legal_parameter('payroll.amo', '2028-01-01', '2028-12-31', '{"employee_bp":226}',
    'https://example.invalid/2028', '2028-01-01', NULL, NULL, NULL)`));
  await expect(asApp("SELECT * FROM app.legal_parameter_verified('payroll.amo', '2028-01-31')")).rejects.toThrow('rate_unverified');
});

it('a real accountant can still sign later: recorded beside the decision, and it wins', async () => {
  const sign = (by: string) => t.asAdmin((q) => q(
    "SELECT app.admin_verify_legal_parameter('payroll.amo', '2027-01-01', $1, '2027-02-01T09:00:00Z', 'Lettre fictive')", [by]));
  await sign('Comptable fictif');
  await sign('Comptable fictif');
  await expect(sign('Autre comptable')).rejects.toThrow('parameter_already_verified');
  await expect(asApp("SELECT verified_by FROM app.legal_parameter_verified('payroll.amo', '2027-01-31')"))
    .resolves.toEqual([{ verified_by: 'Comptable fictif' }]);
  expect(await t.asAdmin((q) => q(
    "SELECT kind FROM legal_parameter_signoffs WHERE code = 'payroll.amo' AND valid_from = '2027-01-01' ORDER BY kind")))
    .toEqual([{ kind: 'accountant' }, { kind: 'owner_decision' }]);
});

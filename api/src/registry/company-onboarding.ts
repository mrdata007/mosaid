import { companyOnboardingGet, companySetOnboarding } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { ok } from '../rows.js';

export const COMPANY_ONBOARDING_ENTRIES = [
  registerOp(companyOnboardingGet, {
    sql: 'SELECT app.company_onboarding_get() AS v',
    params: () => [],
    guard: { permission: 'company.edit' },
    map: (rows) => rows[0]?.v as never,
  }),
  registerOp(companySetOnboarding, {
    sql: 'SELECT app.company_set_onboarding($1::jsonb) AS done',
    params: (input) => [JSON.stringify(input)],
    guard: { permission: 'company.edit' },
    map: ok,
  }),
];

import { companyLetterheadGet, companyLetterheadRemove, companyOnboardingGet, companySetOnboarding } from '@erp/contract';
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
  // 1605: any member prints with it; only company.edit changes it (set: the upload route, documents.letterhead_set)
  registerOp(companyLetterheadGet, {
    sql: "SELECT app.company_letterhead() ->> 'fileId' AS file_id",
    params: () => [],
    guard: 'member',
    map: (rows) => ({ fileId: (rows[0]?.file_id ?? null) as string | null }),
  }),
  registerOp(companyLetterheadRemove, {
    sql: 'SELECT app.company_set_letterhead(NULL) AS done',
    params: () => [],
    guard: { permission: 'company.edit' },
    map: ok,
  }),
];

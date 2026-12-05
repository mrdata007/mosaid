import { companyIndustryGet, companySetIndustry } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { ok } from '../rows.js';

export const COMPANY_INDUSTRY_ENTRIES = [
  // Any member of the company may read the owner's industry (later consumers); only company.edit may change it.
  registerOp(companyIndustryGet, {
    sql: 'SELECT app.company_industry_get() AS v',
    params: () => [],
    guard: 'member_no_shop',
    map: (rows) => rows[0]?.v as never,
  }),
  registerOp(companySetIndustry, {
    sql: 'SELECT app.company_set_industry($1::jsonb) AS done',
    params: (input) => [JSON.stringify({ industries: input.industries, primary: input.primary ?? null, detail: input.detail ?? null })],
    guard: { permission: 'company.edit' },
    map: ok,
  }),
];

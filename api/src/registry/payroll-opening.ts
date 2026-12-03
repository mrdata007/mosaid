// Payroll 1177-1179: the opening year to date of a mid-year start ("reprise des cumuls"). Every op name starts with
// "payroll.": the executor calls app.require_payroll_enabled() (AI wall + company switch) before the statement and every
// database function starts with app._payroll_guard. None is a model tool (api/test/payroll-ai-wall.test.ts). No PIN.
// The database checks every figure and the lock; these entries only rename keys.
import { payrollOpeningYtdList, payrollOpeningYtdNone, payrollOpeningYtdNoneAll, payrollOpeningYtdSet } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf } from '../rows.js';
import { camelDeep } from './payroll-dts.js';

const view = { permission: 'payroll.view' } as const;
const prepare = { permission: 'payroll.prepare' } as const;

/** The exempt amounts keep their codes (transport, panier, representation, other): never camel-cased. */
function row(v: Record<string, unknown>): unknown {
  const opening = v.opening as Record<string, unknown> | null;
  const out = camelDeep({ ...v, opening: opening ? { ...opening, exempt: undefined } : null }) as Record<string, unknown>;
  if (opening) (out.opening as Record<string, unknown>).exempt = opening.exempt ?? {};
  return out;
}

export const PAYROLL_OPENING_ENTRIES = [
  registerOp(payrollOpeningYtdList, {
    guard: view,
    sql: 'SELECT app.payroll_opening_ytd_list($1) AS v',
    params: (i) => [i.year],
    map: (rs) => ((rs[0]?.v ?? []) as Record<string, unknown>[]).map(row) as never,
  }),
  registerOp(payrollOpeningYtdSet, {
    guard: prepare,
    sql: 'SELECT app.payroll_opening_ytd_set_once($1, $2, $3, $4::jsonb)::text AS id',
    params: (i) => [i.clientEventId, i.employeeId, i.year, JSON.stringify({
      months_paid: i.figures.monthsPaid,
      gross_centimes: i.figures.grossCentimes,
      gross_taxable_centimes: i.figures.grossTaxableCentimes,
      frais_pro_centimes: i.figures.fraisProCentimes,
      net_taxable_centimes: i.figures.netTaxableCentimes,
      ir_centimes: i.figures.irCentimes,
      days_declared: i.figures.daysDeclared,
      family_annual_sum_centimes: i.figures.familyAnnualSumCentimes,
      exempt: i.figures.exempt,
      cnss_employee_centimes: i.figures.cnssEmployeeCentimes,
      amo_employee_centimes: i.figures.amoEmployeeCentimes,
      cimr_employee_centimes: i.figures.cimrEmployeeCentimes,
      insurance_employee_centimes: i.figures.insuranceEmployeeCentimes,
      note: i.note,
    })],
    map: idOf,
  }),
  registerOp(payrollOpeningYtdNone, {
    guard: prepare,
    sql: 'SELECT app.payroll_opening_ytd_none_once($1, $2, $3, $4)::text AS id',
    params: (i) => [i.clientEventId, i.employeeId, i.year, i.note],
    map: idOf,
  }),
  registerOp(payrollOpeningYtdNoneAll, {
    guard: prepare,
    sql: 'SELECT app.payroll_opening_ytd_none_all_once($1, $2, $3::uuid[], $4)::text AS id',
    params: (i) => [i.clientEventId, i.year, i.employeeIds, i.note],
    map: idOf,
  }),
] as const;

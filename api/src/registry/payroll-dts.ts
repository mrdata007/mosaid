// Payroll C11 (1110-1111): the annual salary declaration (DGI état 9421, Simpl-IR EDI v5.1). Every op name starts with
// "payroll.": the executor calls app.require_payroll_enabled() (AI wall + company switch) before the statement and every
// database function starts with app._payroll_guard. None is a model tool (api/test/payroll-ai-wall.test.ts). No PIN.
// Reads answer one jsonb value; the database computes every figure, these entries only rename keys.
import {
  defineOp,
  DtsFileBody,
  DtsYear,
  payrollDtsCommunes,
  payrollDtsDeclarant,
  payrollDtsDeclarantSet,
  payrollDtsIdentities,
  payrollDtsIdentitySet,
  payrollDtsYear,
  payrollIrRemittanceAdd,
  payrollIrRemittanceCancel,
  payrollIrRemittances,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf } from '../rows.js';

const view = { permission: 'payroll.view' } as const;
const prepare = { permission: 'payroll.prepare' } as const;
const declare = { permission: 'payroll.declare' } as const;

const camel = (k: string) => k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
/** snake_case keys -> camelCase, deeply (values untouched). */
export function camelDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(camelDeep);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [camel(k), camelDeep(x)]));
  return v;
}
const first = (rs: Record<string, unknown>[], key: string) => camelDeep(rs[0]?.[key]) as never;

export const PAYROLL_DTS_ENTRIES = [
  registerOp(payrollDtsCommunes, {
    guard: view,
    sql: 'SELECT app.payroll_dts_communes() AS v',
    params: () => [],
    map: (rs) => first(rs, 'v'),
  }),
  registerOp(payrollDtsDeclarant, {
    guard: view,
    sql: 'SELECT app.payroll_dts_declarant_get() AS v',
    params: () => [],
    map: (rs) => first(rs, 'v'),
  }),
  registerOp(payrollDtsDeclarantSet, {
    guard: declare,
    sql: 'SELECT app.payroll_dts_declarant_set_once($1, $2, $3, $4, $5, $6, $7)::text AS id',
    params: (i) => [i.clientEventId, i.communeCode, i.fax, i.ownerLastName, i.ownerFirstName, i.ownerIdDocType, i.ownerIdNumber],
    map: idOf,
  }),
  registerOp(payrollDtsIdentities, {
    guard: view,
    sql: 'SELECT app.payroll_dts_identities_list() AS v',
    params: () => [],
    map: (rs) => first(rs, 'v'),
  }),
  registerOp(payrollDtsIdentitySet, {
    guard: prepare,
    sql: 'SELECT app.payroll_dts_identity_set_once($1, $2, $3, $4, $5, $6, $7, $8)::text AS id',
    params: (i) => [i.clientEventId, i.employeeId, i.lastName, i.firstName, i.idDocType, i.taxId, i.pprNumber, i.employeeNumber],
    map: idOf,
  }),
  registerOp(payrollIrRemittances, {
    guard: view,
    sql: 'SELECT app.payroll_ir_remittances_list($1) AS v',
    params: (i) => [i.year],
    map: (rs) => first(rs, 'v'),
  }),
  registerOp(payrollIrRemittanceAdd, {
    guard: declare,
    sql: 'SELECT app.payroll_ir_remittance_add_once($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)::text AS id',
    params: (i) => [i.clientEventId, i.year, i.month, i.paidOn, i.principalCentimes, i.penaltyCentimes, i.majorationCentimes, i.means,
      i.reference, i.receiptNumber],
    map: idOf,
  }),
  registerOp(payrollIrRemittanceCancel, {
    guard: declare,
    sql: 'SELECT app.payroll_ir_remittance_cancel_once($1, $2)::text AS id',
    params: (i) => [i.clientEventId, i.remittanceId],
    map: idOf,
  }),
  registerOp(payrollDtsYear, {
    guard: declare,
    sql: 'SELECT app.payroll_dts_year($1) AS v',
    params: (i) => [i.year],
    map: (rs) => first(rs, 'v'),
  }),
] as const;

/**
 * The file route's read (POST /v1/payroll/dts/file, never /v1/op): the year, and when nothing is missing one row of
 * payroll_dts_exports (who, when, year, format, people counts) written in the same transaction (Fable review #261).
 */
export const payrollDtsFile = defineOp({
  name: 'payroll.dts_file',
  input: DtsFileBody,
  output: DtsYear,
});

export const PAYROLL_DTS_INTERNAL_ENTRIES = [
  registerOp(payrollDtsFile, {
    guard: declare,
    sql: 'SELECT app.payroll_dts_file($1, $2) AS v',
    params: (i) => [i.year, i.format],
    map: (rs) => first(rs, 'v'),
  }),
] as const;

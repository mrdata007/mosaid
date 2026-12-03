// CNSS e-BDS (1120): what the BDS file is built from (public read, payroll.view); the préétabli import (payroll.prepare)
// and the record of each file handed out (payroll.view) are INTERNAL: only the upload route (1 MiB body, the sha256 of
// the original bytes) and the download route call them. Payroll ops (prefix "payroll."): the executor calls
// app.require_payroll_enabled() (AI wall + company switch) before the statement and every database function starts
// with app._payroll_guard. Never a model tool (api/test/payroll-ai-wall.test.ts). The read answers one jsonb value.
import { payrollCnssBdsRecord, payrollCnssMonth, payrollCnssPreetabliImport } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, int, isoOrNull, str, strOrNull } from '../rows.js';

type Json = Record<string, unknown>;
const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);

export const PAYROLL_CNSS_ENTRIES = [
  registerOp(payrollCnssMonth, {
    guard: { permission: 'payroll.view' },
    sql: 'SELECT app.payroll_cnss_month($1, $2) AS month',
    params: (i) => [i.year, i.month],
    map: (rs) => {
      const m = (rs[0]?.month ?? {}) as Json;
      const pre = m.preetabli as Json | null | undefined;
      const posted = (m.posted ?? {}) as Json;
      return {
        year: int(m.year),
        month: int(m.month),
        companyAffiliate: strOrNull(m.company_affiliate),
        preetabli: pre ? {
          id: str(pre.id), fileName: str(pre.file_name), uploadedAt: isoOrNull(pre.uploaded_at) ?? '', transferId: str(pre.transfer_id),
          dueDate: str(pre.due_date), lines: list(pre.lines).map(String),
        } : null,
        people: list(m.people).map((p) => ({
          employeeId: str(p.employee_id), name: str(p.name), cnssNumber: strOrNull(p.cnss_number), leftOn: strOrNull(p.left_on),
          payslips: int(p.payslips), subject: p.subject !== false, days: int(p.days), realCentimes: int(p.real_centimes),
          cappedCentimes: int(p.capped_centimes),
        })),
        postedRuns: int(m.posted_runs),
        openRuns: int(m.open_runs),
        posted: {
          payslips: int(posted.payslips), days: int(posted.days), realCentimes: int(posted.real_centimes),
          cappedCentimes: int(posted.capped_centimes),
        },
        ceilingCentimes: m.ceiling_centimes === null || m.ceiling_centimes === undefined ? null : int(m.ceiling_centimes),
      };
    },
  }),
] as const;

export const PAYROLL_CNSS_INTERNAL_ENTRIES = [
  registerOp(payrollCnssPreetabliImport, {
    guard: { permission: 'payroll.prepare' },
    sql: 'SELECT app.payroll_cnss_preetabli_import_once($1, $2, $3, $4, $5, $6::text[])::text AS id',
    params: (i) => [i.clientEventId, i.year, i.month, i.fileName, i.fileSha256, i.lines],
    map: idOf,
  }),
  registerOp(payrollCnssBdsRecord, {
    guard: { permission: 'payroll.view' },
    sql: 'SELECT app.payroll_cnss_bds_record($1, $2, $3, $4, $5, $6)::text AS id',
    params: (i) => [i.year, i.month, i.preetabliId, i.fileName, i.fileSha256, i.bytes],
    map: idOf,
  }),
] as const;

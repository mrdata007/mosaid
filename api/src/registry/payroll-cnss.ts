// CNSS e-BDS (1120): the month's préétabli (import, payroll.prepare) and what the BDS file is built from (read,
// payroll.view). Payroll ops (prefix "payroll."): the executor calls app.require_payroll_enabled() (AI wall + company
// switch) before the statement and both database functions start with app._payroll_guard. Never a model tool
// (api/test/payroll-ai-wall.test.ts). The read answers one jsonb value (no top-level bigint column).
import { payrollCnssMonth, payrollCnssPreetabliImport } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, int, isoOrNull, str, strOrNull } from '../rows.js';

type Json = Record<string, unknown>;
const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);

export const PAYROLL_CNSS_ENTRIES = [
  registerOp(payrollCnssPreetabliImport, {
    guard: { permission: 'payroll.prepare' },
    sql: 'SELECT app.payroll_cnss_preetabli_import_once($1, $2, $3, $4, $5::text[])::text AS id',
    params: (i) => [i.clientEventId, i.year, i.month, i.fileName, i.lines],
    map: idOf,
  }),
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

// Payroll C2 (0952-0954): pay settings, rubrics, an employee's pay terms and pay facts, the sealed RIB.
// Every op name starts with "payroll.": the executor calls app.require_payroll_enabled() (AI wall + company
// switch) before the statement, and every database function starts with app._payroll_guard. None of these
// ops is a model tool (api/test/payroll-ai-wall.test.ts). Only payroll.rib_set asks for the PIN.
import { createHmac, hkdfSync, randomUUID } from 'node:crypto';
import {
  payrollEmployeeProfile,
  payrollPayFactsSet,
  payrollPayTermsSet,
  payrollRibSet,
  payrollRubricsList,
  payrollSettingsList,
  payrollSettingsSet,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import { encryptStream, newDataKey, unwrapKey, wrapKey } from '../files/crypto.js';
import { registerOp, type OpPreparation } from '../op-registry.js';
import { bool, idOf, int, iso, str, strOrNull } from '../rows.js';

const view = { permission: 'payroll.view' } as const;
const prepare = { permission: 'payroll.prepare' } as const;
const intOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const day = (v: unknown): string => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const dayOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : day(v));

/** Same envelope and key lifecycle as the company bank RIB (registry/bank-accounts.ts), its own context. */
async function sealEmployeeRib(
  { conn, companyId, filesMasterKey }: OpPreparation,
  employeeId: string,
  eventId: string,
  rib: string,
): Promise<[string, Buffer, string, string]> {
  if (!filesMasterKey) {
    // Rights first, so a caller without them is never told about the server's configuration.
    const [r] = await conn.query<{ ok: boolean }>("SELECT app.has_permission('payroll.prepare') AS ok");
    if (r?.ok !== true) throw new ApiError(403, 'forbidden_role');
    throw new ApiError(500, 'internal');
  }
  const candidateId = randomUUID();
  const candidate = newDataKey();
  let candidateWrapped: string;
  try {
    candidateWrapped = wrapKey(filesMasterKey, companyId, candidateId, candidate);
  } finally {
    candidate.fill(0);
  }
  const [stored] = await conn.query<{ key_id: string; wrapped_key: string; company_id: string }>(
    'SELECT key_id::text, wrapped_key, company_id::text FROM app.payroll_rib_key($1, $2)',
    [candidateId, candidateWrapped],
  );
  if (!stored || stored.company_id !== companyId) throw new ApiError(500, 'internal');
  const dataKey = unwrapKey(filesMasterKey, companyId, stored.key_id, stored.wrapped_key);
  const plain = Buffer.from(rib, 'utf8');
  try {
    const context = ['mosaid-employee-rib-v1', companyId, employeeId].join(':');
    const chunks: Buffer[] = [];
    for await (const part of encryptStream((async function* () { yield plain; })(), dataKey, context)) chunks.push(part);
    // Keyed to the master and scoped to company / event: fresh ciphertext never changes the retry identity.
    const replayKey = Buffer.from(hkdfSync('sha256', filesMasterKey.key, Buffer.alloc(0), Buffer.from('mosaid-employee-rib-event-v1'), 32));
    try {
      const digest = createHmac('sha256', replayKey).update([companyId, eventId, employeeId, rib].join(':')).digest('hex');
      return [stored.key_id, Buffer.concat(chunks), rib.slice(-4), digest];
    } finally {
      replayKey.fill(0);
    }
  } finally {
    plain.fill(0);
    dataKey.fill(0);
  }
}

type Json = Record<string, unknown>;
const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);

export const PAYROLL_ENTRIES = [
  registerOp(payrollSettingsList, {
    guard: view,
    sql: `SELECT id::text, valid_from::text, monthly_hours::text, hours_per_day::text, absence_divisor_days, ir_rounding,
                 amo_solidarity_only, cimr_employee_bp, cimr_employer_bp, work_accident_bp, salary_bank_account_id::text, updated_at
            FROM app.payroll_settings_list()`,
    params: () => [],
    map: (rs) => rs.map((r) => ({
      id: str(r.id), validFrom: day(r.valid_from), monthlyHours: strOrNull(r.monthly_hours), hoursPerDay: strOrNull(r.hours_per_day),
      absenceDivisorDays: intOrNull(r.absence_divisor_days), irRounding: strOrNull(r.ir_rounding) as never,
      amoSolidarityOnly: bool(r.amo_solidarity_only), cimrEmployeeBp: intOrNull(r.cimr_employee_bp),
      cimrEmployerBp: intOrNull(r.cimr_employer_bp), workAccidentBp: intOrNull(r.work_accident_bp),
      salaryBankAccountId: strOrNull(r.salary_bank_account_id), updatedAt: iso(r.updated_at),
    })),
  }),
  registerOp(payrollSettingsSet, {
    guard: prepare,
    sql: 'SELECT app.payroll_settings_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)::text AS id',
    params: (i) => [i.clientEventId, i.validFrom, i.monthlyHours, i.hoursPerDay, i.absenceDivisorDays, i.irRounding,
      i.amoSolidarityOnly, i.cimrEmployeeBp, i.cimrEmployerBp, i.workAccidentBp, i.salaryBankAccountId],
    map: idOf,
  }),
  registerOp(payrollRubricsList, {
    guard: view,
    sql: `SELECT id::text, code, label_fr, label_ar, kind, in_cnss_base, in_ir_base, in_seniority_base, ledger_key, system, active
            FROM app.pay_rubrics_list()`,
    params: () => [],
    map: (rs) => rs.map((r) => ({
      id: str(r.id), code: str(r.code), labelFr: str(r.label_fr), labelAr: str(r.label_ar), kind: str(r.kind) as never,
      inCnssBase: bool(r.in_cnss_base), inIrBase: bool(r.in_ir_base), inSeniorityBase: bool(r.in_seniority_base),
      ledgerKey: strOrNull(r.ledger_key), system: bool(r.system), active: bool(r.active),
    })),
  }),
  registerOp(payrollEmployeeProfile, {
    guard: view,
    sql: 'SELECT app.employee_pay_profile($1) AS profile',
    params: (i) => [i.employeeId],
    map: (rs) => {
      const p = (rs[0]?.profile ?? {}) as Json;
      return {
        terms: list(p.terms).map((t) => ({
          id: str(t.id), validFrom: day(t.valid_from), payBasis: str(t.pay_basis) as never, amountCentimes: int(t.amount_centimes),
          timeSource: str(t.time_source) as never, seniorityStart: dayOrNull(t.seniority_start), cimrMember: bool(t.cimr_member),
          contractKind: str(t.contract_kind) as never,
        })),
        facts: list(p.facts).map((f) => ({
          id: str(f.id), validFrom: day(f.valid_from), dependents: int(f.dependents), maritalStatus: strOrNull(f.marital_status) as never,
          address: strOrNull(f.address), payMethod: str(f.pay_method) as never, ribLast4: strOrNull(f.rib_last4),
          ribChangedAt: f.rib_changed_at === null || f.rib_changed_at === undefined ? null : iso(f.rib_changed_at),
        })),
      };
    },
  }),
  registerOp(payrollPayTermsSet, {
    guard: prepare,
    sql: 'SELECT app.employee_pay_terms_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9)::text AS id',
    params: (i) => [i.clientEventId, i.employeeId, i.validFrom, i.payBasis, i.amountCentimes, i.timeSource, i.seniorityStart,
      i.cimrMember, i.contractKind],
    map: idOf,
  }),
  registerOp(payrollPayFactsSet, {
    guard: prepare,
    sql: 'SELECT app.employee_pay_facts_set_once($1, $2, $3, $4, $5, $6, $7)::text AS id',
    params: (i) => [i.clientEventId, i.employeeId, i.validFrom, i.dependents, i.maritalStatus, i.address || null, i.payMethod],
    map: idOf,
  }),
  registerOp(payrollRibSet, {
    guard: prepare,
    sql: 'SELECT app.employee_rib_set_once($1, $2, $3, $4, $5, $6)::text AS id',
    async prepare(input, ctx) {
      const sealed = await sealEmployeeRib(ctx, input.employeeId, input.clientEventId, input.rib);
      return [input.clientEventId, input.employeeId, ...sealed];
    },
    map: idOf,
  }),
] as const;

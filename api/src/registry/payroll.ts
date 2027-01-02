// Payroll C2 (0952-0954): pay settings, rubrics, an employee's pay terms and pay facts, the sealed RIB.
// Every op name starts with "payroll.": the executor calls app.require_payroll_enabled() (AI wall + company
// switch) before the statement, and every database function starts with app._payroll_guard. None of these
// ops is a model tool (api/test/payroll-ai-wall.test.ts). The PIN: payroll.rib_set, payroll.run_post, payroll.run_reverse,
// payroll.transfer_batch_void (1171), payroll.run_payment_cancel (1641).
import { createHmac, hkdfSync, randomUUID } from 'node:crypto';
import {
  defineOp,
  payrollAdvanceGet,
  payrollAdvanceGive,
  payrollAdvancesList,
  payrollEmployeeProfile,
  payrollPayFactsSet,
  PAYSLIP_PDF_LAYOUT,
  WageSettlement,
  payrollPaymentSources,
  payrollPayslipPrint,
  payrollPayslipsList,
  payrollPayTermsSet,
  payrollRibSet,
  payrollRubricsList,
  payrollRunCancel,
  payrollRunCheck,
  payrollRunCompute,
  payrollRunFill,
  payrollRunGet,
  payrollRunOpen,
  payrollRunPay,
  payrollRunPaymentCancel,
  payrollRunPaymentsList,
  payrollRunPost,
  payrollRunReverse,
  payrollRunsList,
  payrollSettingsList,
  payrollSettingsSet,
  payrollTransferBatchesList,
  payrollTransferBatchVoid,
  z,
  type PayRunTyped,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import { encryptStream, newDataKey, unwrapKey, wrapKey } from '../files/crypto.js';
import { registerOp, type OpPreparation } from '../op-registry.js';
import { bool, idOf, int, iso, isoOrNull, snakeKeys, str, strOrNull } from '../rows.js';

const view = { permission: 'payroll.view' } as const;
const prepare = { permission: 'payroll.prepare' } as const;
const pay = { permission: 'payroll.pay' } as const;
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

// ---- C4 pay runs: typed input camelCase <-> the snake_case object the database stores ----
type Typed = z.output<typeof PayRunTyped>;
const camel = (k: string) => k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const lineToDb = (l: { amountCentimes: number } & Json) => snakeKeys(l);

function typedToDb(t: Typed): Json {
  const out = snakeKeys({ ...t, overtimeMinutes: undefined, variables: undefined, refunds: undefined, deductions: undefined,
    advances: undefined });
  if (t.overtimeMinutes) out.overtime_minutes = snakeKeys(t.overtimeMinutes);
  for (const k of ['variables', 'refunds', 'deductions', 'advances'] as const) if (t[k]) out[k] = t[k]!.map((l) => lineToDb(l));
  return out;
}

function camelKeys(o: Json): Json {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [camel(k), v]));
}

function typedFromDb(o: unknown): Typed {
  const t = camelKeys((o ?? {}) as Json);
  if (t.overtimeMinutes) t.overtimeMinutes = camelKeys(t.overtimeMinutes as Json);
  for (const k of ['variables', 'refunds', 'deductions', 'advances']) if (Array.isArray(t[k])) t[k] = (t[k] as Json[]).map(camelKeys);
  return t as Typed;
}

const lineOf = (l: Json) => ({
  rubric: str(l.rubric), kind: str(l.kind), quantity: l.quantity === null || l.quantity === undefined ? null : Number(l.quantity),
  unit: strOrNull(l.unit), baseCentimes: l.base_centimes === null || l.base_centimes === undefined ? null : int(l.base_centimes),
  rateBp: l.rate_bp === null || l.rate_bp === undefined ? null : Number(l.rate_bp), gainCentimes: int(l.gain_centimes),
  deductionCentimes: int(l.deduction_centimes), employerCentimes: int(l.employer_centimes), position: int(l.position),
});
const warningOf = (w: Json) => ({ code: str(w.code), blocking: bool(w.blocking), ...(w.detail === undefined ? {} : { detail: w.detail }) });
const objOrNull = (v: unknown): Json | null => (v && typeof v === 'object' ? (v as Json) : null);

const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const numbers = (o: unknown): Record<string, number> =>
  Object.fromEntries(Object.entries((o ?? {}) as Json).map(([k, v]) => [k, Number(v)]));

function payslipOf(p: Json) {
  return {
    id: str(p.id), employeeId: str(p.employee_id), displayName: str(p.display_name), year: int(p.year), month: int(p.month),
    number: str(p.number), status: str(p.status) as never, cancelledAt: isoOrNull(p.cancelled_at), payBasis: str(p.pay_basis) as never,
    payMethod: strOrNull(p.pay_method) as never, dependents: int(p.dependents), daysDeclared: int(p.days_declared),
    grossCentimes: int(p.gross_centimes), netTaxableCentimes: int(p.net_taxable_centimes), irCentimes: int(p.ir_centimes),
    netCentimes: int(p.net_centimes), netToPayCentimes: int(p.net_to_pay_centimes), employerTotalCentimes: int(p.employer_total_centimes),
    totals: numbers(p.totals), fileId: strOrNull(p.file_id),
    lines: list(p.lines).map((l) => ({
      position: int(l.position), rubric: str(l.rubric), kind: str(l.kind) as never, labelFr: str(l.label_fr), labelAr: str(l.label_ar),
      quantity: numOrNull(l.quantity), unit: strOrNull(l.unit), baseCentimes: l.base_centimes === null || l.base_centimes === undefined ? null : int(l.base_centimes),
      rateBp: numOrNull(l.rate_bp), gainCentimes: int(l.gain_centimes), deductionCentimes: int(l.deduction_centimes),
      employerCentimes: int(l.employer_centimes),
    })),
  };
}

/** The original mentions and a separate statement of recorded wage payment dates. */
function payslipDocumentOf(p: Json) {
  const m = (p.mentions ?? {}) as Json;
  return {
    id: str(p.id), employeeId: str(p.employee_id), year: int(p.year), month: int(p.month), number: str(p.number),
    status: str(p.status) as never, cancelledAt: isoOrNull(p.cancelled_at), runNumber: str(p.run_number), postedAt: iso(p.posted_at),
    payBasis: str(p.pay_basis) as never, payMethod: strOrNull(p.pay_method) as never, dependents: int(p.dependents),
    daysDeclared: int(p.days_declared), totals: numbers(p.totals),
    settlement: WageSettlement.parse(p.settlement),
    lines: list(p.lines).map((l) => ({
      position: int(l.position), rubric: str(l.rubric), kind: str(l.kind) as never, labelFr: str(l.label_fr), labelAr: str(l.label_ar),
      ledgerKey: strOrNull(l.ledger_key), quantity: numOrNull(l.quantity), unit: strOrNull(l.unit),
      baseCentimes: l.base_centimes === null || l.base_centimes === undefined ? null : int(l.base_centimes), rateBp: numOrNull(l.rate_bp),
      gainCentimes: int(l.gain_centimes), deductionCentimes: int(l.deduction_centimes), employerCentimes: int(l.employer_centimes),
    })),
    mentions: {
      employerName: str(m.employer_name), employerAddress: str(m.employer_address), employerCnss: str(m.employer_cnss),
      employerIce: strOrNull(m.employer_ice), employerTaxId: strOrNull(m.employer_tax_id), employeeName: str(m.employee_name),
      employeeCin: strOrNull(m.employee_cin), employeeCnss: strOrNull(m.employee_cnss), employeeJob: str(m.employee_job),
      employeeHiredOn: day(m.employee_hired_on), paidOn: day(m.paid_on), layoutVersion: str(m.layout_version),
      printedAt: iso(m.printed_at),
    },
  };
}

function runOf(r: Json) {
  return {
    id: str(r.id), year: int(r.year), month: int(r.month), kind: str(r.kind) as never, status: str(r.status) as never,
    preparedBy: str(r.prepared_by), computedBy: strOrNull(r.computed_by), computedAt: isoOrNull(r.computed_at),
    checkedBy: strOrNull(r.checked_by), checkedAt: isoOrNull(r.checked_at), selfChecked: bool(r.self_checked),
    staleAt: isoOrNull(r.stale_at), staleReason: strOrNull(r.stale_reason), fresh: bool(r.fresh),
    number: strOrNull(r.number), postedBy: strOrNull(r.posted_by), postedAt: isoOrNull(r.posted_at),
    ledgerEntryId: strOrNull(r.ledger_entry_id), reversedBy: strOrNull(r.reversed_by), reversedAt: isoOrNull(r.reversed_at),
    reverseReason: strOrNull(r.reverse_reason),
    legal: list(r.legal).map((l) => ({ code: str(l.code), validFrom: day(l.valid_from), validTo: dayOrNull(l.valid_to),
      sourceUrl: str(l.source_url), sourceDate: day(l.source_date) })),
    warnings: list(r.warnings).map(warningOf),
    people: list(r.people).map((p) => ({
      id: str(p.id), employeeId: str(p.employee_id), displayName: str(p.display_name),
      excludedReason: strOrNull(p.excluded_reason) as never, typed: typedFromDb(p.typed),
      inputs: objOrNull(p.inputs), source: objOrNull(p.source), warnings: list(p.warnings).map(warningOf),
      lines: list(p.lines).map(lineOf), totals: objOrNull(p.totals) as Record<string, number> | null,
      choices: objOrNull(p.choices), computedAt: isoOrNull(p.computed_at), filledAt: isoOrNull(p.filled_at),
    })),
  };
}

export const PAYROLL_ENTRIES = [
  registerOp(payrollSettingsList, {
    guard: view,
    sql: `SELECT id::text, valid_from::text, monthly_hours::text, hours_per_day::text, absence_divisor_days, ir_rounding,
                 amo_solidarity_only, cimr_employee_bp, cimr_employer_bp, work_accident_bp, salary_bank_account_id::text,
                 cnss_hours_rounding, updated_at, cimr_product, simt_emitter_code
            FROM app.payroll_settings_list()`,
    params: () => [],
    map: (rs) => rs.map((r) => ({
      id: str(r.id), validFrom: day(r.valid_from), monthlyHours: strOrNull(r.monthly_hours), hoursPerDay: strOrNull(r.hours_per_day),
      absenceDivisorDays: intOrNull(r.absence_divisor_days), irRounding: strOrNull(r.ir_rounding) as never,
      amoSolidarityOnly: bool(r.amo_solidarity_only), cimrEmployeeBp: intOrNull(r.cimr_employee_bp),
      cimrEmployerBp: intOrNull(r.cimr_employer_bp), workAccidentBp: intOrNull(r.work_accident_bp),
      salaryBankAccountId: strOrNull(r.salary_bank_account_id), cnssHoursRounding: strOrNull(r.cnss_hours_rounding) as never,
      updatedAt: iso(r.updated_at), cimrProduct: strOrNull(r.cimr_product) as never, simtEmitterCode: strOrNull(r.simt_emitter_code),
    })),
  }),
  registerOp(payrollSettingsSet, {
    guard: prepare,
    sql: 'SELECT app.payroll_settings_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)::text AS id',
    params: (i) => [i.clientEventId, i.validFrom, i.monthlyHours, i.hoursPerDay, i.absenceDivisorDays, i.irRounding,
      i.amoSolidarityOnly, i.cimrEmployeeBp, i.cimrEmployerBp, i.workAccidentBp, i.salaryBankAccountId, i.cnssHoursRounding ?? null,
      i.cimrProduct ?? null, i.simtEmitterCode ?? null],
    map: idOf,
  }),
  registerOp(payrollRubricsList, {
    guard: view,
    sql: `SELECT id::text, code, label_fr, label_ar, kind, in_cnss_base, in_ir_base, in_seniority_base, in_overtime_base, ledger_key,
                 system, active, behaviour, exempt_code
            FROM app.pay_rubrics_list()`,
    params: () => [],
    map: (rs) => rs.map((r) => ({
      id: str(r.id), code: str(r.code), labelFr: str(r.label_fr), labelAr: str(r.label_ar), kind: str(r.kind) as never,
      inCnssBase: bool(r.in_cnss_base), inIrBase: bool(r.in_ir_base), inSeniorityBase: bool(r.in_seniority_base),
      inOvertimeBase: bool(r.in_overtime_base), ledgerKey: strOrNull(r.ledger_key), system: bool(r.system), active: bool(r.active),
      behaviour: strOrNull(r.behaviour) as never, exemptCode: strOrNull(r.exempt_code),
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
          contractKind: str(t.contract_kind) as never, payProfile: str(t.pay_profile) as never, cnssSubject: bool(t.cnss_subject),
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
    // W4-2 (C23): profile and CNSS switch; NULL = kept by the server (1010).
    sql: 'SELECT app.employee_pay_terms_set_once($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)::text AS id',
    params: (i) => [i.clientEventId, i.employeeId, i.validFrom, i.payBasis, i.amountCentimes, i.timeSource, i.seniorityStart,
      i.cimrMember, i.contractKind, i.payProfile ?? null, i.cnssSubject ?? null],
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

  // Payroll C4 (0956-0958): pay runs. The database computes every figure; these entries only shape JSON.
  registerOp(payrollRunsList, {
    guard: view,
    sql: `SELECT id::text, year, month, kind, status, computed_at, checked_at, stale, people, included,
                 gross_centimes, net_to_pay_centimes, employer_total_centimes
            FROM app.payroll_runs_list()`,
    params: () => [],
    map: (rs) => rs.map((r) => ({
      id: str(r.id), year: int(r.year), month: int(r.month), kind: str(r.kind) as never, status: str(r.status) as never,
      computedAt: isoOrNull(r.computed_at), checkedAt: isoOrNull(r.checked_at), stale: bool(r.stale), people: int(r.people),
      included: int(r.included), grossCentimes: int(r.gross_centimes), netToPayCentimes: int(r.net_to_pay_centimes),
      employerTotalCentimes: int(r.employer_total_centimes),
    })),
  }),
  registerOp(payrollRunGet, {
    guard: view,
    sql: 'SELECT app.payroll_run_get($1) AS run',
    params: (i) => [i.runId],
    map: (rs) => runOf((rs[0]?.run ?? {}) as Json),
  }),
  registerOp(payrollRunOpen, {
    guard: prepare,
    sql: 'SELECT app.payroll_run_open_once($1, $2, $3)::text AS id',
    params: (i) => [i.clientEventId, i.year, i.month],
    map: idOf,
  }),
  registerOp(payrollRunFill, {
    guard: prepare,
    sql: 'SELECT app.payroll_run_fill_once($1, $2, $3, $4::jsonb)::text AS id',
    params: (i) => [i.clientEventId, i.runId, i.employeeId, JSON.stringify(typedToDb(i.typed))],
    map: idOf,
  }),
  registerOp(payrollRunCompute, {
    guard: prepare,
    sql: 'SELECT app.payroll_run_compute($1) AS summary',
    params: (i) => [i.runId],
    map: (rs) => {
      const r = (rs[0]?.summary ?? {}) as Json;
      return { included: int(r.included), excluded: int(r.excluded), blocking: int(r.blocking) };
    },
  }),
  registerOp(payrollRunCheck, {
    guard: { permission: 'payroll.check' },
    sql: 'SELECT app.payroll_run_check_once($1, $2)::text AS id',
    params: (i) => [i.clientEventId, i.runId],
    map: idOf,
  }),
  registerOp(payrollRunCancel, {
    guard: prepare,
    sql: 'SELECT app.payroll_run_cancel_once($1, $2)::text AS id',
    params: (i) => [i.clientEventId, i.runId],
    map: idOf,
  }),

  // Payroll C6 (0959-0961): post (PIN), reverse (owner only in the database, PIN), the payslips of a run.
  registerOp(payrollRunPost, {
    guard: { permission: 'payroll.post' },
    sql: 'SELECT app.payroll_run_post_once($1, $2)::text AS id',
    params: (i) => [i.clientEventId, i.runId],
    map: idOf,
  }),
  registerOp(payrollRunReverse, {
    guard: 'owner',
    sql: 'SELECT app.payroll_run_reverse_once($1, $2, $3)::text AS id',
    params: (i) => [i.clientEventId, i.runId, i.reason],
    map: idOf,
  }),
  registerOp(payrollPayslipsList, {
    guard: view,
    sql: 'SELECT app.payroll_payslips_list($1) AS list',
    params: (i) => [i.runId],
    map: (rs) => list(rs[0]?.list).map(payslipOf),
  }),

  // Payroll C7 (0976): the payslip to print. A write only at the first print (the mentions are frozen then); the
  // PDF route (pdf/payslip-route.ts) renders it and never stores a file.
  registerOp(payrollPayslipPrint, {
    guard: view,
    // The layout a first print freezes is the server's current one; a reprint keeps the stored one.
    sql: 'SELECT app.payroll_payslip_statement($1, $2, $3) AS doc',
    params: (i) => [i.payslipId, i.paidOn, PAYSLIP_PDF_LAYOUT],
    map: (rs) => payslipDocumentOf((rs[0]?.doc ?? {}) as Json),
  }),

  // Payroll C8 (1000-1003): salary bank files, payments and advances.
  registerOp(payrollPaymentSources, {
    guard: view,
    sql: 'SELECT app.payroll_payment_sources() AS data',
    params: () => [],
    map: (rs) => {
      const d = (rs[0]?.data ?? {}) as Json;
      return {
        bankAccounts: list(d.bank_accounts).map((b) => ({
          id: str(b.id), label: str(b.label), bankName: str(b.bank_name), ribLast4: strOrNull(b.rib_last4), isDefault: bool(b.is_default),
        })),
        cashRegisters: list(d.cash_registers).map((c) => ({ id: str(c.id), name: str(c.name) })),
        defaultBankAccountId: strOrNull(d.default_bank_account_id),
        today: day(d.today),
      };
    },
  }),
  registerOp(payrollAdvancesList, {
    guard: view,
    sql: 'SELECT app.salary_advances_list($1) AS list',
    params: (i) => [i.employeeId ?? null],
    map: (rs) => list(rs[0]?.list).map((a) => ({
      id: str(a.id),
      employeeId: str(a.employee_id),
      employeeName: str(a.employee_name),
      displayNumber: str(a.display_number),
      givenOn: day(a.given_on),
      amountCentimes: int(a.amount_centimes),
      recoveredCentimes: int(a.recovered_centimes),
      remainingCentimes: int(a.remaining_centimes),
      method: str(a.method) as never,
      bankAccountId: strOrNull(a.bank_account_id),
      bankAccountLabel: strOrNull(a.bank_account_label),
      cashRegisterId: strOrNull(a.cash_register_id),
      cashRegisterName: strOrNull(a.cash_register_name),
      recoverMode: str(a.recover_mode) as never,
      recoverCentimes: intOrNull(a.recover_centimes),
      status: str(a.status) as never,
      note: strOrNull(a.note),
      ledgerEntryId: strOrNull(a.ledger_entry_id),
      createdAt: iso(a.created_at),
    })),
  }),
  registerOp(payrollAdvanceGet, {
    guard: view,
    sql: 'SELECT app.salary_advance_get($1) AS detail',
    params: (i) => [i.advanceId],
    map: (rs) => {
      const a = rs[0]?.detail as Json | null | undefined;
      if (!a) return null;
      const emp = (a.employee ?? {}) as Json;
      const co = (a.company ?? {}) as Json;
      return {
        id: str(a.id),
        displayNumber: str(a.display_number),
        givenOn: day(a.given_on),
        amountCentimes: int(a.amount_centimes),
        recoveredCentimes: int(a.recovered_centimes),
        remainingCentimes: int(a.remaining_centimes),
        method: str(a.method) as never,
        bankAccountLabel: strOrNull(a.bank_account_label),
        cashRegisterName: strOrNull(a.cash_register_name),
        recoverMode: str(a.recover_mode) as never,
        recoverCentimes: intOrNull(a.recover_centimes),
        status: str(a.status) as never,
        note: strOrNull(a.note),
        ledgerEntryId: strOrNull(a.ledger_entry_id),
        createdAt: iso(a.created_at),
        employee: {
          id: str(emp.id),
          displayName: str(emp.display_name),
          idNumber: strOrNull(emp.id_number),
          cnssNumber: strOrNull(emp.cnss_number),
        },
        company: {
          name: str(co.name),
          address: strOrNull(co.address),
          city: strOrNull(co.city),
          ice: strOrNull(co.ice),
          rc: strOrNull(co.rc),
          cnss: strOrNull(co.cnss),
        },
        recoveries: list(a.recoveries).map((r) => ({
          id: str(r.id),
          runId: str(r.run_id),
          runNumber: strOrNull(r.run_number),
          year: int(r.year),
          month: int(r.month),
          payslipId: str(r.payslip_id),
          payslipNumber: str(r.payslip_number),
          amountCentimes: int(r.amount_centimes),
          reversedAt: isoOrNull(r.reversed_at),
          createdAt: iso(r.created_at),
        })),
      };
    },
  }),
  registerOp(payrollAdvanceGive, {
    guard: pay,
    sql: 'SELECT app.salary_advance_give_once($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)::text AS id',
    params: (i) => [
      i.clientEventId, i.employeeId, i.amountCentimes, i.givenOn, i.method,
      i.bankAccountId ?? null, i.cashRegisterId ?? null, i.recoverMode, i.recoverCentimes ?? null, i.note ?? null,
    ],
    map: idOf,
  }),
  registerOp(payrollRunPaymentsList, {
    guard: view,
    sql: 'SELECT app.payroll_run_payments_list($1) AS data',
    params: (i) => [i.runId],
    map: (rs) => {
      const d = (rs[0]?.data ?? {}) as Json;
      const tot = (d.totals ?? {}) as Record<string, Json>;
      const kindBal = (k: string) => {
        const b = tot[k] ?? {};
        return {
          dueCentimes: int(b.due_centimes),
          paidCentimes: int(b.paid_centimes),
          remainingCentimes: int(b.remaining_centimes),
        };
      };
      return {
        runId: str(d.run_id),
        number: strOrNull(d.number),
        status: str(d.status) as never,
        totals: {
          wages: kindBal('wages'),
          cnss: kindBal('cnss'),
          ir: kindBal('ir'),
          cimr: kindBal('cimr'),
        },
        payments: list(d.payments).map((p) => ({
          id: str(p.id),
          kind: str(p.kind) as never,
          method: str(p.method) as never,
          paidOn: day(p.paid_on),
          amountCentimes: int(p.amount_centimes),
          bankAccountId: strOrNull(p.bank_account_id),
          bankAccountLabel: strOrNull(p.bank_account_label),
          cashRegisterId: strOrNull(p.cash_register_id),
          cashRegisterName: strOrNull(p.cash_register_name),
          reference: strOrNull(p.reference),
          note: strOrNull(p.note),
          ledgerEntryId: strOrNull(p.ledger_entry_id),
          createdAt: iso(p.created_at),
        })),
        cancelled: list(d.cancelled).map((p) => ({
          id: str(p.id),
          kind: str(p.kind) as never,
          method: str(p.method) as never,
          paidOn: day(p.paid_on),
          amountCentimes: int(p.amount_centimes),
          cancelledAt: iso(p.cancelled_at),
          cancelReason: str(p.cancel_reason),
        })),
      };
    },
  }),
  // 1641: cancel a wrong payment (owner only in the database, PIN, a reason).
  registerOp(payrollRunPaymentCancel, {
    guard: 'owner',
    sql: 'SELECT app.payroll_run_payment_cancel_once($1, $2, $3)::text AS id',
    params: (i) => [i.clientEventId, i.paymentId, i.reason],
    map: idOf,
  }),
  registerOp(payrollRunPay, {
    guard: pay,
    sql: 'SELECT app.payroll_run_pay_once($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)::text AS id',
    params: (i) => [
      i.clientEventId, i.runId, i.kind, i.method, i.paidOn, i.amountCentimes,
      i.bankAccountId ?? null, i.cashRegisterId ?? null, i.reference ?? null, i.note ?? null,
    ],
    map: idOf,
  }),
  registerOp(payrollTransferBatchesList, {
    guard: view,
    sql: 'SELECT app.payroll_transfer_batches_list($1) AS list',
    params: (i) => [i.runId],
    map: (rs) => list(rs[0]?.list).map((b) => ({
      id: str(b.id),
      format: str(b.format) as never,
      bankAccountId: str(b.bank_account_id),
      bankAccountLabel: strOrNull(b.bank_account_label),
      beneficiaryCount: int(b.beneficiary_count),
      totalCentimes: int(b.total_centimes),
      fileName: str(b.file_name),
      sha256: str(b.sha256),
      createdAt: iso(b.created_at),
      voidedAt: isoOrNull(b.voided_at),
      voidReason: strOrNull(b.void_reason),
    })),
  }),
  // 1171 (P1-12): void an exported transfer file (owner only in the database, PIN, a reason).
  registerOp(payrollTransferBatchVoid, {
    guard: 'owner',
    sql: 'SELECT app.payroll_transfer_batch_void_once($1, $2, $3)::text AS id',
    params: (i) => [i.clientEventId, i.batchId, i.reason],
    map: idOf,
  }),
] as const;

export const payrollTransferDataInternal = defineOp({
  name: 'payroll._transfer_data',
  stepUp: true,
  input: z.strictObject({ runId: z.uuid(), bankAccountId: z.uuid().nullable() }),
  output: z.unknown(),
});

export const payrollTransferBatchRecordInternal = defineOp({
  name: 'payroll._transfer_batch_record',
  stepUp: true,
  input: z.strictObject({
    runId: z.uuid(),
    format: z.enum(['simt34', 'csv']),
    bankAccountId: z.uuid(),
    beneficiaryCount: z.number().int().positive(),
    totalCentimes: z.number().int().positive(),
    fileName: z.string().min(1).max(120),
    sha256: z.string().length(64),
    config: z.record(z.string(), z.unknown()),
    confirmReissue: z.boolean().default(false),
  }),
  output: z.strictObject({ id: z.string() }),
});

export const PAYROLL_INTERNAL_ENTRIES = [
  registerOp(payrollTransferDataInternal, {
    guard: pay,
    sql: 'SELECT app._payroll_run_transfer_data($1, $2) AS data',
    params: (i) => [i.runId, i.bankAccountId],
    map: (rs) => rs[0]?.data ?? null,
  }),
  registerOp(payrollTransferBatchRecordInternal, {
    guard: pay,
    sql: 'SELECT app._payroll_transfer_batch_record($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)::text AS id',
    params: (i) => [
      i.runId, i.format, i.bankAccountId, i.beneficiaryCount, i.totalCentimes,
      i.fileName, i.sha256, JSON.stringify(i.config), i.confirmReissue,
    ],
    map: idOf,
  }),
] as const;

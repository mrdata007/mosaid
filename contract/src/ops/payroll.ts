import { z } from 'zod';
import { defineOp } from '../op.js';
import { Decimal, Id, IdAnswer } from './common.js';
import { readRib } from '../rib.js';

/** Operations with personal pay data. They require the company switch and are never model tools. */
export const PAYROLL_OP_PREFIXES = ['payroll.', 'payslips.', 'pay_runs.', 'salary_advances.'] as const;

export function isPayrollOp(name: string): boolean {
  return PAYROLL_OP_PREFIXES.some((prefix) => name.startsWith(prefix));
}

// ---- C2 pay profile (0952-0954) ------------------------------------------------------------------
// Reads need payroll.view, writes payroll.prepare; every op also needs the company switch and is refused
// on any AI channel (database wall). The PIN is asked on one op only: payroll.rib_set.

/** A payroll date: the first day of a month (mid-month changes are out of v1). */
export const PayMonth = z.iso.date().refine((d) => d.endsWith('-01'), { message: 'first_of_month' });
const Bp = z.number().int().min(0).max(10000);
const Centimes = z.number().int().min(1).max(100_000_000);
/** Piece work (tache) is out of v1: no pay terms. */
export const PayrollPayBasis = z.enum(['mois', 'jour', 'heure']);
export const PayTimeSource = z.enum(['attendance', 'timesheets', 'manual']);
export const PayContractKind = z.enum(['cdi', 'cdd', 'chantier', 'autre']);
export const PayMethod = z.enum(['virement', 'especes', 'cheque']);
export const MaritalStatus = z.enum(['celibataire', 'marie', 'divorce', 'veuf']);
export const PayRubricKind = z.enum(['gain', 'deduction', 'employer', 'refund', 'info']);
export const CimrProduct = z.enum(['al_kamil', 'al_mounassib']);
/** W4-2 (C23): the gérant is paid in the same payroll on a confidential profile (owner-only, posted to 61715). */
export const PayProfile = z.enum(['salarie', 'gerant']);
export const PayRubricBehaviour = z.enum(['exempt_allowance', 'health_insurance']);

/** RIB marocain: 24 digits (spaces allowed when typed) whose last two are the key 97 - (first 22 × 100 mod 97). */
export function ribDigits(text: string): string | null {
  return readRib(text).digits;
}
const Rib = z.string().max(40).transform((s, ctx) => {
  const digits = ribDigits(s);
  if (digits === null) {
    ctx.addIssue({ code: 'custom', message: 'invalid_rib' });
    return z.NEVER;
  }
  return digits;
});

export const PayrollSettingsRow = z.strictObject({
  id: Id,
  validFrom: z.iso.date(),
  /** null = the legal default (legal_parameters payroll.monthly_hours / payroll.calculation_defaults). */
  monthlyHours: Decimal.nullable(),
  hoursPerDay: Decimal.nullable(),
  absenceDivisorDays: z.number().int().nullable(),
  irRounding: z.enum(['centime', 'art167']).nullable(),
  amoSolidarityOnly: z.boolean(),
  /** null = the company has no CIMR contract (both shares come from it). */
  cimrEmployeeBp: Bp.nullable(),
  cimrEmployerBp: Bp.nullable(),
  workAccidentBp: Bp.nullable(),
  salaryBankAccountId: Id.nullable(),
  /** How an hourly worker's normal hours become CNSS declared days (× 26 / 191); null = the default 'nearest'. */
  cnssHoursRounding: z.enum(['nearest', 'up']).nullable(),
  updatedAt: z.string(),
  /** The CIMR product of the adhesion contract (0974): Al Kamil on the taxable gross, Al Mounassib on the part above the
   *  CNSS ceiling; null = Al Kamil. The API always sends it; optional only so fixtures written before it keep parsing. */
  cimrProduct: CimrProduct.nullable().optional(),
  /** Dedicated 6-char SIMT emitter code stored in payroll_settings (1036); optional so pre-1036 fixtures still parse. */
  simtEmitterCode: z.string().nullable().optional(),
});

export const payrollSettingsList = defineOp({
  name: 'payroll.settings_list',
  input: z.strictObject({}),
  output: z.array(PayrollSettingsRow),
});

const HoursText = z.string().regex(/^[0-9]{1,3}(\.[0-9]{1,2})?$/);
export const payrollSettingsSet = defineOp({
  name: 'payroll.settings_set',
  input: z.strictObject({
    clientEventId: Id,
    validFrom: PayMonth,
    monthlyHours: HoursText.nullable(),
    hoursPerDay: HoursText.nullable(),
    absenceDivisorDays: z.number().int().min(1).max(31).nullable(),
    irRounding: z.enum(['centime', 'art167']).nullable(),
    amoSolidarityOnly: z.boolean(),
    cimrEmployeeBp: Bp.nullable(),
    cimrEmployerBp: Bp.nullable(),
    workAccidentBp: Bp.nullable(),
    salaryBankAccountId: Id.nullable(),
    /** Absent or null = the default 'nearest'. */
    cnssHoursRounding: z.enum(['nearest', 'up']).nullable().optional(),
    /** Absent or null = keep the product in force (a new month inherits it); none at all = Al Kamil. */
    cimrProduct: CimrProduct.nullable().optional(),
    /** Dedicated 6-char alphanumeric SIMT emitter code (1036); null/absent preserves previous, '' clears. */
    simtEmitterCode: z.union([z.string().trim().regex(/^[A-Za-z0-9]{6}$/).transform((s) => s.toUpperCase()), z.literal('')]).nullable().optional(),
  }),
  output: IdAnswer,
});

export const PayRubric = z.strictObject({
  id: Id,
  code: z.string(),
  labelFr: z.string(),
  labelAr: z.string(),
  kind: PayRubricKind,
  inCnssBase: z.boolean(),
  inIrBase: z.boolean(),
  inSeniorityBase: z.boolean(),
  /** "Inclus base HS" (Code du travail art. 202): the amount raises the overtime hourly rate. The API always sends it;
   *  optional only so screens and fixtures written before it keep parsing. */
  inOvertimeBase: z.boolean().optional(),
  ledgerKey: z.string().nullable(),
  system: z.boolean(),
  active: z.boolean(),
  /** 0974: what the rubric does beyond its flags (read-only). exempt_allowance: exempt up to the legal ceilings of
   *  its exemptCode (payroll.exempt_allowances); health_insurance: the employee share of a private health insurance,
   *  typed in `deductions`. Optional only so fixtures written before 0974 keep parsing. */
  behaviour: PayRubricBehaviour.nullable().optional(),
  exemptCode: z.string().nullable().optional(),
});

export const payrollRubricsList = defineOp({
  name: 'payroll.rubrics_list',
  input: z.strictObject({}),
  output: z.array(PayRubric),
});

export const PayTermsRow = z.strictObject({
  id: Id,
  validFrom: z.iso.date(),
  payBasis: PayrollPayBasis,
  /** Monthly base, day rate or hourly rate, following payBasis. */
  amountCentimes: z.number().int(),
  timeSource: PayTimeSource,
  /** "Date de référence ancienneté" (C11 / D5): separate from the hire date; null = no seniority bonus. */
  seniorityStart: z.iso.date().nullable(),
  cimrMember: z.boolean(),
  contractKind: PayContractKind,
  payProfile: PayProfile,
  /** "Assujetti CNSS": always true for a salaried row; a gérant may be outside the CNSS. */
  cnssSubject: z.boolean(),
});

export const PayFactsRow = z.strictObject({
  id: Id,
  validFrom: z.iso.date(),
  dependents: z.number().int(),
  maritalStatus: MaritalStatus.nullable(),
  address: z.string().nullable(),
  payMethod: PayMethod,
  /** The last four digits of the sealed RIB; the RIB itself never leaves the database sealed. */
  ribLast4: z.string().regex(/^[0-9]{4}$/).nullable(),
  ribChangedAt: z.string().nullable(),
});

export const payrollEmployeeProfile = defineOp({
  name: 'payroll.employee_profile',
  input: z.strictObject({ employeeId: Id }),
  output: z.strictObject({ terms: z.array(PayTermsRow), facts: z.array(PayFactsRow) }),
});

export const payrollPayTermsSet = defineOp({
  name: 'payroll.pay_terms_set',
  input: z.strictObject({
    clientEventId: Id,
    employeeId: Id,
    validFrom: PayMonth,
    payBasis: PayrollPayBasis,
    amountCentimes: Centimes,
    timeSource: PayTimeSource,
    seniorityStart: z.iso.date().nullable(),
    cimrMember: z.boolean(),
    contractKind: PayContractKind,
    /** W4-2 (C23): absent = kept as it was (the same month, else the latest earlier month; first row 'salarie'). A
     *  gérant's terms are written by the owner only (the server refuses forbidden_role). */
    payProfile: PayProfile.optional(),
    /** Absent = kept. false only with a gérant profile (invalid_input otherwise). */
    cnssSubject: z.boolean().optional(),
  }),
  output: IdAnswer,
});

export const payrollPayFactsSet = defineOp({
  name: 'payroll.pay_facts_set',
  input: z.strictObject({
    clientEventId: Id,
    employeeId: Id,
    validFrom: PayMonth,
    dependents: z.number().int().min(0).max(20),
    maritalStatus: MaritalStatus.nullable(),
    address: z.string().trim().max(300).nullable(),
    payMethod: PayMethod,
  }),
  output: IdAnswer,
});

/** Lead decision (C2): changing where a salary is paid asks for the PIN. It applies from the current month. */
export const payrollRibSet = defineOp({
  name: 'payroll.rib_set',
  stepUp: true,
  input: z.strictObject({ clientEventId: Id, employeeId: Id, rib: Rib }),
  output: IdAnswer,
});

export const PAYROLL_OPS = [
  payrollSettingsList,
  payrollSettingsSet,
  payrollRubricsList,
  payrollEmployeeProfile,
  payrollPayTermsSet,
  payrollPayFactsSet,
  payrollRibSet,
] as const;

// ---- C4 pay runs (0956-0958) ---------------------------------------------------------------------
// Open a month, fill what RH types, compute (the database engine; the API and the web never compute a pay
// figure), check (payroll.check, not the preparer unless owner). No PIN: posting (C6) asks for it.

export const PayRunStatus = z.enum(['brouillon', 'verifie', 'valide', 'annule']);
export const PayRunExcludedReason = z.enum(['no_pay_terms', 'piece_work', 'left_before_month', 'not_hired_yet', 'inactive']);
const Minutes = z.number().int().min(0).max(44640);
const HalfDays = z.number().min(0).max(31).multipleOf(0.5);
const TypedLine = z.strictObject({
  rubric: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/),
  amountCentimes: Centimes,
});
/** A variable gain, optionally typed per day (1176): days × daily amount = the amount (the payslip prints days × daily amount). */
const TypedVariableLine = z.strictObject({
  rubric: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/),
  amountCentimes: Centimes,
  days: z.number().positive().max(31).multipleOf(0.5).optional(),
  dailyAmountCentimes: z.number().int().min(0).max(100_000_000).optional(),
}).refine((l) => (l.days === undefined) === (l.dailyAmountCentimes === undefined)
  && (l.days === undefined || Math.round(l.days * l.dailyAmountCentimes!) === l.amountCentimes),
{ message: 'days × dailyAmountCentimes must equal amountCentimes' });

/** What RH types for one person and month. Every key is optional; a fill replaces the whole object. */
export const PayRunTyped = z.strictObject({
  /** Switch the person to typed time for this run only; the reason is required and logged. */
  timeSourceOverride: z.literal('manual').optional(),
  overrideReason: z.string().trim().min(1).max(300).optional(),
  /** Manual time: day workers. */
  fullDays: z.number().int().min(0).max(31).optional(),
  halfDays: z.number().int().min(0).max(62).optional(),
  /** Manual time: hourly workers. */
  workedMinutes: Minutes.optional(),
  /** Manual time only: the CNSS declared days, when RH knows better than the derived figure. */
  daysDeclared: z.number().int().min(0).max(31).optional(),
  /** Monthly staff: unpaid absence. */
  absenceDays: HalfDays.optional(),
  paidLeaveDays: HalfDays.optional(),
  paidHolidayDays: HalfDays.optional(),
  /** Public holidays worked: their +100 % (money only; the day itself is in the time worked). */
  workedHolidayDays: HalfDays.optional(),
  /** Manual: minutes by bucket. Pointage: minutes moved out of the roll-call total (which is all 'day').
   *  Timesheets (hourly): minutes of the validated total paid as overtime. */
  overtimeMinutes: z.strictObject({ day: Minutes.optional(), night: Minutes.optional(), restDay: Minutes.optional(), restNight: Minutes.optional() }).optional(),
  /** Taxable / exempt gains: a company rubric or a typed system rubric (prime_imposable ...), never an engine code. */
  variables: z.array(TypedVariableLine).max(50).optional(),
  /** Non-taxable refunds paid with the salary (a company rubric of kind refund, e.g. remboursement_frais). */
  refunds: z.array(TypedLine).max(50).optional(),
  /** The employee share of a private health insurance (a deduction rubric with behaviour health_insurance, e.g.
   *  assurance_sante): withheld from the net, deductible from the taxable salary (0974). */
  deductions: z.array(TypedLine).max(50).optional(),
  /** Advances taken back on this payslip. */
  advances: z.array(z.strictObject({ ref: z.string().trim().min(1).max(60), amountCentimes: Centimes })).max(20).optional(),
  /** RH knows the person has no CNSS number yet and pays anyway (the warning stops blocking). */
  cnssMissingAck: z.boolean().optional(),
  /** Someone left out of the run (no pay terms, inactive) worked this month and RH knows why (excluded_has_time). */
  excludedTimeAck: z.boolean().optional(),
  /** Monthly staff joining or leaving mid-month: RH counts the month by hand (typed unpaid days) instead of the
   *  automatic proration min(26, working days) / 26 (1020). Needed when the company's absence divisor is not 26. */
  partialMonthAck: z.boolean().optional(),
  /** Day workers on timesheets: read the validated timesheets as daily presence for this run (1020): one date = one
   *  day, up to half a working day = a half day, the time above a working day = overtime. */
  timeMode: z.literal('daily_presence').optional(),
}).refine((t) => (t.timeSourceOverride === undefined) === (t.overrideReason === undefined), { message: 'override_reason' });

export const PayRunWarning = z.strictObject({
  code: z.string(),
  blocking: z.boolean(),
  detail: z.unknown().optional(),
});

export const PayRunLine = z.object({
  rubric: z.string(),
  kind: z.string(),
  quantity: z.number().nullable(),
  unit: z.string().nullable(),
  baseCentimes: z.number().int().nullable(),
  rateBp: z.number().nullable(),
  gainCentimes: z.number().int(),
  deductionCentimes: z.number().int(),
  employerCentimes: z.number().int(),
  position: z.number().int(),
});

export const PayRunPerson = z.strictObject({
  id: Id,
  employeeId: Id,
  displayName: z.string(),
  excludedReason: PayRunExcludedReason.nullable(),
  typed: PayRunTyped,
  /** What the engine received (app._payroll_compute p_inputs, its own snake_case keys). */
  inputs: z.record(z.string(), z.unknown()).nullable(),
  /** What the run read: pay terms / facts in effect, time source rows (count, hash, totals). */
  source: z.record(z.string(), z.unknown()).nullable(),
  warnings: z.array(PayRunWarning),
  lines: z.array(PayRunLine),
  /** Engine totals (integer centimes, except the three annual IR amounts, which are exact). */
  totals: z.record(z.string(), z.number()).nullable(),
  /** The engine's calculation choices (rounding, seniority order and step, hours ...). */
  choices: z.record(z.string(), z.unknown()).nullable(),
  computedAt: z.string().nullable(),
  filledAt: z.string().nullable(),
});

export const PayRun = z.strictObject({
  id: Id,
  year: z.number().int(),
  month: z.number().int(),
  kind: z.enum(['principal', 'complementaire']),
  status: PayRunStatus,
  preparedBy: Id,
  computedBy: Id.nullable(),
  computedAt: z.string().nullable(),
  checkedBy: Id.nullable(),
  checkedAt: z.string().nullable(),
  selfChecked: z.boolean(),
  staleAt: z.string().nullable(),
  staleReason: z.string().nullable(),
  /** The stored preview is exactly what a compute would write now. */
  fresh: z.boolean(),
  /** The dated legal rows of the last compute. */
  legal: z.array(z.strictObject({ code: z.string(), validFrom: z.string(), validTo: z.string().nullable(), sourceUrl: z.string(), sourceDate: z.string() })),
  warnings: z.array(PayRunWarning),
  people: z.array(PayRunPerson),
  /** C6: given at posting (PAIE-YYYY-NNNN); null before. Optional for answers from servers before C6. */
  number: z.string().nullable().optional(),
  postedBy: Id.nullable().optional(),
  postedAt: z.string().nullable().optional(),
  /** The run's OD entry; null while the ledger is off (the activation writes it later). */
  ledgerEntryId: Id.nullable().optional(),
  reversedBy: Id.nullable().optional(),
  reversedAt: z.string().nullable().optional(),
  reverseReason: z.string().nullable().optional(),
});

export const PayRunRow = z.strictObject({
  id: Id,
  year: z.number().int(),
  month: z.number().int(),
  kind: z.enum(['principal', 'complementaire']),
  status: PayRunStatus,
  computedAt: z.string().nullable(),
  checkedAt: z.string().nullable(),
  stale: z.boolean(),
  people: z.number().int(),
  included: z.number().int(),
  grossCentimes: z.number().int(),
  netToPayCentimes: z.number().int(),
  employerTotalCentimes: z.number().int(),
});

export const payrollRunsList = defineOp({
  name: 'payroll.runs_list',
  input: z.strictObject({}),
  output: z.array(PayRunRow),
});

export const payrollRunGet = defineOp({
  name: 'payroll.run_get',
  input: z.strictObject({ runId: Id }),
  output: PayRun,
});

export const payrollRunOpen = defineOp({
  name: 'payroll.run_open',
  input: z.strictObject({ clientEventId: Id, year: z.number().int().min(2000).max(2200), month: z.number().int().min(1).max(12) }),
  output: IdAnswer,
});

export const payrollRunFill = defineOp({
  name: 'payroll.run_fill',
  input: z.strictObject({ clientEventId: Id, runId: Id, employeeId: Id, typed: PayRunTyped }),
  output: IdAnswer,
});

/** Recomputes every listed person from what is in effect now. A month whose legal rates are not loaded answers parameter_missing. */
export const payrollRunCompute = defineOp({
  name: 'payroll.run_compute',
  input: z.strictObject({ runId: Id }),
  output: z.strictObject({ included: z.number().int(), excluded: z.number().int(), blocking: z.number().int() }),
});

export const payrollRunCheck = defineOp({
  name: 'payroll.run_check',
  input: z.strictObject({ clientEventId: Id, runId: Id }),
  output: IdAnswer,
});

/** A draft opened by mistake: brouillon -> annule (audited); the month can be opened again. */
export const payrollRunCancel = defineOp({
  name: 'payroll.run_cancel',
  input: z.strictObject({ clientEventId: Id, runId: Id }),
  output: IdAnswer,
});

export const PAY_RUN_OPS = [payrollRunsList, payrollRunGet, payrollRunOpen, payrollRunFill, payrollRunCompute, payrollRunCheck,
  payrollRunCancel] as const;

// ---- C6 posting (0959-0961) ----------------------------------------------------------------------
// Post a checked run (payroll.post, PIN): payslips numbered from the stored preview, one OD entry. Reverse a posted
// run (owner only, PIN, a reason): payslips annule (numbers kept), the mirror entry, the month free again. These are
// the only two payroll ops with the PIN besides payroll.rib_set (and 1171: payroll.transfer_batch_void).

export const payrollRunPost = defineOp({
  name: 'payroll.run_post',
  stepUp: true,
  input: z.strictObject({ clientEventId: Id, runId: Id }),
  output: IdAnswer,
});

export const payrollRunReverse = defineOp({
  name: 'payroll.run_reverse',
  stepUp: true,
  input: z.strictObject({ clientEventId: Id, runId: Id, reason: z.string().trim().min(1).max(300) }),
  output: IdAnswer,
});

export const PayslipLine = z.strictObject({
  position: z.number().int(),
  rubric: z.string(),
  kind: PayRubricKind,
  /** Copied from the company's rubric at posting. */
  labelFr: z.string(),
  labelAr: z.string(),
  quantity: z.number().nullable(),
  unit: z.string().nullable(),
  baseCentimes: z.number().int().nullable(),
  rateBp: z.number().nullable(),
  gainCentimes: z.number().int(),
  deductionCentimes: z.number().int(),
  employerCentimes: z.number().int(),
});

export const Payslip = z.strictObject({
  id: Id,
  employeeId: Id,
  displayName: z.string(),
  year: z.number().int(),
  month: z.number().int(),
  /** BP-YYYY-NNNN, gap-free per company and year. */
  number: z.string(),
  status: z.enum(['valide', 'annule']),
  cancelledAt: z.string().nullable(),
  payBasis: PayrollPayBasis,
  payMethod: PayMethod.nullable(),
  dependents: z.number().int(),
  daysDeclared: z.number().int(),
  grossCentimes: z.number().int(),
  netTaxableCentimes: z.number().int(),
  irCentimes: z.number().int(),
  netCentimes: z.number().int(),
  netToPayCentimes: z.number().int(),
  employerTotalCentimes: z.number().int(),
  /** Every engine total as stored (integer centimes, except the three annual IR amounts, which are exact). */
  totals: z.record(z.string(), z.number()),
  fileId: Id.nullable(),
  lines: z.array(PayslipLine),
});

export const payrollPayslipsList = defineOp({
  name: 'payroll.payslips_list',
  input: z.strictObject({ runId: Id }),
  output: z.array(Payslip),
});

export const PAYSLIP_OPS = [payrollRunPost, payrollRunReverse, payrollPayslipsList] as const;

// ---- C7 the payslip document (0976) --------------------------------------------------------------
// The bulletin de paie of a posted payslip (payroll.view, no PIN: spec §5.4). The pay figures are the ones C6 froze
// at posting; the identity mentions of arrêté 346-05 and the payment date are frozen at the FIRST print
// (payslip_mentions) and every later print reads them. A mandatory mention missing at the first print is refused with
// payslip_incomplete, detail = the missing codes below (comma separated). The PDF itself is made by
// POST /v1/payroll/payslips/:id/pdf (api/src/pdf/payslip-route.ts) and is never a stored file.

/**
 * Payslip PDF layouts the server can draw, by version. A payslip keeps the layout of its first print
 * (payslip_mentions.layout_version): a new layout is a new version added here, never a change to an old one.
 */
export const PAYSLIP_PDF_LAYOUTS = ['v1', 'v2'] as const;
export type PayslipPdfLayout = (typeof PAYSLIP_PDF_LAYOUTS)[number];
/** The layout a FIRST print freezes. */
export const PAYSLIP_PDF_LAYOUT: PayslipPdfLayout = 'v2';

/** Mentions the first print needs (payslip_incomplete detail). Employer / employee names always exist. */
export const PAYSLIP_MENTION_CODES = ['employer_address', 'employer_cnss', 'employee_cnss', 'employee_job', 'employee_hired_on', 'paid_on'] as const;
export type PayslipMentionCode = (typeof PAYSLIP_MENTION_CODES)[number];

/** The missing mention codes of a payslip_incomplete refusal (unknown codes dropped). */
export function payslipMissing(detail: string | null | undefined): PayslipMentionCode[] {
  if (!detail) return [];
  return detail.split(',').map((s) => s.trim()).filter((s): s is PayslipMentionCode => (PAYSLIP_MENTION_CODES as readonly string[]).includes(s));
}

export const PayslipMentions = z.strictObject({
  employerName: z.string(),
  employerAddress: z.string(),
  employerCnss: z.string(),
  employerIce: z.string().nullable(),
  employerTaxId: z.string().nullable(),
  employeeName: z.string(),
  employeeCin: z.string().nullable(),
  /** NULL only for a payslip outside the CNSS (a gérant non assujetti, P1-17 / 1173). */
  employeeCnss: z.string().nullable(),
  employeeJob: z.string(),
  employeeHiredOn: z.iso.date(),
  paidOn: z.iso.date(),
  /** The PDF layout frozen at the first print. */
  layoutVersion: z.string().regex(/^v[0-9]{1,3}$/),
  printedAt: z.string(),
});

export const PayslipDocumentLine = PayslipLine.extend({ ledgerKey: z.string().nullable() });

/** The run's wage account. The database records no allocation of a payment to an individual. */
export const WageSettlement = z.strictObject({
  state: z.enum(['unpaid', 'partial', 'settled', 'nothing_due', 'cancelled']),
  dates: z.array(z.iso.date()),
}).refine(({ state, dates }) => state === 'cancelled' || ((state === 'settled' || state === 'partial') === (dates.length > 0)));

export const PayslipDocument = z.strictObject({
  id: Id,
  employeeId: Id,
  year: z.number().int(),
  month: z.number().int(),
  number: z.string(),
  status: z.enum(['valide', 'annule']),
  cancelledAt: z.string().nullable(),
  /** PAIE-YYYY-NNNN of the run, and when it was posted. */
  runNumber: z.string(),
  postedAt: z.string(),
  payBasis: PayrollPayBasis,
  payMethod: PayMethod.nullable(),
  dependents: z.number().int(),
  daysDeclared: z.number().int(),
  totals: z.record(z.string(), z.number()),
  lines: z.array(PayslipDocumentLine),
  mentions: PayslipMentions,
  /** Absent only on archived v1 print data. */
  settlement: WageSettlement.optional(),
});
export type PayslipDocument = z.output<typeof PayslipDocument>;

export const payrollPayslipPrint = defineOp({
  name: 'payroll.payslip_print',
  /** paidOn is the planned date at the first print. Only recorded wage payments settle the run. */
  input: z.strictObject({ payslipId: Id, paidOn: z.iso.date().nullable() }),
  output: PayslipDocument,
});

export const PAYSLIP_DOCUMENT_OPS = [payrollPayslipPrint] as const;

/** POST /v1/payroll/payslips/:id/pdf: the PDF bytes in base64 (never a stored file). */
export const PayslipPdfParams = z.strictObject({ id: z.uuid() });
export const PayslipPdfBody = z.strictObject({ paidOn: z.iso.date().nullable().optional() });
export const PayslipPdfAnswer = z.strictObject({ fileName: z.string(), pdfBase64: z.string(), bytes: z.number().int() });

// ---- C8 salary bank files, payments and advances (1000-1003) -------------------------------------

export const PayRunPaymentKind = z.enum(['wages', 'cnss', 'ir', 'cimr']);
export const PayAdvanceRecoverMode = z.enum(['next', 'fixed']);
export const PayTransferCsvColumn = z.enum([
  'employee_name', 'rib', 'amount', 'reference', 'motif', 'payslip_number', 'execution_date', 'emitter_rib',
]);
export const PayTransferCsvDateFormat = z.enum(['DD/MM/YYYY', 'YYYY-MM-DD', 'YYYYMMDD']);
export const PayTransferCsvAmountFormat = z.enum(['decimal_dot', 'decimal_comma', 'centimes']);
export const PayTransferCsvSeparator = z.enum([';', ',', '\t', '|']);

export const PayTransferFileRequest = z.strictObject({
  format: z.enum(['simt34', 'csv']),
  bankAccountId: Id.nullable().optional(),
  executionDate: z.iso.date().optional(),
  confirmReissue: z.boolean().optional(),
  csv: z.strictObject({
    separator: PayTransferCsvSeparator.default(';'),
    dateFormat: PayTransferCsvDateFormat.default('DD/MM/YYYY'),
    amountFormat: PayTransferCsvAmountFormat.default('decimal_dot'),
    includeHeader: z.boolean().default(true),
    columns: z.array(PayTransferCsvColumn).min(1).max(8).default([
      'employee_name', 'rib', 'amount', 'reference', 'motif', 'execution_date',
    ]),
  }).optional(),
});

export const PaymentSources = z.strictObject({
  bankAccounts: z.array(z.strictObject({
    id: Id,
    label: z.string(),
    bankName: z.string(),
    ribLast4: z.string().nullable(),
    isDefault: z.boolean(),
  })),
  cashRegisters: z.array(z.strictObject({
    id: Id,
    name: z.string(),
  })),
  defaultBankAccountId: Id.nullable(),
  today: z.iso.date(),
});

export const payrollPaymentSources = defineOp({
  name: 'payroll.payment_sources',
  input: z.strictObject({}),
  output: PaymentSources,
});

export const SalaryAdvanceRow = z.strictObject({
  id: Id,
  employeeId: Id,
  employeeName: z.string(),
  displayNumber: z.string(),
  givenOn: z.iso.date(),
  amountCentimes: z.number().int().positive(),
  recoveredCentimes: z.number().int().nonnegative(),
  remainingCentimes: z.number().int().nonnegative(),
  method: PayMethod,
  bankAccountId: Id.nullable(),
  bankAccountLabel: z.string().nullable(),
  cashRegisterId: Id.nullable(),
  cashRegisterName: z.string().nullable(),
  recoverMode: PayAdvanceRecoverMode,
  recoverCentimes: z.number().int().positive().nullable(),
  status: z.enum(['active', 'recovered']),
  note: z.string().nullable(),
  ledgerEntryId: Id.nullable(),
  createdAt: z.string(),
});

export const SalaryAdvanceDetail = z.strictObject({
  id: Id,
  displayNumber: z.string(),
  givenOn: z.iso.date(),
  amountCentimes: z.number().int().positive(),
  recoveredCentimes: z.number().int().nonnegative(),
  remainingCentimes: z.number().int().nonnegative(),
  method: PayMethod,
  bankAccountLabel: z.string().nullable(),
  cashRegisterName: z.string().nullable(),
  recoverMode: PayAdvanceRecoverMode,
  recoverCentimes: z.number().int().positive().nullable(),
  status: z.enum(['active', 'recovered']),
  note: z.string().nullable(),
  ledgerEntryId: Id.nullable(),
  createdAt: z.string(),
  employee: z.strictObject({
    id: Id,
    displayName: z.string(),
    idNumber: z.string().nullable(),
    cnssNumber: z.string().nullable(),
  }),
  company: z.strictObject({
    name: z.string(),
    address: z.string().nullable(),
    city: z.string().nullable(),
    ice: z.string().nullable(),
    rc: z.string().nullable(),
    cnss: z.string().nullable(),
  }),
  recoveries: z.array(z.strictObject({
    id: Id,
    runId: Id,
    runNumber: z.string().nullable(),
    year: z.number().int(),
    month: z.number().int(),
    payslipId: Id,
    payslipNumber: z.string(),
    amountCentimes: z.number().int().positive(),
    reversedAt: z.string().nullable(),
    createdAt: z.string(),
  })),
});

export const payrollAdvancesList = defineOp({
  name: 'payroll.advances_list',
  input: z.strictObject({ employeeId: Id.nullable().optional() }),
  output: z.array(SalaryAdvanceRow),
});

export const payrollAdvanceGet = defineOp({
  name: 'payroll.advance_get',
  input: z.strictObject({ advanceId: Id }),
  output: SalaryAdvanceDetail.nullable(),
});

export const payrollAdvanceGive = defineOp({
  name: 'payroll.advance_give',
  pinGate: 'amount',
  input: z.strictObject({
    clientEventId: Id,
    employeeId: Id,
    amountCentimes: Centimes,
    givenOn: z.iso.date(),
    method: PayMethod,
    bankAccountId: Id.nullable(),
    cashRegisterId: Id.nullable(),
    recoverMode: PayAdvanceRecoverMode.default('next'),
    recoverCentimes: Centimes.nullable().default(null),
    note: z.string().trim().max(300).nullable().default(null),
  }).refine((v) => (v.method === 'especes') === (v.cashRegisterId !== null), { message: 'cash_register_required' })
    .refine((v) => v.method !== 'especes' || v.bankAccountId === null, { message: 'bank_not_cash' })
    .refine((v) => v.recoverMode === 'next' ? v.recoverCentimes === null : (v.recoverCentimes !== null && v.recoverCentimes <= v.amountCentimes),
      { message: 'invalid_recover_amount' }),
  output: IdAnswer,
});

const KindBalance = z.strictObject({
  dueCentimes: z.number().int().nonnegative(),
  paidCentimes: z.number().int().nonnegative(),
  remainingCentimes: z.number().int().nonnegative(),
});

export const PayRunPaymentsSummary = z.strictObject({
  runId: Id,
  number: z.string().nullable(),
  status: z.enum(['brouillon', 'verifie', 'valide', 'annule']),
  totals: z.strictObject({
    wages: KindBalance,
    cnss: KindBalance,
    ir: KindBalance,
    cimr: KindBalance,
  }),
  payments: z.array(z.strictObject({
    id: Id,
    kind: PayRunPaymentKind,
    method: PayMethod,
    paidOn: z.iso.date(),
    amountCentimes: z.number().int().positive(),
    bankAccountId: Id.nullable(),
    bankAccountLabel: z.string().nullable(),
    cashRegisterId: Id.nullable(),
    cashRegisterName: z.string().nullable(),
    reference: z.string().nullable(),
    note: z.string().nullable(),
    ledgerEntryId: Id.nullable(),
    createdAt: z.string(),
  })),
  /** 1641: the payments the owner cancelled, with the reason; never counted in the totals. */
  cancelled: z.array(z.strictObject({
    id: Id,
    kind: PayRunPaymentKind,
    method: PayMethod,
    paidOn: z.iso.date(),
    amountCentimes: z.number().int().positive(),
    cancelledAt: z.string(),
    cancelReason: z.string(),
  })),
});

export const payrollRunPaymentsList = defineOp({
  name: 'payroll.run_payments_list',
  input: z.strictObject({ runId: Id }),
  output: PayRunPaymentsSummary,
});

export const payrollRunPay = defineOp({
  name: 'payroll.run_pay',
  stepUp: true,
  input: z.strictObject({
    clientEventId: Id,
    runId: Id,
    kind: PayRunPaymentKind,
    method: PayMethod,
    paidOn: z.iso.date(),
    amountCentimes: z.number().int().min(1).max(10_000_000_000),
    bankAccountId: Id.nullable(),
    cashRegisterId: Id.nullable(),
    reference: z.string().trim().max(80).nullable().default(null),
    note: z.string().trim().max(300).nullable().default(null),
  }).refine((v) => v.kind === 'wages' || v.method !== 'especes', { message: 'tax_not_cash' })
    .refine((v) => (v.method === 'especes') === (v.cashRegisterId !== null), { message: 'cash_register_required' })
    .refine((v) => v.method !== 'especes' || v.bankAccountId === null, { message: 'bank_not_cash' }),
  output: IdAnswer,
});

// 1641: a wrong payment is cancelled by the owner (PIN, a reason), never changed: its entry is reversed, cash goes back in.
export const payrollRunPaymentCancel = defineOp({
  name: 'payroll.run_payment_cancel',
  stepUp: true,
  input: z.strictObject({ clientEventId: Id, paymentId: Id, reason: z.string().trim().min(1).max(300) }),
  output: IdAnswer,
});

export const TransferBatchRow = z.strictObject({
  id: Id,
  format: z.enum(['simt34', 'csv']),
  bankAccountId: Id,
  bankAccountLabel: z.string().nullable(),
  beneficiaryCount: z.number().int().positive(),
  totalCentimes: z.number().int().positive(),
  fileName: z.string(),
  sha256: z.string(),
  createdAt: z.string(),
  /** 1171 (P1-12): set once the owner voided the file (it no longer blocks cash / cheque wages nor a new export). */
  voidedAt: z.string().nullable(),
  voidReason: z.string().nullable(),
});

export const payrollTransferBatchesList = defineOp({
  name: 'payroll.transfer_batches_list',
  input: z.strictObject({ runId: Id }),
  output: z.array(TransferBatchRow),
});

// 1171 (P1-12): while a run's exported transfer file is live, cash / cheque wages for the people in it are refused
// (wages_in_transfer_file, 409). The owner voids the file (PIN, a reason) before paying them another way.
export const payrollTransferBatchVoid = defineOp({
  name: 'payroll.transfer_batch_void',
  stepUp: true,
  input: z.strictObject({ clientEventId: Id, batchId: Id, reason: z.string().trim().min(1).max(300) }),
  output: IdAnswer,
});

export const PAYROLL_C8_OPS = [
  payrollPaymentSources,
  payrollAdvancesList,
  payrollAdvanceGet,
  payrollAdvanceGive,
  payrollRunPaymentsList,
  payrollRunPay,
  payrollRunPaymentCancel,
  payrollTransferBatchesList,
  payrollTransferBatchVoid,
] as const;

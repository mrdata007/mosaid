import { z } from 'zod';
import { defineOp } from '../op.js';
import { Decimal, Id, IdAnswer } from './common.js';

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

/** RIB marocain: 24 digits (spaces allowed when typed) whose last two are the key 97 - (first 22 × 100 mod 97). */
export function ribDigits(text: string): string | null {
  const digits = text.replace(/[\s.-]/g, '');
  if (!/^[0-9]{24}$/.test(digits)) return null;
  const key = 97n - ((BigInt(digits.slice(0, 22)) * 100n) % 97n);
  return key === BigInt(digits.slice(22)) ? digits : null;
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
  updatedAt: z.string(),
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
  ledgerKey: z.string().nullable(),
  system: z.boolean(),
  active: z.boolean(),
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
  seniorityStart: z.iso.date().nullable(),
  cimrMember: z.boolean(),
  contractKind: PayContractKind,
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

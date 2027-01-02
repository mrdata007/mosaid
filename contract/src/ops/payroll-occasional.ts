// W4-4 (1030-1031): occasional outside workers. A private person who is NOT staff is paid once for a service; the payer
// withholds IR at a flat rate on the gross with no deduction (CGI art. 58-II-C and 73-II-G-1°, Code général des impôts
// 2026, DGI). The rate is a dated legal parameter (payroll.occasional_withholding): no row for the payment date ->
// parameter_missing; a row the accountant has not signed -> a draft is allowed, confirming answers rate_unverified.
// Every op is a payroll op (prefix "payroll."): the company switch, the AI wall and "never a model tool" apply.
// Rights (reused, no new code): reads payroll.view; payees and drafts payroll.prepare; confirm payroll.pay (PIN);
// reverse a confirmed payment: owner only (PIN). RIB change: payroll.prepare (PIN), as payroll.rib_set.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { normalizeDigits } from '../imports/values.js';
import { Id, IdAnswer } from './common.js';
import { ribDigits } from './payroll.js';

/** The legal parameter code (value: {"rate_bp": n, ...}). */
export const OCCASIONAL_WITHHOLDING_CODE = 'payroll.occasional_withholding';

/**
 * The golden arithmetic (the database computes the same in app._occasional_amounts):
 * withholding = gross × rate_bp / 10 000, rounded half away from zero to the centime; net = gross − withholding.
 * Integer centimes only (BigInt: no float rounding). Throws on a non-positive gross or a rate outside 0..10 000.
 */
export function occasionalWithholding(grossCentimes: number, rateBp: number): { withholdingCentimes: number; netCentimes: number } {
  if (!Number.isSafeInteger(grossCentimes) || grossCentimes <= 0) throw new RangeError('gross');
  if (!Number.isInteger(rateBp) || rateBp < 0 || rateBp > 10_000) throw new RangeError('rate');
  const product = BigInt(grossCentimes) * BigInt(rateBp);
  const whole = product / 10_000n;
  // Both factors are positive: half away from zero = half up.
  const withholding = (product % 10_000n) * 2n >= 10_000n ? whole + 1n : whole;
  return { withholdingCentimes: Number(withholding), netCentimes: grossCentimes - Number(withholding) };
}

/** CIN (or carte de séjour): one or two letters then digits, typed with or without spaces, kept in capitals. */
export const Cin = z
  .string()
  .max(20)
  .transform((s) => normalizeDigits(s).replace(/[\s.-]/g, '').toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{1,2}[0-9]{3,8}$/));
const Rib = z.string().max(40).transform((s, ctx) => {
  const digits = ribDigits(s);
  if (digits === null) {
    ctx.addIssue({ code: 'custom', message: 'invalid_rib' });
    return z.NEVER;
  }
  return digits;
});
const Text = (max: number) => z.string().trim().min(1).max(max);
/** Up to 1 000 000 DH per payment. */
const Gross = z.number().int().min(1).max(100_000_000);
/** 'cheque' is a known method the database refuses (occasional_cheque_unsupported, 409) until the cheque register (0991)
 *  carries it; virement only for now (Fable W4-4 review). Cash is not a method here (control account). */
export const OccasionalMethod = z.enum(['virement', 'cheque']);
export const OccasionalStatus = z.enum(['brouillon', 'valide', 'annule']);
const Year = z.number().int().min(2000).max(2100);
const Day = z.iso.date();

export const OccasionalPayee = z.strictObject({
  id: Id,
  fullName: z.string(),
  cin: z.string(),
  address: z.string(),
  ribLast4: z.string().nullable(),
  ribChangedAt: z.string().nullable(),
  createdAt: z.string(),
});

export const payrollOccasionalPayeesList = defineOp({
  name: 'payroll.occasional_payees_list',
  input: z.strictObject({}),
  output: z.array(OccasionalPayee),
});

/** payeeId null = a new payee. The CIN is unique in the company (duplicate_id_number). */
export const payrollOccasionalPayeeSave = defineOp({
  name: 'payroll.occasional_payee_save',
  input: z.strictObject({ clientEventId: Id, payeeId: Id.nullable(), fullName: Text(120), cin: Cin, address: Text(300) }),
  output: IdAnswer,
});

/** The RIB is sealed by the API (like payroll.rib_set): only its last four digits are ever read back. PIN. */
export const payrollOccasionalPayeeRibSet = defineOp({
  name: 'payroll.occasional_payee_rib_set',
  input: z.strictObject({ clientEventId: Id, payeeId: Id, rib: Rib }),
  output: IdAnswer,
  stepUp: true,
});

/** The dated legal row for a payment date (parameter_missing when none): the screen shows the rate and its source. */
export const OccasionalRate = z.strictObject({
  code: z.string(),
  rateBp: z.number().int(),
  validFrom: z.string(),
  validTo: z.string().nullable(),
  sourceUrl: z.string(),
  sourceDate: z.string(),
  /** Opened by evidence in legal_parameter_signoffs (an accountant's signature, or the owner's decision of 1640):
   *  confirming needs it (rate_unverified otherwise). */
  verified: z.boolean(),
});
export const payrollOccasionalRate = defineOp({
  name: 'payroll.occasional_rate',
  input: z.strictObject({ on: Day }),
  output: OccasionalRate,
});

export const OccasionalPaymentRow = z.strictObject({
  id: Id,
  payeeId: Id,
  payeeName: z.string(),
  paidOn: z.string(),
  description: z.string(),
  method: OccasionalMethod,
  grossCentimes: z.number().int(),
  rateBp: z.number().int(),
  withholdingCentimes: z.number().int(),
  netCentimes: z.number().int(),
  status: OccasionalStatus,
  /** OCC-YYYY-NNNN, given at confirmation. */
  number: z.string().nullable(),
  confirmedAt: z.string().nullable(),
  cancelledAt: z.string().nullable(),
});

export const payrollOccasionalList = defineOp({
  name: 'payroll.occasional_list',
  input: z.strictObject({ year: Year }),
  output: z.array(OccasionalPaymentRow),
});

/** The payer's masthead (the company's legal details). */
export const OccasionalCompany = z.strictObject({
  name: z.string(),
  ice: z.string().nullable(),
  taxId: z.string().nullable(),
  rc: z.string().nullable(),
  address: z.string().nullable(),
  city: z.string().nullable(),
});

/** One payment with what its voucher prints (payee, company, legal source of the rate, net in French words). */
export const OccasionalPayment = OccasionalPaymentRow.extend({
  payee: z.strictObject({ fullName: z.string(), cin: z.string(), address: z.string(), ribLast4: z.string().nullable() }),
  company: OccasionalCompany,
  rate: z.strictObject({ code: z.string(), validFrom: z.string(), sourceUrl: z.string(), sourceDate: z.string() }),
  netWordsFr: z.string(),
  createdAt: z.string(),
  cancelReason: z.string().nullable(),
});
export const payrollOccasionalGet = defineOp({
  name: 'payroll.occasional_get',
  input: z.strictObject({ paymentId: Id }),
  output: OccasionalPayment,
});

/** A draft: the database reads the rate for paidOn (never in the future) and computes the amounts. */
export const payrollOccasionalCreate = defineOp({
  name: 'payroll.occasional_create',
  input: z.strictObject({
    clientEventId: Id,
    payeeId: Id,
    paidOn: Day,
    grossCentimes: Gross,
    description: Text(300),
    method: OccasionalMethod,
    bankAccountId: Id.nullable().optional(),
  }),
  output: IdAnswer,
});

/** Drop a draft (never numbered, never posted). */
export const payrollOccasionalDiscard = defineOp({
  name: 'payroll.occasional_discard',
  input: z.strictObject({ clientEventId: Id, paymentId: Id }),
  output: IdAnswer,
});

/** Number, signed rate, posting (Dr 61351 / Cr 44525 / Cr bank). PIN, like supplier_payments.record. */
export const payrollOccasionalConfirm = defineOp({
  name: 'payroll.occasional_confirm',
  input: z.strictObject({ clientEventId: Id, paymentId: Id }),
  output: IdAnswer,
  stepUp: true,
});

/** Reverse a confirmed payment (the mirror entry, the number stays used). Owner only, PIN, a reason. */
export const payrollOccasionalReverse = defineOp({
  name: 'payroll.occasional_reverse',
  input: z.strictObject({ clientEventId: Id, paymentId: Id, reason: Text(300) }),
  output: IdAnswer,
  stepUp: true,
});

/** The yearly list per payee for the annual declaration (confirmed payments of the year, by payment date). */
export const OccasionalYearRow = z.strictObject({
  payeeId: Id,
  fullName: z.string(),
  cin: z.string(),
  address: z.string(),
  payments: z.number().int(),
  grossCentimes: z.number().int(),
  withholdingCentimes: z.number().int(),
  netCentimes: z.number().int(),
});
export const payrollOccasionalYear = defineOp({
  name: 'payroll.occasional_year',
  input: z.strictObject({ year: Year }),
  output: z.strictObject({ company: OccasionalCompany, rows: z.array(OccasionalYearRow) }),
});

export const OCCASIONAL_OPS = [
  payrollOccasionalPayeesList, payrollOccasionalPayeeSave, payrollOccasionalPayeeRibSet, payrollOccasionalRate,
  payrollOccasionalList, payrollOccasionalGet, payrollOccasionalCreate, payrollOccasionalDiscard,
  payrollOccasionalConfirm, payrollOccasionalReverse, payrollOccasionalYear,
] as const;

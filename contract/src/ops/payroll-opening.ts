// Payroll: the opening year to date, "reprise des cumuls" (1177-1179, Ali 2026-12-02, Fable's design). A company that
// starts Mosaid payroll after January types, per employee and year, what the earlier payroll paid and withheld before
// the person's first Mosaid payslip of the year. The run adds it to the year to date (cumulative IR, frais pro cap) and
// the état 9421 declares it; no ledger entry, bank file or CNSS line ever comes from it. One current row per person and
// year (a correction is a new version, signed); locked once a payslip of that person for that year is posted.
// Every op is a payroll op (prefix "payroll."): the company switch, the AI wall and "never a model tool" apply.
// Rights (reused): the list payroll.view; entering payroll.prepare (owner and RH). No PIN (record keeping).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer } from './common.js';

const Year = z.number().int().min(2000).max(2100);
const Money = z.number().int().min(0).max(100_000_000_000);
const C = z.number().int();

/** The exempt codes of the 9421 an opening row can name (other = NAT_ELEM_EXO_25). */
export const OPENING_EXEMPT_CODES = ['transport', 'panier', 'representation', 'other'] as const;
export const OpeningExempt = z.strictObject({
  transport: Money.optional(),
  panier: Money.optional(),
  representation: Money.optional(),
  other: Money.optional(),
});

/** The figures of an opening row (integer centimes; days: CNSS declared days). */
export const OpeningYtdFigures = z.strictObject({
  /** Months paid by the earlier payroll this year (1-11). */
  monthsPaid: z.number().int().min(1).max(11),
  /** All gains, exempt included. */
  grossCentimes: Money,
  grossTaxableCentimes: Money,
  fraisProCentimes: Money,
  netTaxableCentimes: Money,
  irCentimes: Money,
  daysDeclared: z.number().int().min(0).max(286),
  /** The family reductions actually deducted since January, as on the last earlier payslip (1 person, 6 months: 300,00).
   *  The run converts them x 12 to the engine's annual form (1178). */
  familyDeductedCentimes: Money,
  exempt: OpeningExempt,
  cnssEmployeeCentimes: Money,
  amoEmployeeCentimes: Money,
  cimrEmployeeCentimes: Money,
  insuranceEmployeeCentimes: Money,
});
export type OpeningYtdFigures = z.output<typeof OpeningYtdFigures>;

const Note = z.string().trim().max(300).nullable().transform((s) => (s ? s : null));

/** The same checks as the database (opening_ytd_exempt_over, invalid_input), said before the call. */
export function openingYtdProblem(
  f: OpeningYtdFigures,
): 'taxable_over_gross' | 'deductions_over_taxable' | 'deductions_over_contributions' | 'days_over' | 'exempt_over' | null {
  if (f.grossTaxableCentimes > f.grossCentimes) return 'taxable_over_gross';
  if (f.fraisProCentimes + f.netTaxableCentimes > f.grossTaxableCentimes) return 'deductions_over_taxable';
  // Fable S2-1: the deductions the 9421 declares (taxable - frais pro - net taxable) within the contributions typed. The
  // server also bounds the family reductions, the frais pro and the IR by the year's legal rows (invalid_input, DETAIL).
  if (f.grossTaxableCentimes - f.fraisProCentimes - f.netTaxableCentimes
    > f.cnssEmployeeCentimes + f.amoEmployeeCentimes + f.cimrEmployeeCentimes + f.insuranceEmployeeCentimes) return 'deductions_over_contributions';
  if (f.daysDeclared > 26 * f.monthsPaid) return 'days_over';
  const exempt = OPENING_EXEMPT_CODES.reduce((s, k) => s + (f.exempt[k] ?? 0), 0);
  if (exempt > f.grossCentimes - f.grossTaxableCentimes) return 'exempt_over';
  return null;
}

export const OpeningYtdRow = z.strictObject({
  id: Id,
  version: z.number().int(),
  kind: z.enum(['amounts', 'none']),
  monthsPaid: z.number().int(),
  grossCentimes: C,
  grossTaxableCentimes: C,
  fraisProCentimes: C,
  netTaxableCentimes: C,
  irCentimes: C,
  daysDeclared: z.number().int(),
  familyDeductedCentimes: C,
  exempt: z.record(z.string(), C),
  cnssEmployeeCentimes: C,
  amoEmployeeCentimes: C,
  cimrEmployeeCentimes: C,
  insuranceEmployeeCentimes: C,
  note: z.string().nullable(),
  enteredAt: z.string(),
  enteredByName: z.string().nullable(),
});

/** entered / none ("no earlier pay"); locked = a payslip of the year is posted and there is no row; missing = employed
 *  before this month (any hiring year): the first run after January refuses the person (opening_ytd_missing);
 *  not_needed = hired this month or later. */
export const OPENING_STATES = ['entered', 'none', 'locked', 'missing', 'not_needed'] as const;
export const OpeningYtdPerson = z.strictObject({
  employeeId: Id,
  displayName: z.string(),
  idNumber: z.string().nullable(),
  cnssNumber: z.string().nullable(),
  hiredOn: z.string().nullable(),
  leftOn: z.string().nullable(),
  /** A payslip of the year is posted: nothing can be entered any more. */
  locked: z.boolean(),
  state: z.enum(OPENING_STATES),
  opening: OpeningYtdRow.nullable(),
});
export type OpeningYtdPerson = z.output<typeof OpeningYtdPerson>;

export const payrollOpeningYtdList = defineOp({
  name: 'payroll.opening_ytd_list',
  input: z.strictObject({ year: Year }),
  output: z.array(OpeningYtdPerson),
});

/** The cumulative figures (a new version, signed by the caller). Refused once the year is locked (opening_ytd_locked). */
export const payrollOpeningYtdSet = defineOp({
  name: 'payroll.opening_ytd_set',
  input: z.strictObject({ clientEventId: Id, employeeId: Id, year: Year, figures: OpeningYtdFigures, note: Note }),
  output: IdAnswer,
});

/** "No earlier pay this year" for that person (a new version, every figure 0): the run guard is satisfied. */
export const payrollOpeningYtdNone = defineOp({
  name: 'payroll.opening_ytd_none',
  input: z.strictObject({ clientEventId: Id, employeeId: Id, year: Year, note: Note }),
  output: IdAnswer,
});

/** "No earlier pay" for every person listed, in one call (one signed row each). People who already have a row or a
 *  posted payslip of the year are left as they are. Answers the event id. */
export const payrollOpeningYtdNoneAll = defineOp({
  name: 'payroll.opening_ytd_none_all',
  input: z.strictObject({ clientEventId: Id, year: Year, employeeIds: z.array(Id).min(1).max(2000), note: Note }),
  output: IdAnswer,
});

export const OPENING_OPS = [payrollOpeningYtdList, payrollOpeningYtdSet, payrollOpeningYtdNone, payrollOpeningYtdNoneAll] as const;

/** The CSV template's columns, in order (one line per person; amounts in dirhams with a comma or a dot). */
export const OPENING_CSV_COLUMNS = ['cin_ou_cnss', 'nom', 'mois', 'brut', 'brut_imposable', 'frais_pro', 'net_imposable', 'ir',
  'jours_cnss', 'reductions_famille', 'exo_transport', 'exo_panier', 'exo_representation', 'exo_autres', 'cnss', 'amo', 'cimr',
  'assurance'] as const;

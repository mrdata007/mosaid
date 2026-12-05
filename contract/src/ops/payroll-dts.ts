// Payroll C11 (1110-1111): the annual salary declaration (DGI état 9421, "déclaration des traitements et salaires",
// Simpl-IR EDI v5.1). The database answers the year from POSTED payroll (app.payroll_dts_year, integer centimes) and
// names what is missing; the API writes the XML (POST /v1/payroll/dts/file) only when nothing is missing. Mosaid never
// contacts the DGI: the user uploads the file on Simpl-IR. The file is "à vérifier sur SIMPL-IR avant le premier dépôt":
// no official XSD is published (the DGI keeps traitementSalaire.xsd on its side).
// Every op is a payroll op (prefix "payroll."): the company switch, the AI wall and "never a model tool" apply.
// Rights (reused): reads payroll.view; identities payroll.prepare; the declarant, the IR payments and the year
// (the file) payroll.declare. No PIN (reads and record keeping).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { normalizeDigits } from '../imports/values.js';
import { Id, IdAnswer } from './common.js';

/** The version of the DGI cahier des charges the file follows (July 2026, declarations of 2026 filed in 2027). */
export const DTS_VERSION = '5.1';
export const DtsDocType = z.enum(['cin', 'carte_sejour']);
/** Annexe 2 §4: SIR télépaiement (Simpl-IR), ES espèces, CH chèque. A bank transfer has no code. */
export const DtsMeans = z.enum(['SIR', 'ES', 'CH']);
export const DtsCommuneCode = z.string().regex(/^[0-9]{3}\.[0-9]{2}\.[0-9]{2}$/);
const Year = z.number().int().min(2000).max(2100);
const Day = z.iso.date();
const Name = z.string().trim().min(1).max(60);
const Opt = (max: number) => z.string().trim().max(max).nullable().transform((s) => (s ? s : null));
/** CIN or carte de séjour number: letters and digits, typed with or without spaces, kept in capitals. */
export const DtsIdNumber = z.string().max(30).transform((s) => s.replace(/[\s.-]/g, '').toUpperCase()).pipe(z.string().regex(/^[A-Z0-9]{4,20}$/));
const Money = z.number().int().min(0).max(100_000_000_000);

export const DtsCommune = z.strictObject({ code: z.string(), label: z.string() });
export const payrollDtsCommunes = defineOp({
  name: 'payroll.dts_communes',
  input: z.strictObject({}),
  output: z.array(DtsCommune),
});

/** What Mosaid already knows of the company (read-only here, set on the company's legal card) and what the declaration adds. */
export const DtsDeclarant = z.strictObject({
  legal: z.strictObject({
    legalName: z.string().nullable(),
    legalForm: z.string().nullable(),
    taxId: z.string().nullable(),
    address: z.string().nullable(),
    city: z.string().nullable(),
    cnssNumber: z.string().nullable(),
    tradeRegister: z.string().nullable(),
    professionalTax: z.string().nullable(),
    phone: z.string().nullable(),
    email: z.string().nullable(),
  }),
  /** Entreprise individuelle / auto-entrepreneur: no raison sociale needed. Every company names its legal representative (owner*). */
  naturalPerson: z.boolean(),
  communeCode: z.string().nullable(),
  communeLabel: z.string().nullable(),
  fax: z.string().nullable(),
  ownerLastName: z.string().nullable(),
  ownerFirstName: z.string().nullable(),
  ownerIdDocType: DtsDocType.nullable(),
  ownerIdNumber: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export const payrollDtsDeclarant = defineOp({
  name: 'payroll.dts_declarant',
  input: z.strictObject({}),
  output: DtsDeclarant,
});

/** Saves the whole row (null clears a field). owner* = the legal representative (gérant) or the sole owner: header nom, prenom, numeroCIN. */
export const payrollDtsDeclarantSet = defineOp({
  name: 'payroll.dts_declarant_set',
  input: z.strictObject({
    clientEventId: Id,
    communeCode: DtsCommuneCode.nullable(),
    fax: z.string().transform(normalizeDigits).pipe(z.string().trim().regex(/^$|^[0-9+][0-9 ]{5,19}$/)).nullable().transform((s) => (s ? s : null)),
    ownerLastName: Opt(60),
    ownerFirstName: Opt(60),
    ownerIdDocType: DtsDocType.nullable(),
    ownerIdNumber: DtsIdNumber.nullable(),
  }).refine((i) => (i.ownerLastName === null) === (i.ownerFirstName === null), { message: 'owner_name' })
    .refine((i) => (i.ownerIdDocType === null) === (i.ownerIdNumber === null), { message: 'owner_id' }),
  output: IdAnswer,
});

export const DtsIdentityRow = z.strictObject({
  employeeId: Id,
  displayName: z.string(),
  active: z.boolean(),
  /** employees.id_number (set on the employee card): the number; idDocType says which tag carries it. */
  idNumber: z.string().nullable(),
  cnssNumber: z.string().nullable(),
  lastName: z.string().nullable(),
  firstName: z.string().nullable(),
  idDocType: DtsDocType.nullable(),
  taxId: z.string().nullable(),
  pprNumber: z.string().nullable(),
  employeeNumber: z.string().nullable(),
});
export const payrollDtsIdentities = defineOp({
  name: 'payroll.dts_identities',
  input: z.strictObject({}),
  output: z.array(DtsIdentityRow),
});

/** Nom and prénom as on the CIN (Latin letters), the document kind; IF, PPR and matricule only when the person has one. */
export const payrollDtsIdentitySet = defineOp({
  name: 'payroll.dts_identity_set',
  input: z.strictObject({
    clientEventId: Id,
    employeeId: Id,
    lastName: Name,
    firstName: Name,
    idDocType: DtsDocType,
    taxId: z.string().transform(normalizeDigits).pipe(z.string().trim().regex(/^$|^[0-9]{1,15}$/)).nullable().transform((s) => (s ? s : null)),
    pprNumber: z.string().transform(normalizeDigits).pipe(z.string().trim().toUpperCase().regex(/^$|^[A-Z0-9]{1,20}$/)).nullable().transform((s) => (s ? s : null)),
    /** Digits only until a file Simpl-IR accepts proves otherwise (matricule_digits_only from the server). */
    employeeNumber: z.string().transform(normalizeDigits).pipe(z.string().trim().regex(/^$|^[0-9]{1,20}$/)).nullable().transform((s) => (s ? s : null)),
  }),
  output: IdAnswer,
});

export const IrRemittanceRow = z.strictObject({
  id: Id,
  year: z.number().int(),
  month: z.number().int(),
  paidOn: z.string(),
  principalCentimes: z.number().int(),
  penaltyCentimes: z.number().int(),
  majorationCentimes: z.number().int(),
  totalCentimes: z.number().int(),
  means: DtsMeans,
  reference: z.string().nullable(),
  receiptNumber: z.string().nullable(),
  status: z.enum(['valide', 'annule']),
  cancelledAt: z.string().nullable(),
});
/** Per month: the IR withheld (posted payslips of the pay month + confirmed occasional withholdings) and what was paid. */
export const IrRemittanceMonth = z.strictObject({
  month: z.number().int(),
  withheldCentimes: z.number().int(),
  paidPrincipalCentimes: z.number().int(),
});
export const payrollIrRemittances = defineOp({
  name: 'payroll.ir_remittances',
  input: z.strictObject({ year: Year }),
  output: z.strictObject({ rows: z.array(IrRemittanceRow), months: z.array(IrRemittanceMonth) }),
});

/** One IR payment as the Simpl-IR receipt shows it (penalty and majoration as charged; Mosaid never computes them). */
export const payrollIrRemittanceAdd = defineOp({
  name: 'payroll.ir_remittance_add',
  input: z.strictObject({
    clientEventId: Id,
    year: Year,
    month: z.number().int().min(1).max(12),
    paidOn: Day,
    principalCentimes: Money,
    penaltyCentimes: Money,
    majorationCentimes: Money,
    means: DtsMeans,
    reference: Opt(60),
    receiptNumber: Opt(60),
  }).refine((i) => i.principalCentimes + i.penaltyCentimes + i.majorationCentimes > 0, { message: 'amount' }),
  output: IdAnswer,
});

export const payrollIrRemittanceCancel = defineOp({
  name: 'payroll.ir_remittance_cancel',
  input: z.strictObject({ clientEventId: Id, remittanceId: Id }),
  output: IdAnswer,
});

/** Blocking (the file is refused until fixed). */
export const DTS_MISSING_CODES = ['company_tax_id', 'company_legal_name', 'company_owner_name', 'company_owner_id', 'company_commune',
  'company_address', 'employee_name', 'employee_id_number', 'employee_address', 'employee_marital_status', 'employee_rate_code'] as const;
/** Not blocking (the file can be made; check before filing). */
export const DTS_WARNING_CODES = ['company_cnss_number', 'company_trade_register', 'company_professional_tax', 'employee_cnss_number',
  'employee_days_over', 'runs_not_posted', 'ir_payment_missing', 'ir_payment_differs', 'nothing_paid'] as const;
export type DtsMissingCode = (typeof DTS_MISSING_CODES)[number];
export type DtsWarningCode = (typeof DTS_WARNING_CODES)[number];

export const DtsIssue = z.strictObject({
  code: z.string(),
  subject: z.enum(['company', 'employee', 'payroll']),
  /** employee: the person (id and display name). */
  id: Id.optional(),
  name: z.string().optional(),
  /** payroll: the months concerned. */
  months: z.array(z.number().int()).optional(),
});

const C = z.number().int();
export const DtsPerson = z.strictObject({
  employeeId: Id,
  displayName: z.string(),
  lastName: z.string().nullable(),
  firstName: z.string().nullable(),
  idDocType: DtsDocType.nullable(),
  idNumber: z.string().nullable(),
  address: z.string().nullable(),
  cnssNumber: z.string().nullable(),
  taxId: z.string().nullable(),
  pprNumber: z.string().nullable(),
  employeeNumber: z.string().nullable(),
  payslips: z.number().int(),
  days: z.number().int(),
  /** Still on the staff at 31 December (hired by then, not left before). Information only: effectifTotal counts everyone paid. */
  presentAtYearEnd: z.boolean(),
  grossCentimes: C,
  exemptCentimes: C,
  instalmentsCentimes: C,
  allowancesCentimes: C,
  benefitsCentimes: C,
  grossTaxableCentimes: C,
  fraisProCentimes: C,
  retirementCentimes: C,
  otherDeductionsCentimes: C,
  totalDeductionsCentimes: C,
  netTaxableCentimes: C,
  irCentimes: C,
  dependents: z.number().int(),
  reductions: z.number().int(),
  maritalStatus: z.enum(['celibataire', 'marie', 'divorce', 'veuf']).nullable(),
  fraisProRateBp: z.number().nullable(),
  rateCode: z.string().nullable(),
  exempt: z.array(z.strictObject({ code: z.string(), centimes: C })),
  /** 1179: the months taken over from the earlier payroll (the opening year to date; 0 without one). */
  openingMonths: z.number().int().optional(),
});

export const DtsOccasional = z.strictObject({
  payeeId: Id,
  fullName: z.string(),
  cin: z.string(),
  address: z.string(),
  payments: z.number().int(),
  grossCentimes: C,
  irCentimes: C,
});

export const DtsPaymentMonth = z.strictObject({
  month: z.number().int(),
  totalCentimes: C,
  lastPaidOn: z.string(),
  rows: z.array(z.strictObject({
    reference: z.string().nullable(),
    receiptNumber: z.string().nullable(),
    totalCentimes: C,
    principalCentimes: C,
    penaltyCentimes: C,
    majorationCentimes: C,
    paidOn: z.string(),
    means: DtsMeans,
  })),
});

export const DtsYear = z.strictObject({
  year: z.number().int(),
  dtsVersion: z.string(),
  declarant: z.strictObject({
    taxId: z.string().nullable(),
    legalName: z.string().nullable(),
    naturalPerson: z.boolean(),
    lastName: z.string().nullable(),
    firstName: z.string().nullable(),
    idDocType: DtsDocType.nullable(),
    idNumber: z.string().nullable(),
    communeCode: z.string().nullable(),
    address: z.string().nullable(),
    cnssNumber: z.string().nullable(),
    tradeRegister: z.string().nullable(),
    professionalTax: z.string().nullable(),
    phone: z.string().nullable(),
    fax: z.string().nullable(),
    email: z.string().nullable(),
  }),
  /** total = effectifTotal = permanent: everyone paid as permanent staff in the year (as in a file Simpl-IR accepted). */
  headcount: z.strictObject({ permanent: z.number().int(), occasional: z.number().int(), trainees: z.number().int(), total: z.number().int() }),
  people: z.array(DtsPerson),
  occasional: z.array(DtsOccasional),
  payments: z.array(DtsPaymentMonth),
  totals: z.strictObject({
    permanent: z.strictObject({ grossCentimes: C, grossTaxableCentimes: C, totalDeductionsCentimes: C, netTaxableCentimes: C, irCentimes: C }),
    occasional: z.strictObject({ grossCentimes: C, irCentimes: C }),
    paidCentimes: C,
  }),
  /** The same figures read straight from the posted payslips: they equal totals.permanent. */
  /** payslips counts the opening rows too (openingRows of them, 1179). */
  check: z.strictObject({ payslips: z.number().int(), openingRows: z.number().int().optional(), grossCentimes: C, grossTaxableCentimes: C, netTaxableCentimes: C, irCentimes: C }),
  missing: z.array(DtsIssue),
  warnings: z.array(DtsIssue),
});
export type DtsYear = z.output<typeof DtsYear>;

/** The whole year, as the file will carry it (payroll.declare). The screen shows the missing list and the totals. */
export const payrollDtsYear = defineOp({
  name: 'payroll.dts_year',
  input: z.strictObject({ year: Year }),
  output: DtsYear,
});

export const DTS_OPS = [payrollDtsCommunes, payrollDtsDeclarant, payrollDtsDeclarantSet, payrollDtsIdentities, payrollDtsIdentitySet,
  payrollIrRemittances, payrollIrRemittanceAdd, payrollIrRemittanceCancel, payrollDtsYear] as const;

/** POST /v1/payroll/dts/file { year, format } -> the XML alone (the default: Simpl-IR accepted a plain XML) or a zip
 *  with the XML at its root. 409 dts_incomplete while the year's missing list is not empty. */
export const DTS_FILE_PATH = '/v1/payroll/dts/file';
export const DtsFileBody = z.strictObject({ year: Year, format: z.enum(['zip', 'xml']).default('xml') });
/** The name of the file Simpl-IR accepted: TraitementEtSalaire_<IF>_<year>.xml. */
export function dtsFileName(taxId: string, year: number, ext: 'xml' | 'zip'): string {
  return `TraitementEtSalaire_${taxId.replace(/[^A-Za-z0-9]/g, '')}_${year}.${ext}`;
}

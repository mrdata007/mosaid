// Customers and the Checker's text checks (Plan 4b S1; database: 0024). Legal fields are a text
// layer checked by the Checker: every create / legal change opens a check in the database.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { FiscalKind, GroupKey, Id, IdAnswer, listPage, listQuery, Name, Ok, PhotoPath, Timestamp } from './common.js';
import { ActivityState, IsoDate } from './sales.js';
import { legalIdSchema, RC_CITY_MAX } from '../legal-ids.js';
import { PartnerPhone } from '../partner-phone.js';

// The legal-id rules (ICE / IF / RC / patente) and the import's header synonyms, exported with the partners.
export * from '../legal-ids.js';
// The partner phone rule (G10): digits and separators, 8 to 15 digits; refused text never reaches the database.
export * from '../partner-phone.js';

// ---- company legal details (P-21, 0106) ----------------------------------------------------
// Here and not in core.ts: the shell loads core.ts first and never reads them (first load budget, web/tools/bundle-budget.mjs).

/** The legal forms offered on the form (the printed text; same list as app._legal_forms, 0106). */
export const LEGAL_FORMS = [
  'SARL',
  'SARL AU',
  'SA',
  'SAS',
  'SNC',
  'SCS',
  'SCA',
  'GIE',
  'Entreprise individuelle',
  'Auto-entrepreneur',
  'Coopérative',
  'Association',
] as const;
export const LegalForm = z.enum(LEGAL_FORMS);

/** Digits only once the spaces are removed (the server removes them too and checks again). */
const digits = (min: number, max: number) =>
  z
    .string()
    .max(40)
    .refine((v) => new RegExp(`^[0-9]{${min},${max}}$`).test(v.replace(/\s/g, '')), { message: `${min}-${max} chiffres` });
const legalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    // eslint-disable-next-line no-control-regex
    .regex(/^[^\u0000-\u001f]*$/);

/**
 * ICE / IF / RC / patente: the shared rule of legal-ids.ts (0197; spaces, dots, dashes removed: ICE 15 digits,
 * IF 6-10, RC 1-10 with its city, TP 5-12). CNSS 7-10, RIB 24 digits (spaces removed). [Verify with the accountant.]
 */
export const CompanyLegalInput = z.strictObject({
  legalName: legalText(200).nullable().optional(),
  legalForm: LegalForm.nullable().optional(),
  /** The share capital in centimes; printed by the server as "100 000 DH". */
  capitalCentimes: z.number().int().min(0).max(1_000_000_000_000_000).nullable().optional(),
  ice: legalIdSchema('ice').nullable().optional(),
  taxId: legalIdSchema('taxId').nullable().optional(),
  tradeRegister: legalIdSchema('tradeRegister').nullable().optional(),
  /** The court city of the RC (required by the server when an RC is set). */
  tradeRegisterCity: legalText(60).nullable().optional(),
  professionalTax: legalIdSchema('professionalTax').nullable().optional(),
  cnssNumber: digits(7, 10).nullable().optional(),
  address: legalText(300).nullable().optional(),
  city: legalText(80).nullable().optional(),
  phone: z
    .string()
    .max(30)
    .refine((v) => /^\+?[0-9]{9,15}$/.test(v.replace(/[\s.-]/g, '')), { message: 'téléphone' })
    .nullable()
    .optional(),
  email: z
    .string()
    .trim()
    .max(120)
    .regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/)
    .nullable()
    .optional(),
  bankName: legalText(100).nullable().optional(),
  bankAccount: digits(24, 24).nullable().optional(),
});

export const CompanyLegal = z.strictObject({
  legalName: z.string().nullable(),
  legalForm: z.string().nullable(),
  capitalText: z.string().nullable(),
  /** null when the stored text is not in the server's own format (typed before 0106). */
  capitalCentimes: z.number().int().nullable(),
  ice: z.string().nullable(),
  taxId: z.string().nullable(),
  tradeRegister: z.string().nullable(),
  tradeRegisterCity: z.string().nullable(),
  professionalTax: z.string().nullable(),
  cnssNumber: z.string().nullable(),
  address: z.string().nullable(),
  city: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  bankName: z.string().nullable(),
  bankAccount: z.string().nullable(),
  /** 0 = never saved. */
  legalRev: z.number().int(),
  /** The Checker's state of this revision ('company_legal' check; invoicing live needs it approved). */
  checkStatus: z.enum(['none', 'waiting', 'approved', 'rejected', 'superseded']),
  updatedAt: z.string().nullable(),
  /** 1614, only when asked (withFiscal): what fiscal.set_company writes. */
  fiscal: z.strictObject({
    kind: FiscalKind,
    publicProcurement: z.boolean(),
    turnoverCentimes: z.number().int().nullable(),
    arfIssuedOn: z.string().nullable(),
    /** A date was entered before: changing it needs a reason (renewal, correction). */
    arfWasRecorded: z.boolean(),
  }).optional(),
});

/** company.edit (owner / admin template). The company's legal details as stored, with the Checker state. */
export const companyLegalGet = defineOp({
  name: 'company.legal_get',
  /** withFiscal: opt-in, so a page opened before 1614 keeps the answer it knows. */
  input: z.strictObject({ withFiscal: z.literal(true).optional() }),
  output: CompanyLegal,
});

/**
 * company.edit. Keys absent keep their value, null clears. A real change bumps the revision and opens
 * the Checker's 'company_legal' check; the same values again change nothing (replay-safe). Wrong shape
 * -> invalid_ice (ICE) / invalid_amount (capital) / invalid_event (the rest; also an RC without its city).
 */
export const companySetLegalDetails = defineOp({
  name: 'company.set_legal_details',
  input: CompanyLegalInput,
  output: z.strictObject({ legalRev: z.number().int() }),
  stepUp: true,
});

/**
 * The photo column of a partner made without a picture (the column stays NOT NULL). One place for
 * both magic values: the Odoo importer's and the web's (verdict V4 §6). The web never shows it.
 */
export const PHOTO_PLACEHOLDER_ODOO = 'placeholder:odoo-import';
export const PHOTO_PLACEHOLDER_WEB = 'placeholder:web';

/**
 * Legal / contact fields as the database takes them (0197 _partner_fields). ICE / IF / RC / patente:
 * the hard rule of legal-ids.ts (spaces, dots, dashes allowed; the database removes them, stores the
 * digits and checks again: ICE -> invalid_ice, the others -> invalid_event). A value of unusual length
 * is accepted (the form warns, legalIdWarning).
 */
export const PartnerLegal = z.strictObject({
  legalName: z.string().trim().min(1).max(200).nullable().optional(),
  ice: legalIdSchema('ice').nullable().optional(),
  taxId: legalIdSchema('taxId').nullable().optional(),
  /** RC (registre de commerce) number, 0197. */
  tradeRegister: legalIdSchema('tradeRegister').nullable().optional(),
  /** The court city of the RC ("RC 12345 Casablanca"), 0197. Optional (the form warns when missing). */
  tradeRegisterCity: z.string().trim().min(1).max(RC_CITY_MAX).regex(/^[^\u0000-\u001f]*$/).nullable().optional(),
  /** Patente / TP (taxe professionnelle), 0197. */
  professionalTax: legalIdSchema('professionalTax').nullable().optional(),
  address: z.string().trim().min(1).max(300).nullable().optional(),
  city: z.string().trim().min(1).max(100).nullable().optional(),
  phone: PartnerPhone.nullable().optional(),
  isCompany: z.boolean().optional(),
  paymentTermsDays: z.number().int().min(0).max(3650).nullable().optional(),
});

export const CheckStatus = z.enum(['none', 'waiting', 'approved', 'rejected']);

export const Customer = z.strictObject({
  id: Id,
  name: z.string(),
  photoPath: z.string(),
  legalName: z.string().nullable(),
  ice: z.string().nullable(),
  taxId: z.string().nullable(),
  tradeRegister: z.string().nullable(),
  tradeRegisterCity: z.string().nullable(),
  professionalTax: z.string().nullable(),
  address: z.string().nullable(),
  city: z.string().nullable(),
  phone: z.string().nullable(),
  isCompany: z.boolean(),
  paymentTermsDays: z.number().int().nullable(),
  active: z.boolean(),
});

/**
 * A customers.list row: Customer plus its activity clock (0057, one call per page) and two counters.
 * salesCount = its sales orders that are not cancelled; invoiceCount = its posted invoices and opening balances
 * (drafts, cancelled documents and credit notes excluded). Both null when the caller lacks
 * sales.view (the web hides the counter), never 0 for "not allowed".
 */
export const CustomerListRow = Customer.extend({
  activityState: ActivityState,
  salesCount: z.number().int().nullable(),
  invoiceCount: z.number().int().nullable(),
});

/**
 * partners.view. Filters: 'active' / 'archived' (OR-ed), 'companies' / 'individuals' (OR-ed), the two
 * pairs AND-ed. Search (0721, accents and case ignored): 'all' (GA-06, the default of Enter) = every word inside
 * the name, legal name, city or ICE, or the phone number (6 digits or more, written any way: +212 6…, 06…);
 * 'name' / 'city' = contains; 'phone' = the digits; 'ice' = exact. Groups: per city.
 * exactName with the 'name' search = the whole name, as suppliers.list (the create of Mosaid IA: "Omar" is not "Omar Tazi").
 * The Checker's status is not in the list (one check per row was too costly): checks.waiting.
 */
export const CustomersQuery = listQuery({
  filters: ['active', 'archived', 'companies', 'individuals'],
  groupBys: ['city'],
  searchFields: ['all', 'name', 'phone', 'city', 'ice'],
  sortFields: ['name', 'city', 'created'],
  defaultSort: { field: 'name', dir: 'asc' },
}).extend(GroupKey).extend({ exactName: z.boolean().optional() });
export const customersList = defineOp({ name: 'customers.list', input: CustomersQuery, output: listPage(CustomerListRow) });

/**
 * partners.view. One customer (the list row) plus checkStatus = status of its latest text check
 * ('none' when it never had one; no note, no checker name). Null for an unknown id and for another
 * company's id (same answer).
 */
export const customersGet = defineOp({
  name: 'customers.get',
  /** withFiscal: opt-in, so a page opened before 1614 keeps the answer it knows. */
  input: z.strictObject({ customerId: Id, withFiscal: z.literal(true).optional() }),
  output: CustomerListRow.extend({
    checkStatus: CheckStatus,
    /**
     * 0166 (GW3): the customer's rep (Vendeur), delivery zone and visit note. Always sent by the API;
     * optional only so older fixtures still parse.
     */
    salespersonUserId: Id.nullable().optional(),
    salespersonName: z.string().nullable().optional(),
    zoneId: Id.nullable().optional(),
    zoneName: z.string().nullable().optional(),
    visitNote: z.string().nullable().optional(),
    /** 1614, only when asked: what fiscal.set_customer writes. */
    fiscal: z.strictObject({ kind: FiscalKind, publicProcurement: z.boolean(), turnoverCentimes: z.number().int().nullable() }).optional(),
  }).nullable(),
});

/**
 * partners.edit. Opens a Checker check on the legal fields. Without photoPath the API stores
 * PHOTO_PLACEHOLDER_WEB (no picture field on the web: no photos of people by construction).
 */
export const customersCreate = defineOp({
  name: 'customers.create',
  input: z.strictObject({ name: Name, photoPath: PhotoPath.optional(), legal: PartnerLegal.default({}), clientEventId: Id.optional() }),
  output: IdAnswer,
});

/** partners.edit. A key absent = unchanged; a legal change opens a new check. */
export const customersUpdate = defineOp({
  name: 'customers.update',
  input: z.strictObject({
    customerId: Id,
    fields: PartnerLegal.extend({ name: Name.optional(), photoPath: PhotoPath.optional(), active: z.boolean().optional() }),
  }),
  output: Ok,
});

/**
 * What a text check is about. 0075: 'supplier_invoice' = a vendor bill entered without a file. 0080:
 * 'worker_identity' = a worker's name / CIN / CNSS against his ID photo. 0068:
 * 'tender_bid' = a bid revision (tenders.get / tender_lines.list, never a cost), 'guarantee' = a caution
 * against the bank's paper (guarantees.get), 'company_qualification' = a qualification certificate row.
 */
export const CheckSubjectType = z.enum([
  'company_legal',
  'customer',
  'supplier',
  'invoice',
  'supplier_invoice',
  'worker_identity',
  'tender_bid',
  'guarantee',
  'company_qualification',
  // 0130 (MP3): the contract's terms against the CPS, and the buyer's approved décompte. Missing here, a
  // single waiting one turned checks.waiting into a 500 (the whole list blank).
  'contract_terms',
  'decompte_approved',
]);

/** text.check. The Checker's to-do list, oldest first. */
export const checksWaiting = defineOp({
  name: 'checks.waiting',
  input: z.strictObject({ includePartnerName: z.literal(true).optional() }),
  output: z.array(
    z.strictObject({
      id: Id,
      /**
       * 0075: 'supplier_invoice' = a vendor bill entered without a file (bills.request_check).
       * 0080: 'worker_identity' = name / CIN / CNSS of a worker against his ID photo (workers.identity_check).
       * 0068 / 0100: 'tender_bid', 'guarantee', 'company_qualification' (Marchés publics).
       */
      subjectType: CheckSubjectType,
      subjectId: Id,
      requestedAt: Timestamp,
      /** Requested by the review list; null when the partner is outside the caller's read access. */
      partnerName: z.string().nullable().optional(),
      /**
       * BTP-010: what the check is about, for the subjects without a partner: the worker's name (worker_identity),
       * the tender's reference and object, the caution's tender / contract and bank, the qualification, the
       * contract's number and object, "contract — n° décompte", the invoice's customer. Null when unknown or
       * outside the caller's read access.
       */
      subjectLabel: z.string().nullable().optional(),
      /** Who asked (0075: shown so a self-approval is visible). */
      requestedBy: Id,
      requestedByName: z.string().nullable(),
      /**
       * 0075, subjectType 'supplier_invoice' only: what the Checker approves, as it was when asked
       * (the Checker may not hold purchases.view). Null for the other subjects.
       */
      bill: z
        .strictObject({
          supplierName: z.string().nullable(),
          supplierRef: z.string().nullable(),
          creditNoteReason: z.enum(['return', 'discount']).nullable().optional(),
          invoiceDate: z.string().nullable(),
          totalCentimes: z.number().int().nullable(),
          vatCentimes: z.number().int().nullable(),
          fileAttached: z.boolean(),
          lines: z.array(
            z.strictObject({
              description: z.string().nullable(),
              qty: z.string().nullable(),
              unitPriceCentimes: z.number().int().nullable(),
              vatCentimes: z.number().int().nullable(),
              vatRateBp: z.number().int().nullable(),
              lineTotalCentimes: z.number().int().nullable(),
            }),
          ),
        })
        .nullable(),
    }),
  ),
});

/**
 * text.check. Approve or reject one waiting check. 0076: on a 'supplier_invoice' check, a caller who
 * asked the check or proposed the bill -> 403 forbidden_role, except the owner (allowed, then shown
 * as selfApproved by checks.get / bills.get).
 */
export const checksDecide = defineOp({
  name: 'checks.decide',
  input: z.strictObject({
    checkId: Id,
    approve: z.boolean(),
    note: z.string().trim().max(500).nullable().default(null),
    /**
     * 0103 (optional): the subject revision the Checker's page shows (checks.waiting / checks.get
     * subjectRev). Given and the subject's current revision differs (tender bid, guarantee,
     * qualification: their live revision; other subjects: the check's own) -> 409 stale, nothing
     * written. Absent = as before.
     */
    expectedRev: z.number().int().min(0).nullable().optional(),
  }),
  output: Ok,
});

/**
 * text.check, step-up (0774). Approve or reject a waiting 'company_legal' check: asks for the PIN
 * because approving legal details switches official invoicing on (0742). Customer / supplier checks
 * stay on checks.decide without a PIN.
 */
export const checksDecideCompanyLegal = defineOp({
  name: 'checks.decide_company_legal',
  input: checksDecide.input,
  output: Ok,
  stepUp: true,
});

/** sales.manage or partners.edit (0773). Opens (or returns waiting/approved) text check for a customer's current legal_rev. */
export const customersRequestCheck = defineOp({
  name: 'customers.request_check',
  input: z.strictObject({ customerId: Id }),
  output: z.strictObject({ checkId: Id }),
});

/**
 * text.check (0076 app.text_check_get). One check, any status; null for an unknown id or another
 * company's. selfApproved: decided by the person who asked (or, for a bill, who proposed it).
 * bill: subjectType 'supplier_invoice' only, the bill AS IT IS NOW (the Checker's only read of a
 * bill; the Checker never holds purchases.view): contentChanged = it no longer matches what was
 * asked (checks.waiting.bill keeps what was asked). Null for the other subjects.
 */
export const checksGet = defineOp({
  name: 'checks.get',
  input: z.strictObject({ checkId: Id }),
  output: z
    .strictObject({
      id: Id,
      subjectType: CheckSubjectType,
      subjectId: Id,
      subjectRev: z.number().int(),
      status: z.enum(['waiting', 'approved', 'rejected', 'superseded']),
      requestedBy: Id,
      requestedByName: z.string().nullable(),
      requestedAt: Timestamp,
      decidedBy: Id.nullable(),
      decidedByName: z.string().nullable(),
      decidedAt: Timestamp.nullable(),
      selfApproved: z.boolean(),
      bill: z
        .strictObject({
          id: Id,
          kind: z.enum(['invoice', 'credit_note', 'opening']),
          status: z.enum(['proposed', 'needs_check', 'confirmed', 'rejected', 'cancelled']),
          supplierName: z.string().nullable(),
          supplierRef: z.string().nullable(),
          creditNoteReason: z.enum(['return', 'discount']).nullable().optional(),
          requestedCreditNoteReason: z.enum(['return', 'discount']).nullable().optional(),
          invoiceDate: z.string().nullable(),
          dueDate: z.string().nullable(),
          totalCentimes: z.number().int().nullable(),
          vatCentimes: z.number().int().nullable(),
          fileAttached: z.boolean(),
          proposedBy: Id,
          proposedByName: z.string().nullable(),
          contentChanged: z.boolean(),
          lines: z.array(
            z.strictObject({
              position: z.number().int(),
              description: z.string().nullable(),
              qty: z.string().nullable(),
              unitPriceCentimes: z.number().int().nullable(),
              vatCentimes: z.number().int().nullable(),
              vatRateBp: z.number().int().nullable(),
              lineTotalCentimes: z.number().int().nullable(),
              /** FW2: the line's HT = its TTC total minus its VAT, computed by the server (null when either is missing). */
              htCentimes: z.number().int().nullable().optional(),
            }),
          ),
        })
        .nullable(),
      /** 0563, subjectType 'company_legal' only: asked snapshot vs current legal details for the Checker. */
      companyLegal: z
        .strictObject({
          legalRev: z.number().int(),
          contentChanged: z.boolean(),
          asked: z.strictObject({
            legalName: z.string().nullable(),
            legalForm: z.string().nullable(),
            capitalText: z.string().nullable(),
            ice: z.string().nullable(),
            taxId: z.string().nullable(),
            tradeRegister: z.string().nullable(),
            tradeRegisterCity: z.string().nullable(),
            professionalTax: z.string().nullable(),
            cnssNumber: z.string().nullable(),
            address: z.string().nullable(),
            city: z.string().nullable(),
            phone: z.string().nullable(),
            email: z.string().nullable(),
            bankName: z.string().nullable(),
            bankAccount: z.string().nullable(),
          }),
          current: z.strictObject({
            legalName: z.string().nullable(),
            legalForm: z.string().nullable(),
            capitalText: z.string().nullable(),
            ice: z.string().nullable(),
            taxId: z.string().nullable(),
            tradeRegister: z.string().nullable(),
            tradeRegisterCity: z.string().nullable(),
            professionalTax: z.string().nullable(),
            cnssNumber: z.string().nullable(),
            address: z.string().nullable(),
            city: z.string().nullable(),
            phone: z.string().nullable(),
            email: z.string().nullable(),
            bankName: z.string().nullable(),
            bankAccount: z.string().nullable(),
          }),
        })
        .nullable()
        .optional(),
    })
    .nullable(),
});

// ---- suppliers (mirror of the customer ops; database 0024 create_supplier / update_supplier) ----

/**
 * partners.view. One supplier: the customer fields, its activity clock, checkStatus (its legal text,
 * as customers.get) and two counters, purchaseOrderCount (not cancelled) and billCount (confirmed
 * invoices), both null without purchases.view. The certificate status uses the current Casablanca date.
 * Null for an unknown id or another company's.
 */
export const suppliersGet = defineOp({
  name: 'suppliers.get',
  input: z.strictObject({ supplierId: Id, withFiscal: z.literal(true).optional() }),
  output: Customer.extend({
    activityState: ActivityState,
    checkStatus: CheckStatus,
    purchaseOrderCount: z.number().int().nullable(),
    billCount: z.number().int().nullable(),
    taxCertificateDate: IsoDate.nullable(),
    taxCertificateWasRecorded: z.boolean().optional(),
    /** First expired day in Casablanca. */
    taxCertificateExpiresOn: IsoDate.nullable(),
    taxCertificateStatus: z.enum(['missing', 'valid', 'expired']),
    /**
     * 1614, only when asked: the part of the VAT to withhold today (basis points), for the kinds of bills received from this
     * supplier in the last 12 months; 0 = no such bill, or nothing to withhold.
     */
    vatWithholding: z.strictObject({ worksBp: z.number().int(), servicesBp: z.number().int(), servicesPresumed: z.boolean() }).optional(),
  }).nullable(),
});

const SupplierFields = PartnerLegal.extend({ taxCertificateDate: IsoDate.nullable().optional() });
export const TaxCertificateChange = z.enum(['renewal', 'correction']);

/** partners.edit. As customers.create (opens a Checker check; no photoPath -> PHOTO_PLACEHOLDER_WEB; duplicate ICE -> 409 duplicate_partner). */
export const suppliersCreate = defineOp({
  name: 'suppliers.create',
  input: customersCreate.input.extend({ legal: SupplierFields.default({}) }),
  output: IdAnswer,
});

/** partners.edit. An absent date is unchanged. Clear or correct to retract the displaced date. */
export const suppliersUpdate = defineOp({
  name: 'suppliers.update',
  input: z.strictObject({
    supplierId: Id,
    fields: SupplierFields.extend({
      name: Name.optional(), photoPath: PhotoPath.optional(), active: z.boolean().optional(),
      taxCertificateChange: TaxCertificateChange.optional(),
    }).refine((fields) => fields.taxCertificateChange === undefined || fields.taxCertificateDate !== undefined, {
      path: ['taxCertificateChange'],
    }),
  }),
  output: Ok,
});

export const PARTNERS_OPS = [
  customersList,
  customersGet,
  customersCreate,
  customersUpdate,
  customersRequestCheck,
  checksWaiting,
  checksDecide,
  checksDecideCompanyLegal,
  checksGet,
  suppliersGet,
  suppliersCreate,
  suppliersUpdate,
] as const;

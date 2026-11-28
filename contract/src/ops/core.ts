// Who am I: the permission codes (the app picks its mode from them) and the company flags.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer, Ok } from './common.js';
import { legalIdSchema } from '../legal-ids.js';

export const mePermissions = defineOp({
  name: 'me.permissions',
  input: z.strictObject({}),
  output: z.array(z.string()),
  shop: true,
});

export const CompanyInvoicingStatus = z.strictObject({
  mentionsRulesUnverified: z.boolean(),
  missingSellerFields: z.array(z.string()),
  legalCheckStatus: z.enum(['none', 'waiting', 'approved', 'rejected', 'superseded']),
  waitingCheckId: Id.nullable(),
});

/** How stock and costs are valued (0016 / 0727): 'ht' = the company recovers VAT on its purchases, 'ttc' = outside VAT. */
export const CostBasis = z.enum(['ht', 'ttc']);

/** 0727 app.company_cost_basis_status(): what the "TVA sur les achats" block and the owner notice need. */
export const CompanyCostBasisStatus = z.strictObject({
  /** One stock movement exists: the basis can no longer be changed with company.set_cost_basis (basis_locked). */
  locked: z.boolean(),
  /**
   * 'ttc' only: one posted invoice charges VAT, so the company probably recovers VAT (always false on 'ht').
   * vatOnSales, ledgerLive and vatProrataBp are told to the owner and ledger.view / vat.view holders only;
   * everybody else gets the neutral false / false / 10000.
   */
  vatOnSales: z.boolean(),
  /** The general ledger was switched on (live or paused): the basis can no longer change (ledger_live_basis). */
  ledgerLive: z.boolean(),
  /** Deduction prorata in basis points (10000 = 100 %; below, the non-recoverable part is not yet in the stock cost). */
  vatProrataBp: z.number().int().min(0).max(10000),
});

export const meCompany = defineOp({
  name: 'me.company',
  input: z.strictObject({}),
  output: z.strictObject({
    id: z.uuid(),
    name: z.string(),
    invoicingLive: z.boolean(),
    pricesIncludeVat: z.boolean(),
    /** 0059: "Verrouiller les ventes confirmées" (orders are born locked; the Verrouiller button shows). */
    lockConfirmedOrders: z.boolean(),
    /** The printed invoice number pattern (tokens {kind_prefix}, {year}, {number:0000}; 0035 / 0036). */
    invoiceNumberFormat: z.string(),
    /** The caller holds the owner role: only then show the owner switches (invoicing live, number format). */
    isOwner: z.boolean(),
    /** 0175: the construction pack (Chantiers, Pointage, site stores, Marchés) is on. */
    constructionPack: z.boolean(),
    /** 0563: why official invoicing is blocked (legal verification waiting/missing, or unverified mention rules). */
    invoicingStatus: CompanyInvoicingStatus.optional(),
    /**
     * 0742: official invoicing switched on by itself (the owner's legal details were approved) and the owner has not
     * closed the notice "Facturation officielle activée" yet. Always false for anyone but the owner.
     */
    invoicingAutoNotice: z.boolean().optional(),
    /** 0727: how stock and costs are valued. */
    costBasis: CostBasis,
    costBasisStatus: CompanyCostBasisStatus,
  }),
  shop: true,
});

/**
 * OWNER ONLY (the database refuses anyone else: forbidden_role), fresh PIN, replay-safe (0727,
 * app.set_company_cost_basis_once). The answer to "Votre société récupère-t-elle la TVA sur ses achats ?":
 * 'ht' = yes (stock and costs without VAT), 'ttc' = no (outside VAT). Refused once the company has one stock
 * movement (basis_locked) or once a ledger was switched on, live or paused (ledger_live_basis). Returns the company id.
 */
export const companySetCostBasis = defineOp({
  name: 'company.set_cost_basis',
  input: z.strictObject({ clientEventId: Id, basis: CostBasis }),
  output: IdAnswer,
  stepUp: true,
});

/**
 * company.edit. Turns "Verrouiller les ventes confirmées" on / off (0059). Orders already made keep
 * their lock state. No PIN: the company.edit settings ops have none (activity_types.save; the HT / TTC
 * switch has no op yet).
 */
export const companySetLockConfirmedOrders = defineOp({
  name: 'company.set_lock_confirmed_orders',
  input: z.strictObject({ on: z.boolean() }),
  output: Ok,
});

/**
 * OWNER ONLY (the database refuses anyone else: forbidden_role), fresh PIN. The go-live switch
 * (0035): on starts legal invoice numbering; refused while a required invoice mention is not verified
 * (mentions_unverified). Off is always allowed. Same value again -> ok.
 */
export const companySetInvoicingLive = defineOp({
  name: 'company.set_invoicing_live',
  input: z.strictObject({ on: z.boolean() }),
  output: Ok,
  stepUp: true,
});

/**
 * OWNER ONLY, fresh PIN. The printed invoice number pattern (0035 / 0036): must hold {kind_prefix},
 * {year} and {number} or {number:0…0}, no other braces, at most 64 characters (invalid_event).
 * Locked once invoicing is live or an invoice is numbered (format_locked).
 */
export const companySetInvoiceNumberFormat = defineOp({
  name: 'company.set_invoice_number_format',
  input: z.strictObject({ format: z.string().min(1).max(64) }),
  output: Ok,
  stepUp: true,
});

// ---- company legal details (P-21, 0106) ----------------------------------------------------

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
const text = (max: number) =>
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
  legalName: text(200).nullable().optional(),
  legalForm: LegalForm.nullable().optional(),
  /** The share capital in centimes; printed by the server as "100 000 DH". */
  capitalCentimes: z.number().int().min(0).max(1_000_000_000_000_000).nullable().optional(),
  ice: legalIdSchema('ice').nullable().optional(),
  taxId: legalIdSchema('taxId').nullable().optional(),
  tradeRegister: legalIdSchema('tradeRegister').nullable().optional(),
  /** The court city of the RC (required by the server when an RC is set). */
  tradeRegisterCity: text(60).nullable().optional(),
  professionalTax: legalIdSchema('professionalTax').nullable().optional(),
  cnssNumber: digits(7, 10).nullable().optional(),
  address: text(300).nullable().optional(),
  city: text(80).nullable().optional(),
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
  bankName: text(100).nullable().optional(),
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
});

/** company.edit (owner / admin template). The company's legal details as stored, with the Checker state. */
export const companyLegalGet = defineOp({
  name: 'company.legal_get',
  input: z.strictObject({}),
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

/** OWNER ONLY (forbidden_role), no PIN (0742): closes the notice "Facturation officielle activée". Again -> ok. */
export const companyAckInvoicingNotice = defineOp({
  name: 'company.ack_invoicing_notice',
  input: z.strictObject({}),
  output: Ok,
});

export const CORE_OPS = [
  mePermissions,
  meCompany,
  companySetLockConfirmedOrders,
  companySetInvoicingLive,
  companyAckInvoicingNotice,
  companySetInvoiceNumberFormat,
  companySetCostBasis,
  companyLegalGet,
  companySetLegalDetails,
] as const;

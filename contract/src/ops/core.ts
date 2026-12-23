// Who am I: the permission codes (the app picks its mode from them) and the company flags.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { FiscalKind, Id, IdAnswer, LIST_MAX, listPage, Ok, SortDir, Timestamp } from './common.js';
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
    /** S2 (UI-only): owner holds text.check and no other active non-shop member holds text.check (live). Server-side owner self-approval is already governed by app._owner_may_self_approve(). */
    soleChecker: z.boolean().optional(),
    /** 0175: the construction pack (Chantiers, Pointage, site stores, Marchés) is on. */
    constructionPack: z.boolean(),
    /**
     * Absent on servers that predate payroll. 0972: payroll is on (app.payroll_enabled()) when the plan includes it
     * and the owner has not switched it off.
     */
    payrollEnabled: z.boolean().optional(),
    /** 0972: the company's plan includes payroll (Pro, Marchés; not Atelier). Absent on servers before 0972. */
    payrollAvailable: z.boolean().optional(),
    /** 1190: per-company rollout switch for W5-2 cash forecast (default false). */
    cashForecast: z.boolean().optional(),
    /** 1250 (W5-7): the customer portal is on for this company (Pro/Marchés plan + owner switch). */
    customerPortal: z.boolean().optional(),
    /** 1250 (W5-7): the company's plan includes the customer portal (Pro, Marchés; not Atelier). */
    customerPortalAvailable: z.boolean().optional(),
    /** 1250 (W5-7): short public code in portail.mosaid.ma/<portalCode>; null until switched on once. */
    portalCode: z.string().nullable().optional(),
    /** 1494: per-company module switch for UBL 2.1 XML export (default true; absent on older servers -> treated as enabled). */
    ublEnabled: z.boolean().optional(),
    /** 0563: why official invoicing is blocked (legal verification waiting/missing, or unverified mention rules). */
    invoicingStatus: CompanyInvoicingStatus.optional(),
    /**
     * 0742: official invoicing switched on by itself (the owner's legal details were approved) and the owner has not
     * closed the notice "Facturation officielle activée" yet. Always false for anyone but the owner.
     */
    invoicingAutoNotice: z.boolean().optional(),
    /** Present to the human owner while issuer numbering is held after recovery. */
    recoveryNumberingHold: z.literal(true).optional(),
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

// ---- 0728-0730 (W3-A5, GA-01 phase 2): controlled TTC -> HT switch with per-item report ----

/** Owner answer to "Votre comptable a-t-il déjà récupéré la TVA de ces achats ?". */
export const VatRecoveredAnswer = z.enum(['yes', 'no', 'unknown']);

/** How a switch justification line's VAT was determined: actual receipt VAT, estimated at item VAT rate, or uncovered (no rate). */
export const CostBasisSwitchLineBasis = z.enum(['actual', 'estimated', 'uncovered']);

export const CostBasisSwitchLine = z.strictObject({
  lineNo: z.number().int().min(1),
  itemId: Id,
  itemCode: z.string(),
  itemName: z.string(),
  unitCode: z.string(),
  stockMovementId: Id.nullable(),
  movementType: z.enum(['opening', 'receipt', 'production_output', 'customer_return', 'adjustment', 'return_production']).nullable(),
  basisKind: CostBasisSwitchLineBasis,
  receiptRef: z.string().nullable(),
  receiptDate: z.iso.date(),
  qtyAttributed: z.string(),
  qtyReceived: z.string(),
  attributedValueCentimes: z.number().int().min(0),
  movementValueCentimes: z.number().int(),
  movementVatCentimes: z.number().int(),
  observedRateBp: z.number().int().min(0).max(10000).nullable(),
  vatRemovedCentimes: z.number().int().min(0),
  fiscalYear: z.number().int(),
  isPriorYear: z.boolean(),
});

export const CostBasisSwitchItemTotal = z.strictObject({
  itemId: Id,
  itemCode: z.string(),
  itemName: z.string(),
  unitCode: z.string(),
  qtyOnHand: z.string(),
  valueBeforeCentimes: z.number().int(),
  valueAfterCentimes: z.number().int(),
  deltaCentimes: z.number().int(),
  currentYearVatCentimes: z.number().int().min(0),
  priorYearVatCentimes: z.number().int().min(0),
  basisStatus: CostBasisSwitchLineBasis,
  estimatedValueCentimes: z.number().int().min(0),
  estimatedVatCentimes: z.number().int().min(0),
  uncoveredQty: z.string(),
  uncoveredValueCentimes: z.number().int().min(0),
});

export const CostBasisSwitchRateTotal = z.strictObject({
  rateBp: z.number().int().min(0).max(10000),
  vatRemovedCentimes: z.number().int().min(0),
});

export const CostBasisSwitchYearTotal = z.strictObject({
  fiscalYear: z.number().int(),
  isPriorYear: z.boolean(),
  accountHint: z.enum(['stock_variation', 'prior_year_6588']),
  vatRemovedCentimes: z.number().int().min(0),
});

export const CostBasisSwitchProjectAdjustment = z.strictObject({
  projectId: Id,
  projectNumber: z.number().int(),
  projectYear: z.number().int(),
  projectName: z.string(),
  materialsVatCentimes: z.number().int().min(0),
  otherVatCentimes: z.number().int(),
  totalVatCentimes: z.number().int(),
});

export const CostBasisSwitchReport = z.strictObject({
  dryRun: z.boolean(),
  switchId: Id.nullable(),
  switchedAt: Timestamp.nullable(),
  switchedOn: z.iso.date(),
  vatAlreadyRecovered: VatRecoveredAnswer,
  needsAccountantVatStamp: z.boolean(),
  itemsRevalued: z.number().int().min(0),
  valueBeforeCentimes: z.number().int(),
  valueAfterCentimes: z.number().int(),
  deltaCentimes: z.number().int(),
  currentYearVatCentimes: z.number().int().min(0),
  priorYearVatCentimes: z.number().int().min(0),
  estimatedValueCentimes: z.number().int().min(0),
  estimatedVatCentimes: z.number().int().min(0),
  estimatedLineCount: z.number().int().min(0),
  uncoveredItemsCount: z.number().int().min(0),
  uncoveredValueCentimes: z.number().int().min(0),
  projectsRestated: z.number().int().min(0),
  projectDeltaCentimes: z.number().int(),
  items: z.array(CostBasisSwitchItemTotal),
  byRate: z.array(CostBasisSwitchRateTotal),
  byYear: z.array(CostBasisSwitchYearTotal),
  projects: z.array(CostBasisSwitchProjectAdjustment),
  lines: z.array(CostBasisSwitchLine),
});

/** OWNER ONLY, pure read (dry-run preview): what switching from TTC to HT will remove per item, rate, year and open project. */
export const companyCostBasisSwitchPreview = defineOp({
  name: 'company.cost_basis_switch_preview',
  input: z.strictObject({ vatRecovered: VatRecoveredAnswer.default('unknown') }),
  output: CostBasisSwitchReport,
});

/** OWNER ONLY, fresh PIN, replay-safe (0728): execute the TTC -> HT switch, revalue stock, store the justification report. */
export const companySwitchCostBasis = defineOp({
  name: 'company.switch_cost_basis',
  input: z.strictObject({ clientEventId: Id, vatRecovered: VatRecoveredAnswer }),
  output: IdAnswer,
  stepUp: true,
});

/** costs.view. Stored justification report of the latest TTC -> HT switch, or null when never switched. */
export const companyCostBasisSwitchGet = defineOp({
  name: 'company.cost_basis_switch_get',
  input: z.strictObject({}),
  output: CostBasisSwitchReport.nullable(),
});

/** costs.view (dryRun: true -> owner only). Paged receipt-attribution lines of the switch justification report (also powers Excel/CSV export). */
export const CostBasisSwitchLinesQuery = z.strictObject({
  filters: z.array(z.never()).max(0).default([]),
  groupBy: z.null().default(null),
  search: z.null().default(null),
  sort: z.strictObject({ field: z.enum(['line_no']), dir: SortDir }).default({ field: 'line_no', dir: 'asc' }),
  offset: z.number().int().min(0).max(1_000_000).default(0),
  limit: z.number().int().min(1).max(LIST_MAX).default(LIST_MAX),
  dryRun: z.boolean().default(false),
  vatRecovered: VatRecoveredAnswer.default('unknown'),
});

export const companyCostBasisSwitchLines = defineOp({
  name: 'company.cost_basis_switch_lines',
  input: CostBasisSwitchLinesQuery,
  output: listPage(CostBasisSwitchLine),
});

/**
 * company.edit. Turns "Verrouiller les ventes confirmées" on / off (0059). Orders already made keep
 * their lock state. No PIN: the company.edit settings ops have none.
 */
export const companySetLockConfirmedOrders = defineOp({
  name: 'company.set_lock_confirmed_orders',
  input: z.strictObject({ on: z.boolean() }),
  output: Ok,
});

/**
 * company.edit. Switches whether typed sales prices include VAT (TTC = true, HT = false).
 * Wraps app.set_company_prices_include_vat (0028). Existing documents keep the mode they copied.
 */
export const companySetPricesIncludeVat = defineOp({
  name: 'company.set_prices_include_vat',
  input: z.strictObject({ on: z.boolean() }),
  output: Ok,
});

/**
 * Owner-only company setting, available while payroll is off. 0972: payroll comes on with the Pro and Marchés plans;
 * this switch only records the owner's choice to switch it off (or back on). On is refused on a plan without payroll
 * (Atelier): 403 plan_upgrade_required.
 */
export const companySetPayrollEnabled = defineOp({
  name: 'company.set_payroll_enabled',
  input: z.strictObject({ on: z.boolean() }),
  output: z.strictObject({ on: z.boolean() }),
});

/**
 * Owner-only company setting (1190): enables or disables W5-2 cash forecast for the company.
 * All plans. No PIN.
 */
export const companySetCashForecast = defineOp({
  name: 'company.set_cash_forecast',
  input: z.strictObject({ on: z.boolean() }),
  output: z.strictObject({ on: z.boolean() }),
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

/**
 * OWNER ONLY, fresh PIN (1162, Gate 2). Sets the exact next invoice (or credit note) number for a
 * given year so numbering continues from an earlier system (e.g. Odoo) with no gap:
 * nextNumber = N -> the first posted document of that kind in that year gets number N.
 * Refused (already_decided) once ANY numbered document of that kind exists in ANY year.
 * Returns a non-blocking warning when kind = 'invoice' and nextNumber is at or below the highest
 * imported Odoo opening reference sequence in that year.
 */
export const InvoiceStartWarning = z.strictObject({
  code: z.literal('below_opening_reference'),
  maxOpeningRef: z.string().min(1),
  maxOpeningNumber: z.number().int().min(1),
  requestedNextNumber: z.number().int().min(1),
  suggestedNextNumber: z.number().int().min(2),
});

export const companySetInvoiceStartNumber = defineOp({
  name: 'company.set_invoice_start_number',
  input: z.strictObject({
    year: z.number().int().min(2000).max(2100),
    nextNumber: z.number().int().min(1).max(999_999_999),
    kind: z.enum(['invoice', 'credit_note']).optional(),
  }),
  output: z.strictObject({
    displayNumber: z.string().min(1),
    warning: InvoiceStartWarning.nullable(),
  }),
  stepUp: true,
});

/**
 * sales.view (2026-12-22). Where the company's invoice series stands for a year (absent = this year). Read before
 * company.set_invoice_start_number, and on the confirmation sheet of the first invoice:
 * - started: an invoice of any year already has its official number, so the first number can no longer be chosen
 *   (already_decided);
 * - nextNumber: what the next invoice of that year gets; null for a caller without numbering.view (never a false 1);
 * - highestImported: of the unpaid invoices brought from the earlier software and dated that year, the highest one
 *   (its printed reference and the number read in it), null when none holds a number. A year written last or stuck
 *   in front is not the number: "0450/2026" and "FA20260450" both read 450.
 */
export const companyInvoiceNumbering = defineOp({
  name: 'company.invoice_numbering',
  input: z.strictObject({ year: z.number().int().min(2000).max(2100).optional() }),
  output: z.strictObject({
    year: z.number().int(),
    started: z.boolean(),
    nextNumber: z.number().int().min(1).nullable(),
    highestImported: z.strictObject({ ref: z.string().min(1), number: z.number().int().min(1) }).nullable(),
  }),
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

/** OWNER ONLY (forbidden_role), no PIN (0742): closes the notice "Facturation officielle activée". Again -> ok. */
export const companyAckInvoicingNotice = defineOp({
  name: 'company.ack_invoicing_notice',
  input: z.strictObject({}),
  output: Ok,
});

/**
 * 1250 (W5-7): OWNER ONLY (forbidden_role), PIN required (stepUp).
 * Enables or disables the read-only customer portal. Enabling on Atelier raises plan_upgrade_required (403).
 */
export const companySetCustomerPortal = defineOp({
  name: 'company.set_customer_portal',
  input: z.strictObject({ on: z.boolean() }),
  output: z.strictObject({ on: z.boolean(), portalCode: z.string().nullable() }),
  stepUp: true,
});

export const PreviewSellerLegal = z.strictObject({
  legalName: z.string().nullable().optional(),
  legalForm: z.string().nullable().optional(),
  capital: z.string().nullable().optional(),
  ice: z.string().nullable().optional(),
  if: z.string().nullable().optional(),
  rc: z.string().nullable().optional(),
  tradeRegisterCity: z.string().nullable().optional(),
  patente: z.string().nullable().optional(),
  cnss: z.string().nullable().optional(),
  address: z.string().nullable().optional(),
  city: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
});

export const PreviewPartnerLegal = z.strictObject({
  name: z.string().nullable().optional(),
  legalName: z.string().nullable().optional(),
  ice: z.string().nullable().optional(),
  if: z.string().nullable().optional(),
  rc: z.string().nullable().optional(),
  patente: z.string().nullable().optional(),
  address: z.string().nullable().optional(),
  city: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
});

/** S5: legal letterhead & partner details for in-app document Aperçu, matching the server PDF. */
export const companyPreviewLegal = defineOp({
  name: 'company.preview_legal',
  input: z.strictObject({
    kind: z.enum(['sale', 'purchase']),
    partnerId: z.uuid().nullable(),
    invoiceId: z.uuid().nullable(),
  }),
  output: z.strictObject({
    companyName: z.string(),
    seller: PreviewSellerLegal.nullable(),
    partner: PreviewPartnerLegal.nullable(),
  }),
});

export const CORE_OPS = [
  mePermissions,
  meCompany,
  companySetLockConfirmedOrders,
  companySetPricesIncludeVat,
  companySetPayrollEnabled,
  companySetCashForecast,
  companySetCustomerPortal,
  companySetInvoicingLive,
  companyAckInvoicingNotice,
  companySetInvoiceNumberFormat,
  companySetInvoiceStartNumber,
  companyInvoiceNumbering,
  companySetCostBasis,
  companyCostBasisSwitchPreview,
  companySwitchCostBasis,
  companyCostBasisSwitchGet,
  companyCostBasisSwitchLines,
  companyLegalGet,
  companyPreviewLegal,
  companySetLegalDetails,
] as const;

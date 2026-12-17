/**
 * Plain typed input matching Mosaid's stored invoice fields (migrations 0028, 0029,
 * 0035, 0106, 0133, 0197, 0217 and `invoices.get`).
 *
 * Pure data types only — no database or API runtime dependency.
 */

export type EinvoiceErrorCode =
  | 'einvoice_not_posted'
  | 'einvoice_holdback_unsupported'
  | 'einvoice_unsupported_kind'
  | 'einvoice_deposit_unsupported'
  | 'einvoice_invalid_input';

export class EinvoiceError extends Error {
  readonly code: EinvoiceErrorCode;

  constructor(code: EinvoiceErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'EinvoiceError';
    this.code = code;
  }
}

/**
 * Frozen legal party snapshot from `invoices.seller_legal` (`company_legal_details`)
 * or `invoices.buyer_legal` (`customers`).
 */
export interface EinvoicePartyLegal {
  name?: string | null;
  legal_name?: string | null;
  legal_form?: string | null;
  capital_text?: string | null;
  ice?: string | null;
  tax_id?: string | null;
  trade_register?: string | null;
  trade_register_city?: string | null;
  professional_tax?: string | null;
  cnss_number?: string | null;
  address?: string | null;
  city?: string | null;
  phone?: string | null;
  email?: string | null;
  is_company?: boolean | null;
}

/** Stored invoice line (`public.invoice_lines` joined with `public.units.ubl_code`). */
export interface EinvoiceLine {
  lineId?: string;
  position: number;
  description: string;
  /** PostgreSQL numeric(14,3) formatted as decimal string, e.g. "10.000". */
  qty: string;
  /** Optional UN/ECE Rec 20 code from `units.ubl_code`. */
  unitUblCode?: string | null;
  /** Posted unit price HT in centimes, after any line discount. */
  unitPriceCentimes: number;
  /** VAT rate in basis points (e.g. 2000 = 20%, 1000 = 10%, 0 = 0%). */
  vatRateBp: number;
  /** Frozen allowance data for a discounted line. Monetary fields are positive integer centimes. */
  lineDiscount?: {
    grossUnitPriceCentimes: number;
    amountCentimes: number;
  } | null;
  /**
   * 0718 (TTC-mode document): the HT unit price in currency units with at most 4 decimals = round(line HT / qty, 4),
   * printed as PriceAmount (no allowance). Checked here to be exactly that quotient. Absent / null on HT documents.
   */
  netUnitPriceHt?: string | null;
  /** Stored line HT after the line discount and before any document discount. */
  htCentimes: number;
  /** Stored line VAT in integer centimes (copied, never recomputed). */
  vatCentimes: number;
  /** Stored line TTC in integer centimes (copied, never recomputed). */
  ttcCentimes: number;
  /** Explicit VAT treatment recorded on the issued line. */
  vatOutOfScope?: boolean;
  /** Optional legal reference recorded on the issued line by ledger migration 0324. */
  vatExemptionCode?: string | null;
  vatExemptionNote?: string | null;
  /** 1569: a deduction line taking back a deposit invoice. Unsupported until the UBL mapping is verified. */
  deductsInvoiceId?: string | null;
}

/** Stored VAT subtotal per rate (`public.invoice_vat_totals`). */
export interface EinvoiceVatTotal {
  /** VAT rate in basis points (e.g. 2000 = 20%). */
  vatRateBp: number;
  /** Taxable base HT in integer centimes (copied, never recomputed). */
  htCentimes: number;
  /** VAT amount in integer centimes (copied, never recomputed). */
  vatCentimes: number;
  /** Explicit treatment when subtotals are supplied by category. */
  vatOutOfScope?: boolean;
  /** Optional exemption reason for 0% subtotals. */
  vatExemptionCode?: string | null;
  vatExemptionNote?: string | null;
}

/** Stored décompte holdback (`public.invoice_holdbacks`, migration 0133). */
export interface EinvoiceHoldback {
  kind: 'retenue_garantie' | 'penalite' | 'avance_remboursement' | 'retenue_source' | 'autre';
  amountCentimes: number;
}

/** Posted share of a document discount for one VAT rate and category. */
export interface EinvoiceDocumentDiscount {
  amountCentimes: number;
  vatRateBp: number;
  /** Identifies the VAT treatment of this share, using the same convention as EinvoiceLine. */
  vatOutOfScope?: boolean;
  vatExemptionCode?: string | null;
  vatExemptionNote?: string | null;
}

export interface RasCertificate {
  certificateReference: string;
  withheldOn: string;
  amountCentimes: number;
}

/** Per-rate BR-CO-17 drift detected on a stored document (> 1 centime from round(base x rate)). */
export interface VatRoundingWarning {
  vatRateBp: number;
  taxableCentimes: number;
  vatCentimes: number;
  expectedVatCentimes: number;
  diffCentimes: number;
}

export interface EinvoiceInput {
  kind: 'invoice' | 'credit_note' | 'opening';
  status: 'draft' | 'posted' | 'cancelled';
  number: number | null;
  year: number | null;
  displayNumber: string | null;
  /** ISO date YYYY-MM-DD (`invoices.invoice_date`). */
  invoiceDate: string | null;
  /** ISO date YYYY-MM-DD (`invoices.due_date`). */
  dueDate?: string | null;
  /** ISO date YYYY-MM-DD (`invoices.delivery_date`). */
  deliveryDate?: string | null;
  /** ISO 4217 currency code (`invoices.currency`, defaults to 'MAD'). */
  currency?: string;
  /** Stated payment terms (`invoices.payment_terms_text`). Never from allocations. */
  paymentTermsText?: string | null;
  /** Frozen seller snapshot (`invoices.seller_legal`). */
  sellerLegal: EinvoicePartyLegal | null;
  /** Frozen buyer snapshot (`invoices.buyer_legal`). */
  buyerLegal: EinvoicePartyLegal | null;
  /** Stored header HT total after all discounts, in integer centimes. */
  htCentimes: number;
  /** Stored header VAT total in integer centimes (copied, never recomputed). */
  vatCentimes: number;
  /** Stored header TTC total in integer centimes (copied, never recomputed). */
  ttcCentimes: number;
  /** 0735: 'rate' = per-rate VAT rounding (BR-CO-17 enforced); 'line' / omitted = legacy per-line rounding. */
  vatRounding?: 'line' | 'rate';
  /** 0735: true for TTC-mode documents (prices_include_vat); false / omitted for HT-mode documents. */
  pricesIncludeVat?: boolean;
  /** Credit note reference (`invoices.corrects_invoice_id`). */
  correctsInvoiceId?: string | null;
  /** Printed number of the corrected invoice (`display_number`). */
  correctedInvoiceDisplayNumber?: string | null;
  /** Issue date (YYYY-MM-DD) of the corrected invoice, if available. */
  correctedInvoiceDate?: string | null;
  /**
   * 1569: a facture d'acompte, or a credit note correcting one. Deposit invoices and invoices with deduction lines are
   * refused with `einvoice_deposit_unsupported` until their UBL mapping is verified (lead decision 2026-12-17).
   */
  isDeposit?: boolean;
  /** Stored invoice lines. */
  lines: readonly EinvoiceLine[];
  /** Frozen document discount shares in centimes. The renderer does not allocate a global discount. */
  documentDiscounts?: readonly EinvoiceDocumentDiscount[] | null;
  /** Stored VAT breakdown per rate after all discounts. */
  vatTotals: readonly EinvoiceVatTotal[];
  /** Décompte holdbacks: unsupported in F1 (throws `einvoice_holdback_unsupported`). */
  hasUnmappedHoldback?: boolean;
  holdbacks?: readonly EinvoiceHoldback[] | null;
  /** Optional control total for the documented VAT withheld at source. */
  vatWithheldCentimes?: number | null;
  /** Verified Art. 117 certificate, independent of contractual holdbacks. */
  rasWithholdings?: readonly RasCertificate[];
  rasWithholding?: RasCertificate | null;
}

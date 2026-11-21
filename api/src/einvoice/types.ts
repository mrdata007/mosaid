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
  /** Unit price HT in integer centimes. */
  unitPriceCentimes: number;
  /** VAT rate in basis points (e.g. 2000 = 20%, 1000 = 10%, 0 = 0%). */
  vatRateBp: number;
  /** Stored line HT in integer centimes (copied, never recomputed). */
  htCentimes: number;
  /** Stored line VAT in integer centimes (copied, never recomputed). */
  vatCentimes: number;
  /** Stored line TTC in integer centimes (copied, never recomputed). */
  ttcCentimes: number;
  /** Optional VAT exemption wording (`invoice_lines.vat_exemption_note`). */
  vatExemptionNote?: string | null;
}

/** Stored VAT subtotal per rate (`public.invoice_vat_totals`). */
export interface EinvoiceVatTotal {
  /** VAT rate in basis points (e.g. 2000 = 20%). */
  vatRateBp: number;
  /** Taxable base HT in integer centimes (copied, never recomputed). */
  htCentimes: number;
  /** VAT amount in integer centimes (copied, never recomputed). */
  vatCentimes: number;
  /** Optional exemption reason for 0% subtotals. */
  vatExemptionNote?: string | null;
}

/** Stored décompte holdback (`public.invoice_holdbacks`, migration 0133). */
export interface EinvoiceHoldback {
  kind: 'retenue_garantie' | 'penalite' | 'avance_remboursement' | 'retenue_source' | 'autre';
  amountCentimes: number;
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
  /** Stored header HT total in integer centimes (copied, never recomputed). */
  htCentimes: number;
  /** Stored header VAT total in integer centimes (copied, never recomputed). */
  vatCentimes: number;
  /** Stored header TTC total in integer centimes (copied, never recomputed). */
  ttcCentimes: number;
  /** Credit note reference (`invoices.corrects_invoice_id`). */
  correctsInvoiceId?: string | null;
  /** Printed number of the corrected invoice (`display_number`). */
  correctedInvoiceDisplayNumber?: string | null;
  /** Issue date (YYYY-MM-DD) of the corrected invoice, if available. */
  correctedInvoiceDate?: string | null;
  /** Stored invoice lines. */
  lines: readonly EinvoiceLine[];
  /** Stored VAT breakdown per rate (`public.invoice_vat_totals`). */
  vatTotals: readonly EinvoiceVatTotal[];
  /** Décompte holdbacks: unsupported in F1 (throws `einvoice_holdback_unsupported`). */
  holdbacks?: readonly EinvoiceHoldback[] | null;
  /** VAT withheld at source in centimes: unsupported in F1 (throws `einvoice_holdback_unsupported`). */
  vatWithheldCentimes?: number | null;
}

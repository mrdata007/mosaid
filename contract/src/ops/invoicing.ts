// Delivery notes and invoices (Plan 4b S2, for V5 "À facturer"; database: 0028 / 0029 / 0035).
// No rule here: numbers, totals, the invoicing_live lock (not_live), the Checker (check_required)
// and stock come from the database. Posting and cancelling a posted note need a fresh PIN.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { SetDraftAllocation } from './draft-allocation.js';
import { Decimal, GroupKey, Id, IdAnswer, listPage, listQuery, Ok, Qty, Revised, Timestamp, WithRevision } from './common.js';
import { IsoDate, SalesVatExemptionArticle } from './sales.js';

// ---- delivery notes ---------------------------------------------------------------------------

export const deliveriesSetAllocation = defineOp({
  name: 'deliveries.set_allocation',
  input: SetDraftAllocation,
  output: IdAnswer,
});

export const DeliveryRow = z.strictObject({
  allocationReleased: z.boolean().optional(),
  allocationVersion: z.number().int().nonnegative().optional(),
  id: Id,
  number: z.number().int().nullable(),
  year: z.number().int().nullable(),
  /** The printed number built by the database (0056: BL-YYYY-NNNN); null for a draft (shown as Brouillon / Nouveau). */
  displayNumber: z.string().nullable(),
  status: z.enum(['draft', 'posted', 'cancelled']),
  deliveryDate: IsoDate,
  customerId: Id,
  customerName: z.string(),
  salesOrderId: Id.nullable(),
  /** The order's printed number (0056: BC-YYYY-NNNN), the note's "Document d'origine"; null without an order. */
  salesOrderDisplayNumber: z.string().nullable(),
  /** Posted, no line on a live (not cancelled) invoice yet, and (0077) at least one line without an order line or whose order line still has something to invoice by its item invoicePolicy (orders.get toInvoiceQty > 0). */
  toInvoice: z.boolean(),
  createdAt: Timestamp,
  /**
   * 0220 app.delivery_note_invoices: the live (not cancelled, drafts included) invoices holding at least
   * one line of this note, oldest first; empty when none. displayNumber is null for a draft.
   */
  invoices: z.array(z.strictObject({ id: Id, displayNumber: z.string().nullable(), status: z.enum(['draft', 'posted']) })),
});

/**
 * sales.view. Filters: 'mine' AND (status filters OR-ed) AND 'to_invoice' (posted, no line on a live
 * invoice: the "À facturer" list). Search: customer (contains) or number (BL-2026-0211, 2026-211, 211 or 0211; 0056). Groups: customer /
 * status (no amounts on a delivery note: sums are null).
 */
export const DeliveriesQuery = listQuery({
  filters: ['mine', 'draft', 'posted', 'cancelled', 'to_invoice'],
  groupBys: ['customer', 'status'],
  searchFields: ['customer', 'number'],
  sortFields: ['date', 'number', 'customer', 'status'],
  defaultSort: { field: 'date', dir: 'desc' },
});
export const deliveriesList = defineOp({ name: 'deliveries.list', input: DeliveriesQuery, output: listPage(DeliveryRow) });

/** sales.view. One note with its lines (no price on a delivery note); null if not found. */
export const deliveriesGet = defineOp({
  name: 'deliveries.get',
  input: z.strictObject({ deliveryNoteId: Id }),
  output: DeliveryRow.extend({
    locationId: Id,
    lines: z.array(
      z.strictObject({
        /** The note line id (0168: a bon de retour names it). */
        id: Id,
        position: z.number().int(),
        itemId: Id,
        description: z.string(),
        unitId: Id,
        qty: Decimal,
        qtyBase: Decimal.nullable().optional(),
        baseUnitId: Id.nullable().optional(),
        salesOrderLineId: Id.nullable(),
        /** 1604: true on the line of a service (listed only: it needs no stock and moves none); left out on every other line. */
        isService: z.boolean().optional(),
        allocatedQtyBase: Decimal.nullable().optional(),
        /** 0168: taken back by POSTED bons de retour, in the line unit ("0.000" when none). */
        returnedQty: Decimal,
        /** 0168: on DRAFT bons de retour (not counted anywhere yet), in the line unit. */
        draftReturnQty: Decimal,
      }),
    ),
    /** 0168: the bons de retour of this note (drafts, posted, cancelled), oldest first. */
    returns: z.array(z.strictObject({ id: Id, displayNumber: z.string().nullable(), status: z.enum(['draft', 'posted', 'cancelled']), returnDate: IsoDate })),
  }).nullable(),
});

/**
 * clientEventId on the three delivery writes (0102, send one): the same id with the same content ->
 * the first answer (the same note id / number), other content or another write -> invalid_event.
 * Optional only so older callers keep working (no replay protection without it).
 */
const DeliveryEvent = Id.optional();

/** sales.manage. A draft note (from an order or not); posting takes the stock out. */
export const deliveriesCreate = defineOp({
  name: 'deliveries.create',
  input: z.strictObject({
    clientEventId: DeliveryEvent,
    customerId: Id,
    lines: z
      .array(
        z.strictObject({
          itemId: Id.optional(),
          description: z.string().trim().min(1).max(300).optional(),
          unitId: Id.optional(),
          qty: Qty,
          salesOrderLineId: Id.optional(),
        }),
      )
      .min(1)
      .max(200),
    salesOrderId: Id.nullable().default(null),
    projectId: Id.nullable().default(null),
    locationId: Id.nullable().default(null),
  }),
  output: IdAnswer,
});

/**
 * sales.manage or sales.post (0745, W3-D / GA-07). Changes the source store of a DRAFT delivery note
 * (null = active default warehouse). Posted / cancelled -> already_decided; inactive / damaged -> invalid_movement.
 */
export const deliveriesSetLocation = defineOp({
  name: 'deliveries.set_location',
  input: z.strictObject({ deliveryNoteId: Id, locationId: Id.nullable() }),
  output: Ok,
});

/** sales.post (no PIN since the 2026-12-04 PIN reduction). draft -> posted: numbered, stock out (insufficient_stock, over_delivered). */
export const deliveriesPost = defineOp({
  name: 'deliveries.post',
  input: z.strictObject({ clientEventId: DeliveryEvent, deliveryNoteId: Id }),
  output: z.strictObject({ number: z.number().int() }),
});

/** sales.post. Cancels a note with a reason; the database decides what that undoes (an invoiced note -> document_linked). PIN (pinGate when, 1320): only to cancel a POSTED note; a draft is free. */
export const deliveriesCancel = defineOp({
  name: 'deliveries.cancel',
  input: z.strictObject({ clientEventId: DeliveryEvent, deliveryNoteId: Id, reason: z.string().trim().min(1).max(300) }),
  output: Ok,
  pinGate: 'when',
});

// ---- invoices ---------------------------------------------------------------------------------

/** 0074 app.document_open state of one invoice / bill (the same rule as receivables / payables aging). */
/** credited (FIN-04): nothing paid, settled by credit notes only ("Soldée par avoir"); the 'paid' filter keeps it. */
export const PaymentState = z.enum(['not_paid', 'partial', 'in_payment', 'paid', 'credited']);

/** One payment allocation on an invoice / bill (visible with payments.view / supplier_payments.view). */
export const DocumentPayment = z.strictObject({
  /** Give it to payments.release_allocation ("Annuler le lettrage"). */
  allocationId: Id,
  paymentId: Id,
  number: z.number().int().nullable(),
  year: z.number().int().nullable(),
  method: z.enum(['cash', 'cheque', 'transfer', 'lcn']),
  status: z.enum(['recorded', 'deposited', 'cleared', 'bounced', 'cancelled', 'endorsed']),
  paidOn: IsoDate,
  amountCentimes: z.number().int(),
  /** Released (by hand, or by a bounce / cancel): it no longer pays the document. */
  released: z.boolean(),
});

export const InvoiceRow = z.strictObject({
  id: Id,
  kind: z.enum(['invoice', 'credit_note', 'opening']),
  status: z.enum(['draft', 'posted', 'cancelled']),
  number: z.number().int().nullable(),
  year: z.number().int().nullable(),
  /** The printed number (e.g. FA-2026-0001), set by the database at posting. */
  displayNumber: z.string().nullable(),
  /** Original invoice number from a prior system on an imported opening invoice (kind = 'opening'); null otherwise. */
  openingRef: z.string().nullable(),
  invoiceDate: IsoDate.nullable(),
  dueDate: IsoDate.nullable(),
  customerId: Id,
  customerName: z.string(),
  salesOrderId: Id.nullable(),
  htCentimes: z.number().int(),
  vatCentimes: z.number().int(),
  ttcCentimes: z.number().int(),
  createdAt: Timestamp,
  /**
   * 0074 app.document_open, today (Casablanca): what is still owed ("Montant dû", never negative).
   * Null for a draft, a cancelled invoice, a credit note, or a caller without payments.view.
   */
  openCentimes: z.number().int().nullable(),
  /** Paiement badge: Non payée / Partiellement réglée / En paiement (covered by a cheque or LCN not cleared yet) / Payée. Null as openCentimes. */
  paymentState: PaymentState.nullable(),
  /** Days past the due date (the invoice date when none) while something is owed; null otherwise. */
  overdueDays: z.number().int().nullable(),
  /**
   * 1570: a facture d'acompte (invoices.create_deposit; kind 'invoice', same series), in invoices.list and
   * invoices.get. Always sent by this API; optional so older answers still parse.
   */
  isDeposit: z.boolean().optional(),
});

/**
 * sales.view. Filters: 'mine' AND (status filters OR-ed) AND (kind filters OR-ed: 'invoices' includes
 * 'invoice' and 'opening') AND (payment filters OR-ed: 'unpaid' = something owed, 'paid' = paid or in
 * payment, 'overdue' = owed and past due; they match nothing for a caller without payments.view).
 * Search: customer (contains) or number (the printed number or opening_ref, exact). Groups: customer /
 * status with server sums. With withOpening, a status group 'opening' holds the opening balances apart from 'posted'.
 */
export const InvoicesQuery = listQuery({
  filters: ['mine', 'draft', 'posted', 'cancelled', 'invoices', 'credit_notes', 'unpaid', 'paid', 'overdue'],
  groupBys: ['customer', 'status'],
  searchFields: ['customer', 'customerId', 'number'],
  sortFields: ['date', 'due', 'number', 'customer', 'total', 'status'],
  defaultSort: { field: 'date', dir: 'desc' },
}).extend({
  ...GroupKey,
  /**
   * true: totals.openingCentimes is sent (the summary bar shows the openings apart). Absent: the totals keep their
   * old shape, so a browser tab still on an older bundle (strict ListTotals) parses the answer.
   */
  withOpening: z.boolean().optional(),
});
export const invoicesList = defineOp({ name: 'invoices.list', input: InvoicesQuery, output: listPage(InvoiceRow) });

/** sales.view. One invoice with its lines; null if not found. */
export const invoicesGet = defineOp({
  name: 'invoices.get',
  input: z.strictObject({ invoiceId: Id, ...WithRevision }),
  output: InvoiceRow.extend({
    ...Revised,
    /** Exact links, including when several invoiced lines belong to the same delivery. */
    deliveryNotes: z.array(z.strictObject({ id: Id, displayNumber: z.string() })).optional(),
    /** Direct postings only. Not returned without ledger.view. The journal owns the lines and totals. */
    ledgerEntries: z.array(z.strictObject({
      id: Id, date: IsoDate, journal: z.string(), number: z.number().int().nullable(), seq: z.number().int(),
    })).nullable().optional(),
    fiscalOperation: z.enum(['GOODS','EQUIPMENT_WORKS','LISTED_SERVICE']).optional(),
    pricesIncludeVat: z.boolean(),
    /** 0074: what we owe the customer when credit notes exceed what was left (null as openCentimes). */
    creditCentimes: z.number().int().nullable(),
    /**
     * FIN-05.2 (CGI art. 145): a credit note names the invoice it corrects (id, printed number, date); null on an
     * invoice. Optional so older answers still parse.
     */
    corrects: z.strictObject({
      invoiceId: Id,
      displayNumber: z.string().nullable(),
      invoiceDate: IsoDate.nullable(),
      /** 1570: the corrected invoice is a facture d'acompte. Optional so older answers still parse. */
      isDeposit: z.boolean().optional(),
    }).nullable().optional(),
    /** Stated payment terms (invoices.payment_terms_text), printed beside the due date. Optional so older answers still parse. */
    paymentTermsText: z.string().nullable().optional(),
    /**
     * VAT per rate, summed in the database from the STORED lines (base HT and VAT of each rate present, rate
     * ascending). Display only: the totals stay the stored header. Optional so older answers still parse.
     */
    vatBreakdown: z.array(z.strictObject({ vatRateBp: z.number().int(), htCentimes: z.number().int(), vatCentimes: z.number().int() })).optional(),
    /**
     * 1570: on a deposit invoice, the order it is a deposit on (printed number, date, TTC); null otherwise. percentBp:
     * the percentage asked when the database keeps it; null today (1568 writes it in the line text only, "Acompte de
     * 30 % sur la commande …"). Optional so older answers still parse.
     */
    depositOf: z.strictObject({
      salesOrderId: Id,
      displayNumber: z.string().nullable(),
      orderDate: IsoDate,
      orderTtcCentimes: z.number().int(),
      percentBp: z.number().int().nullable(),
    }).nullable().optional(),
    /**
     * 1570: the deposit invoices this invoice (or credit note) deducts with lines carrying deductsInvoiceId, oldest
     * first, with what is deducted from each (sums of those lines, negative). Empty when none. Optional so older
     * answers still parse.
     */
    deductions: z.array(z.strictObject({
      invoiceId: Id,
      displayNumber: z.string().nullable(),
      invoiceDate: IsoDate.nullable(),
      /** 1571: the printed number of the bon de commande the deposit is on (null without a number). Optional so older answers still parse. */
      orderDisplayNumber: z.string().nullable().optional(),
      htCentimes: z.number().int(),
      vatCentimes: z.number().int(),
      ttcCentimes: z.number().int(),
      vatBreakdown: z.array(z.strictObject({ vatRateBp: z.number().int(), htCentimes: z.number().int(), vatCentimes: z.number().int() })),
    })).optional(),
    /**
     * The credit notes posted on this invoice, oldest first, each with its stored TTC: what the screen takes off
     * between Total TTC and Montant dû, the same ones app.document_open already takes off openCentimes (a draft takes
     * nothing off and is not named). Display only. Absent when there is none, so a browser tab still on an older bundle
     * (strict) keeps parsing every other invoice.
     */
    creditNotes: z.array(z.strictObject({
      creditNoteId: Id,
      displayNumber: z.string().nullable(),
      invoiceDate: IsoDate.nullable(),
      ttcCentimes: z.number().int(),
    })).optional(),
    /**
     * Allocations on this invoice, released ones included (empty without payments.view). withheldCentimes: the VAT the
     * customer kept at source (what the payment settles - the cash received, both stored); with amountCentimes it is what
     * openCentimes counts as paid. Display only. Absent when nothing is withheld, as creditNotes.
     */
    payments: z.array(DocumentPayment.extend({ withheldCentimes: z.number().int().optional() })),
    /** 1620: VAT the customer withheld beyond what the invoice still has after its credit notes; Min: at least that, with different rates. Absent when none. */
    withheldExcessCentimes: z.number().int().optional(),
    withheldExcessMinCentimes: z.number().int().optional(),
    /**
     * 1601: what was given back to the customer out of this invoice's credit (payments.view), the refunds still in force, oldest
     * first: openCentimes and creditCentimes count each one against the payments. Display only. Absent when none, as creditNotes.
     */
    refunds: z.array(z.strictObject({ refundId: Id, number: z.string(), refundedOn: IsoDate, amountCentimes: z.number().int() })).optional(),
    lines: z.array(
      z.strictObject({
        /** The invoice line id (credit_notes.create names it as invoiceLineId). */
        lineId: Id,
        position: z.number().int(),
        itemId: Id.nullable(),
        description: z.string(),
        unitId: Id.nullable(),
        qty: Decimal,
        qtyBase: Decimal.nullable().optional(),
        baseUnitId: Id.nullable().optional(),
        unitPriceCentimes: z.number().int(),
        /** 0717 GA-09: the order line's list price and discount (bp) kept on the invoice / credit note; null on a plain price. */
        listPriceCentimes: z.number().int().nullable().optional(),
        discountBp: z.number().int().nullable().optional(),
        vatRateBp: z.number().int(),
        legacyVatKindForReview: z.enum(['art91_without_deduction', 'art92_with_deduction', 'art94_suspension', 'out_of_scope']).nullable().optional(),
        vatExemptionNote: z.string().nullable().optional(),
        vatOutOfScope: z.boolean().optional(),
        vatExemptionArticle: SalesVatExemptionArticle.nullable().optional(),
        vatExemptionReference: z.string().nullable().optional(),
        htCentimes: z.number().int(),
        vatCentimes: z.number().int(),
        ttcCentimes: z.number().int(),
        /** 1604: true on the line of a service (invoiced without a delivery, never put back into stock); left out on every other line. */
        isService: z.boolean().optional(),
        deliveryNoteLineId: Id.nullable(),
        salesOrderLineId: Id.nullable(),
        /**
         * 1570: a deduction line takes back that posted deposit invoice (qty 1, negative unit price and amounts, no
         * item / order line). null on every other line. Always sent by this API; optional so older answers still parse.
         */
        deductsInvoiceId: Id.nullable().optional(),
        /**
         * 1571: on a posted deposit invoice, what a credit note may still take of this line now, TTC (app.deposit_credit_left:
         * not deducted by a live invoice, not credited by a draft or posted credit note; never below 0). Absent on every
         * other line. Optional so older answers still parse.
         */
        creditLeftTtcCentimes: z.number().int().nullable().optional(),
      }),
    ),
  }).nullable(),
});

/**
 * sales.manage. One draft invoice from posted delivery notes of one customer (prices from the order).
 * 0074: replay-safe. The same clientEventId with the same notes (any order) and date -> the same
 * draft; with other content -> invalid_event. A new event on notes already on a live invoice ->
 * document_linked.
 */
export const invoicesCreateFromDeliveries = defineOp({
  name: 'invoices.create_from_deliveries',
  input: z.strictObject({ clientEventId: Id, deliveryNoteIds: z.array(Id).min(1).max(50), invoiceDate: IsoDate.nullable().default(null) }),
  output: IdAnswer,
});

/** sales.manage. Cancels a draft invoice (a posted one is corrected by a credit note). */
export const invoicesCancelDraft = defineOp({
  name: 'invoices.cancel_draft',
  input: z.strictObject({ invoiceId: Id }),
  output: Ok,
});

export const INVOICING_OPS = [
  deliveriesList,
  deliveriesGet,
  deliveriesSetAllocation,
  deliveriesCreate,
  deliveriesSetLocation,
  deliveriesPost,
  deliveriesCancel,
  invoicesList,
  invoicesGet,
  invoicesCreateFromDeliveries,
  invoicesCancelDraft,
] as const;

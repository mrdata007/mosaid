// Money writes (Plan 4b, REVIEW STOP: money). One existing database function each, wrapped by 0047 for
// an idempotent clientEventId (the same id again -> the same result, nothing written twice). The PIN
// (2026-12-04 reduction): none on daily payments; the ops marked pinGate amount ask it in the database
// above a fixed threshold (app.pin_threshold, 1320); the rest keep stepUp (60-minute window). Permissions are the database's: payments.record,
// supplier_payments.record, sales.manage (credit note), purchases.post (vendor bill).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Decimal, Expected, FiscalKind, FiscalOperation, Id, IdAnswer, Ok, PositiveQty, SavedDraft } from './common.js';
import { InstrumentRejectionReasonCode } from './portfolio.js';
import { IsoDate } from './sales.js';
import { TaxCertificateChange } from './partners.js';

export const SettlementEvidence = z.strictObject({
  grossCentimes: z.number().int().positive().max(1_000_000_000_000).optional(),
  certificateRef: z.string().trim().min(1).max(180).optional(),
  cashException: z.enum(['RAW_AGRI','RETURNED_CHECK','DEPOT_BANCAIRE_JUSTIFIE']).optional(),
  exceptionReference: z.string().trim().min(1).max(250).optional(),
  betweenTraders: z.boolean().optional(),
  /** 1614, a supplier payment only: paid whole although VAT was to be withheld, the person said so. Never with a gross above the amount (invalid_event). */
  withoutWithholding: z.literal(true).optional(),
});
export const PaymentAllocation = z.strictObject({
  documentId: Id,
  amountCentimes: z.number().int().positive().max(1_000_000_000_000),
  fiscal: SettlementEvidence.optional(),
});
const BuyerTerms = z.strictObject({
  id: Id, kind: FiscalKind, publicProcurement: z.boolean(), turnoverCentimes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
});
export const fiscalCompanySet = defineOp({
  // The server requires arfChange when replacing, clearing or re-entering an existing ARF.
  name: 'fiscal.set_company', input: BuyerTerms.extend({ arfIssuedOn: IsoDate.nullable(), arfChange: TaxCertificateChange.optional() }), output: Ok, stepUp: true,
});
export const fiscalCustomerSet = defineOp({ name: 'fiscal.set_customer', input: BuyerTerms, output: Ok, stepUp: true });
export const fiscalSupplierSet = defineOp({
  // The first certificate and an unchanged date can omit arfChange.
  name: 'fiscal.set_supplier', input: z.strictObject({ id: Id, kind: FiscalKind, arfIssuedOn: IsoDate.nullable(), arfChange: TaxCertificateChange.optional() }), output: Ok, stepUp: true,
});
const Operation = z.strictObject({ id: Id, operation: FiscalOperation });
export const fiscalSaleSet = defineOp({ name: 'fiscal.set_sale_operation', input: Operation, output: Ok });
/** A draft bill, or a confirmed one while no payment, credit note, prepared cheque or approval relies on it (else document_linked). */
export const fiscalPurchaseSet = defineOp({ name: 'fiscal.set_purchase_operation', input: Operation, output: Ok });

/**
 * payments.record (in) or supplier_payments.record (out). The VAT a payment of this document would withhold, by the function the
 * payment uses; null when nothing is withheld. amountCentimes: the money that moves, the answer says what part of the document it
 * settles. grossCentimes: that part, typed by the person. Never both (invalid_event); neither: all that is owed.
 * paymentId: the advance to be applied (its own day counts). `presumed`: the supplier is only recorded as a person, it applies if he
 * has no company. `required`: the books are on, the payment asks for it (never when presumed).
 */
export const fiscalWithholdingAdvice = defineOp({
  name: 'fiscal.withholding_advice',
  input: z.strictObject({
    direction: z.enum(['in', 'out']),
    documentId: Id,
    paidOn: IsoDate,
    amountCentimes: z.number().int().positive().max(1_000_000_000_000).optional(),
    grossCentimes: z.number().int().positive().max(1_000_000_000_000).optional(),
    paymentId: Id.optional(),
  }),
  output: z.strictObject({
    grossCentimes: z.number().int(),
    withheldCentimes: z.number().int(),
    netCentimes: z.number().int(),
    reason: z.enum(['works', 'service_public', 'service_person', 'service_large']),
    certificateValid: z.boolean(),
    presumed: z.boolean(),
    required: z.boolean(),
  }).nullable(),
});

const Payment = {
  clientEventId: Id,
  method: z.enum(['cash', 'cheque', 'transfer', 'lcn']),
  amountCentimes: z.number().int().min(1).max(1_000_000_000_000),
  paidOn: IsoDate,
  /** Cheque / LCN details; sent to the database as its keys number, bank_name, drawer_name, due_date (0033). Cheque and LCN need a number, LCN a due date. */
  instrument: z
    .strictObject({
      instrumentNumber: z.string().trim().min(1).max(60).optional(),
      bankName: z.string().trim().min(1).max(100).optional(),
      drawerName: z.string().trim().min(1).max(100).optional(),
      dueDate: IsoDate.optional(),
    })
    .default({}),
  cashRegisterId: Id.nullable().default(null),
  bankAccountId: Id.nullable().optional(),
  allocations: z.array(PaymentAllocation).max(100).default([]),
};

export const paymentsRecord = defineOp({
  name: 'payments.record',
  input: z.strictObject({ ...Payment, customerId: Id }),
  output: IdAnswer,
});

export const supplierPaymentsRecord = defineOp({
  name: 'supplier_payments.record',
  input: z.strictObject({ ...Payment, supplierId: Id }),
  output: IdAnswer,
  pinGate: 'amount',
});

/**
 * A draft credit note on a posted invoice (lines: the invoice line, the quantity, stock return).
 * 0666: batchId = the lot a lot-tracked line goes back into (only with returnTo; else invalid_event); left
 * out, posting puts it back into the lots that invoice line delivered (credit_notes.return_lots).
 */
export const creditNotesCreate = defineOp({
  name: 'credit_notes.create',
  input: z.strictObject({
    clientEventId: Id,
    invoiceId: Id,
    lines: z
      .array(z.strictObject({ invoiceLineId: Id, qty: PositiveQty, returnTo: z.enum(['stock', 'damaged']).optional(), batchId: Id.nullable().optional() }))
      .min(1)
      .max(200),
    date: IsoDate.nullable().default(null),
  }),
  output: IdAnswer,
});

/**
 * 0666 (sales.manage or sales.post): the Avoir dialog's lots. Per lot-tracked line of the invoice: the lots
 * that line delivered and are not back yet (deliveredQtyBase), then the item's other lots (null), at most 30.
 */
export const creditNotesReturnLots = defineOp({
  name: 'credit_notes.return_lots',
  input: z.strictObject({ invoiceId: Id }),
  output: z.array(
    z.strictObject({
      invoiceLineId: Id,
      itemId: Id,
      lots: z.array(z.strictObject({ batchId: Id, batchNumber: z.string(), expiryDate: IsoDate.nullable(), deliveredQtyBase: Decimal.nullable() })),
    }),
  ),
});

/** Confirm a vendor bill (stock in when it brings items: receiveLocationId). */
export const billsConfirm = defineOp({
  name: 'bills.confirm',
  input: z.strictObject({ clientEventId: Id, billId: Id, receiveLocationId: Id.nullable().default(null), ...Expected }),
  output: IdAnswer,
});

/**
 * Post a draft credit note (0055 wrapper of app.post_credit_note, sales.post): numbered, dated, stock
 * returns posted. Replay with the same clientEventId -> the same id, nothing posted twice. Not a draft
 * -> already_decided; over what the invoice still carries -> over_credit; missing legal text ->
 * missing_mentions / check_required; invoicing not live -> not_live.
 */
export const creditNotesPost = defineOp({
  name: 'credit_notes.post',
  input: z.strictObject({ clientEventId: Id, creditNoteId: Id }),
  output: IdAnswer,
  pinGate: 'amount',
});

/**
 * Payment status (0055 wrapper of app.set_payment_status; A3 widened to every move the database has).
 *   cheque / LCN: recorded -> deposited | cleared | bounced | cancelled; deposited -> cleared | bounced;
 *                 cleared -> bounced (the bank reverses it).
 *   cash / transfer: cleared -> cancelled. A cancelled CASH payment posts a cash reversal (the register
 *                 gives the money back / gets it back).
 * bounced / cancelled release every allocation, so the invoices / bills are owed again. statusOn: the
 * bank's day, not before the last change, not in the future (invalid_date). Any other move ->
 * invalid_transition.
 * 1170 (P0-2): bounced / cancelled on a supplier cheque / LCN already handed over (issued paper 'given', payment
 * recorded, deposited or cleared) -> 409 issued_paper_managed: its outcome is recorded in the cheque module (issued
 * outcome) or by the bank-statement bounce.
 * 1607: cancelled while matched to a bank statement line -> 409 bank_matched (undo that match first); bounced stays allowed.
 */
const PaymentStatus = z.strictObject({
  clientEventId: Id,
  paymentId: Id,
  status: z.enum(['deposited', 'cleared', 'bounced', 'cancelled']),
  statusOn: IsoDate,
  rejectReasonCode: InstrumentRejectionReasonCode.optional(),
  rejectReason: z.string().trim().min(1).max(500).optional(),
})
  .refine((v) => v.status === 'bounced' || (!v.rejectReasonCode && !v.rejectReason), { path: ['rejectReasonCode'] })
  .refine((v) => v.rejectReasonCode !== 'autre' || !!v.rejectReason, { path: ['rejectReason'] });

/** A customer payment (money in): payments.record. A supplier payment id -> not_found. */
export const paymentsSetStatus = defineOp({
  name: 'payments.set_status',
  input: PaymentStatus,
  output: IdAnswer,
  pinGate: 'amount',
});

/** A supplier payment (money out): supplier_payments.record. A customer payment id -> not_found. */
export const supplierPaymentsSetStatus = defineOp({
  name: 'supplier_payments.set_status',
  input: PaymentStatus,
  output: IdAnswer,
  pinGate: 'amount',
});

// ---- follow-up states of received cheques / LCN (1485, MONEY) -------------------------------------------------

/**
 * « Endossé » (payments.record + supplier_payments.record): hand a RECEIVED cheque / LCN on to a supplier instead of
 * depositing it. The paper goes recorded -> endorsed on `endorsedOn` (not before its last change, not in the future:
 * invalid_date) and a supplier payment of the same paper is born 'endorsed' (output id), optionally on the supplier's
 * confirmed bills (`allocations`, as for any supplier payment). Books: Dr supplier / Cr the cheques-in-hand (or notes) account.
 * The PIN is asked above 10 000 DH (like paying that supplier). Replay with the same clientEventId -> the same id.
 * Refusals: invalid_transition (the paper is not 'recorded': deposited, cleared, bounced, cancelled, already endorsed; or
 * cash / transfer), instrument_unavailable (on a live deposit slip), not_found (not a received paper / unknown supplier or
 * bill), over_allocated, partner_mismatch, forbidden_role.
 */
export const paymentsEndorse = defineOp({
  name: 'payments.endorse',
  input: z.strictObject({
    clientEventId: Id,
    paymentId: Id,
    supplierId: Id,
    endorsedOn: IsoDate,
    allocations: z.array(z.strictObject({ documentId: Id, amountCentimes: z.number().int().positive().max(1_000_000_000_000) })).max(20).default([]),
    note: z.string().trim().min(1).max(500).optional(),
  }),
  output: IdAnswer,
  pinGate: 'amount',
});

/**
 * « Endossement retourné » (payments.record + supplier_payments.record, PIN above 10 000 DH like endorsing): the endorsee sent the
 * paper back unpaid. On `returnedOn` (from the endorsement day to today, not in a locked period): the endorsement entry is
 * reversed, the supplier payment's allocations are released (the bills reopen) and the supplier payment ends 'cancelled'; the
 * received paper goes to 'bounced' by the usual bounce path (the customer invoice reopens; protest and « impayé soldé » apply).
 * It never returns to 'recorded'. Refusals: invalid_transition (not 'endorsed': never endorsed, already returned...), invalid_date,
 * period_locked, not_found, forbidden_role, pin_required.
 */
export const paymentsReturnEndorsement = defineOp({
  name: 'payments.return_endorsement',
  input: z.strictObject({
    clientEventId: Id,
    paymentId: Id,
    returnedOn: IsoDate,
    note: z.string().trim().min(1).max(500).optional(),
  }),
  output: IdAnswer,
  pinGate: 'amount',
});

/**
 * « Protêt » (payments.record, no PIN, nothing posted): the protest of a received LCN that came back unpaid (bounced). Its day
 * (from the bounce to today) and its cost (0 allowed). One per LCN: a second -> already_decided; not a bounced LCN, or paid
 * since -> invalid_transition; invalid_date, invalid_amount.
 */
export const paymentsProtest = defineOp({
  name: 'payments.protest',
  input: z.strictObject({
    clientEventId: Id,
    paymentId: Id,
    protestOn: IsoDate,
    costCentimes: z.number().int().min(0).max(1_000_000_000_000),
    note: z.string().trim().min(1).max(500).optional(),
  }),
  output: IdAnswer,
});

/**
 * « Impayé soldé » (payments.record, no PIN, nothing posted): a bounced received paper (`paymentId`) is paid by a NEW payment of
 * the same customer (`settledByPaymentId`, received on or after the bounce day, not bounced / cancelled). The bounced payment
 * is not rewritten; the link says it is settled. Refusals: invalid_transition (not bounced / the paying payment is bounced or
 * cancelled), already_decided (settled already), partner_mismatch, invalid_date, over_allocated (the paying payment is too
 * small for all the papers it settles), not_found.
 */
export const paymentsSettleBounced = defineOp({
  name: 'payments.settle_bounced',
  input: z.strictObject({
    clientEventId: Id,
    paymentId: Id,
    settledByPaymentId: Id,
    note: z.string().trim().min(1).max(500).optional(),
  }),
  output: IdAnswer,
});

/**
 * Reject a proposed vendor bill (app.reject_supplier_invoice, purchases.manage; 0026): proposed /
 * needs_check -> rejected, its AI proposal too. Moves no money or stock, no clientEventId; a second
 * call -> already_decided (the screen reloads the bill).
 */
export const billsReject = defineOp({
  name: 'bills.reject',
  input: z.strictObject({ billId: Id }),
  output: Ok,
});

// ---- allocation (0074, REVIEW STOP: money) ------------------------------------------------------

/**
 * Put part of an existing payment on one posted invoice / opening (C-11 "allouer", C-15). Replay-safe:
 * same clientEventId + same content -> the same allocation id; other content -> invalid_event.
 * Errors (database): over_allocated (above the payment's free amount or the document's open amount),
 * partner_mismatch, invalid_transition (draft document, bounced / cancelled payment), invalid_event (a
 * credit note), not_found (a payment / document of another company or of the other direction).
 */
const Allocate = {
  fiscal: SettlementEvidence.optional(),
  clientEventId: Id,
  paymentId: Id,
  documentId: Id,
  amountCentimes: z.number().int().min(1).max(1_000_000_000_000),
};
/** payments.record. A customer payment on a customer invoice. */
export const paymentsAllocate = defineOp({ name: 'payments.allocate', input: z.strictObject(Allocate), output: IdAnswer });
/** supplier_payments.record. A supplier payment on a vendor bill. */
export const supplierPaymentsAllocate = defineOp({
  name: 'supplier_payments.allocate',
  input: z.strictObject(Allocate),
  output: IdAnswer,
});

/**
 * "Annuler le lettrage": the allocation stops paying its document (the document is owed again). The id
 * comes from invoices.get / bills.get payments[].allocationId. Replay with the same clientEventId ->
 * the same id; already released (another event) -> already_decided; other direction -> not_found.
 */
const Release = { clientEventId: Id, allocationId: Id };
/** payments.record. */
export const paymentsReleaseAllocation = defineOp({
  name: 'payments.release_allocation',
  input: z.strictObject(Release),
  output: IdAnswer,
});
/** supplier_payments.record. */
export const supplierPaymentsReleaseAllocation = defineOp({
  name: 'supplier_payments.release_allocation',
  input: z.strictObject(Release),
  output: IdAnswer,
});

// ---- vendor bills entered by hand (0075, Ali 2026-11-18: a bill may have no file) ----------------

const BillHeader = {
  supplierRef: z.string().trim().min(1).max(100).nullable(),
  invoiceDate: IsoDate.nullable(),
  dueDate: IsoDate.nullable(),
  /** TTC and VAT AS PRINTED on the supplier's bill (never recomputed). */
  totalCentimes: z.number().int().min(0).max(1_000_000_000_000).nullable(),
  vatCentimes: z.number().int().min(0).max(1_000_000_000_000).nullable(),
  /** A credit note may name the confirmed invoice it corrects. */
  correctsId: Id.nullable(),
};
const BillLine = z.strictObject({
  itemId: Id.optional(),
  description: z.string().trim().min(1).max(300).optional(),
  unitId: Id.optional(),
  qty: PositiveQty.optional(),
  lineTotalCentimes: z.number().int().min(0).max(1_000_000_000_000).optional(),
  vatCentimes: z.number().int().min(0).max(1_000_000_000_000).optional(),
  vatRateBp: z.number().int().min(0).max(10000).optional(),
  /** Item line matched to a posted receipt line (purchase_orders.get / receipts.get). */
  receiptLineId: Id.optional(),
  poServiceLineId: Id.optional(),
  /** Credit note item line: quantity sent back to the supplier (stock out at confirmation). */
  returnQty: PositiveQty.optional(),
  /** Line without an item: a job cost of this project. */
  projectId: Id.optional(),
});

/**
 * purchases.draft. A vendor bill / supplier credit note typed by hand (C-20 "Créer manuellement",
 * A-03 "Créer une facture"). fileId: a 'document' file from POST /v1/files (kind document), or null =
 * "sans pièce" (withoutFile on bills.list / bills.get; confirming it then needs the Checker:
 * bills.request_check). Never fails on content: a problem makes the bill needs_check with a reason.
 * Replay-safe: same clientEventId + same content -> the same bill; other content -> invalid_event.
 * Unknown file -> not_found.
 *
 * purchaseOrderId (A3d, Odoo "Créer une facture", billing on received quantities; 0099): the lines are
 * made by the database and `lines` must be empty, kind 'invoice', header.supplierId = the order's
 * supplier, no correctsId (else invalid_input / invalid_event). Needs purchases.view too. One line per
 * posted receipt line of the order with something left (received - quantity on the order's bills that
 * are not rejected, drafts included), qty in the item's base unit; amounts: priced order line ->
 * unit price x that quantity in the line unit (app._line_amounts), typed line -> its TTC / VAT pro rata;
 * one order line's shares add up to its amount to the centime. totalCentimes and vatCentimes both null
 * -> set to the sums of the lines. Draft order -> invalid_transition; nothing left -> empty_document.
 * The replay key covers the order id: the same clientEventId again -> the same bill.
 */
export const billsPropose = defineOp({
  name: 'bills.propose',
  input: z
    .strictObject({
      clientEventId: Id,
      purchaseOrderId: Id.nullable().optional(),
      /** Manual entry from an unread inbox document. The server resolves the original file. */
      inboxItemId: Id.optional(),
      fileId: Id.nullable().default(null),
      kind: z.enum(['invoice', 'credit_note']).default('invoice'),
      header: z.strictObject({
        supplierId: Id,
        supplierRef: BillHeader.supplierRef.default(null),
        invoiceDate: BillHeader.invoiceDate.default(null),
        dueDate: BillHeader.dueDate.default(null),
        totalCentimes: BillHeader.totalCentimes.default(null),
        vatCentimes: BillHeader.vatCentimes.default(null),
        correctsId: BillHeader.correctsId.default(null),
      }),
      lines: z.array(BillLine).max(200).default([]),
      /** 1614: the nature of the bill (needs purchases.manage). Left out = as the supplier's last confirmed bill. */
      fiscalOperation: FiscalOperation.optional(),
    })
    .refine((v) => v.fiscalOperation === undefined || v.kind === 'invoice', { message: 'fiscalOperation: an invoice' })
    .refine((v) => v.purchaseOrderId == null || (v.kind === 'invoice' && v.lines.length === 0 && v.header.correctsId === null), {
      message: 'purchaseOrderId: an invoice, no lines, no correctsId',
    })
    .refine((v) => v.inboxItemId === undefined || (v.kind === 'invoice' && v.fileId === null && v.purchaseOrderId == null && v.header.correctsId === null), {
      message: 'inboxItemId: manual invoice with no other source',
    }),
  output: IdAnswer,
});

/**
 * purchases.manage. Edit a proposed / needs_check bill (app.update_supplier_invoice): a header key
 * given replaces the value (null clears it), an absent one is kept; lines null keeps them, an array
 * replaces them (strict: a bad value raises: not_found, invalid_quantity, invalid_amount,
 * invalid_rate, invalid_event). Confirmed / rejected -> already_decided. The status is recomputed.
 * An edit after the Checker's approval of a bill without a file needs a new check. clientEventId (1608, optional): a
 * repeat is answered, not done twice.
 */
export const billsUpdate = defineOp({
  name: 'bills.update',
  input: z.strictObject({
    billId: Id,
    header: z
      .strictObject({
        supplierId: Id.nullable().optional(),
        supplierRef: BillHeader.supplierRef.optional(),
        invoiceDate: BillHeader.invoiceDate.optional(),
        dueDate: BillHeader.dueDate.optional(),
        totalCentimes: BillHeader.totalCentimes.optional(),
        vatCentimes: BillHeader.vatCentimes.optional(),
        correctsId: BillHeader.correctsId.optional(),
      })
      .default({}),
    lines: z.array(BillLine).max(200).nullable().default(null),
    /** Link existing credit-note lines to lines of the corrected bill without replacing any line. */
    originalLineLinks: z.array(z.strictObject({ lineId: Id, originalLineId: Id.nullable() })).max(200).optional(),
    /** 1614: the nature of the bill. Left out = unchanged, or the new supplier's own when the supplier changes. */
    fiscalOperation: FiscalOperation.optional(),
    clientEventId: Id.optional(),
    ...Expected,
  }).refine((v) => v.originalLineLinks === undefined || (v.lines === null && Object.keys(v.header).length === 0), {
    message: 'originalLineLinks: send links without header or line replacements',
  }),
  output: SavedDraft,
});

/**
 * purchases.manage. Attach the scan / photo to a bill entered without one (any status but rejected;
 * a confirmed bill too). Once set it never changes: the same file again -> ok; another file ->
 * already_decided. The file must be a 'document' file of the company (not_found).
 */
export const billsAttachFile = defineOp({
  name: 'bills.attach_file',
  input: z.strictObject({ billId: Id, fileId: Id }),
  output: IdAnswer,
});

/**
 * purchases.manage. Ask the Checker to approve a bill without a file, for its current content (the
 * answer is the check id; checks.waiting shows it as subjectType 'supplier_invoice', checks.decide
 * decides). Asking again for the same content returns the same check; that content rejected ->
 * already_decided (edit the bill first). A bill with a file needs none -> invalid_event; not
 * proposed / needs_check -> already_decided. bills.confirm of a bill without a file and without an
 * approval of its exact content -> check_required.
 */
export const billsRequestCheck = defineOp({
  name: 'bills.request_check',
  input: z.strictObject({ billId: Id }),
  output: z.strictObject({ checkId: Id }),
});

// ---- expenses and cash (0242, REVIEW STOP: money; ledger plan Task 16) ---------------------------

const ExpenseStatus = z.enum(['proposed', 'needs_check', 'confirmed', 'rejected', 'cancelled']);
const Centimes = z.number().int().min(0).max(1_000_000_000_000);

const ExpenseRow = z.strictObject({
  id: Id,
  status: ExpenseStatus,
  checkReason: z.string().nullable(),
  number: z.number().int().nullable(),
  year: z.number().int().nullable(),
  expenseDate: IsoDate.nullable(),
  totalCentimes: z.number().int().nullable(),
  vatCentimes: z.number().int().nullable(),
  vatRateBp: z.number().int().nullable(),
  paidFrom: z.enum(['cash', 'bank']).nullable(),
  cashRegisterId: Id.nullable(),
  categoryId: Id.nullable(),
  categoryName: z.string().nullable(),
  supplierId: Id.nullable(),
  supplierName: z.string().nullable(),
  projectId: Id.nullable(),
  photoPath: z.string(),
  cancelReason: z.string().nullable(),
});

/**
 * expenses.view. Expenses newest first (confirmed / cancelled by date, others by proposal); status filters; at most `limit`.
 * L4: optional inclusive `from` / `to` on expense_date (an expense without a date is then left out) and `offset` (default 0)
 * to page the same order; callers that send neither get the same answer as before.
 */
export const expensesList = defineOp({
  name: 'expenses.list',
  input: z.strictObject({
    status: ExpenseStatus.nullable().default(null),
    from: IsoDate.optional(),
    to: IsoDate.optional(),
    offset: z.number().int().min(0).max(1_000_000).default(0),
    limit: z.number().int().min(1).max(200).default(100),
  }),
  output: z.array(ExpenseRow),
});

/** expenses.view. One expense. Unknown / other company -> 404. */
export const expensesGet = defineOp({
  name: 'expenses.get',
  input: z.strictObject({ id: Id }),
  output: ExpenseRow,
});

/**
 * Confirm a proposed / needs_check expense (expenses.confirm, PIN). `fields` replaces what the photo
 * read (only the keys sent; `vatRateBp: null` = the rate is not known, for example once the total or the VAT was
 * corrected; the VAT declaration leaves out an expense without a rate): the database (app.confirm_expense, 0034) numbers it and, paid from a cash
 * box, takes the cash. Replay with the same clientEventId + content -> the same expense id, nothing
 * done twice; other content -> invalid_event. Errors: invalid_amount, invalid_rate, invalid_date,
 * not_found, already_decided (not proposed), project_closed, expense_category_account_required if
 * the ledger is live and the category has no active, postable ledger account.
 */
export const expensesConfirm = defineOp({
  name: 'expenses.confirm',
  input: z.strictObject({
    clientEventId: Id,
    expenseId: Id,
    fields: z
      .strictObject({
        totalCentimes: z.number().int().min(1).max(1_000_000_000_000).optional(),
        vatCentimes: Centimes.optional(),
        vatRateBp: z.number().int().min(0).max(10000).nullable().optional(),
        expenseDate: IsoDate.optional(),
        categoryId: Id.nullable().optional(),
        supplierId: Id.nullable().optional(),
        paidFrom: z.enum(['cash', 'bank']).optional(),
        cashRegisterId: Id.nullable().optional(),
        bankAccountId: Id.nullable().optional(),
        projectId: Id.nullable().optional(),
      })
      .default({}),
  }),
  output: IdAnswer,
  pinGate: 'amount',
});

/** Reject a proposed expense (expenses.confirm; no PIN since the 2026-12-04 PIN reduction): it counts nowhere. Not proposed -> already_decided. */
export const expensesReject = defineOp({
  name: 'expenses.reject',
  input: z.strictObject({ expenseId: Id }),
  output: Ok,
});

/** Cancel a confirmed expense with a reason (expenses.confirm, PIN): the cash goes back. Replay-safe. Not confirmed -> invalid_transition; matched to a bank statement line -> bank_matched (1607). */
export const expensesCancel = defineOp({
  name: 'expenses.cancel',
  input: z.strictObject({ clientEventId: Id, expenseId: Id, reason: z.string().trim().min(1).max(300) }),
  output: IdAnswer,
  stepUp: true,
});

/**
 * expenses.view (1595). The active expense categories by name, for the confirm dialog. `accounting` = the books are on:
 * expenses.confirm then refuses a category without an account (expense_category_account_required); `hasAccount` says
 * whether this one is linked, never to which account (that stays behind ledger.view).
 */
export const expensesCategories = defineOp({
  name: 'expenses.categories',
  input: z.strictObject({}),
  output: z.strictObject({
    accounting: z.boolean(),
    categories: z.array(z.strictObject({ id: Id, name: z.string(), hasAccount: z.boolean() })),
  }),
});

/**
 * expenses.view + expenses.confirm (1638). What the last two or more confirmed expenses of the same shop all had, for the
 * confirm dialog: `times` in a row, 5 at most. Null when there is no habit. It is a proposal: nothing is written, and the
 * dialog only uses a category, cash box or bank account that its own lists show. Unknown / other company -> 404.
 */
export const expensesHabit = defineOp({
  name: 'expenses.habit',
  input: z.strictObject({ expenseId: Id }),
  output: z
    .strictObject({
      shop: z.string().nullable(),
      category: z.strictObject({ id: Id, times: z.number().int().min(2).max(5) }).nullable(),
      paid: z
        .strictObject({ from: z.enum(['cash', 'bank']), cashRegisterId: Id.nullable(), bankAccountId: Id.nullable(), times: z.number().int().min(2).max(5) })
        .nullable(),
    })
    .nullable(),
});

/**
 * expenses.confirm (1595), no PIN (it moves nothing). A category by its name; the same name again answers the same
 * category, so no clientEventId. Linking it to an account stays ledger.rule_save (ledger.setup, PIN).
 */
export const expensesCreateCategory = defineOp({
  name: 'expenses.create_category',
  input: z.strictObject({ name: z.string().trim().min(1).max(80) }),
  output: IdAnswer,
});

/**
 * Move cash (cash.manage; PIN above 10 000 DH or the day's PIN-free total, pinGate amount, 1320): opening (once per register), to_bank, from_bank; the amount typed
 * positive. Answer = the movement id. Errors: invalid_event (unknown kind), invalid_amount,
 * invalid_date (future), already_decided (second opening), insufficient_cash, not_found.
 */
export const cashMove = defineOp({
  name: 'cash.move',
  input: z.strictObject({
    clientEventId: Id,
    registerId: Id,
    kind: z.enum(['opening', 'to_bank', 'from_bank']),
    amountCentimes: z.number().int().min(1).max(1_000_000_000_000),
    occurredOn: IsoDate,
    note: z.string().trim().min(1).max(300).nullable().default(null),
    bankAccountId: Id.nullable().optional(),
  }),
  output: IdAnswer,
  pinGate: 'amount',
});

/**
 * Count the cash of a register (cash.manage; PIN when the difference is above 2 000 DH or the day's PIN-free total, pinGate amount, 1320). A difference is written as a count_adjustment and
 * the answer is that movement's id; no difference writes nothing and the answer is the register id.
 */
export const cashCount = defineOp({
  name: 'cash.count',
  input: z.strictObject({ clientEventId: Id, registerId: Id, countedCentimes: z.number().int().min(0).max(1_000_000_000_000) }),
  output: IdAnswer,
  pinGate: 'amount',
});

/** The bank balance read from the bank, as of a day (cash.manage, no PIN since the 2026-12-04 PIN reduction: a dated reading only; may be negative). Answer = the entry id. */
export const cashBankBalanceSet = defineOp({
  name: 'cash.bank_balance_set',
  input: z.strictObject({
    clientEventId: Id,
    asOf: IsoDate,
    amountCentimes: z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000),
    bankAccountId: Id.nullable().optional(),
  }),
  output: IdAnswer,
});

/**
 * Art. 193 of a money write already made (payments.record, supplier_payments.record, payments.allocate,
 * supplier_payments.allocate), by its clientEventId: a cash settlement of a document of 20,000 MAD or
 * more without a legal exception. Ledger on, the write is refused (seller_cash_art_193); ledger off, it
 * is recorded and this says so. The value is the one saved by the original write, stable on retry.
 * A separate read so the writes keep answering exactly { id } (browsers loaded before it still parse).
 * The caller's own events only; unknown -> false.
 */
export const paymentsWriteWarning = defineOp({
  name: 'payments.write_warning',
  input: z.strictObject({ clientEventId: Id }),
  output: z.strictObject({ art193Warning: z.boolean() }),
});

/**
 * 1300 payments.propose (connector-safe draft code; templates = those holding payments.record): a PROPOSED
 * customer payment (Mosaid IA / MCP « proposer_encaissement_client »). Nothing touches the books: no payment, no
 * number, no cash / bank move, no ledger entry, no allocation. A person confirms it (payments.confirm_proposal,
 * payments.record, PIN) or rejects it. Replay-safe by clientEventId (same
 * content -> the same proposal; other content -> invalid_event). Allocations: posted invoices of that customer.
 */
export const paymentsPropose = defineOp({
  name: 'payments.propose',
  input: z.strictObject({
    clientEventId: Id,
    customerId: Id,
    method: Payment.method,
    amountCentimes: Payment.amountCentimes,
    paidOn: IsoDate,
    instrument: Payment.instrument,
    allocations: z.array(z.strictObject({ documentId: Id, amountCentimes: z.number().int().positive().max(1_000_000_000_000) })).max(100).default([]),
    note: z.string().trim().min(1).max(500).nullable().default(null),
  }),
  output: IdAnswer,
});

export const PaymentProposal = z.strictObject({
  id: Id,
  status: z.enum(['proposed', 'confirmed', 'rejected']),
  customerId: Id,
  customerName: z.string().nullable(),
  method: Payment.method,
  amountCentimes: z.number().int(),
  paidOn: IsoDate,
  instrumentNumber: z.string().nullable(),
  bankName: z.string().nullable(),
  drawerName: z.string().nullable(),
  dueDate: IsoDate.nullable(),
  note: z.string().nullable(),
  allocations: z.array(z.strictObject({ documentId: Id, displayNumber: z.string().nullable(), amountCentimes: z.number().int() })),
  paymentId: Id.nullable(),
  proposedAtLocal: z.string(),
  decidedAtLocal: z.string().nullable(),
});

/** payments.view. Proposed customer payments (newest first, at most 200); status null = all. */
export const paymentsProposals = defineOp({
  name: 'payments.proposals',
  input: z.strictObject({ status: z.enum(['proposed', 'confirmed', 'rejected']).nullable().default('proposed') }),
  output: z.array(PaymentProposal),
});

/** payments.view. One proposal; null if not found (or another company's). */
export const paymentsProposalGet = defineOp({
  name: 'payments.proposal_get',
  input: z.strictObject({ proposalId: Id }),
  output: PaymentProposal.nullable(),
});

/**
 * payments.record (no PIN since the 2026-12-04 PIN reduction, like payments.record). Confirms a proposal: the existing payments.record path runs with the proposal's figures
 * (same rules: over_allocated, invalid_transition, cash register / bank account) and the proposal points at the
 * payment. cashRegisterId (cash; null = the default register) and bankAccountId (not cash) are chosen here.
 * Replay with the same clientEventId -> the same payment id; a decided proposal -> already_decided.
 */
export const paymentsConfirmProposal = defineOp({
  name: 'payments.confirm_proposal',
  input: z.strictObject({ clientEventId: Id, proposalId: Id, cashRegisterId: Id.nullable().default(null), bankAccountId: Id.nullable().default(null) }),
  output: IdAnswer,
});

/** payments.record. Rejects a proposal (nothing moves); a decided one -> already_decided. */
export const paymentsRejectProposal = defineOp({
  name: 'payments.reject_proposal',
  input: z.strictObject({ proposalId: Id }),
  output: Ok,
});

export const MONEY_OPS = [
  paymentsWriteWarning,
  fiscalCompanySet, fiscalCustomerSet, fiscalSupplierSet, fiscalSaleSet, fiscalPurchaseSet, fiscalWithholdingAdvice,
  paymentsRecord,
  supplierPaymentsRecord,
  creditNotesCreate,
  creditNotesReturnLots,
  billsConfirm,
  creditNotesPost,
  paymentsSetStatus,
  supplierPaymentsSetStatus,
  paymentsEndorse,
  paymentsReturnEndorsement,
  paymentsProtest,
  paymentsSettleBounced,
  billsReject,
  paymentsAllocate,
  supplierPaymentsAllocate,
  paymentsReleaseAllocation,
  supplierPaymentsReleaseAllocation,
  billsPropose,
  billsUpdate,
  billsAttachFile,
  billsRequestCheck,
  expensesList,
  expensesGet,
  expensesConfirm,
  expensesReject,
  expensesCancel,
  expensesCategories,
  expensesHabit,
  expensesCreateCategory,
  cashMove,
  cashCount,
  cashBankBalanceSet,
  paymentsPropose,
  paymentsProposals,
  paymentsProposalGet,
  paymentsConfirmProposal,
  paymentsRejectProposal,
] as const;

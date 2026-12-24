// Comptabilité, server half (Plan 4b; catalogue comptabilite.md C-10 … C-26). Reads only, over the
// existing tables and functions (0026 supplier invoices, 0032 cash, 0033 / 0035 payments and aging,
// 0034 / 0036 VAT summary). No rule here: every amount comes from the database. Customer invoices
// and credit notes are invoices.list / invoices.get (invoicing.ts, filters 'invoices' / 'credit_notes').
import { z } from 'zod';
import { defineOp } from '../op.js';
import { FiscalOperation, GroupKey, Id, IdAnswer, listPage, listQuery, PhotoPath, Revised, Timestamp, WithRevision } from './common.js';
import { DocumentPayment, PaymentState } from './invoicing.js';
import { InstrumentFollowUp, InstrumentRejectionReasonCode } from './portfolio.js';
import { IsoDate } from './sales.js';

export const PaymentRow = z.strictObject({
  id: Id,
  number: z.number().int().nullable(),
  year: z.number().int().nullable(),
  method: z.enum(['cash', 'cheque', 'transfer', 'lcn']),
  status: z.enum(['recorded', 'deposited', 'cleared', 'bounced', 'cancelled', 'endorsed']),
  amountCentimes: z.number().int(),
  /** Sum of the allocations still in force. */
  allocatedCentimes: z.number().int(),
  /** 1601, customer payments: the part given back to the customer (live refunds), not free to allocate any more. Absent when none. */
  refundedCentimes: z.number().int().optional(),
  paidOn: IsoDate,
  dueDate: IsoDate.nullable(),
  partnerId: Id.nullable(),
  partnerName: z.string().nullable(),
  instrumentNumber: z.string().nullable(),
});

/**
 * Filters: status values OR-ed, AND method values OR-ed. Search: partner (contains) or number
 * (exact). Groups: partner / status / method. Totals: count and amount (in ttcCentimes; htCentimes null).
 */
const paymentsQuery = () =>
  listQuery({
    filters: ['recorded', 'deposited', 'cleared', 'bounced', 'cancelled', 'endorsed', 'cash', 'cheque', 'transfer', 'lcn'],
    groupBys: ['partner', 'status', 'method'],
    searchFields: ['partner', 'number'],
    sortFields: ['date', 'amount', 'partner', 'status'],
    defaultSort: { field: 'date', dir: 'desc' },
  }).extend(GroupKey);
export const PaymentsQuery = paymentsQuery();

/** payments.view. Customer payments (Clients › Paiements, C-15). */
export const paymentsList = defineOp({ name: 'payments.list', input: PaymentsQuery, output: listPage(PaymentRow) });
/** supplier_payments.view. Supplier payments (Fournisseurs › Paiements, C-24). */
export const supplierPaymentsList = defineOp({ name: 'supplier_payments.list', input: paymentsQuery(), output: listPage(PaymentRow) });

/** payments.view. One customer payment with its allocations; null if not found (or a supplier payment). */
export const paymentsGet = defineOp({
  name: 'payments.get',
  input: z.strictObject({ paymentId: Id }),
  output: PaymentRow.extend({
    direction: z.enum(['in', 'out']),
    bankName: z.string().nullable(),
    drawerName: z.string().nullable(),
    note: z.string().nullable(),
    rejectReasonCode: InstrumentRejectionReasonCode.nullable().optional(),
    rejectReason: z.string().nullable().optional(),
    /** 1485: endorsement / protest / settlement of this payment (see InstrumentFollowUp). */
    followUp: InstrumentFollowUp.nullable().optional(),
    createdAt: Timestamp,
    allocations: z.array(
      z.strictObject({
        documentId: Id,
        displayNumber: z.string().nullable(),
        amountCentimes: z.number().int(),
        released: z.boolean(),
      }),
    ),
  }).nullable(),
});

/** supplier_payments.view. One supplier payment with its allocations; null if not found. */
export const supplierPaymentsGet = defineOp({ name: 'supplier_payments.get', input: paymentsGet.input, output: paymentsGet.output });

export const BillRow = z.strictObject({
  id: Id,
  kind: z.enum(['invoice', 'credit_note', 'opening']),
  status: z.enum(['proposed', 'needs_check', 'confirmed', 'rejected', 'cancelled']),
  number: z.number().int().nullable(),
  year: z.number().int().nullable(),
  supplierId: Id.nullable(),
  supplierName: z.string().nullable(),
  supplierRef: z.string().nullable(),
  /** Source document identifier for an imported balance, distinct from the supplier's own reference. */
  openingRef: z.string().nullable().optional(),
  invoiceDate: IsoDate.nullable(),
  dueDate: IsoDate.nullable(),
  /** As printed; null on a proposal whose figure is still missing (needs_check; never null once confirmed). */
  totalCentimes: z.number().int().nullable(),
  vatCentimes: z.number().int().nullable(),
  /**
   * 0075 "sans pièce": an invoice / credit note entered by hand with no scan or photo. Shown until a
   * file is attached (bills.attach_file); confirming it needs the Checker (bills.request_check).
   */
  withoutFile: z.boolean(),
  /** 0074 app.document_open, today: what we still owe. Null unless confirmed invoice / opening and the caller holds supplier_payments.view. */
  openCentimes: z.number().int().nullable(),
  paymentState: PaymentState.nullable(),
  overdueDays: z.number().int().nullable(),
});

/**
 * purchases.view. Vendor bills (Fournisseurs › Factures, C-20). Filters: status values OR-ed, AND
 * 'invoices' / 'credit_notes' OR-ed, AND payment filters OR-ed ('unpaid', 'paid', 'overdue': as
 * invoices.list, nothing without supplier_payments.view), AND 'without_file' (sans pièce). Search:
 * supplier (contains) or the supplier's reference (exact, case and outer spaces ignored: the duplicate_document
 * comparison, FW2). Totals: HT (total - VAT) and TTC (total).
 */
export const BillsQuery = listQuery({
  filters: ['proposed', 'needs_check', 'confirmed', 'rejected', 'cancelled', 'invoices', 'credit_notes', 'unpaid', 'paid', 'overdue', 'without_file'],
  groupBys: ['supplier', 'status'],
  searchFields: ['supplier', 'reference'],
  sortFields: ['date', 'due', 'total', 'supplier', 'status'],
  defaultSort: { field: 'date', dir: 'desc' },
}).extend({
  ...GroupKey,
  supplierId: Id.optional(),
  /** As invoices.list withOpening: totals.openingCentimes only when asked (older tabs keep the old totals shape). */
  withOpening: z.boolean().optional(),
});
export const billsList = defineOp({ name: 'bills.list', input: BillsQuery, output: listPage(BillRow) });

/** purchases.view. One vendor bill with its lines; null if not visible. */
export const billsGet = defineOp({
  name: 'bills.get',
  input: z.strictObject({ billId: Id, ...WithRevision }),
  output: BillRow.extend({
    ...Revised,
    /** Only when the caller can open the inbox document. */
    inboxItemId: Id.nullable().optional(),
    fiscalOperation: FiscalOperation.optional(),
    checkReason: z.string().nullable(),
    photoPath: z.string().nullable(),
    correctsId: Id.nullable().optional(),
    creditNoteReason: z.enum(['return', 'discount']).nullable().optional(),
    /** 0074: what the supplier owes us when credit notes exceed what was left (null as openCentimes). */
    creditCentimes: z.number().int().nullable(),
    /** 1615: VAT withheld beyond the VAT the bill still has after its credit notes (absent: an older server; 0: nothing). */
    withheldExcessCentimes: z.number().int().optional(),
    /** 1616: the least that was withheld in excess, when payments withheld at different rates leave no exact figure. */
    withheldExcessMinCentimes: z.number().int().optional(),
    /** Allocations on this bill, released ones included (empty without supplier_payments.view). */
    payments: z.array(DocumentPayment),
    /** 0075: the bill was entered without a file; it needs the Checker even after a file is attached. */
    madeWithoutFile: z.boolean(),
    fromPurchaseOrder: z.boolean().default(false),
    /**
     * 0075: the latest Checker check of a bill made without a file (null: none asked). matchesCurrent:
     * it covers the bill as it is now (an edit or a file attached since needs a new check).
     * selfApproved: the decider asked the check or proposed the bill (0076: only the owner may; for
     * anybody else checks.decide answers 403 forbidden_role).
     */
    fileCheck: z
      .strictObject({
        checkId: Id,
        status: z.enum(['waiting', 'approved', 'rejected', 'superseded']),
        requestedBy: Id,
        requestedByName: z.string().nullable(),
        requestedAt: Timestamp,
        decidedBy: Id.nullable(),
        decidedByName: z.string().nullable(),
        decidedAt: Timestamp.nullable(),
        selfApproved: z.boolean(),
        matchesCurrent: z.boolean(),
      })
      .nullable(),
    lines: z.array(
      z.strictObject({
        id: Id.optional(),
        originalLineId: Id.nullable().optional(),
        position: z.number().int(),
        itemId: Id.nullable(),
        /** 1604: true on the line of a service (received without entering stock); left out on every other line. */
        isService: z.boolean().optional(),
        /** C5: matched posted receipt line when goods were already received (null -> confirming creates stock). */
        receiptLineId: Id.nullable().optional(),
        poServiceLineId: Id.nullable().optional(),
        projectId: Id.nullable().optional(),
        /** C5: display number of the purchase order (BCF-...) or receipt (BRF-...) that received this line. */
        receiptSourceNumber: z.string().nullable().optional(),
        purchaseOrderId: Id.nullable().optional(),
        purchaseOrderNumber: z.string().nullable().optional(),
        receiptId: Id.nullable().optional(),
        receiptNumber: z.string().nullable().optional(),
        /** A proposal may still miss any of these (needs_check). */
        description: z.string().nullable(),
        qty: z.string().nullable(),
        lineTotalCentimes: z.number().int().nullable(),
        vatCentimes: z.number().int().nullable(),
        vatRateBp: z.number().int().nullable(),
      }),
    ),
  }).nullable(),
});

export const AgingRow = z.strictObject({
  partnerId: Id,
  partnerName: z.string().nullable(),
  totalOpenCentimes: z.number().int(),
  notDueCentimes: z.number().int(),
  d1To30Centimes: z.number().int(),
  d31To60Centimes: z.number().int(),
  d61To90Centimes: z.number().int(),
  d90PlusCentimes: z.number().int(),
  pendingInstrumentsCentimes: z.number().int(),
  unallocatedCentimes: z.number().int(),
  creditCentimes: z.number().int(),
});
const AsOf = z.strictObject({ asOf: IsoDate.nullable().default(null) });
/** payments.view. "Montants clients à régler" / relances data (C-14, C-16): app.receivables_aging. asOf null = today. */
export const receivablesAging = defineOp({ name: 'receivables.aging', input: AsOf, output: z.array(AgingRow) });
/** supplier_payments.view. "Montants fournisseurs à régler" (C-22): app.payables_aging. */
export const payablesAging = defineOp({ name: 'payables.aging', input: AsOf, output: z.array(AgingRow) });

/** vat.summary for one calendar month (the screen, the assistant). */
export const VatMonth = z.strictObject({ year: z.number().int().min(2000).max(2100), month: z.number().int().min(1).max(12) });
/** vat.summary for an inclusive ISO day range, both days counted (L4: the accountant file's partial months). */
export const VatRange = z
  .strictObject({ from: IsoDate, to: IsoDate })
  .refine((v) => v.from <= v.to && v.from >= '2000-01-01' && v.to <= '2100-12-31', { message: 'invalid_range' });

/**
 * vat.view. VAT summary (app.vat_summary, accrual) and settled VAT (app.vat_settled_summary) of one month
 * { year, month }, or of an inclusive day range { from, to } (0601, app.vat_summary_range /
 * app.vat_settled_summary_range: the same rules; a whole month by range = the same month by { year, month }).
 * An expense is on the deductible side only when its VAT is recoverable, as in the books (1599).
 */
export const vatSummary = defineOp({
  name: 'vat.summary',
  input: z.union([VatMonth, VatRange]),
  output: z.strictObject({
    lines: z.array(
      z.strictObject({ side: z.string(), source: z.string(), vatRateBp: z.number().int().nullable(), baseHtCentimes: z.number().int(), vatCentimes: z.number().int() }),
    ),
    settled: z.array(z.strictObject({ side: z.string(), vatCentimes: z.number().int() })),
    openingSettled: z
      .array(z.strictObject({ side: z.enum(['collected', 'deductible']), count: z.number().int(), totalCentimes: z.number().int() }))
      .optional(),
  }),
});

/**
 * vat.view (1600). The confirmed expenses of an inclusive day range whose VAT is recoverable, with that VAT, by the rule of
 * the books and of vat.summary (app.expense_recoverable_vat): the "TVA récupérable" column of the accountant file's
 * expenses sheet. An expense that is not listed recovers nothing.
 */
export const vatRecoverableExpenses = defineOp({
  name: 'vat.recoverable_expenses',
  input: VatRange,
  output: z.array(z.strictObject({ expenseId: Id, vatCentimes: z.number().int() })),
});

/** cash.view. Cash registers with their balance (view cash_register_balances). */
export const cashRegisters = defineOp({
  name: 'cash.registers',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({ id: Id, name: z.string(), photoPath: z.string().nullable(), active: z.boolean(), isDefault: z.boolean().optional(), balanceCentimes: z.number().int() }),
  ),
});

/** cash.manage (no PIN since the 2026-12-04 PIN reduction, replay-safe). Create a cash register (0032 / 0400). */
export const cashRegistersCreate = defineOp({
  name: 'cash.create_register',
  input: z.strictObject({
    clientEventId: Id,
    name: z.string().trim().min(1).max(120),
    photoPath: PhotoPath.nullable().default(null),
  }),
  output: IdAnswer,
});

export const cashSetDefaultRegister = defineOp({
  name: 'cash.set_default_register',
  input: z.strictObject({ clientEventId: Id, registerId: Id }),
  output: IdAnswer,
});

const CountSum = z.strictObject({ count: z.number().int(), centimes: z.number().int() });
// Unpaid centimes by due date. The first six buckets use Monday boundaries in Casablanca.
// A document without a due date belongs only to undated. Decimal strings keep sums exact.
const DueCentimes = z.string().regex(/^(0|[1-9]\d*)$/);
const DashboardDue = z.strictObject({
  earlier: DueCentimes, lastWeek: DueCentimes, thisWeek: DueCentimes,
  nextWeek: DueCentimes, week2: DueCentimes, later: DueCentimes, undated: DueCentimes,
});

/**
 * Every member but the shop phone. The Comptabilité home cards (C-01), today (Casablanca). Each
 * section is null when the caller may not see it (never 0 for "not allowed"):
 *   sales  (sales.view AND payments.view): draft invoices (count, TTC); unpaid = posted invoices /
 *          openings with something owed (count, sum of openCentimes); overdue = those past due.
 *   bills  (purchases.view): toValidate = bills proposed / needs_check (count, sum of the known
 *          totals); unpaid / overdue as sales, null without supplier_payments.view.
 *   cash   (cash.view): app.cash_position (cash registers, last bank balance typed and its date).
 * unpaid / overdue use app.document_open (0074 / 0076), the same figures as invoices.list / bills.list.
 */
export const accountingDashboard = defineOp({
  name: 'accounting.dashboard',
  input: z.strictObject({ includeCharts: z.boolean().optional() }),
  output: z.strictObject({
    charts: z.strictObject({
      sales: DashboardDue.nullable(),
      bills: DashboardDue.nullable(),
      // Snapshots seven days apart. A bank amount carries the date of the underlying observation.
      positions: z.array(z.strictObject({
        asOf: IsoDate,
        cashCentimes: z.string().regex(/^-?\d+$/).nullable(),
        bankCentimes: z.string().regex(/^-?\d+$/).nullable(),
        bankAsOf: IsoDate.nullable(),
      })).max(6).nullable().optional(),
    }).optional(),
    sales: z.strictObject({ draft: CountSum, unpaid: CountSum, overdue: CountSum }).nullable(),
    bills: z.strictObject({ toValidate: CountSum, unpaid: CountSum.nullable(), overdue: CountSum.nullable() }).nullable(),
    cash: z.strictObject({ cashCentimes: z.number().int(), bankCentimes: z.number().int().nullable(), bankAsOf: IsoDate.nullable(),
      bankAccounts: z.array(z.strictObject({ id: Id, name: z.string(), closingCentimes: z.number().int().nullable(), asOf: IsoDate.nullable() })).optional(),
    }).nullable(),
  }),
});

/** Only internal intervals between issued numbers. A first number above 1 is valid on takeover. */
export const accountingInvoiceGaps = defineOp({
  name: 'accounting.invoice_gaps',
  input: z.strictObject({ offset: z.number().int().min(0).max(2147483600).default(0) }),
  output: z.array(z.strictObject({
    kind: z.enum(['invoice', 'credit_note']),
    year: z.number().int(),
    beforeId: Id, beforeRef: z.string(),
    afterId: Id, afterRef: z.string(),
    first: z.number().int().positive(), last: z.number().int().positive(),
  })).max(31),
});

export const ACCOUNTING_OPS = [
  accountingDashboard,
  accountingInvoiceGaps,
  paymentsList,
  supplierPaymentsList,
  paymentsGet,
  supplierPaymentsGet,
  billsList,
  billsGet,
  receivablesAging,
  payablesAging,
  vatSummary,
  vatRecoverableExpenses,
  cashRegisters,
  cashRegistersCreate,
  cashSetDefaultRegister,
] as const;

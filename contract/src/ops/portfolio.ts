// Wholesale G5 (0167, REVIEW STOP: money): the cheques / LCN portfolio, the bank deposit slip
// ("bordereau de remise", REM-YYYY-NNNN), the customer statement and the list of late supplier bills.
//   - A payment's dueDate is the "date d'encaissement convenue" (agreed cashing day). Never a "garantie".
//   - A slip holds incoming cheques / LCN still 'recorded' and on no other live slip (else 409
//     instrument_unavailable). Cash deposits are not in v1.
//   - bank_deposits.done (payments.record + PIN, one clientEventId per slip) numbers the slip and moves
//     every cheque to 'deposited' through the payment status path (as payments.set_status does).
//   - bills.late_list: bills settled (or still open) MORE than N1 / N2 days after their invoice date
//     (company settings, 60 / 120 by default). A list for the accountant: no fine, no rate.
// Amounts in centimes. Dates YYYY-MM-DD; times are Casablanca wall-clock text from the server.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer, Ok } from './common.js';
import { IsoDate } from './sales.js';

const Method = z.enum(['cash', 'cheque', 'transfer', 'lcn']);
/** 'endorsed' (1485): a received cheque / LCN handed on to a supplier; also the status of the supplier payment made of it. */
export const PayStatus = z.enum(['recorded', 'deposited', 'cleared', 'bounced', 'cancelled', 'endorsed']);
const SlipStatus = z.enum(['draft', 'done', 'cancelled']);

// ---- structured rejection reasons (W4-7b, 1185: BAM 5/G/97 + common LCN + Autre) ---------------

export const INSTRUMENT_REJECTION_REASON_CODES = [
  'absence_ou_insuffisance_provision',
  'opposition_perte',
  'opposition_vol',
  'opposition_utilisation_frauduleuse',
  'opposition_redressement_liquidation',
  'compte_cloture',
  'compte_bloque_saisie',
  'signature_non_conforme',
  'vice_forme',
  'prescrit',
  'endossement_irregulier',
  'lcn_provision_insuffisante',
  'lcn_non_domiciliee',
  'lcn_ordre_non_payer',
  'lcn_non_acceptee',
  'lcn_echeance_inexacte',
  'lcn_signature_tire_non_conforme',
  'autre',
] as const;

export const InstrumentRejectionReasonCode = z.enum(INSTRUMENT_REJECTION_REASON_CODES);

export const RejectionReasonRow = z.strictObject({
  code: InstrumentRejectionReasonCode,
  appliesTo: z.enum(['cheque', 'lcn', 'both']),
  circularRef: z.string().nullable(),
  labelFr: z.string(),
  labelAr: z.string(),
  requiresDetail: z.boolean(),
});

/** Member read (Atelier+): BAM circular 5/G/97 cheque rejection reasons + common LCN reasons + "Autre". */
export const instrumentsRejectionReasons = defineOp({
  name: 'instruments.rejection_reasons',
  input: z.strictObject({ kind: z.enum(['cheque', 'lcn']).nullable().default(null) }),
  output: z.array(RejectionReasonRow),
});

// ---- treasury alerts (W4-7b, 1187: LCN due this week + cheques in circulation vs bank balance) --

export const LcnDueAlertItem = z.strictObject({
  id: Id,
  source: z.enum(['payment', 'issued']),
  instrumentNumber: z.string().nullable(),
  partnerName: z.string(),
  bankName: z.string().nullable(),
  dueDate: IsoDate,
  amountCentimes: z.number().int(),
  daysUntilDue: z.number().int(),
});

export const LcnDueAlertGroup = z.strictObject({
  count: z.number().int().nonnegative(),
  totalCentimes: z.number().int().nonnegative(),
  items: z.array(LcnDueAlertItem),
});

export const BankAccountCirculationRow = z.strictObject({
  bankAccountId: Id,
  label: z.string(),
  bankName: z.string(),
  balanceCentimes: z.number().int().nullable(),
  balanceAsOf: IsoDate.nullable(),
  inCirculationCount: z.number().int().nonnegative(),
  inCirculationCentimes: z.number().int().nonnegative(),
  projectedBalanceCentimes: z.number().int().nullable(),
  threatensBalance: z.boolean(),
});

export const CirculationVsBalanceAlert = z.strictObject({
  inCirculationCount: z.number().int().nonnegative(),
  inCirculationCentimes: z.number().int().nonnegative(),
  bankBalanceCentimes: z.number().int().nullable(),
  bankBalanceAsOf: IsoDate.nullable(),
  projectedBalanceCentimes: z.number().int().nullable(),
  alertLevel: z.enum(['ok', 'warning', 'danger', 'unknown_balance']),
  accounts: z.array(BankAccountCirculationRow),
});

export const IssuedFollowupItem = z.strictObject({
  id: Id,
  kind: z.enum(['cheque', 'lcn']),
  instrumentNumber: z.string().nullable(),
  payeeName: z.string(),
  dueDate: IsoDate,
  amountCentimes: z.number().int(),
  daysUntilDue: z.number().int(),
});

/** Count and total (centimes) of a group of issued cheques / LCN. */
const IssuedTotal = z.strictObject({ count: z.number().int().nonnegative(), totalCentimes: z.number().int().nonnegative() });

/**
 * Issued cheques and LCN follow-up (read only), the totals of issued.list: papers written in Mosaid and supplier payments
 * by cheque / LCN without one, each cheque once (1596). In circulation = handed over, not yet cashed or rejected;
 * due within 3 days = a due day from asOf to asOf + 3; cashed this month = outcome cashed in asOf's month.
 */
export const IssuedFollowup = z.strictObject({
  asOf: IsoDate,
  inCirculation: IssuedTotal,
  dueSoon: IssuedTotal.extend({ items: z.array(IssuedFollowupItem) }),
  cashedThisMonth: IssuedTotal,
});

/**
 * payments.view or supplier_payments.view (never AI/shop). Server-date alerts:
 * - LCN falling due within 7 days ([asOf, asOf + 6]);
 * - Outgoing cheques in circulation vs available bank balance (with cash.view).
 */
export const instrumentsAlerts = defineOp({
  name: 'instruments.alerts',
  input: z.strictObject({ asOf: IsoDate.nullable().default(null) }),
  output: z.strictObject({
    asOf: IsoDate,
    weekEnd: IsoDate,
    lcnDueThisWeek: z.strictObject({
      outgoing: LcnDueAlertGroup.nullable(),
      incoming: LcnDueAlertGroup.nullable(),
    }),
    circulationVsBalance: CirculationVsBalanceAlert.nullable(),
    /** Issued cheques / LCN follow-up (with supplier_payments.view; null otherwise). */
    issuedFollowup: IssuedFollowup.nullable().optional(),
  }),
});

/**
 * What follows a payment (1485), read with payments.get / supplier_payments.get (`followUp`):
 *   endorsement   a received cheque / LCN handed on: the supplier, the day, the supplier payment made of it;
 *   endorsedFrom  on that supplier payment: the received paper it comes from;
 *   protest       a bounced LCN: the protest day and cost;
 *   settlement    a bounced paper paid since: the paying payment (`effective` false when that payment bounced / was cancelled);
 *   settles       on the paying payment: the bounced papers it settles.
 */
const PaymentRef = { year: z.number().int().nullable(), number: z.number().int().nullable() };
export const InstrumentFollowUp = z.strictObject({
  endorsement: z.strictObject({
    id: Id, supplierId: Id, supplierName: z.string(), endorsedOn: IsoDate, supplierPaymentId: Id,
    supplierPaymentYear: PaymentRef.year, supplierPaymentNumber: PaymentRef.number, note: z.string().nullable(), returnedOn: IsoDate.nullable().optional(),
  }).nullable(),
  endorsedFrom: z.strictObject({
    id: Id, paymentId: Id, paymentYear: PaymentRef.year, paymentNumber: PaymentRef.number, customerName: z.string().nullable(),
    endorsedOn: IsoDate, note: z.string().nullable(), returnedOn: IsoDate.nullable().optional(),
  }).nullable(),
  protest: z.strictObject({ id: Id, protestOn: IsoDate, costCentimes: z.number().int(), note: z.string().nullable() }).nullable(),
  settlement: z.strictObject({
    id: Id, settledByPaymentId: Id, settledByYear: PaymentRef.year, settledByNumber: PaymentRef.number, settledOn: IsoDate,
    amountCentimes: z.number().int(), note: z.string().nullable(), effective: z.boolean(),
  }).nullable(),
  settles: z.array(z.strictObject({
    id: Id, bouncedPaymentId: Id, bouncedYear: PaymentRef.year, bouncedNumber: PaymentRef.number, amountCentimes: z.number().int(), settledOn: IsoDate,
  })),
});

// ---- portfolio --------------------------------------------------------------------------------

export const InstrumentRow = z.strictObject({
  paymentId: Id,
  direction: z.enum(['in', 'out']),
  method: z.enum(['cheque', 'lcn']),
  year: z.number().int(),
  number: z.number().int(),
  instrumentNumber: z.string().nullable(),
  bankName: z.string().nullable(),
  drawerName: z.string().nullable(),
  amountCentimes: z.number().int(),
  paidOn: IsoDate,
  /** The agreed cashing day, or the day received when none was agreed (a cheque without one). */
  dueDate: IsoDate,
  /** The agreed cashing day as typed ("date d'encaissement convenue"); null when none. */
  agreedDueDate: IsoDate.nullable(),
  status: PayStatus,
  statusChangedOn: IsoDate,
  /** The customer (in) or the supplier (out). */
  partnerId: Id,
  partnerName: z.string(),
  /** Days past dueDate at asOf, for an instrument still pending (recorded / deposited); else null. */
  daysLate: z.number().int().nullable(),
  /** The live slip the instrument is on (draft or done), if any. */
  bankDepositId: Id.nullable(),
  bankDepositStatus: SlipStatus.nullable(),
  bankDepositNumber: z.string().nullable(),
  rejectReasonCode: InstrumentRejectionReasonCode.nullable().optional(),
  rejectReason: z.string().nullable().optional(),
  /** The day of the live slip (the cheque went / goes to the bank that day), if any. */
  depositedOn: IsoDate.nullable().optional(),
  /** The company bank account of the live slip, or of the issued paper (money out), if any. */
  bankAccountId: Id.nullable().optional(),
});

/**
 * Portfolio filters (all optional, all server side). bankName: contains, any case. Amounts are integer
 * centimes (min / max, both included). Issue = the day received / written, due = the agreed cashing day,
 * deposit = the day of the live slip. Day ranges are included at both ends.
 */
const InstrumentFilters = {
  bankName: z.string().trim().min(1).max(100).nullable().default(null),
  bankAccountId: Id.nullable().default(null),
  minCentimes: z.number().int().nonnegative().nullable().default(null),
  maxCentimes: z.number().int().nonnegative().nullable().default(null),
  issueFrom: IsoDate.nullable().default(null),
  issueTo: IsoDate.nullable().default(null),
  dueFrom: IsoDate.nullable().default(null),
  dueTo: IsoDate.nullable().default(null),
  depositFrom: IsoDate.nullable().default(null),
  depositTo: IsoDate.nullable().default(null),
};

/**
 * Cheques and LCN of ONE direction: in = received from customers (payments.view), out = given to
 * suppliers (supplier_payments.view). due: week = pending with the agreed day from asOf to the Sunday
 * of that week; late = pending, agreed day before asOf; bounced. depositable = in, recorded, on no
 * slip (what a new slip may take). asOf defaults to today (Casablanca).
 */
export const instrumentsList = defineOp({
  name: 'instruments.list',
  input: z.strictObject({
    direction: z.enum(['in', 'out']).default('in'),
    statuses: z.array(PayStatus).max(6).nullable().default(null),
    due: z.enum(['week', 'late', 'bounced']).nullable().default(null),
    customerId: Id.nullable().default(null),
    supplierId: Id.nullable().default(null),
    depositable: z.boolean().default(false),
    asOf: IsoDate.nullable().default(null),
    ...InstrumentFilters,
  }),
  output: z.array(InstrumentRow),
});

export const InstrumentTotalRow = z.strictObject({
  status: PayStatus,
  count: z.number().int().nonnegative(),
  totalCentimes: z.number().int().nonnegative(),
});

/**
 * Totals by status (count + integer centimes) of the cheques and LCN instruments.list would answer for the
 * same input, the `statuses` filter left out (every status is always shown, in life order, zeros included).
 * Same permissions as instruments.list (in: payments.view; out: supplier_payments.view).
 */
export const instrumentsTotals = defineOp({
  name: 'instruments.totals',
  input: z.strictObject({
    direction: z.enum(['in', 'out']).default('in'),
    due: z.enum(['week', 'late', 'bounced']).nullable().default(null),
    customerId: Id.nullable().default(null),
    supplierId: Id.nullable().default(null),
    asOf: IsoDate.nullable().default(null),
    ...InstrumentFilters,
  }),
  output: z.strictObject({ rows: z.array(InstrumentTotalRow) }),
});

// ---- bank deposit slip ------------------------------------------------------------------------

export const BankDepositRow = z.strictObject({
  id: Id,
  status: SlipStatus,
  /** REM-YYYY-NNNN, given when the slip is done; null for a draft or a cancelled draft. */
  displayNumber: z.string().nullable(),
  bankName: z.string().nullable(),
  bankAccount: z.string().nullable(),
  depositedOn: IsoDate.nullable(),
  totalCentimes: z.number().int(),
  lineCount: z.number().int(),
  createdAtLocal: z.string(),
  doneAtLocal: z.string().nullable(),
});

/** payments.view. Every slip of the company, newest first; status filters. */
export const bankDepositsList = defineOp({
  name: 'bank_deposits.list',
  input: z.strictObject({ status: SlipStatus.nullable().default(null) }),
  output: z.array(BankDepositRow),
});

export const BankDepositLine = z.strictObject({
  paymentId: Id,
  method: Method,
  instrumentNumber: z.string().nullable(),
  bankName: z.string().nullable(),
  drawerName: z.string().nullable(),
  /** Agreed cashing day ("date d'encaissement convenue"); null when none. */
  dueDate: IsoDate.nullable(),
  paidOn: IsoDate,
  amountCentimes: z.number().int(),
  /** The payment's status now (deposited once the slip is done; it may move on to cleared / bounced). */
  status: PayStatus,
  customerId: Id,
  customerName: z.string(),
});

/** payments.view. One slip with its lines (a cancelled draft shows the lines it held). Unknown / other company -> 404. */
export const bankDepositsGet = defineOp({
  name: 'bank_deposits.get',
  input: z.strictObject({ id: Id }),
  output: z.strictObject({
    id: Id,
    status: SlipStatus,
    displayNumber: z.string().nullable(),
    bankName: z.string().nullable(),
    bankAccount: z.string().nullable(),
    bankAccountId: Id.nullable().optional(),
    depositedOn: IsoDate.nullable(),
    totalCentimes: z.number().int(),
    note: z.string().nullable(),
    createdAtLocal: z.string(),
    doneAtLocal: z.string().nullable(),
    cancelledAtLocal: z.string().nullable(),
    lines: z.array(BankDepositLine),
  }),
});

/**
 * payments.record, no PIN (a draft moves no money). No id = a new draft: bank name / account default
 * to the company's legal details unless sent. With id: only the keys sent change; paymentIds, when
 * sent, REPLACES the lines. Each payment: incoming cheque / LCN, 'recorded', on no other live slip
 * (else 409 instrument_unavailable); unknown -> 404. Not a draft -> 409 invalid_transition.
 */
export const bankDepositsSave = defineOp({
  name: 'bank_deposits.save',
  input: z.strictObject({
    id: Id.optional(),
    bankName: z.string().trim().max(100).nullable().optional(),
    bankAccount: z.string().trim().max(60).nullable().optional(),
    bankAccountId: Id.nullable().optional(),
    depositedOn: IsoDate.nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
    paymentIds: z.array(Id).max(500).optional(),
  }),
  output: IdAnswer,
});

/** payments.record. Cancel a DRAFT slip: its cheques are free again. Not a draft -> 409 invalid_transition. */
export const bankDepositsCancel = defineOp({
  name: 'bank_deposits.cancel',
  input: z.strictObject({ id: Id }),
  output: Ok,
});

/**
 * payments.record (no PIN since the 2026-12-04 PIN reduction). The slip goes to the bank on depositedOn (not before a cheque's last change,
 * not in the future: invalid_date): numbered REM-YYYY-NNNN (year of that day), every cheque ->
 * 'deposited'. Same clientEventId again -> the same id, nothing done twice (other content ->
 * invalid_event). Not a draft -> 409 already_decided; no line -> empty_document; a cheque that moved
 * meanwhile -> 409 instrument_unavailable.
 */
export const bankDepositsDone = defineOp({
  name: 'bank_deposits.done',
  input: z.strictObject({ clientEventId: Id, id: Id, depositedOn: IsoDate }),
  output: IdAnswer,
});

// ---- customer statement -----------------------------------------------------------------------

export const StatementLine = z.strictObject({
  date: IsoDate,
  /**
   * payment_bounced / payment_cancelled: the earlier payment line given back (a debit) on that day.
   * ras (0900, #95): CGI 2026 RAS withheld by the customer on one allocation (gross - cash, a credit), dated
   * greatest(payment day, invoice day); documentId = the payment, number = the certificate reference or null
   * while the certificate is still to receive. ras_reversed: that RAS given back (a debit) when the allocation is
   * released (cheque bounced, payment cancelled, manual release).
   * refund (1601): money given back to the customer (a debit); documentId = the refund, number = its « 2026/0001 ».
   * refund_cancelled: that refund cancelled (a credit), on the cancellation day.
   */
  kind: z.enum(['invoice', 'opening', 'credit_note', 'payment', 'payment_bounced', 'payment_cancelled', 'ras', 'ras_reversed', 'refund', 'refund_cancelled']),
  documentId: Id,
  /** Printed number of an invoice / credit note; original opening_ref of an imported opening invoice; YYYY-NNNN for a payment; RAS certificate reference (null: to receive) on ras / ras_reversed; null for a lump opening balance. */
  number: z.string().nullable(),
  method: Method.nullable(),
  instrumentNumber: z.string().nullable(),
  /** The payment's status today (a payment line of a bounced cheque says bounced). */
  paymentStatus: PayStatus.nullable(),
  dueDate: IsoDate.nullable(),
  debitCentimes: z.number().int(),
  creditCentimes: z.number().int(),
  /** Running balance after this line (opening included); positive = the customer owes. */
  balanceCentimes: z.number().int(),
  /** 1571: true on the line of a facture d'acompte (absent otherwise). Optional so older answers still parse. */
  isDeposit: z.boolean().optional(),
});

/** payments.view. The customer's account from `from` to `to`: opening balance, every line, closing balance. */
export const customersStatement = defineOp({
  name: 'customers.statement',
  input: z.strictObject({ customerId: Id, from: IsoDate, to: IsoDate }),
  output: z.strictObject({
    customerId: Id,
    customerName: z.string(),
    from: IsoDate,
    to: IsoDate,
    openingCentimes: z.number().int(),
    closingCentimes: z.number().int(),
    lines: z.array(StatementLine),
  }),
});

// ---- late supplier bills ----------------------------------------------------------------------

export const LateBillRow = z.strictObject({
  billId: Id,
  kind: z.enum(['invoice', 'opening']),
  supplierId: Id,
  supplierName: z.string(),
  supplierRef: z.string().nullable(),
  year: z.number().int().nullable(),
  number: z.number().int().nullable(),
  invoiceDate: IsoDate,
  dueDate: IsoDate.nullable(),
  totalCentimes: z.number().int(),
  /** Still to pay at asOf (0 when settled). */
  openCentimes: z.number().int(),
  /** The day it was fully settled (payment or credit note), null while open. */
  settledOn: IsoDate.nullable(),
  /** From the invoice date to settledOn (or to asOf while open). */
  daysToPay: z.number().int(),
  band: z.enum(['over_first', 'over_second']),
});

/**
 * supplier_payments.view. Bills paid, or still unpaid at asOf, more than firstDays (and more than
 * secondDays: band over_second) after their invoice date; from = only bills dated from that day.
 * The two numbers are company settings (company.set_late_bill_days). A list for the accountant.
 */
export const billsLateList = defineOp({
  name: 'bills.late_list',
  input: z.strictObject({ asOf: IsoDate.nullable().default(null), from: IsoDate.nullable().default(null) }),
  output: z.strictObject({ asOf: IsoDate, firstDays: z.number().int(), secondDays: z.number().int(), rows: z.array(LateBillRow) }),
});

/** company.edit, no PIN (like the other company.edit settings). 1 <= firstDays < secondDays <= 3650; else invalid_event. */
export const companySetLateBillDays = defineOp({
  name: 'company.set_late_bill_days',
  input: z.strictObject({ firstDays: z.number().int().min(1).max(3650), secondDays: z.number().int().min(1).max(3650) }),
  output: Ok,
});

export const PORTFOLIO_OPS = [
  instrumentsList,
  instrumentsTotals,
  instrumentsRejectionReasons,
  instrumentsAlerts,
  bankDepositsList,
  bankDepositsGet,
  bankDepositsSave,
  bankDepositsCancel,
  bankDepositsDone,
  customersStatement,
  billsLateList,
  companySetLateBillDays,
] as const;

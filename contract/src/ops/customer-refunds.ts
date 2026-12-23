// Customer refunds, « Remboursements clients » (1601, REVIEW STOP: money): money given back to a customer out of a posted
// credit note or an overpayment, by cash or bank transfer (a cheque goes through the issued-cheque register, which knows
// suppliers only). Every rule is the database's: never above the unused credit really received, never before the day it
// existed, a cash box never below zero, a closed month refused. Both writes need payments.record AND supplier_payments.record
// and ask the PIN above 5 000 DH, or the day's PIN-free total of the person (app.pin_threshold 'customer_refund').
// Never a Mosaid IA, voice or connector tool (PIN_OPS_FROZEN).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer } from './common.js';
import { IsoDate } from './sales.js';

export const CustomerRefundRow = z.strictObject({
  id: Id,
  /** « 2026/0001 »: its own sequence, one per year. */
  number: z.string(),
  customerId: Id,
  customerName: z.string(),
  /** The credit note it was started from; null when it was started from the customer. */
  creditNoteId: Id.nullable(),
  creditNoteNumber: z.string().nullable(),
  method: z.enum(['cash', 'transfer']),
  amountCentimes: z.number().int().positive(),
  refundedOn: IsoDate,
  cashRegisterName: z.string().nullable(),
  bankAccountLabel: z.string().nullable(),
  note: z.string().nullable(),
  /** Set together when the refund was cancelled: the credit and the money came back that day. */
  cancelledOn: IsoDate.nullable(),
  cancelReason: z.string().nullable(),
});
export type CustomerRefundRow = z.infer<typeof CustomerRefundRow>;

/**
 * payments.view. What the refund screen shows before anything is written, for a customer or for one of its posted credit
 * notes (then only the credit of the invoice it corrects). Unknown / other company / a draft -> not_found.
 */
export const customerRefundsOptions = defineOp({
  name: 'customer_refunds.options',
  input: z.strictObject({ customerId: Id, creditNoteId: Id.nullable().default(null) }),
  output: z.strictObject({
    customerId: Id,
    customerName: z.string(),
    /** The credit not used yet. */
    creditCentimes: z.number().int(),
    /** What can be paid back today: the credit less waitingCentimes and owedCentimes. */
    refundableCentimes: z.number().int(),
    /** The part of the credit not received in money: a cheque not cashed yet, or tax the customer withheld. */
    waitingCentimes: z.number().int(),
    /** Money given back on a payment the bank returned since: the customer owes it again. */
    owedCentimes: z.number().int(),
    /** The day the whole of it was there; null when nothing can be paid back. */
    since: IsoDate.nullable(),
    /** The customer's other unpaid invoices. */
    openCentimes: z.number().int(),
    /** Active cash boxes; the balance only with cash.view (else null). */
    cashRegisters: z.array(z.strictObject({ id: Id, name: z.string(), balanceCentimes: z.number().int().nullable() })),
    bankAccounts: z.array(z.strictObject({ id: Id, label: z.string() })),
  }),
});

/**
 * payments.view. Refunds newest first: of a customer, of a credit note (every refund of the invoice it corrects), of a period
 * (made in it, or cancelled in it: the money came back that day).
 */
export const customerRefundsList = defineOp({
  name: 'customer_refunds.list',
  input: z.strictObject({
    customerId: Id.optional(),
    creditNoteId: Id.optional(),
    from: IsoDate.optional(),
    to: IsoDate.optional(),
    offset: z.number().int().min(0).max(1_000_000).default(0),
    limit: z.number().int().min(1).max(200).default(100),
  }),
  output: z.array(CustomerRefundRow),
});

/**
 * Record a refund. The method and the cash box / bank account are always sent by the person: cash needs cashRegisterId;
 * a transfer needs bankAccountId as soon as the company has an active bank account (else invalid_event). Replay with the
 * same clientEventId + content -> the same id, nothing written twice; other content -> invalid_event.
 * Refusals: refund_above_credit, refund_before_credit, insufficient_cash, invalid_amount, invalid_date, period_locked,
 * not_found, forbidden_role, pin_required.
 */
export const customerRefundsRecord = defineOp({
  name: 'customer_refunds.record',
  input: z.strictObject({
    clientEventId: Id,
    customerId: Id,
    creditNoteId: Id.nullable().default(null),
    method: z.enum(['cash', 'transfer']),
    amountCentimes: z.number().int().min(1).max(1_000_000_000_000),
    refundedOn: IsoDate,
    cashRegisterId: Id.nullable().default(null),
    bankAccountId: Id.nullable().default(null),
    note: z.string().trim().min(1).max(500).optional(),
  }),
  output: IdAnswer,
  pinGate: 'amount',
});

/**
 * Cancel a refund with a reason, on a day from the refund to today: the credit, the cash and the books come back that day.
 * Refusals: already_decided, reason_required, invalid_date, refund_matched (undo its bank statement match first),
 * period_locked, not_found, forbidden_role, pin_required.
 */
export const customerRefundsCancel = defineOp({
  name: 'customer_refunds.cancel',
  input: z.strictObject({ clientEventId: Id, refundId: Id, cancelledOn: IsoDate, reason: z.string().trim().min(1).max(300) }),
  output: IdAnswer,
  pinGate: 'amount',
});

export const CUSTOMER_REFUND_OPS = [customerRefundsOptions, customerRefundsList, customerRefundsRecord, customerRefundsCancel] as const;

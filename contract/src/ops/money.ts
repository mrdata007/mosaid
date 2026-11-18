// Money writes (Plan 4b, REVIEW STOP: money). One existing database function each, wrapped by 0047 for
// an idempotent clientEventId (the same id again -> the same result, nothing written twice). All need
// a PIN check in the last 5 minutes (stepUp). Permissions are the database's: payments.record,
// supplier_payments.record, sales.manage (credit note), purchases.post (vendor bill).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer, Ok, PositiveQty } from './common.js';
import { IsoDate } from './sales.js';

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
  allocations: z.array(z.strictObject({ documentId: Id, amountCentimes: z.number().int().min(1).max(1_000_000_000_000) })).max(100).default([]),
};

export const paymentsRecord = defineOp({
  name: 'payments.record',
  input: z.strictObject({ ...Payment, customerId: Id }),
  output: IdAnswer,
  stepUp: true,
});

export const supplierPaymentsRecord = defineOp({
  name: 'supplier_payments.record',
  input: z.strictObject({ ...Payment, supplierId: Id }),
  output: IdAnswer,
  stepUp: true,
});

/** A draft credit note on a posted invoice (lines: the invoice line, the quantity, stock return). */
export const creditNotesCreate = defineOp({
  name: 'credit_notes.create',
  input: z.strictObject({
    clientEventId: Id,
    invoiceId: Id,
    lines: z
      .array(z.strictObject({ invoiceLineId: Id, qty: PositiveQty, returnTo: z.enum(['stock', 'damaged']).optional() }))
      .min(1)
      .max(200),
    date: IsoDate.nullable().default(null),
  }),
  output: IdAnswer,
  stepUp: true,
});

/** Confirm a vendor bill (stock in when it brings items: receiveLocationId). */
export const billsConfirm = defineOp({
  name: 'bills.confirm',
  input: z.strictObject({ clientEventId: Id, billId: Id, receiveLocationId: Id.nullable().default(null) }),
  output: IdAnswer,
  stepUp: true,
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
  stepUp: true,
});

/**
 * Cheque / LCN status (0055 wrapper of app.set_payment_status). cleared: the bank paid. bounced: it did
 * not; every allocation is released, so the invoices / bills are owed again (a cleared cheque may still
 * bounce). statusOn: the bank's day, not before the last change, not in the future (invalid_date).
 * Cash / transfer, or a move the database does not allow -> invalid_transition.
 */
const PaymentStatus = { clientEventId: Id, paymentId: Id, status: z.enum(['cleared', 'bounced']), statusOn: IsoDate };

/** A customer payment (money in): payments.record. A supplier payment id -> not_found. */
export const paymentsSetStatus = defineOp({
  name: 'payments.set_status',
  input: z.strictObject(PaymentStatus),
  output: IdAnswer,
  stepUp: true,
});

/** A supplier payment (money out): supplier_payments.record. A customer payment id -> not_found. */
export const supplierPaymentsSetStatus = defineOp({
  name: 'supplier_payments.set_status',
  input: z.strictObject(PaymentStatus),
  output: IdAnswer,
  stepUp: true,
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

export const MONEY_OPS = [
  paymentsRecord,
  supplierPaymentsRecord,
  creditNotesCreate,
  billsConfirm,
  creditNotesPost,
  paymentsSetStatus,
  supplierPaymentsSetStatus,
  billsReject,
] as const;

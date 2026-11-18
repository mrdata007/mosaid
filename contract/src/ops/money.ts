// Money writes (Plan 4b, REVIEW STOP: money). One existing database function each, wrapped by 0047 for
// an idempotent clientEventId (the same id again -> the same result, nothing written twice). All need
// a PIN check in the last 5 minutes (stepUp). Permissions are the database's: payments.record,
// supplier_payments.record, sales.manage (credit note), purchases.post (vendor bill).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer } from './common.js';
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
      .array(z.strictObject({ invoiceLineId: Id, qty: z.number().finite().positive(), returnTo: z.enum(['stock', 'damaged']).optional() }))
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

export const MONEY_OPS = [paymentsRecord, supplierPaymentsRecord, creditNotesCreate, billsConfirm] as const;

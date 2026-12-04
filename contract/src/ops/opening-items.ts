// Opening unpaid invoices (Excel imports plan 2026-11-19, T4; REVIEW STOP: money). One unpaid
// document from before Mosaid, for an existing customer / supplier: amount = what is still owed.
// An OPENING BALANCE (Ali, Q3): in aging, open amounts and supplier balances, a payment can be
// allocated to it; never revenue, never in the sales / purchase analysis or the VAT summary, never
// numbered by us (no app.post_invoice). Database: app.add_customer_open_item_once /
// app.add_supplier_open_item_once (0199 wrappers of the 0042 functions; same clientEventId and same
// content -> the same id, other content -> invalid_event). PIN once (pinGate once, 1320): the first opening op of a
// person asks it, then that person is free for 7 days.
// Answers: partner of another company / unknown -> not_found; amount <= 0 -> invalid_amount; date
// missing / future -> invalid_date; due date before the date -> invalid_date (customer) /
// invalid_event (supplier, as 0026); reference already used in the company -> duplicate_document;
// the partner holds a lump opening balance -> already_decided.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer } from './common.js';
import { IsoDate } from './sales.js';

/** Not before 1990-01-01 (QA: a typo such as 0202 or 1920 is refused here, invalid_input). */
export const OPENING_MIN_DATE = '1990-01-01';
const OpeningDate = IsoDate.refine((d) => d >= OPENING_MIN_DATE, { message: 'date before 1990-01-01' });

const OpeningItem = {
  clientEventId: Id,
  /** The document number from the old system (invoices.opening_ref): unique per company. */
  reference: z.string().trim().min(1).max(200),
  /** What is still owed, TTC, centimes. */
  amountCentimes: z.number().int().min(1).max(1_000_000_000_000),
  date: OpeningDate,
  dueDate: OpeningDate.nullable().default(null),
};

/** sales.post. */
export const customerOpenItemsAdd = defineOp({
  name: 'customer_open_items.add',
  input: z.strictObject({ ...OpeningItem, customerId: Id }),
  output: IdAnswer,
  pinGate: 'once',
});

/** purchases.post. supplierRef: the supplier's own invoice number (optional). */
export const supplierOpenItemsAdd = defineOp({
  name: 'supplier_open_items.add',
  input: z.strictObject({ ...OpeningItem, supplierId: Id, supplierRef: z.string().trim().min(1).max(100).nullable().default(null) }),
  output: IdAnswer,
  pinGate: 'once',
});

export const OPENING_ITEMS_OPS = [customerOpenItemsAdd, supplierOpenItemsAdd] as const;

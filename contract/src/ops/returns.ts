// Bon de retour (wholesale slice G6, plan 2026-11-18-plan-wholesale.md G-10; database 0168): goods back
// from a customer BEFORE the invoice, tied to one posted delivery note. Posting brings the stock back
// (customer_return, at the cost rule of a credit-note return) and lowers the delivered quantity of the
// order line, so "à facturer" goes down (0077 rule). Once a line is invoiced, the credit note is the
// only path (return_invoiced). No rule here: quantities, numbers and stock come from the database.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Decimal, Id, IdAnswer, listPage, listQuery, Ok, PositiveQty, Timestamp } from './common.js';
import { IsoDate } from './sales.js';

export const DeliveryReturnReason = z.enum(['refus', 'erreur', 'abime', 'perime', 'autre']);
export const DeliveryReturnStatus = z.enum(['draft', 'posted', 'cancelled']);
/** 'stock' = back to the return's location (default: the note's); 'damaged' = the company's damaged location. */
export const ReturnTo = z.enum(['stock', 'damaged']);

export const DeliveryReturnRow = z.strictObject({
  id: Id,
  number: z.number().int().nullable(),
  year: z.number().int().nullable(),
  /** BR-YYYY-NNNN, built by the database (0168); null for a draft. */
  displayNumber: z.string().nullable(),
  status: DeliveryReturnStatus,
  reason: DeliveryReturnReason,
  returnDate: IsoDate,
  deliveryNoteId: Id,
  /** The note's printed number (BL-YYYY-NNNN). */
  deliveryNoteNumber: z.string().nullable(),
  customerId: Id,
  customerName: z.string(),
  createdAt: Timestamp,
});

/**
 * sales.view. Filters: 'mine' AND (status filters OR-ed). Search: customer (contains) or number
 * (BR-2026-0003, 2026-3, 3). Groups: customer / status / reason (no amounts: sums are null).
 */
export const DeliveryReturnsQuery = listQuery({
  filters: ['mine', 'draft', 'posted', 'cancelled'],
  groupBys: ['customer', 'status', 'reason'],
  searchFields: ['customer', 'number'],
  sortFields: ['date', 'number', 'customer', 'status'],
  defaultSort: { field: 'date', dir: 'desc' },
});
export const deliveryReturnsList = defineOp({ name: 'delivery_returns.list', input: DeliveryReturnsQuery, output: listPage(DeliveryReturnRow) });

/** sales.view. One return with its lines (no price); null if not found. */
export const deliveryReturnsGet = defineOp({
  name: 'delivery_returns.get',
  input: z.strictObject({ deliveryReturnId: Id }),
  output: DeliveryReturnRow.extend({
    /** Where 'stock' lines go. */
    locationId: Id,
    note: z.string().nullable(),
    lines: z.array(
      z.strictObject({
        position: z.number().int(),
        deliveryNoteLineId: Id,
        itemId: Id,
        description: z.string(),
        /** The note line's unit: qty is in it. */
        unitId: Id,
        qty: Decimal,
        returnTo: ReturnTo,
        batchId: Id.nullable(),
        /** The note line's delivered quantity and what posted returns already took back (same unit). */
        deliveredQty: Decimal,
        returnedQty: Decimal,
      }),
    ),
  }).nullable(),
});

const ReturnLines = z
  .array(
    z.strictObject({
      deliveryNoteLineId: Id,
      /** In the note line's unit. */
      qty: PositiveQty,
      returnTo: ReturnTo.default('stock'),
      /** A batch the note line took; absent = spread over its batches in the order they left. */
      batchId: Id.optional(),
    }),
  )
  .min(1)
  .max(200);

const ReturnHeader = {
  reason: DeliveryReturnReason,
  /** Default today; never in the future nor before the note's date (invalid_date). */
  returnDate: IsoDate.nullable().default(null),
  /** Where 'stock' lines go; null = the note's location. A damaged location -> invalid_event. */
  locationId: Id.nullable().default(null),
  note: z.string().trim().min(1).max(500).nullable().default(null),
  lines: ReturnLines,
};

/**
 * sales.manage. A draft return on a POSTED delivery note (else invalid_transition). A line of another
 * note -> invalid_event; more than the note line in one return -> over_returned. Replay-safe:
 * the same clientEventId with the same content answers the first id.
 */
export const deliveryReturnsCreate = defineOp({
  name: 'delivery_returns.create',
  input: z.strictObject({ clientEventId: Id, deliveryNoteId: Id, ...ReturnHeader }),
  output: IdAnswer,
});

/** sales.manage. Replaces the header and every line of a DRAFT return (else invalid_transition). */
export const deliveryReturnsUpdate = defineOp({
  name: 'delivery_returns.update',
  input: z.strictObject({ deliveryReturnId: Id, ...ReturnHeader }),
  output: Ok,
});

/**
 * sales.post (no PIN since the 2026-12-04 PIN reduction: the credit note is the gated step). draft -> posted: numbered BR-YYYY-NNNN, stock back. Refused: returned above
 * delivered - already returned - already credited (over_returned, 400); the line is already invoiced
 * (return_invoiced, 409: use a credit note). Replay-safe: the same clientEventId answers the same number.
 */
export const deliveryReturnsPost = defineOp({
  name: 'delivery_returns.post',
  input: z.strictObject({ clientEventId: Id, deliveryReturnId: Id }),
  output: z.strictObject({ number: z.number().int() }),
});

/** sales.manage. Cancels a DRAFT return (a posted one is not reversed in v1: invalid_transition). Replay-safe. */
export const deliveryReturnsCancel = defineOp({
  name: 'delivery_returns.cancel',
  input: z.strictObject({ clientEventId: Id, deliveryReturnId: Id }),
  output: Ok,
});

export const RETURNS_OPS = [
  deliveryReturnsList,
  deliveryReturnsGet,
  deliveryReturnsCreate,
  deliveryReturnsUpdate,
  deliveryReturnsPost,
  deliveryReturnsCancel,
] as const;

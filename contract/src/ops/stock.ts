// Stock in by hand (stock.post): opening stock, a receipt typed in, a count adjustment. Every other
// movement type belongs to a document or to production and is refused by the database.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer, PositiveQty, Qty } from './common.js';

const Reason = z.string().trim().min(1).max(500);
const Centimes = z.number().int().min(0).max(1_000_000_000_000);

/**
 * Gemini H7 (0140, app.post_stock_movement_once): idempotent (same clientEventId + same content -> the
 * first id; other content -> invalid_event) and PIN step-up like the other Inventaire writes. An opening
 * or a receipt never carries a project (invalid_movement: a project is charged by a use, not by stock
 * coming in); a manual adjustment in a site store -> invalid_movement (site_stock.count does that).
 */
export const stockPost = defineOp({
  name: 'stock.post',
  input: z.strictObject({
    clientEventId: Id,
    itemId: Id,
    locationId: Id,
    batchId: Id.nullable().optional(),
    type: z.enum(['opening', 'receipt', 'adjustment']),
    /** In the item's base unit; an adjustment may be negative. */
    qtyBase: Qty,
    /** Total paid in centimes (opening / receipt), on the company's cost basis. */
    totalValueCentimes: Centimes.nullable().optional(),
    vatCentimes: Centimes.optional(),
    projectId: Id.nullable().optional(),
  }),
  output: IdAnswer,
  stepUp: true,
});

// ---- Inventaire writes (0054: the existing functions wrapped for an idempotent clientEventId, as the
// money writes; the same id with other content -> invalid_event). Every one moves stock or its value:
// PIN step-up. Not for shop phones (stock.post / stock.correct are not shop-safe).

/**
 * stock.post. Move a quantity between two locations of the company (app.transfer_stock), at CMUP.
 * A batch-tracked item needs one batch per call (FEFO order: batches.suggest; none -> batch_required,
 * 0102), an untracked item none (invalid_movement); a batch of another item -> invalid_movement. Not enough in that location / batch -> insufficient_stock. Into the
 * damaged location = scrap (stock.scrap does that without choosing the location).
 */
export const stockTransfer = defineOp({
  name: 'stock.transfer',
  input: z.strictObject({ clientEventId: Id, itemId: Id, fromLocationId: Id, toLocationId: Id, batchId: Id.nullable().default(null), qtyBase: PositiveQty }),
  output: z.strictObject({ transferId: Id }),
  stepUp: true,
});

/**
 * stock.post. Scrap: transfer into the company's damaged location ("Rebut") with a required reason,
 * written on both ledger rows and part of the replay content. No damaged location -> not_found.
 * Batches as stock.transfer (batch_required when the item tracks them).
 * A mistaken scrap is undone with stock.transfer from the damaged location back.
 */
export const stockScrap = defineOp({
  name: 'stock.scrap',
  input: z.strictObject({ clientEventId: Id, itemId: Id, fromLocationId: Id, batchId: Id.nullable().default(null), qtyBase: PositiveQty, reason: Reason }),
  output: z.strictObject({ transferId: Id }),
  stepUp: true,
});

/**
 * stock.correct. Set the item's total stock value (all locations) with one revaluation row
 * (app.revalue_item), only if the value is still expectedTotalValueCentimes (the one the user saw;
 * else 409 value_changed: reload and ask again). Quantity 0 or no change -> invalid_movement.
 */
export const stockRevalue = defineOp({
  name: 'stock.revalue',
  input: z.strictObject({ clientEventId: Id, itemId: Id, expectedTotalValueCentimes: Centimes, newTotalValueCentimes: Centimes, reason: Reason }),
  output: IdAnswer,
  stepUp: true,
});

/**
 * stock.correct. Exact mirror of one manual movement (app.reverse_stock_movement). A document's row
 * -> invalid_movement (cancel the document); already reversed -> already_reversed; the mirror the
 * stock no longer allows -> insufficient_stock / reversal_not_possible.
 */
export const stockReverse = defineOp({
  name: 'stock.reverse',
  input: z.strictObject({ clientEventId: Id, movementId: Id, reason: Reason }),
  output: IdAnswer,
  stepUp: true,
});

/**
 * stock.post (0102). A count in a depot (warehouse, vehicle, damaged; a site store -> invalid_movement:
 * site_stock.count): one 'adjustment' of (counted - ledger level) computed in the database at CMUP,
 * source 'stock_count'; the same quantity -> movementId null. A batch-tracked item needs its batch
 * (batch_required), one count per batch. Same clientEventId + same content -> the first answer;
 * other content -> invalid_event.
 */
export const stockCount = defineOp({
  name: 'stock.count',
  input: z.strictObject({
    clientEventId: Id,
    itemId: Id,
    locationId: Id,
    batchId: Id.nullable().default(null),
    countedQtyBase: z.number().min(0).max(99_999_999_999),
  }),
  output: z.strictObject({ movementId: Id.nullable() }),
  stepUp: true,
});

export const STOCK_OPS = [stockPost, stockTransfer, stockScrap, stockRevalue, stockReverse, stockCount] as const;

// Stock in by hand (stock.post): opening stock, a receipt typed in, a count adjustment. Every other
// movement type belongs to a document or to production and is refused by the database.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer, PositiveQty, Qty } from './common.js';

const Reason = z.string().trim().min(1).max(500);

export const StockDestructionPV = z.strictObject({
  number: z.string().trim().min(1).max(200),
  date: z.iso.date().refine((date) => !date.startsWith('0000')),
  scanFileId: Id,
});

export const stockPost = defineOp({
  name: 'stock.post',
  input: z.strictObject({
    clientEventId: Id.nullable().optional(),
    itemId: Id,
    locationId: Id,
    batchId: Id.nullable().optional(),
    type: z.enum(['opening', 'receipt', 'adjustment']),
    /** In the item's base unit; an adjustment may be negative. */
    qtyBase: Qty,
    /** Total paid in centimes (opening / receipt), on the company's cost basis. */
    totalValueCentimes: z.number().int().nullable().optional(),
    vatCentimes: z.number().int().min(0).optional(),
    projectId: Id.nullable().optional(),
  }),
  output: IdAnswer,
  // PIN only for a write-off (Ali 2026-12-21, 1594): a NEGATIVE adjustment above 5 000 DH of value at cost, or the
  // day's PIN-free total of stock corrections ('stock_adjust', shared with the counts), asks it in the database;
  // the AI channel and connectors are refused a write-off at any amount. A positive adjustment, an opening or a
  // receipt never asks (Ali 2026-11-21: routine op; stock.post permission + audit). Replay-safe by clientEventId.
  pinGate: 'amount',
});

// ---- Inventaire writes (0054: the existing functions wrapped for an idempotent clientEventId, as the
// money writes; the same id with other content -> invalid_event). Every one moves stock or its value:
// PIN: stock.revalue / stock.reverse keep stepUp; stock.transfer(_batch) none; stock.scrap / stock.count ask it in
// the database above a value at cost (pinGate amount, 1320). Not for shop phones (stock.post / stock.correct are not shop-safe).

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
});

/**
 * stock.post (0746, W3-D / GA-07). Atomic multi-line internal transfer between two active non-damaged
 * stores, at CMUP. Every line carries an item, positive base quantity, and (when tracked) a batch.
 * Replay-safe on clientEventId (same id + same content -> same transferId; other content -> invalid_event).
 */
export const StockTransferBatchLine = z.strictObject({
  itemId: Id,
  batchId: Id.nullable().default(null),
  qtyBase: PositiveQty,
});

export const stockTransferBatch = defineOp({
  name: 'stock.transfer_batch',
  input: z.strictObject({
    clientEventId: Id,
    fromLocationId: Id,
    toLocationId: Id,
    lines: z.array(StockTransferBatchLine).min(1).max(200),
    note: z.string().trim().max(500).nullable().optional(),
  }),
  output: z.strictObject({ transferId: Id }),
});

/**
 * stock.post. Ordinary scrap moves stock into the company's damaged location and can be
 * transferred back. Voluntary destruction withdraws stock at CMUP with a required PV and a
 * separately uploaded stock_destruction scan. Both require a reason and, for tracked items,
 * a batch. The returned id identifies either record in transfers.get.
 */
export const stockScrap = defineOp({
  name: 'stock.scrap',
  input: z.strictObject({
    clientEventId: Id,
    itemId: Id,
    fromLocationId: Id,
    batchId: Id.nullable().default(null),
    qtyBase: PositiveQty,
    reason: Reason,
    kind: z.enum(['quarantine', 'destruction']).optional(),
    pv: StockDestructionPV.optional(),
  }).refine((i) => (i.kind === 'destruction') === (i.pv !== undefined), { path: ['pv'] }),
  output: z.strictObject({ transferId: Id }),
  pinGate: 'amount',
});

/**
 * stock.correct. Set the item's total stock value (all locations) with one revaluation row
 * (app.revalue_item), only if the value is still expectedTotalValueCentimes (the one the user saw;
 * else 409 value_changed: reload and ask again). Quantity 0 or no change -> invalid_movement.
 */
const Centimes = z.number().int().min(0).max(1_000_000_000_000);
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
  pinGate: 'amount',
});

export const STOCK_OPS = [stockPost, stockTransfer, stockTransferBatch, stockScrap, stockRevalue, stockReverse, stockCount] as const;

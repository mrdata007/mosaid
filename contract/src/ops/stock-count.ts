// L3 Stock: inventory count sheets, stock settings and lots (docs/specs/2026-11-25/L3-stock.md parts A and C;
// database 0590 / 0591 / 0594). Lane L3 owns this file.
//
// A count sheet = one depot (never a site store). Started with stock.post: every line stores the quantity expected
// at that moment. Counted with stock.post (per lot for a lot-tracked item; an item or lot found is added). Posted
// with stock.correct + PIN: all or nothing; if the stock of a counted line moved since the start nothing is posted
// and the answer lists those lines (staleLines: "le stock a bougé, recompter"; refresh_line re-reads one). A
// posted sheet is never edited: a wrong line is corrected by a new sheet. Values only with stock_value.view.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Decimal, GroupKey, Id, listPage, listQuery, Ok, QTY_MAX, Timestamp } from './common.js';
import { IsoDate } from './sales.js';

/** Why the count differs: comptage, casse, perte, vol, péremption, erreur de saisie, autre ('other' needs a note). */
export const StockCountReason = z.enum(['count', 'breakage', 'loss', 'theft', 'expiry', 'entry_error', 'other']);
export const StockCountStatus = z.enum(['draft', 'posted', 'cancelled']);
const Note = z.string().trim().min(1).max(500);
/** A counted quantity in the item's base unit: 0 or more, at most 3 decimals. */
export const CountedQty = z
  .number()
  .finite()
  .min(0)
  .max(QTY_MAX)
  .refine((n) => Math.round(n * 1000) / 1000 === n, { message: 'max_3_decimals' });

export const StockCountRow = z.strictObject({
  id: Id,
  number: z.number().int().nullable(),
  year: z.number().int().nullable(),
  /** INV-YYYY-NNNN once posted; null for a draft or a cancelled draft. */
  displayNumber: z.string().nullable(),
  status: StockCountStatus,
  locationId: Id,
  locationName: z.string(),
  scope: z.enum(['all', 'chosen']),
  note: z.string().nullable(),
  startedAt: Timestamp,
  postedAt: Timestamp.nullable(),
  lineCount: z.number().int(),
  countedCount: z.number().int(),
  differenceCount: z.number().int(),
});

/** stock.view_movements. Filters (status values, OR-ed); search location or number ('INV-2026-0003', '2026-3', '3'). */
export const stockCountsList = defineOp({
  name: 'stock_counts.list',
  input: listQuery({
    filters: ['draft', 'posted', 'cancelled'],
    groupBys: ['location', 'status'],
    searchFields: ['location', 'number'],
    sortFields: ['date', 'number', 'location', 'status'],
    defaultSort: { field: 'date', dir: 'desc' },
  }).extend(GroupKey),
  output: listPage(StockCountRow),
});

export const StockCountLine = z.strictObject({
  id: Id,
  itemId: Id,
  itemCode: z.string(),
  itemName: z.string(),
  unitCode: z.string(),
  tracksBatches: z.boolean(),
  batchId: Id.nullable(),
  batchNumber: z.string().nullable(),
  expiryDate: IsoDate.nullable(),
  expectedQtyBase: Decimal,
  /** null = not counted ("non compté"): left alone at the post. */
  countedQtyBase: Decimal.nullable(),
  differenceQtyBase: Decimal.nullable(),
  reason: StockCountReason.nullable(),
  note: z.string().nullable(),
  /** Found during the count (not on the sheet at the start): may be removed. */
  added: z.boolean(),
  /** A post found the stock moved since this line was read: recount (refresh_line). */
  stale: z.boolean(),
  movementId: Id.nullable(),
  /** Value of the posted adjustment (centimes, signed); null without stock_value.view or without a movement. */
  valueCentimes: z.number().int().nullable(),
});

/** stock.view_movements. null = not found (or a hidden site store). */
export const stockCountsGet = defineOp({
  name: 'stock_counts.get',
  input: z.strictObject({ countId: Id }),
  output: StockCountRow.omit({ lineCount: true, countedCount: true, differenceCount: true })
    .extend({
      startedByName: z.string().nullable(),
      postedByName: z.string().nullable(),
      cancelledAt: Timestamp.nullable(),
      lines: z.array(StockCountLine),
    })
    .nullable(),
});

/**
 * stock.post. One depot (active, not a site store: invalid_movement; another company / hidden: not_found). itemIds
 * null = every item with stock there; else those items (at most 5000). A second open sheet on the location ->
 * invalid_transition. Same clientEventId + same content -> the same sheet; other content -> invalid_event.
 */
export const stockCountsStart = defineOp({
  name: 'stock_counts.start',
  input: z.strictObject({
    clientEventId: Id,
    locationId: Id,
    itemIds: z.array(Id).min(1).max(5000).nullable().default(null),
    note: Note.nullable().default(null),
  }),
  output: z.strictObject({ countId: Id }),
});

/**
 * One change: lineId (count / reason / note of a line; remove: true drops an ADDED line), or itemId (+ batchId, or
 * batchNumber + expiryDate for a lot not known yet) for an item or lot found. countedQtyBase null = not counted.
 */
export const StockCountLineChange = z
  .strictObject({
    lineId: Id.optional(),
    itemId: Id.optional(),
    batchId: Id.nullable().optional(),
    batchNumber: z.string().trim().min(1).max(100).optional(),
    expiryDate: IsoDate.nullable().optional(),
    countedQtyBase: CountedQty.nullable().optional(),
    reason: StockCountReason.nullable().optional(),
    note: Note.nullable().optional(),
    remove: z.literal(true).optional(),
  })
  .refine((c) => (c.lineId === undefined) !== (c.itemId === undefined), { path: ['lineId'] })
  .refine((c) => c.lineId !== undefined || c.remove === undefined, { path: ['remove'] })
  .refine((c) => c.lineId === undefined || (c.batchId === undefined && c.batchNumber === undefined && c.expiryDate === undefined), { path: ['batchId'] })
  .refine((c) => c.batchId === undefined || c.batchId === null || c.batchNumber === undefined, { path: ['batchNumber'] });

/** stock.post. Draft only (already_decided). Lot-tracked item without a lot -> batch_required; untracked with one -> invalid_movement. */
export const stockCountsSaveLines = defineOp({
  name: 'stock_counts.save_lines',
  input: z.strictObject({ countId: Id, lines: z.array(StockCountLineChange).min(1).max(5000) }),
  output: Ok,
});

/** stock.post. Re-reads the expected quantity of one line from the stock now and clears its count. */
export const stockCountsRefreshLine = defineOp({
  name: 'stock_counts.refresh_line',
  input: z.strictObject({ countId: Id, lineId: Id }),
  output: z.strictObject({ expectedQtyBase: Decimal }),
});

/** stock.post. draft -> cancelled; posted -> invalid_transition; cancelled -> already_decided. */
export const stockCountsCancel = defineOp({
  name: 'stock_counts.cancel',
  input: z.strictObject({ countId: Id }),
  output: Ok,
});

/**
 * stock.correct, PIN step-up. All or nothing: posted (one adjustment per counted line with a difference) or
 * staleLines (nothing posted; recount those lines). A difference without a reason, or 'other' without a note ->
 * invalid_input; nothing counted -> empty_document; a level that moved during the post itself -> 409 stale (ask
 * again). The same clientEventId after a post -> the same answer.
 */
export const stockCountsPost = defineOp({
  name: 'stock_counts.post',
  input: z.strictObject({ clientEventId: Id, countId: Id }),
  output: z.union([
    z.strictObject({ posted: z.strictObject({ countId: Id, number: z.number().int(), year: z.number().int(), movements: z.number().int() }) }),
    z.strictObject({ staleLines: z.array(Id).min(1) }),
  ]),
  stepUp: true,
});

/**
 * stock.post OR catalog.edit. Stock minimum (null = none) and lot tracking only: no price, name or code changes
 * here. Lot tracking switches only while the item holds no stock anywhere (invalid_transition).
 */
export const itemsSetStockSettings = defineOp({
  name: 'items.set_stock_settings',
  input: z.strictObject({ itemId: Id, minQtyBase: CountedQty.nullable(), tracksBatches: z.boolean() }),
  output: Ok,
});

export const StockLotRow = z.strictObject({
  /** batchId:locationId */
  id: z.string(),
  batchId: Id,
  itemId: Id,
  itemCode: z.string(),
  itemName: z.string(),
  unitCode: z.string(),
  batchNumber: z.string(),
  expiryDate: IsoDate.nullable(),
  /** null when the lot has no expiry date. */
  expired: z.boolean().nullable(),
  /** 0665: expiry date minus today (Africa/Casablanca), negative once expired; null without an expiry date. */
  daysLeft: z.number().int().nullable().optional(),
  locationId: Id,
  locationName: z.string(),
  qtyBase: Decimal,
});

/**
 * stock.view_movements. One row per (lot, location) holding stock; default FEFO order (earliest expiry first, no
 * expiry last). Filters AND-ed: expired, expiring (within 30 days); both leave out the scrap place (0665).
 * Hidden site stores left out.
 */
export const stockLotsList = defineOp({
  name: 'stock_lots.list',
  input: listQuery({
    filters: ['expired', 'expiring'],
    groupBys: ['item', 'location'],
    searchFields: ['item', 'batch', 'location'],
    sortFields: ['expiry', 'item', 'batch', 'location', 'qty'],
    defaultSort: { field: 'expiry', dir: 'asc' },
  }).extend(GroupKey),
  output: listPage(StockLotRow),
});

export const STOCK_COUNT_OPS = [
  stockCountsList,
  stockCountsGet,
  stockCountsStart,
  stockCountsSaveLines,
  stockCountsRefreshLine,
  stockCountsCancel,
  stockCountsPost,
  itemsSetStockSettings,
  stockLotsList,
] as const;

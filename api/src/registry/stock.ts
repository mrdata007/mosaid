// Stock in by hand (stock.post) and the Inventaire writes of 0054 (transfer, scrap, revalue, reverse).
// The source type is fixed here ('manual'), never chosen by the client.
import { stockCount, stockPost, stockRevalue, stockReverse, stockScrap, stockTransfer, stockTransferBatch } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, str, strOrNull } from '../rows.js';

export const STOCK_ENTRIES = [
  registerOp(stockPost, {
    sql: `SELECT app.post_stock_movement_once($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::app.movement_type, $6::numeric, $7::bigint,
                                              'manual', NULL, $8::uuid, now(), coalesce($9::bigint, 0))::text AS id`,
    params: (i) => [
      i.clientEventId ?? null,
      i.itemId,
      i.locationId,
      i.batchId ?? null,
      i.type,
      i.qtyBase,
      i.totalValueCentimes ?? null,
      i.projectId ?? null,
      i.vatCentimes ?? null,
    ],
    guard: { permission: 'stock.post' },
    map: idOf,
  }),
  // Inventaire writes: one app.*_once call each (0054: permission, event lock, replay, original function).
  registerOp(stockTransfer, {
    sql: `SELECT app.transfer_stock_once($1, $2, $3, $4, $5, $6::numeric)::text AS id`,
    params: (i) => [i.clientEventId, i.itemId, i.fromLocationId, i.toLocationId, i.batchId, i.qtyBase],
    guard: { permission: 'stock.post' },
    map: (rows) => ({ transferId: str(rows[0]?.id) }),
  }),
  registerOp(stockTransferBatch, {
    // 0746 (W3-D): atomic multi-line internal transfer, replay-safe on clientEventId.
    sql: `SELECT app.transfer_stock_batch_once($1, $2, $3, $4::jsonb, $5)::text AS id`,
    params: (i) => [
      i.clientEventId,
      i.fromLocationId,
      i.toLocationId,
      JSON.stringify(i.lines.map((l) => ({ item_id: l.itemId, batch_id: l.batchId ?? null, qty_base: l.qtyBase }))),
      i.note ?? null,
    ],
    guard: { permission: 'stock.post' },
    map: (rows) => ({ transferId: str(rows[0]?.id) }),
  }),
  registerOp(stockScrap, {
    sql: `SELECT app.scrap_stock_once($1, $2, $3, $4, $5::numeric, $6, $7, $8, $9::date, $10::uuid)::text AS id`,
    params: (i) => [
      i.clientEventId, i.itemId, i.fromLocationId, i.batchId, i.qtyBase, i.reason,
      i.kind ?? 'quarantine', i.pv?.number ?? null, i.pv?.date ?? null, i.pv?.scanFileId ?? null,
    ],
    guard: { permission: 'stock.post' },
    map: (rows) => ({ transferId: str(rows[0]?.id) }),
  }),
  registerOp(stockRevalue, {
    sql: `SELECT app.revalue_item_once($1, $2, $3::bigint, $4::bigint, $5)::text AS id`,
    params: (i) => [i.clientEventId, i.itemId, i.expectedTotalValueCentimes, i.newTotalValueCentimes, i.reason],
    guard: { permission: 'stock.correct' },
    map: idOf,
  }),
  registerOp(stockReverse, {
    sql: `SELECT app.reverse_stock_movement_once($1, $2, $3)::text AS id`,
    params: (i) => [i.clientEventId, i.movementId, i.reason],
    guard: { permission: 'stock.correct' },
    map: idOf,
  }),
  // 0102: a count in a depot; the difference is computed in the database (NULL = nothing moved).
  registerOp(stockCount, {
    sql: `SELECT app.count_stock_once($1, $2, $3, $4, $5::numeric)::text AS id`,
    params: (i) => [i.clientEventId, i.itemId, i.locationId, i.batchId, i.countedQtyBase],
    guard: { permission: 'stock.correct' },
    map: (rows) => ({ movementId: strOrNull(rows[0]?.id) }),
  }),
];

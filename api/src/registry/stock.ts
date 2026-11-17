// Stock in by hand: opening, receipt typed in, count adjustment (app.post_stock_movement, stock.post).
// The source type is fixed here ('manual'), never chosen by the client.
import { stockPost } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf } from '../rows.js';

export const STOCK_ENTRIES = [
  registerOp(stockPost, {
    sql: `SELECT app.post_stock_movement($1::uuid, $2::uuid, $3::uuid, $4::app.movement_type, $5::numeric, $6::bigint,
                                         'manual', NULL, $7::uuid, now(), coalesce($8::bigint, 0))::text AS id`,
    params: (i) => [i.itemId, i.locationId, i.batchId ?? null, i.type, i.qtyBase, i.totalValueCentimes ?? null, i.projectId ?? null, i.vatCentimes ?? null],
    guard: { permission: 'stock.post' },
    map: idOf,
  }),
];

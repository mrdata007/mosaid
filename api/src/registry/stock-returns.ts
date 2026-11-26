// L3 Stock: supplier return entries (docs/specs/2026-11-25/L3-stock.md part B; database 0592 / 0593).
// Lane L3 owns this file. Every entry is one app.* call; the functions check the right, the company and the store.
import {
  supplierReturnsCancel,
  supplierReturnsCreditLinks,
  supplierReturnsCreate,
  supplierReturnsGet,
  supplierReturnsLinkCreditNote,
  supplierReturnsList,
  supplierReturnsPost,
  supplierReturnsRemaining,
  supplierReturnsUpdate,
} from '@erp/contract';
import { registerOp, type RegistryEntry } from '../op-registry.js';
import { int, ok, pageOf, str } from '../rows.js';

type ReturnLine = { receiptLineId: string; qtyBase: number; batchId?: string | null | undefined };
/** batch_id only when the caller chose one (absent = the receipt line's lot; null = no lot). */
const linesJson = (lines: readonly ReturnLine[]) =>
  JSON.stringify(lines.map((l) => ({
    receipt_line_id: l.receiptLineId,
    qty_base: l.qtyBase,
    ...(l.batchId !== undefined ? { batch_id: l.batchId } : {}),
  })));

export const SUPPLIER_RETURNS_ENTRIES: readonly RegistryEntry[] = [
  registerOp(supplierReturnsList, {
    sql: `SELECT * FROM app.supplier_returns_list($1::text[], $2, $3, $4, $5, $6, $7::int, $8::int, $9::boolean, $10, $11::uuid)`,
    params: (i) => [
      i.filters, i.groupBy, i.search?.field ?? null, i.search?.text ?? null, i.sort.field, i.sort.dir, i.offset, i.limit,
      i.groupKey !== null, i.groupKey?.value ?? null, i.receiptId,
    ],
    guard: { permission: 'purchases.view' },
    map: pageOf,
  }),
  registerOp(supplierReturnsGet, {
    sql: `SELECT app.supplier_return_get($1) AS v`,
    params: (i) => [i.returnId],
    guard: { permission: 'purchases.view' },
    map: (rows) => (rows[0]?.v ?? null) as never,
  }),
  registerOp(supplierReturnsRemaining, {
    sql: `SELECT app.supplier_return_remaining($1) AS v`,
    params: (i) => [i.receiptId],
    guard: { permission: 'purchases.view' },
    map: (rows) => (rows[0]?.v ?? null) as never,
  }),
  registerOp(supplierReturnsCreate, {
    sql: `SELECT app.supplier_return_create_once($1, $2, $3, $4::jsonb, $5)::text AS id`,
    params: (i) => [i.clientEventId, i.receiptId, i.locationId, linesJson(i.lines), i.note],
    guard: { permission: 'purchases.post' },
    map: (rows) => ({ returnId: str(rows[0]?.id) }),
  }),
  registerOp(supplierReturnsUpdate, {
    sql: `SELECT app.supplier_return_update($1, $2, $3::jsonb, $4)`,
    params: (i) => [i.returnId, i.locationId, linesJson(i.lines), i.note],
    guard: { permission: 'purchases.post' },
    map: ok,
  }),
  // No PIN: the same right as posting a receipt (spec B.3).
  registerOp(supplierReturnsPost, {
    sql: `SELECT app.supplier_return_post_once($1, $2) AS n`,
    params: (i) => [i.clientEventId, i.returnId],
    guard: { permission: 'purchases.post' },
    map: (rows) => ({ number: int(rows[0]?.n) }),
  }),
  registerOp(supplierReturnsCancel, {
    sql: `SELECT app.supplier_return_cancel_once($1, $2, $3)`,
    params: (i) => [i.clientEventId, i.returnId, i.reason],
    guard: { permission: 'purchases.post' },
    map: ok,
  }),
  registerOp(supplierReturnsCreditLinks, {
    sql: `SELECT app.supplier_return_credit_links($1) AS v`,
    params: (i) => [i.billId],
    guard: { permission: 'purchases.view' },
    map: (rows) => (rows[0]?.v ?? null) as never,
  }),
  registerOp(supplierReturnsLinkCreditNote, {
    sql: `SELECT app.supplier_return_link_credit_note($1, $2::jsonb)`,
    params: (i) => [i.billId, JSON.stringify(i.links.map((l) => ({ line_id: l.lineId, supplier_return_line_id: l.supplierReturnLineId })))],
    guard: { permission: 'purchases.manage' },
    map: ok,
  }),
];

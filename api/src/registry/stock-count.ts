// L3 Stock: count sheet, stock settings and lots entries (docs/specs/2026-11-25/L3-stock.md; database 0591 / 0594).
// Lane L3 owns this file. Every entry is one app.* call: the functions check the right, the company and the
// location the caller may see (reads are INVOKER functions under the tables' RLS).
import {
  itemsSetStockSettings,
  stockCountsAreaOptions,
  stockCountsCancel,
  stockCountsGet,
  stockCountsLines,
  stockCountsList,
  stockCountsPost,
  stockCountsRefreshLine,
  stockCountsSaveLines,
  stockCountsStart,
  stockFirstCountProgress,
  stockLotsList,
} from '@erp/contract';
import { registerOp, type RegistryEntry } from '../op-registry.js';
import { ok, pageOf, snakeKeys, str } from '../rows.js';

type LQ = {
  filters: readonly string[];
  groupBy: string | null;
  search: { field: string; text: string } | null;
  sort: { field: string; dir: string };
  offset: number;
  limit: number;
  groupKey: { value: string | null } | null;
};
const listParams = (i: LQ) => [
  i.filters, i.groupBy, i.search?.field ?? null, i.search?.text ?? null, i.sort.field, i.sort.dir, i.offset, i.limit,
  i.groupKey !== null, i.groupKey?.value ?? null,
];

export const STOCK_COUNT_ENTRIES: readonly RegistryEntry[] = [
  registerOp(stockCountsList, {
    sql: `SELECT * FROM app.stock_counts_list($1::text[], $2, $3, $4, $5, $6, $7::int, $8::int, $9::boolean, $10)`,
    params: (i) => listParams(i),
    guard: { permission: 'stock.view_movements' },
    map: pageOf,
  }),
  // 0741: withLines false = the header and the summary only (a big sheet reads its lines by page).
  registerOp(stockCountsGet, {
    sql: `SELECT app.stock_count_sheet($1, $2::boolean) AS v`,
    params: (i) => [i.countId, i.withLines],
    guard: { permission: 'stock.view_movements' },
    map: (rows) => (rows[0]?.v ?? null) as never,
  }),
  // 0741: one page of the lines (search, filter), in the sheet's order.
  registerOp(stockCountsLines, {
    sql: `SELECT app.stock_count_lines_page($1, $2, $3, $4::int, $5::int) AS v`,
    params: (i) => [i.countId, i.search, i.filter, i.offset, i.limit],
    guard: { permission: 'stock.view_movements' },
    map: (rows) => rows[0]?.v as never,
  }),
  // 0741: before starting one area: its item count and the categories.
  registerOp(stockCountsAreaOptions, {
    sql: `SELECT app.stock_count_area_options($1::jsonb) AS v`,
    params: (i) => [i.area === null ? null : JSON.stringify(i.area)],
    guard: { permission: 'stock.post' },
    map: (rows) => rows[0]?.v as never,
  }),
  registerOp(stockFirstCountProgress, {
    sql: `SELECT app.first_count_progress() AS v`,
    params: () => [],
    guard: { permission: 'stock.view_movements' },
    map: (rows) => rows[0]?.v as never,
  }),
  // 0591: replay-safe by clientEventId (kind stock_count_start). 0741: an area instead of chosen items.
  registerOp(stockCountsStart, {
    sql: `SELECT app.stock_count_start_area_once($1, $2, $3::uuid[], $4, $5::jsonb)::text AS id`,
    params: (i) => [i.clientEventId, i.locationId, i.itemIds, i.note, i.area === null ? null : JSON.stringify(i.area)],
    guard: { permission: 'stock.post' },
    map: (rows) => ({ countId: str(rows[0]?.id) }),
  }),
  // camelCase keys -> the function's snake_case keys; an absent key stays absent (= unchanged), null stays null.
  registerOp(stockCountsSaveLines, {
    sql: `SELECT app.stock_count_save_lines_seen($1, $2::jsonb)`,
    params: (i) => [i.countId, JSON.stringify(i.lines.map((l) => snakeKeys(l)))],
    guard: { permission: 'stock.post' },
    map: ok,
  }),
  registerOp(stockCountsRefreshLine, {
    sql: `SELECT app.stock_count_refresh_line($1, $2)::text AS q`,
    params: (i) => [i.countId, i.lineId],
    guard: { permission: 'stock.post' },
    map: (rows) => ({ expectedQtyBase: str(rows[0]?.q) }),
  }),
  registerOp(stockCountsCancel, {
    sql: `SELECT app.stock_count_cancel($1)`,
    params: (i) => [i.countId],
    guard: { permission: 'stock.post' },
    map: ok,
  }),
  // stock.correct + PIN (stepUp in the contract). Answer {posted} or {staleLines}, as the function builds it.
  registerOp(stockCountsPost, {
    sql: `SELECT app.stock_count_post_once($1, $2) AS v`,
    params: (i) => [i.clientEventId, i.countId],
    guard: { permission: 'stock.correct' },
    map: (rows) => rows[0]?.v as never,
  }),
  registerOp(itemsSetStockSettings, {
    sql: `SELECT app.set_item_stock_settings($1, $2::numeric, $3)`,
    params: (i) => [i.itemId, i.minQtyBase, i.tracksBatches],
    guard: { anyOf: ['stock.post', 'catalog.edit'] },
    map: ok,
  }),
  registerOp(stockLotsList, {
    sql: `SELECT * FROM app.stock_lots_list($1::text[], $2, $3, $4, $5, $6, $7::int, $8::int, $9::boolean, $10)`,
    params: (i) => listParams(i),
    guard: { permission: 'stock.view_movements' },
    map: pageOf,
  }),
];

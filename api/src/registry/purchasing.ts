// Achats reads and writes (Plan 4b; tables of 0024 / 0025, write wrappers 0052). S1 pattern: permission CTE, JSON under RLS, ListQuery
// values compared inside one fixed statement ($1 … $10 as in accounting.ts).
import {
  purchaseOrdersCancel,
  purchaseOrdersClose,
  purchaseOrdersCreate,
  purchaseOrdersGet,
  purchaseOrdersList,
  purchaseOrdersRemaining,
  purchaseOrdersSend,
  purchaseOrdersUpdate,
  receiptsCancel,
  receiptsDraft,
  receiptsGet,
  receiptsList,
  receiptsPost,
  receiptsUpdate,
  suppliersList,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, int, ok, pageOf, snakeKeys, str } from '../rows.js';

/** Contract lines -> the database's snake_case line keys (0025: _insert_po_lines / _insert_receipt_lines). */
const linesJson = (lines: readonly Record<string, unknown>[]): string => JSON.stringify(lines.map((l) => snakeKeys(l)));

const col = (rows: Record<string, unknown>[], name: string): unknown => rows[0]?.[name] ?? null;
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

export const PURCHASING_ENTRIES = [
  registerOp(suppliersList, {
    sql: `WITH g AS (SELECT app.require_permission('partners.view') AS ok),
          base AS (
            SELECT s.* FROM public.suppliers s
             WHERE s.company_id = app.current_company_id()
               AND (NOT ($1::text[] && ARRAY['active', 'archived'])
                    OR ('active' = ANY ($1::text[]) AND s.active) OR ('archived' = ANY ($1::text[]) AND NOT s.active))
               AND ($3::text IS NULL
                    OR ($3::text = 'name' AND strpos(lower(s.name), lower($4::text)) > 0)
                    OR ($3::text = 'city' AND strpos(lower(coalesce(s.city, '')), lower($4::text)) > 0)
                    OR ($3::text = 'ice' AND s.ice = $4::text))
               AND (NOT $9::boolean OR ($2::text = 'city' AND s.city IS NOT DISTINCT FROM $10::text))
          ),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'name' AND $6::text = 'asc' THEN lower(b.name) END ASC,
                     CASE WHEN $5::text = 'name' AND $6::text = 'desc' THEN lower(b.name) END DESC,
                     CASE WHEN $5::text = 'city' AND $6::text = 'asc' THEN lower(b.city) END ASC,
                     CASE WHEN $5::text = 'city' AND $6::text = 'desc' THEN lower(b.city) END DESC,
                     lower(b.name), b.id) AS rn
              FROM base b
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM base) AS totals,
                 (SELECT json_agg(json_build_object('id', r.id, 'name', r.name, 'photoPath', r.photo_path, 'legalName', r.legal_name,
                                                    'ice', r.ice, 'city', r.city, 'phone', r.phone, 'active', r.active) ORDER BY r.rn)
                    FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.key, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', NULL) ORDER BY x.key)
                    FROM (SELECT b.city AS key, count(*)::int AS n FROM base b WHERE $2::text = 'city' GROUP BY 1) x) AS groups
            FROM g`,
    params: listParams,
    guard: { permission: 'partners.view' },
    map: pageOf,
  }),

  registerOp(purchaseOrdersList, {
    sql: `WITH g AS (SELECT app.require_permission('purchases.view') AS ok),
          base AS (
            SELECT o.id, o.number, o.year, o.status::text AS status, o.order_date, o.expected_date, o.supplier_id, s.name AS supplier_name,
                   o.created_at,
                   (SELECT coalesce(sum(l.line_total_centimes), 0) FROM public.purchase_order_lines l
                     WHERE l.company_id = o.company_id AND l.purchase_order_id = o.id)::bigint AS total,
                   (SELECT coalesce(sum(l.vat_centimes), 0) FROM public.purchase_order_lines l
                     WHERE l.company_id = o.company_id AND l.purchase_order_id = o.id)::bigint AS vat
              FROM public.purchase_orders o
              JOIN public.suppliers s ON s.company_id = o.company_id AND s.id = o.supplier_id
             WHERE o.company_id = app.current_company_id()
               AND (cardinality($1::text[]) = 0 OR o.status::text = ANY ($1::text[]))
               AND ($3::text IS NULL
                    OR ($3::text = 'supplier' AND strpos(lower(s.name), lower($4::text)) > 0)
                    OR ($3::text = 'number' AND o.number::text = $4::text))
               AND (NOT $9::boolean OR ($2::text IS NOT NULL AND (CASE $2::text WHEN 'supplier' THEN o.supplier_id::text
                    ELSE o.status::text END) IS NOT DISTINCT FROM $10::text))
          ),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'date' AND $6::text = 'asc' THEN coalesce(b.order_date, b.created_at::date) END ASC,
                     CASE WHEN $5::text = 'date' AND $6::text = 'desc' THEN coalesce(b.order_date, b.created_at::date) END DESC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN b.year END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN b.number END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN b.year END DESC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN b.number END DESC,
                     CASE WHEN $5::text = 'supplier' AND $6::text = 'asc' THEN lower(b.supplier_name) END ASC,
                     CASE WHEN $5::text = 'supplier' AND $6::text = 'desc' THEN lower(b.supplier_name) END DESC,
                     CASE WHEN $5::text = 'total' AND $6::text = 'asc' THEN b.total END ASC,
                     CASE WHEN $5::text = 'total' AND $6::text = 'desc' THEN b.total END DESC,
                     CASE WHEN $5::text = 'status' AND $6::text = 'asc' THEN b.status END ASC,
                     CASE WHEN $5::text = 'status' AND $6::text = 'desc' THEN b.status END DESC,
                     b.created_at DESC, b.id) AS rn
              FROM base b
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', coalesce(sum(total - vat), 0)::bigint,
                                           'ttcCentimes', coalesce(sum(total), 0)::bigint) FROM base) AS totals,
                 (SELECT json_agg(json_build_object('id', r.id, 'number', r.number, 'year', r.year, 'status', r.status, 'orderDate', r.order_date,
                                                    'expectedDate', r.expected_date, 'supplierId', r.supplier_id, 'supplierName', r.supplier_name,
                                                    'totalCentimes', r.total, 'vatCentimes', r.vat) ORDER BY r.rn)
                    FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.label, 'count', x.n, 'htCentimes', x.ht, 'ttcCentimes', x.ttc)
                                  ORDER BY x.label, x.key)
                    FROM (SELECT CASE $2::text WHEN 'supplier' THEN b.supplier_id::text ELSE b.status END AS key,
                                 CASE $2::text WHEN 'supplier' THEN b.supplier_name ELSE b.status END AS label,
                                 count(*)::int AS n, sum(b.total - b.vat)::bigint AS ht, sum(b.total)::bigint AS ttc
                            FROM base b WHERE $2::text IS NOT NULL GROUP BY 1, 2) x) AS groups
            FROM g`,
    params: listParams,
    guard: { permission: 'purchases.view' },
    map: pageOf,
  }),

  registerOp(purchaseOrdersGet, {
    sql: `WITH g AS (SELECT app.require_permission('purchases.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', o.id, 'number', o.number, 'year', o.year, 'status', o.status, 'orderDate', o.order_date,
                           'expectedDate', o.expected_date, 'supplierId', o.supplier_id, 'supplierName', s.name, 'note', o.note,
                           'totalCentimes', (SELECT coalesce(sum(l.line_total_centimes), 0) FROM public.purchase_order_lines l
                                              WHERE l.company_id = o.company_id AND l.purchase_order_id = o.id),
                           'vatCentimes', (SELECT coalesce(sum(l.vat_centimes), 0) FROM public.purchase_order_lines l
                                            WHERE l.company_id = o.company_id AND l.purchase_order_id = o.id),
                           'lines', coalesce((
                             SELECT json_agg(json_build_object('position', l.position, 'itemId', l.item_id, 'unitId', l.unit_id, 'qty', l.qty::text,
                                                               'lineTotalCentimes', l.line_total_centimes, 'vatCentimes', l.vat_centimes)
                                             ORDER BY l.position)
                               FROM public.purchase_order_lines l WHERE l.company_id = o.company_id AND l.purchase_order_id = o.id), '[]'::json))
                    FROM public.purchase_orders o
                    JOIN public.suppliers s ON s.company_id = o.company_id AND s.id = o.supplier_id
                   WHERE o.company_id = app.current_company_id() AND o.id = $1) AS po
            FROM g`,
    params: (i) => [i.purchaseOrderId],
    guard: { permission: 'purchases.view' },
    map: (rows) => col(rows, 'po') as never,
  }),

  registerOp(receiptsList, {
    sql: `WITH g AS (SELECT app.require_permission('purchases.view') AS ok),
          base AS (
            SELECT r.id, r.number, r.year, r.status::text AS status, r.receipt_date, r.supplier_id, s.name AS supplier_name, r.supplier_ref,
                   r.purchase_order_id, r.needs_check, r.drafted_at
              FROM public.receipts r
              LEFT JOIN public.suppliers s ON s.company_id = r.company_id AND s.id = r.supplier_id
             WHERE r.company_id = app.current_company_id()
               AND (NOT ($1::text[] && ARRAY['draft', 'posted', 'cancelled']) OR r.status::text = ANY ($1::text[]))
               AND (NOT ('needs_check' = ANY ($1::text[])) OR r.needs_check)
               AND ($3::text IS NULL
                    OR ($3::text = 'supplier' AND strpos(lower(coalesce(s.name, '')), lower($4::text)) > 0)
                    OR ($3::text = 'number' AND r.number::text = $4::text)
                    OR ($3::text = 'reference' AND r.supplier_ref = $4::text))
               AND (NOT $9::boolean OR ($2::text IS NOT NULL AND (CASE $2::text WHEN 'supplier' THEN r.supplier_id::text
                    ELSE r.status::text END) IS NOT DISTINCT FROM $10::text))
          ),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'date' AND $6::text = 'asc' THEN coalesce(b.receipt_date, b.drafted_at::date) END ASC,
                     CASE WHEN $5::text = 'date' AND $6::text = 'desc' THEN coalesce(b.receipt_date, b.drafted_at::date) END DESC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN b.year END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN b.number END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN b.year END DESC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN b.number END DESC,
                     CASE WHEN $5::text = 'supplier' AND $6::text = 'asc' THEN lower(b.supplier_name) END ASC,
                     CASE WHEN $5::text = 'supplier' AND $6::text = 'desc' THEN lower(b.supplier_name) END DESC,
                     CASE WHEN $5::text = 'status' AND $6::text = 'asc' THEN b.status END ASC,
                     CASE WHEN $5::text = 'status' AND $6::text = 'desc' THEN b.status END DESC,
                     b.drafted_at DESC, b.id) AS rn
              FROM base b
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM base) AS totals,
                 (SELECT json_agg(json_build_object('id', r.id, 'number', r.number, 'year', r.year, 'status', r.status, 'receiptDate', r.receipt_date,
                                                    'supplierId', r.supplier_id, 'supplierName', r.supplier_name, 'supplierRef', r.supplier_ref,
                                                    'purchaseOrderId', r.purchase_order_id, 'needsCheck', r.needs_check) ORDER BY r.rn)
                    FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.label, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                                  ORDER BY x.label, x.key)
                    FROM (SELECT CASE $2::text WHEN 'supplier' THEN b.supplier_id::text ELSE b.status END AS key,
                                 CASE $2::text WHEN 'supplier' THEN b.supplier_name ELSE b.status END AS label,
                                 count(*)::int AS n
                            FROM base b WHERE $2::text IS NOT NULL GROUP BY 1, 2) x) AS groups
            FROM g`,
    params: listParams,
    guard: { permission: 'purchases.view' },
    map: pageOf,
  }),

  registerOp(receiptsGet, {
    sql: `WITH g AS (SELECT app.require_permission('purchases.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', r.id, 'number', r.number, 'year', r.year, 'status', r.status, 'receiptDate', r.receipt_date,
                           'supplierId', r.supplier_id, 'supplierName', s.name, 'supplierRef', r.supplier_ref,
                           'purchaseOrderId', r.purchase_order_id, 'needsCheck', r.needs_check, 'locationId', r.location_id,
                           'lines', coalesce((
                             SELECT json_agg(json_build_object('position', l.position, 'itemId', l.item_id, 'description', l.description,
                                                               'unitId', l.unit_id, 'qty', l.qty::text, 'batchNumber', l.batch_number,
                                                               'expiryDate', l.expiry_date, 'lineTotalCentimes', l.line_total_centimes,
                                                               'vatCentimes', l.vat_centimes, 'poLineId', l.po_line_id,
                                                               'overQtyBase', app.receipt_over_qty(l.id)::text,
                                                               'openDrafts', coalesce((
                                                                 SELECT json_agg(json_build_object('receiptId', r2.id, 'qtyBase', l2.qty_base::text)
                                                                                 ORDER BY r2.drafted_at, r2.id)
                                                                   FROM public.receipt_lines l2
                                                                   JOIN public.receipts r2 ON r2.company_id = l2.company_id AND r2.id = l2.receipt_id
                                                                  WHERE l2.company_id = l.company_id AND l.po_line_id IS NOT NULL
                                                                    AND l2.po_line_id = l.po_line_id AND r2.status = 'draft' AND r2.id <> r.id), '[]'::json))
                                             ORDER BY l.position)
                               FROM public.receipt_lines l WHERE l.company_id = r.company_id AND l.receipt_id = r.id), '[]'::json))
                    FROM public.receipts r
                    LEFT JOIN public.suppliers s ON s.company_id = r.company_id AND s.id = r.supplier_id
                   WHERE r.company_id = app.current_company_id() AND r.id = $1) AS receipt
            FROM g`,
    params: (i) => [i.receiptId],
    guard: { permission: 'purchases.view' },
    map: (rows) => col(rows, 'receipt') as never,
  }),

  // ---- writes: one app.* call each (0052 *_once wrappers: permission, event lock, replay) ----------
  registerOp(purchaseOrdersCreate, {
    sql: `SELECT app.create_purchase_order_once($1, $2, $3::jsonb, $4::date)::text AS id`,
    params: (i) => [i.clientEventId, i.supplierId, linesJson(i.lines), i.expectedDate],
    guard: { permission: 'purchases.manage' },
    map: idOf,
  }),
  registerOp(purchaseOrdersUpdate, {
    sql: `SELECT app.update_purchase_order_once($1, $2, $3::jsonb, $4::date)::text AS id`,
    params: (i) => [i.clientEventId, i.purchaseOrderId, linesJson(i.lines), i.expectedDate],
    guard: { permission: 'purchases.manage' },
    map: ok,
  }),
  registerOp(purchaseOrdersSend, {
    sql: `SELECT app.send_purchase_order_once($1, $2) AS number`,
    params: (i) => [i.clientEventId, i.purchaseOrderId],
    guard: { permission: 'purchases.manage' },
    map: (rows) => ({ number: int(col(rows, 'number')) }),
  }),
  registerOp(purchaseOrdersCancel, {
    sql: `SELECT app.cancel_purchase_order_once($1, $2)::text AS id`,
    params: (i) => [i.clientEventId, i.purchaseOrderId],
    guard: { permission: 'purchases.manage' },
    map: ok,
  }),
  registerOp(purchaseOrdersClose, {
    sql: `SELECT app.close_purchase_order($1) AS done`,
    params: (i) => [i.purchaseOrderId],
    guard: { permission: 'purchases.manage' },
    map: ok,
  }),
  registerOp(purchaseOrdersRemaining, {
    sql: `SELECT po_line_id::text AS po_line_id, item_id::text AS item_id, ordered_qty_base::text AS ordered,
                 received_qty_base::text AS received, remaining_qty_base::text AS remaining
            FROM app.po_remaining($1)`,
    params: (i) => [i.purchaseOrderId],
    guard: { permission: 'purchases.view' },
    map: (rows) =>
      rows.map((r) => ({
        poLineId: str(r.po_line_id),
        itemId: str(r.item_id),
        orderedQtyBase: str(r.ordered),
        receivedQtyBase: str(r.received),
        remainingQtyBase: str(r.remaining),
      })),
  }),
  // Idempotent on its own client_event_id (0025). No AI proposal from the web: NULL.
  registerOp(receiptsDraft, {
    sql: `SELECT app.draft_receipt($1, $2, $3, NULL, $4::jsonb, $5)::text AS id`,
    params: (i) => [i.clientEventId, i.supplierId, i.photoPath, linesJson(i.lines), i.purchaseOrderId],
    guard: { permission: 'purchases.draft' },
    map: idOf,
  }),
  registerOp(receiptsUpdate, {
    sql: `SELECT app.update_receipt_draft_once($1, $2, $3::jsonb, $4::jsonb)::text AS id`,
    params: (i) => [i.clientEventId, i.receiptId, JSON.stringify(snakeKeys(i.header)), i.lines === null ? null : linesJson(i.lines)],
    guard: { permission: 'purchases.manage' },
    map: ok,
  }),
  registerOp(receiptsPost, {
    sql: `SELECT app.post_receipt_once($1, $2) AS number`,
    params: (i) => [i.clientEventId, i.receiptId],
    guard: { permission: 'purchases.post' },
    map: (rows) => ({ number: int(col(rows, 'number')) }),
  }),
  registerOp(receiptsCancel, {
    sql: `SELECT app.cancel_receipt_once($1, $2, $3)::text AS id`,
    params: (i) => [i.clientEventId, i.receiptId, i.reason],
    guard: { permission: 'purchases.post' },
    map: ok,
  }),
];

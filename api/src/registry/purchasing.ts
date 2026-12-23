// Achats reads and writes (Plan 4b; tables of 0024 / 0025, write wrappers 0052, A3d 0099: priced lines, BCF / BRF numbers,
// supplier reference, activity states and waiting / late on the list, receipts of one order). S1 pattern: permission CTE, JSON under RLS, ListQuery
// values compared inside one fixed statement ($1 … $10 as in accounting.ts).
import {
  AGG_MAX_CELLS,
  itemsPurchaseHistory,
  purchaseOrdersAggregate,
  purchaseOrdersCalendar,
  purchaseOrdersKpis,
  purchaseOrdersCancel,
  purchaseOrdersClose,
  purchaseOrdersCreate,
  purchaseOrdersGet,
  purchaseOrdersList,
  purchaseOrdersRemaining,
  purchaseOrdersSend,
  purchaseOrdersSetSupplierRef,
  purchaseOrdersUpdate,
  receiptsCancel,
  receiptsDraft,
  receiptsGet,
  receiptsList,
  receiptsPost,
  receiptsSetAllocation,
  receiptsUpdate,
  suppliersList,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, int, ok, pageOf, savedDraft, snakeKeys, str, withRevision } from '../rows.js';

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
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

// ---- Achats reads A3c: ONE text of CTEs repeated word for word in purchase_orders.list / .aggregate /
// .calendar / .kpis (sql must be a literal: registry-meta; no SQL function: no migration), and ONE
// filter condition (the "b.created_by … b.number::text" block) in list / aggregate / calendar.
// test/achats-a3c.test.ts checks the copies are identical. Grouped once per statement, per company
// (never one query per row):
//   rcv  received base qty per order line on POSTED receipts (app.po_remaining's rule, 0025, net of reopened returns 0907)
//        + returned / credited back per line (0676 app.receipt_line_backs: billable = received - returned - (billed - credited))
//   bld  billed base qty per order line on CONFIRMED bills through receipt lines
//        (app._receipt_line_invoiced_qty's rule, 0030: matched_qty_base, else the receipt line's qty)
//   pol  order lines with ordered / received / billed
//   pos  one row per order: totals, buyer, receipt_status, billing_status, d (order date, or the
//        creation day of a draft: the list's date sort, the aggregate's month / year, the calendar day)

export const PURCHASING_ENTRIES = [
  registerOp(suppliersList, {
    sql: `WITH g AS (SELECT app.require_permission('partners.view') AS ok),
          -- 0721: the typed text folded, cut in words and reduced to its phone digits ONCE per call
          sq AS MATERIALIZED (SELECT app.search_fold($4::text) AS t, app.search_patterns($4::text) AS p, app.phone_digits($4::text) AS d),
          base AS (
            SELECT s.* FROM public.suppliers s
             WHERE s.company_id = app.current_company_id()
               AND (NOT ($1::text[] && ARRAY['active', 'archived'])
                    OR ('active' = ANY ($1::text[]) AND s.active) OR ('archived' = ANY ($1::text[]) AND NOT s.active))
               -- 0721 GA-05 / GA-06: accents and case ignored, 'all' = name, legal name, city, ICE or phone
               AND ($3::text IS NULL
                    OR ($3::text = 'all' AND (s.search_text LIKE ALL ((SELECT sq.p FROM sq)::text[])
                         OR (length((SELECT sq.d FROM sq)) >= 6 AND strpos(s.phone_key, (SELECT sq.d FROM sq)) > 0)))
                    OR ($3::text = 'name' AND CASE WHEN $11::boolean THEN
                         app.search_fold(normalize(btrim(s.name), NFC)) = app.search_fold(normalize(btrim($4::text), NFC))
                         ELSE strpos(app.search_fold(s.name), (SELECT sq.t FROM sq)) > 0 END)
                    OR ($3::text = 'phone' AND (SELECT sq.d FROM sq) <> '' AND strpos(s.phone_key, (SELECT sq.d FROM sq)) > 0)
                    OR ($3::text = 'city' AND strpos(app.search_fold(s.city), (SELECT sq.t FROM sq)) > 0)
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
    params: (i) => [...listParams(i), i.exactName === true],
    guard: { permission: 'partners.view' },
    map: pageOf,
  }),

  registerOp(purchaseOrdersList, {
    sql: `WITH g AS (SELECT app.require_permission('purchases.view') AS ok),
  rcv AS (
    SELECT rl.po_line_id, sum(rl.qty_base) AS qty, sum(k.returned) AS returned, sum(k.credited) AS credited,
           sum(greatest(k.returned - k.credited, 0)) AS reopened
      FROM public.receipt_lines rl
      JOIN public.receipts rc ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id
      CROSS JOIN LATERAL app.receipt_line_backs(rl.id) k
     WHERE rl.company_id = app.current_company_id() AND rl.po_line_id IS NOT NULL AND rc.status = 'posted'
     GROUP BY rl.po_line_id
  ),
  bld AS (
    SELECT rl.po_line_id, sum(coalesce(il.matched_qty_base, rl.qty_base)) AS qty
      FROM public.supplier_invoice_lines il
      JOIN public.supplier_invoices si ON si.company_id = il.company_id AND si.id = il.supplier_invoice_id
      JOIN public.receipt_lines rl ON rl.company_id = il.company_id AND rl.id = il.receipt_line_id
     WHERE il.company_id = app.current_company_id() AND rl.po_line_id IS NOT NULL AND si.status = 'confirmed'
     GROUP BY rl.po_line_id
  ),
  pol AS (
    SELECT l.purchase_order_id AS po_id, l.id, l.item_id, l.line_total_centimes, l.vat_centimes, l.qty_base AS ordered,
           coalesce(r.qty, 0) AS received, coalesce(sb.billed, b.qty, 0) AS billed,
           (l.service_label IS NOT NULL AND sb.po_service_line_id IS NULL) AS service_to_bill,
           coalesce(r.returned, 0) AS returned, coalesce(r.credited, 0) AS credited, coalesce(r.reopened, 0) AS reopened
      FROM public.purchase_order_lines l
      LEFT JOIN rcv r ON r.po_line_id = l.id
      LEFT JOIN bld b ON b.po_line_id = l.id
      LEFT JOIN app.po_service_billing() sb ON sb.po_service_line_id = l.id
     WHERE l.company_id = app.current_company_id()
  ),
  prog AS (
    SELECT po_id, sum(line_total_centimes)::bigint AS total, sum(vat_centimes)::bigint AS vat,
           bool_or(received - reopened > 0) AS any_rcv, bool_and(item_id IS NULL OR received - reopened >= ordered) AS all_rcv,
           bool_and(item_id IS NULL) AS services_only, bool_or(item_id IS NULL AND billed > 0) AS service_billed,
           bool_or(service_to_bill) AS service_to_bill,
           bool_or(received - returned > billed - credited) AS any_bill
      FROM pol GROUP BY po_id
  ),
  pos AS (
    SELECT o.id, o.number, o.year, o.status::text AS status, o.rfq_sent_at, o.order_date, o.expected_date, o.supplier_id, s.name AS supplier_name,
           o.supplier_ref, o.created_at, o.created_by, u.display_name AS buyer_name, coalesce(o.order_date, o.created_at::date) AS d,
           coalesce(p.total, 0)::bigint AS total, coalesce(p.vat, 0)::bigint AS vat,
           CASE WHEN p.services_only THEN 'not_required'
                WHEN p.all_rcv AND p.any_rcv THEN 'full'
                WHEN NOT coalesce(p.any_rcv, false) THEN 'nothing' ELSE 'partial' END AS receipt_status,
           CASE WHEN p.any_bill OR (p.service_to_bill AND o.status IN ('sent','closed')) THEN 'to_bill'
                WHEN p.any_rcv OR p.service_billed THEN 'fully_billed'
                ELSE 'nothing_to_bill' END AS billing_status
      FROM public.purchase_orders o
      JOIN public.suppliers s ON s.company_id = o.company_id AND s.id = o.supplier_id
      LEFT JOIN public.users u ON u.id = o.created_by
      LEFT JOIN prog p ON p.po_id = o.id
     WHERE o.company_id = app.current_company_id()
  ),
          base AS (
            SELECT b.* FROM pos b
             WHERE (NOT ('mine' = ANY ($1::text[])) OR b.created_by = app.current_user_id())
  AND (CASE WHEN $1::text[] && ARRAY['draft', 'sent', 'closed', 'cancelled'] THEN b.status = ANY ($1::text[]) ELSE NOT (b.status = 'cancelled' AND false::boolean) END)
  AND (NOT ('to_receive' = ANY ($1::text[])) OR (b.status = 'sent' AND b.receipt_status NOT IN ('full','not_required')))
  AND (NOT ('to_bill' = ANY ($1::text[])) OR b.billing_status = 'to_bill')
  AND (NOT ('to_send' = ANY ($1::text[])) OR (b.status = 'draft' AND b.rfq_sent_at IS NULL))
  AND (NOT ('waiting' = ANY ($1::text[])) OR (b.status = 'sent' AND b.receipt_status NOT IN ('full','not_required') AND (b.expected_date IS NULL OR b.expected_date >= app.today())))
  AND (NOT ('late' = ANY ($1::text[])) OR (b.status = 'sent' AND b.receipt_status NOT IN ('full','not_required') AND b.expected_date < app.today()))
  AND ($3::text IS NULL
       OR ($3::text = 'supplier' AND strpos(lower(b.supplier_name), lower($4::text)) > 0)
       OR ($3::text = 'number' AND app._doc_number_matches('purchase_order', b.year, b.number, $4::text)))
               AND (NOT $9::boolean OR ($2::text IS NOT NULL AND (CASE $2::text WHEN 'supplier' THEN b.supplier_id::text
                    ELSE b.status END) IS NOT DISTINCT FROM $10::text))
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
          ),
          page AS MATERIALIZED (SELECT r.* FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int),
          -- The clock of the page: ONE call for all its ids (0057, purchases.view checked inside, once).
          st AS MATERIALIZED (
            SELECT s.record_id, s.activity_state
              FROM app.record_activity_states('purchase_order', (SELECT coalesce(array_agg(p.id), '{}'::uuid[]) FROM page p)) s
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', coalesce(sum(total - vat), 0)::bigint,
                                           'ttcCentimes', coalesce(sum(total), 0)::bigint) FROM base) AS totals,
                 (SELECT json_agg(json_build_object('id', r.id, 'number', r.number, 'year', r.year,
                                                    'displayNumber', app._doc_display_number('purchase_order', r.year, r.number),
                                                    'status', r.status, 'rfqSentAt', r.rfq_sent_at, 'orderDate', r.order_date,
                                                    'expectedDate', r.expected_date, 'supplierId', r.supplier_id, 'supplierName', r.supplier_name,
                                                    'supplierRef', r.supplier_ref,
                                                    'totalCentimes', r.total, 'vatCentimes', r.vat, 'htCentimes', r.total - r.vat,
                                                    'buyerName', r.buyer_name, 'receiptStatus', r.receipt_status,
                                                    'billingStatus', r.billing_status, 'activityState', coalesce(st.activity_state, 'none')) ORDER BY r.rn)
                    FROM page r LEFT JOIN st ON st.record_id = r.id) AS list,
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
    // Same rules as the shared CTEs above, read for this one order only (lines of $1; receipts and bills through them).
    sql: `WITH g AS (SELECT app.require_permission('purchases.view') AS ok),
          o AS (SELECT o.* FROM public.purchase_orders o WHERE o.company_id = app.current_company_id() AND o.id = $1),
          pol AS (
            SELECT l.*, coalesce(it.name,l.service_label) AS item_name,
                   (l.service_label IS NOT NULL AND sb.po_service_line_id IS NULL) AS service_to_bill,
                   coalesce((SELECT sum(rl.qty_base) FROM public.receipt_lines rl
                               JOIN public.receipts rc ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id
                              WHERE rl.company_id = l.company_id AND rl.po_line_id = l.id AND rc.status = 'posted'), 0) AS received,
                   coalesce(sb.billed, (SELECT sum(coalesce(il.matched_qty_base, rl.qty_base)) FROM public.supplier_invoice_lines il
                               JOIN public.supplier_invoices si ON si.company_id = il.company_id AND si.id = il.supplier_invoice_id
                               JOIN public.receipt_lines rl ON rl.company_id = il.company_id AND rl.id = il.receipt_line_id
                              WHERE il.company_id = l.company_id AND rl.po_line_id = l.id AND si.status = 'confirmed'), 0) AS billed,
                   -- PR #63 review S1: sent back and credited back (0676 app.receipt_line_backs), as the shared CTEs
                   coalesce((SELECT sum(k.returned) FROM public.receipt_lines rl
                               JOIN public.receipts rc ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id
                               CROSS JOIN LATERAL app.receipt_line_backs(rl.id) k
                              WHERE rl.company_id = l.company_id AND rl.po_line_id = l.id AND rc.status = 'posted'), 0) AS returned,
                   coalesce((SELECT sum(k.credited) FROM public.receipt_lines rl
                               JOIN public.receipts rc ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id
                               CROSS JOIN LATERAL app.receipt_line_backs(rl.id) k
                              WHERE rl.company_id = l.company_id AND rl.po_line_id = l.id AND rc.status = 'posted'), 0) AS credited,
                   -- 0907: reopened for a replacement = max(returned - credited, 0) per receipt line
                   coalesce((SELECT sum(greatest(k.returned - k.credited, 0)) FROM public.receipt_lines rl
                               JOIN public.receipts rc ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id
                               CROSS JOIN LATERAL app.receipt_line_backs(rl.id) k
                              WHERE rl.company_id = l.company_id AND rl.po_line_id = l.id AND rc.status = 'posted'), 0) AS reopened
              FROM public.purchase_order_lines l
              JOIN o ON o.id = l.purchase_order_id
              LEFT JOIN app.po_service_billing() sb ON sb.po_service_line_id = l.id
              LEFT JOIN public.items it ON it.company_id = l.company_id AND it.id = l.item_id
             WHERE l.company_id = app.current_company_id()
          ),
          rcs AS (
            SELECT rc.* FROM public.receipts rc, o
             WHERE rc.company_id = app.current_company_id()
               AND (rc.purchase_order_id = o.id
                    OR EXISTS (SELECT 1 FROM public.receipt_lines rl JOIN pol ON pol.id = rl.po_line_id
                                WHERE rl.company_id = rc.company_id AND rl.receipt_id = rc.id))
          ),
          bls AS (
            SELECT si.* FROM public.supplier_invoices si
             WHERE si.company_id = app.current_company_id()
               AND (EXISTS (SELECT 1 FROM public.supplier_invoice_lines il JOIN pol ON pol.id = il.po_service_line_id
                             WHERE il.company_id=si.company_id AND il.supplier_invoice_id=si.id)
                    OR EXISTS (SELECT 1 FROM public.supplier_invoice_lines il
                             JOIN public.receipt_lines rl ON rl.company_id = il.company_id AND rl.id = il.receipt_line_id
                             JOIN rcs ON rcs.id = rl.receipt_id
                            WHERE il.company_id = si.company_id AND il.supplier_invoice_id = si.id))
          ),
          agg AS (
            SELECT coalesce(sum(line_total_centimes), 0)::bigint AS total, coalesce(sum(vat_centimes), 0)::bigint AS vat,
                   bool_or(received - reopened > 0) AS any_rcv, bool_and(item_id IS NULL OR received - reopened >= qty_base) AS all_rcv,
                   bool_and(item_id IS NULL) AS services_only, bool_or(item_id IS NULL AND billed > 0) AS service_billed,
           bool_or(service_to_bill) AS service_to_bill,
                   bool_or(received - returned > billed - credited) AS any_bill
              FROM pol
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', o.id, 'number', o.number, 'year', o.year,
                           'displayNumber', app._doc_display_number('purchase_order', o.year, o.number), 'status', o.status,
                           'rfqSentAt', o.rfq_sent_at,
                           'orderDate', o.order_date, 'expectedDate', o.expected_date, 'supplierId', o.supplier_id, 'supplierName', s.name,
                           'supplierRef', o.supplier_ref, 'note', o.note, 'projectId', o.project_id, 'createdAt', o.created_at, 'pricesIncludeVat', o.prices_include_vat,
                           'totalCentimes', a.total, 'vatCentimes', a.vat, 'htCentimes', a.total - a.vat,
                           'buyerName', u.display_name, 'createdByName', u.display_name,
                           'receiptStatus', CASE WHEN a.services_only THEN 'not_required'
                WHEN a.all_rcv AND a.any_rcv THEN 'full'
                                                 WHEN NOT coalesce(a.any_rcv, false) THEN 'nothing' ELSE 'partial' END,
                           'billingStatus', CASE WHEN a.any_bill OR (a.service_to_bill AND o.status IN ('sent','closed')) THEN 'to_bill'
                                                 WHEN a.any_rcv OR a.service_billed THEN 'fully_billed'
                                                 ELSE 'nothing_to_bill' END,
                           'receipts', coalesce((SELECT json_agg(json_build_object('id', r.id, 'number', r.number, 'year', r.year,
                                                                                   'displayNumber', app._doc_display_number('receipt', r.year, r.number),
                                                                                   'status', r.status,
                                                                                   'receiptDate', r.receipt_date) ORDER BY r.drafted_at, r.id)
                                                   FROM rcs r), '[]'::json),
                           'bills', coalesce((SELECT json_agg(json_build_object('id', b.id, 'number', b.number, 'year', b.year, 'kind', b.kind,
                                                                                'status', b.status, 'supplierRef', b.supplier_ref,
                                                                                'invoiceDate', b.invoice_date, 'totalCentimes', b.total_centimes)
                                                              ORDER BY b.proposed_at, b.id)
                                                FROM bls b), '[]'::json),
                           'lines', coalesce((
                             SELECT json_agg(json_build_object('poLineId', l.id, 'position', l.position, 'itemId', l.item_id, 'itemName', l.item_name,
                                                               'unitId', l.unit_id, 'serviceUnit', l.service_unit, 'qty', l.qty::text, 'priceSource', l.price_source,
                                                               'unitPriceCentimes', l.unit_price_centimes, 'vatRateBp', l.vat_rate_bp,
                                                               'htCentimes', l.line_total_centimes - l.vat_centimes,
                                                               'lineTotalCentimes', l.line_total_centimes, 'vatCentimes', l.vat_centimes,
                                                               'orderedQtyBase', l.qty_base::text, 'receivedQty', (l.received - l.reopened)::numeric(14,3)::text,
                                                               'billedQty', l.billed::numeric(14,3)::text,
                                                               -- 0732 (GA-03): left never below 0, the excess said apart
                                                               'remainingQtyBase', (CASE WHEN l.item_id IS NULL THEN 0 ELSE greatest(l.qty_base - (l.received - l.reopened), 0) END)::numeric(14,3)::text,
                                                               'overQtyBase', greatest((l.received - l.reopened) - l.qty_base, 0)::numeric(14,3)::text)
                                             ORDER BY l.position)
                               FROM pol l), '[]'::json))
                    FROM o
                    JOIN public.suppliers s ON s.company_id = o.company_id AND s.id = o.supplier_id
                    LEFT JOIN public.users u ON u.id = o.created_by
                    CROSS JOIN agg a) AS po
                 , CASE WHEN $2::boolean THEN app.draft_revision('purchase_order', $1) END AS revision
            FROM g`,
    params: (i) => [i.purchaseOrderId, i.withRevision ?? false],
    guard: { permission: 'purchases.view' },
    map: (rows) => withRevision(col(rows, 'po'), rows) as never,
  }),

  registerOp(receiptsList, {
    sql: `WITH g AS (SELECT app.require_permission('purchases.view') AS ok),
          valuator AS MATERIALIZED (SELECT app.receipt_valuator() AS assignment),
          candidates AS (
            SELECT r.id, r.number, r.year, r.status::text AS status, r.receipt_date, r.supplier_id, s.name AS supplier_name, r.supplier_ref,
                   r.purchase_order_id, r.needs_check, r.drafted_at,
                   r.allocation_released, r.allocation_version,
                   CASE WHEN r.status = 'draft' AND r.purchase_order_id IS NULL AND EXISTS (
                     SELECT 1 FROM public.receipt_lines l WHERE l.company_id = r.company_id AND l.receipt_id = r.id
                       AND l.po_line_id IS NULL AND l.line_total_centimes IS NULL
                   ) THEN (SELECT assignment FROM valuator) END AS valuation
              FROM public.receipts r
              LEFT JOIN public.suppliers s ON s.company_id = r.company_id AND s.id = r.supplier_id
             WHERE r.company_id = app.current_company_id()
               AND (NOT ($1::text[] && ARRAY['draft', 'posted', 'cancelled']) OR r.status::text = ANY ($1::text[]))
               AND (NOT ('needs_check' = ANY ($1::text[])) OR r.needs_check)
               -- $11: the receipts of one order (purchase_orders.get's rule: header link, or a line on one of its lines).
               AND ($11::uuid IS NULL OR r.purchase_order_id = $11::uuid
                    OR EXISTS (SELECT 1 FROM public.receipt_lines rl
                                 JOIN public.purchase_order_lines pl ON pl.company_id = rl.company_id AND pl.id = rl.po_line_id
                                WHERE rl.company_id = r.company_id AND rl.receipt_id = r.id AND pl.purchase_order_id = $11::uuid))
               AND ($3::text IS NULL
                    OR ($3::text = 'supplier' AND strpos(lower(coalesce(s.name, '')), lower($4::text)) > 0)
                    OR ($3::text = 'number' AND app._doc_number_matches('receipt', r.year, r.number, $4::text))
                    OR ($3::text = 'reference' AND r.supplier_ref = $4::text))
               AND (NOT $9::boolean OR ($2::text IS NOT NULL AND (CASE $2::text WHEN 'supplier' THEN r.supplier_id::text
                    ELSE r.status::text END) IS NOT DISTINCT FROM $10::text))
          ),
          base AS (
            SELECT * FROM candidates
             WHERE NOT ('my_valuations' = ANY ($1::text[])) OR (valuation->>'mine')::boolean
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
                 (SELECT json_agg(json_build_object('id', r.id, 'number', r.number, 'year', r.year,
                                                    'displayNumber', app._doc_display_number('receipt', r.year, r.number),
                                                    'status', r.status, 'receiptDate', r.receipt_date,
                                                    'supplierId', r.supplier_id, 'supplierName', r.supplier_name, 'supplierRef', r.supplier_ref,
                                                    'purchaseOrderId', r.purchase_order_id, 'needsCheck', r.needs_check,
                                                    'allocationVersion', r.allocation_version, 'allocationReleased', r.allocation_released,
                                                    'valuation', r.valuation) ORDER BY r.rn)
                    FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.label, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                                  ORDER BY x.label, x.key)
                    FROM (SELECT CASE $2::text WHEN 'supplier' THEN b.supplier_id::text ELSE b.status END AS key,
                                 CASE $2::text WHEN 'supplier' THEN b.supplier_name ELSE b.status END AS label,
                                 count(*)::int AS n
                            FROM base b WHERE $2::text IS NOT NULL GROUP BY 1, 2) x) AS groups
            FROM g`,
    params: (i) => [...listParams(i), i.purchaseOrderId],
    guard: { permission: 'purchases.view' },
    map: pageOf,
  }),

  registerOp(receiptsGet, {
    sql: `WITH g AS (SELECT app.require_permission('purchases.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', r.id, 'number', r.number, 'year', r.year,
                           'displayNumber', app._doc_display_number('receipt', r.year, r.number), 'status', r.status, 'receiptDate', r.receipt_date,
                           'supplierId', r.supplier_id, 'supplierName', s.name, 'supplierRef', r.supplier_ref,
                           'purchaseOrderId', r.purchase_order_id, 'needsCheck', r.needs_check, 'locationId', r.location_id,
                           'allocationVersion', r.allocation_version, 'allocationReleased', r.allocation_released,
                           -- Decide before masking prices. A masked amount never puts a priced receipt back in the queue.
                           'valuation', CASE WHEN r.status = 'draft' AND r.purchase_order_id IS NULL AND EXISTS (
                             SELECT 1 FROM public.receipt_lines l WHERE l.company_id = r.company_id AND l.receipt_id = r.id
                               AND l.po_line_id IS NULL AND l.line_total_centimes IS NULL
                           ) THEN (SELECT app.receipt_valuator()) END,
                           'lines', coalesce((
                             SELECT json_agg(json_build_object('position', l.position, 'itemId', l.item_id, 'description', l.description,
                                                               'unitId', l.unit_id, 'qty', l.qty::text, 'batchNumber', l.batch_number,
                                                               'expiryDate', l.expiry_date,
                                                               -- W2-C S4 (lead decision): line amounts with costs.view only
                                                               'lineTotalCentimes', CASE WHEN (SELECT app.has_permission('costs.view')) THEN l.line_total_centimes END,
                                                               'vatCentimes', CASE WHEN (SELECT app.has_permission('costs.view')) THEN l.vat_centimes END,
                                                               'poLineId', l.po_line_id,
                                                               -- W2-C: the line's item name and lot tracking (the precise per-line refusals)
                                                               'itemName', it.name, 'tracksBatches', coalesce(it.tracks_batches, false),
                                                               'allocatedQtyBase', alloc.allocated::numeric(14,3)::text,
                                                               -- 0732 (GA-03, review S1): the excess per ORDER LINE (all this receipt's lines on it,
                                                               -- base units computed, other posted receipts), the sum the server checks: the same
                                                               -- figures on each line of that order line, null without an order line
                                                               'overQtyBase', g.over_qty_base::text,
                                                               'orderLineQtyBase', g.receipt_qty_base::text,
                                                               'orderedQtyBase', g.ordered_qty_base::text,
                                                               'receivedQtyBase', g.received_qty_base::text,
                                                               'openDrafts', coalesce((
                                                                 SELECT json_agg(json_build_object('receiptId', r2.id, 'qtyBase', l2.qty_base::text)
                                                                                 ORDER BY r2.drafted_at, r2.id)
                                                                   FROM public.receipt_lines l2
                                                                   JOIN public.receipts r2 ON r2.company_id = l2.company_id AND r2.id = l2.receipt_id
                                                                  WHERE l2.company_id = l.company_id AND l.po_line_id IS NOT NULL
                                                                    AND l2.po_line_id = l.po_line_id AND r2.status = 'draft' AND NOT r2.allocation_released AND r2.id <> r.id), '[]'::json))
                                             ORDER BY l.position)
                               FROM public.receipt_lines l
                               LEFT JOIN public.items it ON it.company_id = l.company_id AND it.id = l.item_id
                               LEFT JOIN app.receipt_po_lines(r.id) g ON g.po_line_id = l.po_line_id
                               LEFT JOIN app.draft_order_allocations('receipt', r.purchase_order_id) alloc
                                      ON alloc.document_id = r.id AND alloc.line_id = l.id
                              WHERE l.company_id = r.company_id AND l.receipt_id = r.id), '[]'::json))
                    FROM public.receipts r
                    LEFT JOIN public.suppliers s ON s.company_id = r.company_id AND s.id = r.supplier_id
                   WHERE r.company_id = app.current_company_id() AND r.id = $1) AS receipt
                 , CASE WHEN $2::boolean THEN app.draft_revision('receipt', $1) END AS revision
            FROM g`,
    params: (i) => [i.receiptId, i.withRevision ?? false],
    guard: { permission: 'purchases.view' },
    map: (rows) => withRevision(col(rows, 'receipt'), rows) as never,
  }),

  // ---- writes: one app.* call each (0052 *_once wrappers: permission, event lock, replay) ----------
  registerOp(purchaseOrdersCreate, {
    sql: `SELECT app.create_purchase_order_once($1, $2, $3::jsonb, $4::date, $5)::text AS id`,
    params: (i) => [i.clientEventId, i.supplierId, linesJson(i.lines), i.expectedDate, i.supplierRef ?? null],
    guard: { permission: 'purchases.manage' },
    map: idOf,
  }),
  registerOp(purchaseOrdersUpdate, {
    // 1608: refused (draft_changed) when the draft is no longer the one the person read
    sql: `SELECT app.save_purchase_order_draft($1, $2, $3::jsonb, $4::date, $5, $6::text) AS revision`,
    params: (i) => [i.clientEventId, i.purchaseOrderId, linesJson(i.lines), i.expectedDate, i.supplierRef ?? null, i.expectedRevision ?? null],
    guard: { permission: 'purchases.manage' },
    map: savedDraft,
  }),
  registerOp(purchaseOrdersSend, {
    sql: `SELECT app.send_purchase_order_checked_once($1, $2, $3::text) AS number`,
    params: (i) => [i.clientEventId, i.purchaseOrderId, i.expectedRevision ?? null],
    guard: { permission: 'purchases.manage' },
    map: (rows) => ({ number: int(col(rows, 'number')) }),
  }),
  registerOp(purchaseOrdersCancel, {
    sql: `SELECT app.cancel_purchase_order_once($1, $2, $3)::text AS id`,
    params: (i) => [i.clientEventId, i.purchaseOrderId, i.draftOnly ?? false],
    guard: { permission: 'purchases.manage' },
    map: ok,
  }),
  registerOp(purchaseOrdersClose, {
    sql: `SELECT app.close_purchase_order($1) AS done`,
    params: (i) => [i.purchaseOrderId],
    guard: { permission: 'purchases.manage' },
    map: ok,
  }),
  // 0099: draft or sent; no clientEventId (setting a value twice changes nothing).
  registerOp(purchaseOrdersSetSupplierRef, {
    sql: `SELECT app.set_purchase_order_supplier_ref($1, $2) AS done`,
    params: (i) => [i.purchaseOrderId, i.supplierRef],
    guard: { permission: 'purchases.manage' },
    map: ok,
  }),
  registerOp(purchaseOrdersRemaining, {
    // 0732 (GA-03): left never below 0 (max(ordered - received, 0)), the excess apart ("Reçu en trop : +N")
    sql: `SELECT po_line_id::text AS po_line_id, item_id::text AS item_id, ordered_qty_base::text AS ordered,
                 received_qty_base::text AS received, greatest(remaining_qty_base, 0)::numeric(14,3)::text AS remaining,
                 greatest(remaining_qty_base - coalesce(a.allocated, 0), 0)::numeric(14,3)::text AS available,
                 greatest(-remaining_qty_base, 0)::numeric(14,3)::text AS over
            FROM app.po_remaining($1) p
            LEFT JOIN (SELECT order_line_id, sum(allocated) AS allocated
                         FROM app.draft_order_allocations('receipt', $1)
                        GROUP BY order_line_id) a ON a.order_line_id = p.po_line_id`,
    params: (i) => [i.purchaseOrderId],
    guard: { permission: 'purchases.view' },
    map: (rows) =>
      rows.map((r) => ({
        poLineId: str(r.po_line_id),
        itemId: str(r.item_id),
        orderedQtyBase: str(r.ordered),
        receivedQtyBase: str(r.received),
        remainingQtyBase: str(r.remaining),
        availableQtyBase: str(r.available),
        overQtyBase: str(r.over),
      })),
  }),
  // Header figures (A-3): one pass over pos; today = app.today() (Africa/Casablanca).
  registerOp(purchaseOrdersKpis, {
    sql: `WITH g AS (SELECT app.require_permission('purchases.view') AS ok),
  rcv AS (
    SELECT rl.po_line_id, sum(rl.qty_base) AS qty, sum(k.returned) AS returned, sum(k.credited) AS credited,
           sum(greatest(k.returned - k.credited, 0)) AS reopened
      FROM public.receipt_lines rl
      JOIN public.receipts rc ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id
      CROSS JOIN LATERAL app.receipt_line_backs(rl.id) k
     WHERE rl.company_id = app.current_company_id() AND rl.po_line_id IS NOT NULL AND rc.status = 'posted'
     GROUP BY rl.po_line_id
  ),
  bld AS (
    SELECT rl.po_line_id, sum(coalesce(il.matched_qty_base, rl.qty_base)) AS qty
      FROM public.supplier_invoice_lines il
      JOIN public.supplier_invoices si ON si.company_id = il.company_id AND si.id = il.supplier_invoice_id
      JOIN public.receipt_lines rl ON rl.company_id = il.company_id AND rl.id = il.receipt_line_id
     WHERE il.company_id = app.current_company_id() AND rl.po_line_id IS NOT NULL AND si.status = 'confirmed'
     GROUP BY rl.po_line_id
  ),
  pol AS (
    SELECT l.purchase_order_id AS po_id, l.id, l.item_id, l.line_total_centimes, l.vat_centimes, l.qty_base AS ordered,
           coalesce(r.qty, 0) AS received, coalesce(sb.billed, b.qty, 0) AS billed,
           (l.service_label IS NOT NULL AND sb.po_service_line_id IS NULL) AS service_to_bill,
           coalesce(r.returned, 0) AS returned, coalesce(r.credited, 0) AS credited, coalesce(r.reopened, 0) AS reopened
      FROM public.purchase_order_lines l
      LEFT JOIN rcv r ON r.po_line_id = l.id
      LEFT JOIN bld b ON b.po_line_id = l.id
      LEFT JOIN app.po_service_billing() sb ON sb.po_service_line_id = l.id
     WHERE l.company_id = app.current_company_id()
  ),
  prog AS (
    SELECT po_id, sum(line_total_centimes)::bigint AS total, sum(vat_centimes)::bigint AS vat,
           bool_or(received - reopened > 0) AS any_rcv, bool_and(item_id IS NULL OR received - reopened >= ordered) AS all_rcv,
           bool_and(item_id IS NULL) AS services_only, bool_or(item_id IS NULL AND billed > 0) AS service_billed,
           bool_or(service_to_bill) AS service_to_bill,
           bool_or(received - returned > billed - credited) AS any_bill
      FROM pol GROUP BY po_id
  ),
  pos AS (
    SELECT o.id, o.number, o.year, o.status::text AS status, o.rfq_sent_at, o.order_date, o.expected_date, o.supplier_id, s.name AS supplier_name,
           o.supplier_ref, o.created_at, o.created_by, u.display_name AS buyer_name, coalesce(o.order_date, o.created_at::date) AS d,
           coalesce(p.total, 0)::bigint AS total, coalesce(p.vat, 0)::bigint AS vat,
           CASE WHEN p.services_only THEN 'not_required'
                WHEN p.all_rcv AND p.any_rcv THEN 'full'
                WHEN NOT coalesce(p.any_rcv, false) THEN 'nothing' ELSE 'partial' END AS receipt_status,
           CASE WHEN p.any_bill OR (p.service_to_bill AND o.status IN ('sent','closed')) THEN 'to_bill'
                WHEN p.any_rcv OR p.service_billed THEN 'fully_billed'
                ELSE 'nothing_to_bill' END AS billing_status
      FROM public.purchase_orders o
      JOIN public.suppliers s ON s.company_id = o.company_id AND s.id = o.supplier_id
      LEFT JOIN public.users u ON u.id = o.created_by
      LEFT JOIN prog p ON p.po_id = o.id
     WHERE o.company_id = app.current_company_id()
  ),
          k AS (
            SELECT b.*, b.created_by = app.current_user_id() AS mine,
                   b.status = 'sent' AND b.receipt_status NOT IN ('full','not_required') AS open_rcv,
                   b.status IN ('sent', 'closed') AND b.order_date BETWEEN app.today() - 6 AND app.today() AS last7
              FROM pos b
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'toSend', count(*) FILTER (WHERE status = 'draft' AND rfq_sent_at IS NULL),
                           'waiting', count(*) FILTER (WHERE open_rcv AND (expected_date IS NULL OR expected_date >= app.today())),
                           'late', count(*) FILTER (WHERE open_rcv AND expected_date < app.today()),
                           'mine', json_build_object(
                             'toSend', count(*) FILTER (WHERE mine AND status = 'draft' AND rfq_sent_at IS NULL),
                             'waiting', count(*) FILTER (WHERE mine AND open_rcv AND (expected_date IS NULL OR expected_date >= app.today())),
                             'late', count(*) FILTER (WHERE mine AND open_rcv AND expected_date < app.today())),
                           'avgOrderCentimes', round(avg(total) FILTER (WHERE last7))::bigint,
                           'bought7dCentimes', coalesce(sum(total) FILTER (WHERE last7), 0)::bigint,
                           'leadDays', round(avg((order_date - (created_at AT TIME ZONE 'Africa/Casablanca')::date)::numeric) FILTER (WHERE last7), 1),
                           'sent7d', count(*) FILTER (WHERE last7))
                    FROM k) AS kpis
            FROM g`,
    params: () => [],
    guard: { permission: 'purchases.view' },
    map: (rows) => col(rows, 'kpis') as never,
  }),

  // A-4: $1 rows, $2 cols, $3 filters, $4 from, $5 to, $6 / $7 search. base = the list's rows for the
  // same filters (the list condition, except: no status filter = cancelled hidden, the "true::boolean"
  // of the status line, as orders.aggregate; list / calendar have false there); cells sum the lines of those orders, so per order they equal its totals.
  registerOp(purchaseOrdersAggregate, {
    sql: `WITH g AS (SELECT app.require_permission('purchases.view') AS ok),
  rcv AS (
    SELECT rl.po_line_id, sum(rl.qty_base) AS qty, sum(k.returned) AS returned, sum(k.credited) AS credited,
           sum(greatest(k.returned - k.credited, 0)) AS reopened
      FROM public.receipt_lines rl
      JOIN public.receipts rc ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id
      CROSS JOIN LATERAL app.receipt_line_backs(rl.id) k
     WHERE rl.company_id = app.current_company_id() AND rl.po_line_id IS NOT NULL AND rc.status = 'posted'
     GROUP BY rl.po_line_id
  ),
  bld AS (
    SELECT rl.po_line_id, sum(coalesce(il.matched_qty_base, rl.qty_base)) AS qty
      FROM public.supplier_invoice_lines il
      JOIN public.supplier_invoices si ON si.company_id = il.company_id AND si.id = il.supplier_invoice_id
      JOIN public.receipt_lines rl ON rl.company_id = il.company_id AND rl.id = il.receipt_line_id
     WHERE il.company_id = app.current_company_id() AND rl.po_line_id IS NOT NULL AND si.status = 'confirmed'
     GROUP BY rl.po_line_id
  ),
  pol AS (
    SELECT l.purchase_order_id AS po_id, l.id, l.item_id, l.line_total_centimes, l.vat_centimes, l.qty_base AS ordered,
           coalesce(r.qty, 0) AS received, coalesce(sb.billed, b.qty, 0) AS billed,
           (l.service_label IS NOT NULL AND sb.po_service_line_id IS NULL) AS service_to_bill,
           coalesce(r.returned, 0) AS returned, coalesce(r.credited, 0) AS credited, coalesce(r.reopened, 0) AS reopened
      FROM public.purchase_order_lines l
      LEFT JOIN rcv r ON r.po_line_id = l.id
      LEFT JOIN bld b ON b.po_line_id = l.id
      LEFT JOIN app.po_service_billing() sb ON sb.po_service_line_id = l.id
     WHERE l.company_id = app.current_company_id()
  ),
  prog AS (
    SELECT po_id, sum(line_total_centimes)::bigint AS total, sum(vat_centimes)::bigint AS vat,
           bool_or(received - reopened > 0) AS any_rcv, bool_and(item_id IS NULL OR received - reopened >= ordered) AS all_rcv,
           bool_and(item_id IS NULL) AS services_only, bool_or(item_id IS NULL AND billed > 0) AS service_billed,
           bool_or(service_to_bill) AS service_to_bill,
           bool_or(received - returned > billed - credited) AS any_bill
      FROM pol GROUP BY po_id
  ),
  pos AS (
    SELECT o.id, o.number, o.year, o.status::text AS status, o.rfq_sent_at, o.order_date, o.expected_date, o.supplier_id, s.name AS supplier_name,
           o.supplier_ref, o.created_at, o.created_by, u.display_name AS buyer_name, coalesce(o.order_date, o.created_at::date) AS d,
           coalesce(p.total, 0)::bigint AS total, coalesce(p.vat, 0)::bigint AS vat,
           CASE WHEN p.services_only THEN 'not_required'
                WHEN p.all_rcv AND p.any_rcv THEN 'full'
                WHEN NOT coalesce(p.any_rcv, false) THEN 'nothing' ELSE 'partial' END AS receipt_status,
           CASE WHEN p.any_bill OR (p.service_to_bill AND o.status IN ('sent','closed')) THEN 'to_bill'
                WHEN p.any_rcv OR p.service_billed THEN 'fully_billed'
                ELSE 'nothing_to_bill' END AS billing_status
      FROM public.purchase_orders o
      JOIN public.suppliers s ON s.company_id = o.company_id AND s.id = o.supplier_id
      LEFT JOIN public.users u ON u.id = o.created_by
      LEFT JOIN prog p ON p.po_id = o.id
     WHERE o.company_id = app.current_company_id()
  ),
          base AS (
            SELECT b.* FROM pos b
             WHERE (NOT ('mine' = ANY ($3::text[])) OR b.created_by = app.current_user_id())
  AND (CASE WHEN $3::text[] && ARRAY['draft', 'sent', 'closed', 'cancelled'] THEN b.status = ANY ($3::text[]) ELSE NOT (b.status = 'cancelled' AND true::boolean) END)
  AND (NOT ('to_receive' = ANY ($3::text[])) OR (b.status = 'sent' AND b.receipt_status NOT IN ('full','not_required')))
  AND (NOT ('to_bill' = ANY ($3::text[])) OR b.billing_status = 'to_bill')
  AND (NOT ('to_send' = ANY ($3::text[])) OR (b.status = 'draft' AND b.rfq_sent_at IS NULL))
  AND (NOT ('waiting' = ANY ($3::text[])) OR (b.status = 'sent' AND b.receipt_status NOT IN ('full','not_required') AND (b.expected_date IS NULL OR b.expected_date >= app.today())))
  AND (NOT ('late' = ANY ($3::text[])) OR (b.status = 'sent' AND b.receipt_status NOT IN ('full','not_required') AND b.expected_date < app.today()))
  AND ($6::text IS NULL
       OR ($6::text = 'supplier' AND strpos(lower(b.supplier_name), lower($7::text)) > 0)
       OR ($6::text = 'number' AND app._doc_number_matches('purchase_order', b.year, b.number, $7::text)))
               AND ($4::date IS NULL OR b.d >= $4::date)
               AND ($5::date IS NULL OR b.d <= $5::date)
          ),
          keyed AS (
            SELECT b.id, CASE $1::text WHEN 'status' THEN b.status
                   WHEN 'supplier' THEN b.supplier_id::text
                   WHEN 'item' THEN x.item_id::text
                   WHEN 'month' THEN to_char(b.d, 'YYYY-MM') WHEN 'year' THEN to_char(b.d, 'YYYY') END AS rk, CASE $1::text WHEN 'status' THEN b.status
                   WHEN 'supplier' THEN b.supplier_name
                   WHEN 'item' THEN it.name
                   WHEN 'month' THEN to_char(b.d, 'YYYY-MM') WHEN 'year' THEN to_char(b.d, 'YYYY') END AS rl,
                   CASE $2::text WHEN 'status' THEN b.status
                   WHEN 'supplier' THEN b.supplier_id::text
                   WHEN 'item' THEN x.item_id::text
                   WHEN 'month' THEN to_char(b.d, 'YYYY-MM') WHEN 'year' THEN to_char(b.d, 'YYYY') END AS ck, CASE $2::text WHEN 'status' THEN b.status
                   WHEN 'supplier' THEN b.supplier_name
                   WHEN 'item' THEN it.name
                   WHEN 'month' THEN to_char(b.d, 'YYYY-MM') WHEN 'year' THEN to_char(b.d, 'YYYY') END AS cl,
                   coalesce(x.line_total_centimes, 0) - coalesce(x.vat_centimes, 0) AS ht, coalesce(x.vat_centimes, 0) AS vat,
                   coalesce(x.line_total_centimes, 0) AS ttc, coalesce(x.ordered, 0) AS ordered, coalesce(x.received, 0) AS received
              FROM base b
              LEFT JOIN pol x ON x.po_id = b.id
              LEFT JOIN public.items it ON it.company_id = app.current_company_id() AND it.id = x.item_id
          ),
          cells AS (
            SELECT rk, rl, ck, cl, count(DISTINCT id)::int AS n, sum(ht)::bigint AS ht, sum(vat)::bigint AS vat, sum(ttc)::bigint AS ttc,
                   sum(ordered)::numeric(18,3)::text AS ordered, sum(received)::numeric(18,3)::text AS received
              FROM keyed GROUP BY rk, rl, ck, cl
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM cells) AS ncells,
                 (SELECT json_agg(json_build_object('rowKey', x.rk, 'rowLabel', x.rl, 'colKey', x.ck, 'colLabel', x.cl, 'count', x.n,
                                                    'htCentimes', x.ht, 'vatCentimes', x.vat, 'ttcCentimes', x.ttc,
                                                    'orderedQty', x.ordered, 'receivedQty', x.received)
                                  ORDER BY x.rl, x.rk, x.cl, x.ck)
                    FROM (SELECT * FROM cells ORDER BY rl, rk, cl, ck LIMIT 2000) x) AS list,
                 (SELECT json_build_object('count', count(DISTINCT id)::int, 'htCentimes', coalesce(sum(ht), 0)::bigint,
                                           'vatCentimes', coalesce(sum(vat), 0)::bigint, 'ttcCentimes', coalesce(sum(ttc), 0)::bigint,
                                           'orderedQty', coalesce(sum(ordered), 0)::numeric(18,3)::text,
                                           'receivedQty', coalesce(sum(received), 0)::numeric(18,3)::text)
                    FROM keyed) AS totals
            FROM g`,
    params: (i) => [i.rows, i.cols, i.filters, i.dateFrom, i.dateTo, i.search?.field ?? null, i.search?.text ?? null],
    guard: { permission: 'purchases.view' },
    map: (rows) =>
      ({
        cells: arr(col(rows, 'list')),
        truncated: Number(col(rows, 'ncells') ?? 0) > AGG_MAX_CELLS,
        totals: col(rows, 'totals'),
      }) as never,
  }),

  // A-5: day d in [$1, $2], filters + search as the list; at most 500 + truncated.
  registerOp(purchaseOrdersCalendar, {
    sql: `WITH g AS (SELECT app.require_permission('purchases.view') AS ok),
  rcv AS (
    SELECT rl.po_line_id, sum(rl.qty_base) AS qty, sum(k.returned) AS returned, sum(k.credited) AS credited,
           sum(greatest(k.returned - k.credited, 0)) AS reopened
      FROM public.receipt_lines rl
      JOIN public.receipts rc ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id
      CROSS JOIN LATERAL app.receipt_line_backs(rl.id) k
     WHERE rl.company_id = app.current_company_id() AND rl.po_line_id IS NOT NULL AND rc.status = 'posted'
     GROUP BY rl.po_line_id
  ),
  bld AS (
    SELECT rl.po_line_id, sum(coalesce(il.matched_qty_base, rl.qty_base)) AS qty
      FROM public.supplier_invoice_lines il
      JOIN public.supplier_invoices si ON si.company_id = il.company_id AND si.id = il.supplier_invoice_id
      JOIN public.receipt_lines rl ON rl.company_id = il.company_id AND rl.id = il.receipt_line_id
     WHERE il.company_id = app.current_company_id() AND rl.po_line_id IS NOT NULL AND si.status = 'confirmed'
     GROUP BY rl.po_line_id
  ),
  pol AS (
    SELECT l.purchase_order_id AS po_id, l.id, l.item_id, l.line_total_centimes, l.vat_centimes, l.qty_base AS ordered,
           coalesce(r.qty, 0) AS received, coalesce(sb.billed, b.qty, 0) AS billed,
           (l.service_label IS NOT NULL AND sb.po_service_line_id IS NULL) AS service_to_bill,
           coalesce(r.returned, 0) AS returned, coalesce(r.credited, 0) AS credited, coalesce(r.reopened, 0) AS reopened
      FROM public.purchase_order_lines l
      LEFT JOIN rcv r ON r.po_line_id = l.id
      LEFT JOIN bld b ON b.po_line_id = l.id
      LEFT JOIN app.po_service_billing() sb ON sb.po_service_line_id = l.id
     WHERE l.company_id = app.current_company_id()
  ),
  prog AS (
    SELECT po_id, sum(line_total_centimes)::bigint AS total, sum(vat_centimes)::bigint AS vat,
           bool_or(received - reopened > 0) AS any_rcv, bool_and(item_id IS NULL OR received - reopened >= ordered) AS all_rcv,
           bool_and(item_id IS NULL) AS services_only, bool_or(item_id IS NULL AND billed > 0) AS service_billed,
           bool_or(service_to_bill) AS service_to_bill,
           bool_or(received - returned > billed - credited) AS any_bill
      FROM pol GROUP BY po_id
  ),
  pos AS (
    SELECT o.id, o.number, o.year, o.status::text AS status, o.rfq_sent_at, o.order_date, o.expected_date, o.supplier_id, s.name AS supplier_name,
           o.supplier_ref, o.created_at, o.created_by, u.display_name AS buyer_name, coalesce(o.order_date, o.created_at::date) AS d,
           coalesce(p.total, 0)::bigint AS total, coalesce(p.vat, 0)::bigint AS vat,
           CASE WHEN p.services_only THEN 'not_required'
                WHEN p.all_rcv AND p.any_rcv THEN 'full'
                WHEN NOT coalesce(p.any_rcv, false) THEN 'nothing' ELSE 'partial' END AS receipt_status,
           CASE WHEN p.any_bill OR (p.service_to_bill AND o.status IN ('sent','closed')) THEN 'to_bill'
                WHEN p.any_rcv OR p.service_billed THEN 'fully_billed'
                ELSE 'nothing_to_bill' END AS billing_status
      FROM public.purchase_orders o
      JOIN public.suppliers s ON s.company_id = o.company_id AND s.id = o.supplier_id
      LEFT JOIN public.users u ON u.id = o.created_by
      LEFT JOIN prog p ON p.po_id = o.id
     WHERE o.company_id = app.current_company_id()
  ),
          base AS (
            SELECT b.* FROM pos b
             WHERE b.d BETWEEN $1::date AND $2::date AND (NOT ('mine' = ANY ($3::text[])) OR b.created_by = app.current_user_id())
  AND (CASE WHEN $3::text[] && ARRAY['draft', 'sent', 'closed', 'cancelled'] THEN b.status = ANY ($3::text[]) ELSE NOT (b.status = 'cancelled' AND false::boolean) END)
  AND (NOT ('to_receive' = ANY ($3::text[])) OR (b.status = 'sent' AND b.receipt_status NOT IN ('full','not_required')))
  AND (NOT ('to_bill' = ANY ($3::text[])) OR b.billing_status = 'to_bill')
  AND (NOT ('to_send' = ANY ($3::text[])) OR (b.status = 'draft' AND b.rfq_sent_at IS NULL))
  AND (NOT ('waiting' = ANY ($3::text[])) OR (b.status = 'sent' AND b.receipt_status NOT IN ('full','not_required') AND (b.expected_date IS NULL OR b.expected_date >= app.today())))
  AND (NOT ('late' = ANY ($3::text[])) OR (b.status = 'sent' AND b.receipt_status NOT IN ('full','not_required') AND b.expected_date < app.today()))
  AND ($4::text IS NULL
       OR ($4::text = 'supplier' AND strpos(lower(b.supplier_name), lower($5::text)) > 0)
       OR ($4::text = 'number' AND app._doc_number_matches('purchase_order', b.year, b.number, $5::text)))
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS n,
                 (SELECT json_agg(json_build_object('id', x.id, 'date', x.d, 'number', x.number, 'year', x.year,
                                                    'displayNumber', app._doc_display_number('purchase_order', x.year, x.number), 'status', x.status,
                                                    'supplierName', x.supplier_name, 'expectedDate', x.expected_date, 'ttcCentimes', x.total,
                                                    'receiptStatus', x.receipt_status, 'billingStatus', x.billing_status) ORDER BY x.d, x.id)
                    FROM (SELECT * FROM base ORDER BY d, id LIMIT 500) x) AS list
            FROM g`,
    params: (i) => [i.dateFrom, i.dateTo, i.filters, i.search?.field ?? null, i.search?.text ?? null],
    guard: { permission: 'purchases.view' },
    map: (rows) => ({ rows: arr(col(rows, 'list')), truncated: Number(col(rows, 'n') ?? 0) > 500 }) as never,
  }),

  // A-14: last lines of an item on sent / closed orders, newest first.
  registerOp(itemsPurchaseHistory, {
    sql: `WITH g AS (SELECT app.require_permission('purchases.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 coalesce((SELECT json_agg(json_build_object('purchaseOrderId', x.po_id, 'date', x.order_date, 'number', x.number, 'year', x.year,
                                                             'displayNumber', app._doc_display_number('purchase_order', x.year, x.number),
                                                             'status', x.status, 'supplierId', x.supplier_id, 'supplierName', x.supplier_name,
                                                             'unitId', x.unit_id, 'qty', x.qty::text, 'lineTotalCentimes', x.line_total_centimes,
                                                             'vatCentimes', x.vat_centimes,
                                                             'unitPriceHtCentimes', round((x.line_total_centimes - x.vat_centimes) / x.qty)::bigint)
                                           ORDER BY x.rn)
                             FROM (SELECT o.id AS po_id, o.order_date, o.number, o.year, o.status, o.supplier_id, s.name AS supplier_name,
                                          l.unit_id, l.qty, l.line_total_centimes, l.vat_centimes,
                                          row_number() OVER (ORDER BY o.order_date DESC, o.year DESC, o.number DESC, l.position) AS rn
                                     FROM public.purchase_order_lines l
                                     JOIN public.purchase_orders o ON o.company_id = l.company_id AND o.id = l.purchase_order_id
                                     JOIN public.suppliers s ON s.company_id = o.company_id AND s.id = o.supplier_id
                                    WHERE l.company_id = app.current_company_id() AND l.item_id = $1
                                      AND o.status IN ('sent', 'closed') AND ($2::uuid IS NULL OR o.supplier_id = $2::uuid)
                                    ORDER BY rn LIMIT $3::int) x), '[]'::json) AS list
            FROM g`,
    params: (i) => [i.itemId, i.supplierId, i.limit],
    guard: { permission: 'purchases.view' },
    map: (rows) => arr(col(rows, 'list')) as never,
  }),

  registerOp(receiptsSetAllocation, {
    sql: `SELECT app.set_draft_allocation_once($1::uuid, 'receipt', $2::uuid[], $3::integer[], $4::boolean)::text AS id`,
    params: (i) => [i.clientEventId, i.drafts.map(d => d.id), i.drafts.map(d => d.version), i.allocate],
    guard: { permission: 'purchases.manage' },
    map: idOf,
  }),
  // 1550 preserves legacy drafts unless the caller binds warehouse and date.
  registerOp(receiptsDraft, {
    sql: `SELECT app.draft_receipt_once($1, $2, $3, $4::jsonb, $5, $6::uuid, $7::date)::text AS id`,
    params: (i) => [i.clientEventId, i.supplierId, i.photoPath, linesJson(i.lines), i.purchaseOrderId, i.expectedLocationId ?? null, i.expectedDate ?? null],
    guard: { anyOf: ['purchases.draft', 'purchases.manage'] },
    map: idOf,
  }),
  registerOp(receiptsUpdate, {
    // W2-C S4 (0667): without costs.view the amounts are not read, so lines sent without them keep the saved ones
    // 1608: refused (draft_changed) when the draft is no longer the one the person read
    sql: `SELECT app.save_receipt_draft($1, $2, $3::jsonb, app._receipt_lines_keep_prices($2, $4::jsonb), $5::text) AS revision`,
    params: (i) => [i.clientEventId, i.receiptId, JSON.stringify(snakeKeys(i.header)), i.lines === null ? null : linesJson(i.lines), i.expectedRevision ?? null],
    guard: { permission: 'purchases.manage' },
    map: savedDraft,
  }),
  // 0732 (GA-03): confirmOver = the person's yes to an over-receipt ("Recevoir quand même"), else over_receipt_unconfirmed
  registerOp(receiptsPost, {
    sql: `SELECT app.post_receipt_checked_once($1, $2, $3::boolean, $4::text) AS number`,
    params: (i) => [i.clientEventId, i.receiptId, i.confirmOver, i.expectedRevision ?? null],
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

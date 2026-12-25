// Aggregates for V3 (quote views) and V7 (Analyse). One fixed statement each: the dimension enums
// pick a CASE branch, the sums are made here by the database, at most 2000 cells (truncated flag).
// quotes.aggregate / orders.aggregate: $1 rows dim, $2 cols dim, $3 filters, $4 from, $5 to, $6 search
// field, $7 search text. Filters + search: app._quote_list_match / app._order_list_match (0057), the
// same condition as quotes.list / orders.list and quotes.calendar, so cells and totals follow the list.
// With no status filter both aggregates leave cancelled documents out (p_hide_cancelled: quotes 0049,
// orders 0058); the lists and calendars pass false and show every status.
import { AGG_MAX_CELLS, invoicesAggregate, ordersAggregate, ordersCalendar, quotesAggregate, quotesCalendar, quotesMarginAnalysis } from '@erp/contract';
import { registerOp } from '../op-registry.js';

const col = (rows: Record<string, unknown>[], name: string): unknown => rows[0]?.[name] ?? null;
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const aggMap = (rows: Record<string, unknown>[]) =>
  ({
    cells: arr(col(rows, 'list')),
    truncated: Number(col(rows, 'ncells') ?? 0) > AGG_MAX_CELLS,
    totals: col(rows, 'totals'),
  }) as never;
const aggParams = (i: {
  rows: string;
  cols: string | null;
  filters: readonly string[];
  search: { field: string; text: string } | null;
  dateFrom: string | null;
  dateTo: string | null;
}) => [i.rows, i.cols, i.filters, i.dateFrom, i.dateTo, i.search?.field ?? null, i.search?.text ?? null];

export const ANALYSIS_ENTRIES = [
  registerOp(quotesAggregate, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS ok),
          base AS (
            SELECT q.status::text AS status, q.customer_id::text AS customer_id, c.name AS customer_name,
                   coalesce(q.quote_date, q.created_at::date) AS d, q.ht_centimes, q.vat_centimes, q.ttc_centimes
              FROM public.quotes q
              JOIN public.customers c ON c.company_id = q.company_id AND c.id = q.customer_id
             WHERE q.company_id = app.current_company_id()
               -- true: no status filter = every status but cancelled (0049 default of the aggregates).
               AND app._quote_list_match(q.status::text, q.created_by, q.year, q.number, c.name, $3::text[], $6::text, $7::text, true)
               AND ($4::date IS NULL OR coalesce(q.quote_date, q.created_at::date) >= $4::date)
               AND ($5::date IS NULL OR coalesce(q.quote_date, q.created_at::date) <= $5::date)
          ),
          keyed AS (
            SELECT CASE $1::text WHEN 'status' THEN b.status WHEN 'customer' THEN b.customer_id
                                 WHEN 'month' THEN to_char(b.d, 'YYYY-MM') ELSE to_char(b.d, 'YYYY') END AS rk,
                   CASE $1::text WHEN 'status' THEN b.status WHEN 'customer' THEN b.customer_name
                                 WHEN 'month' THEN to_char(b.d, 'YYYY-MM') ELSE to_char(b.d, 'YYYY') END AS rl,
                   CASE $2::text WHEN 'status' THEN b.status WHEN 'customer' THEN b.customer_id
                                 WHEN 'month' THEN to_char(b.d, 'YYYY-MM') WHEN 'year' THEN to_char(b.d, 'YYYY') END AS ck,
                   CASE $2::text WHEN 'status' THEN b.status WHEN 'customer' THEN b.customer_name
                                 WHEN 'month' THEN to_char(b.d, 'YYYY-MM') WHEN 'year' THEN to_char(b.d, 'YYYY') END AS cl,
                   b.ht_centimes, b.vat_centimes, b.ttc_centimes
              FROM base b
          ),
          cells AS (
            SELECT rk, rl, ck, cl, count(*)::int AS n, sum(ht_centimes)::bigint AS ht, sum(vat_centimes)::bigint AS vat,
                   sum(ttc_centimes)::bigint AS ttc
              FROM keyed GROUP BY rk, rl, ck, cl
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM cells) AS ncells,
                 (SELECT json_agg(json_build_object('rowKey', x.rk, 'rowLabel', x.rl, 'colKey', x.ck, 'colLabel', x.cl, 'count', x.n,
                                                    'htCentimes', x.ht, 'vatCentimes', x.vat, 'ttcCentimes', x.ttc)
                                  ORDER BY x.rl, x.rk, x.cl, x.ck)
                    FROM (SELECT * FROM cells ORDER BY rl, rk, cl, ck LIMIT 2000) x) AS list,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', coalesce(sum(ht_centimes), 0)::bigint,
                                           'vatCentimes', coalesce(sum(vat_centimes), 0)::bigint,
                                           'ttcCentimes', coalesce(sum(ttc_centimes), 0)::bigint)
                    FROM base) AS totals
            FROM g`,
    params: aggParams,
    guard: { permission: 'sales.view' },
    map: aggMap,
  }),

  // toInvoiceHtCentimes: same rule as orders.list (registry/sales.ts). notInvoicedHtCentimes (Accueil, BTP-008, GA-15, D3 / 0780):
  // open confirmed orders count ordered minus returned (posted bons de retour + posted credit notes with return to stock),
  // closed orders count net delivered, minus net posted invoiced (posted invoices minus all posted credit notes):
  // a credit note with return lowers both returned and invoiced (nothing new to invoice); a credit note without return
  // lowers invoiced only (re-opens for invoicing on both orders and Accueil).
  registerOp(ordersAggregate, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS ok),
          customers AS MATERIALIZED (SELECT id, name FROM public.customers WHERE company_id = app.current_company_id()),
          orders AS MATERIALIZED (
            SELECT o.id, o.status, o.customer_id, c.name AS customer_name, o.order_date, o.salesperson_user_id,
                   o.ht_centimes, o.vat_centimes, o.ttc_centimes
              FROM public.sales_orders o JOIN customers c ON c.id = o.customer_id
             WHERE o.company_id = app.current_company_id()
               AND ($4::date IS NULL OR o.order_date >= $4::date)
               AND ($5::date IS NULL OR o.order_date <= $5::date)
               -- Without a filter on the order itself and without a search, the shared condition only leaves the cancelled ones
               -- out: it is then not called for each order.
               AND CASE WHEN $6::text IS NULL AND NOT ($3::text[] && ARRAY['mine', 'open', 'closed', 'cancelled']) THEN o.status <> 'cancelled'
                        ELSE app._order_list_match(o.status::text, o.created_by, o.year, o.number, c.name, NULL, $3::text[], $6::text, $7::text, true) END
          ),
          policies AS MATERIALIZED (SELECT id, invoice_policy, item_type FROM public.items WHERE company_id = app.current_company_id()),
          picked AS MATERIALIZED (
            SELECT l.id, l.sales_order_id, l.ht_centimes, coalesce(l.qty_base, l.qty) AS ordered, o.status = 'closed' AS closed,
                   -- 1604: a service counts like a line without an item (never delivered), as app.order_line_invoicing
                   l.item_id IS NOT NULL AND it.item_type IS DISTINCT FROM 'service' AS is_item, it.invoice_policy
              FROM public.sales_order_lines l JOIN orders o ON o.id = l.sales_order_id
              LEFT JOIN policies it ON it.id = l.item_id
             WHERE l.company_id = app.current_company_id()
          ),
          documents AS MATERIALIZED (
            SELECT id, kind, status FROM public.invoices WHERE company_id = app.current_company_id()
              AND ((kind = 'invoice' AND status <> 'cancelled') OR (kind = 'credit_note' AND status = 'posted'))
          ),
          -- One read supplies the 0780 invoicing basis (including drafts), posted billing and returned credits.
          billed AS MATERIALIZED (
            SELECT x.sales_order_line_id AS id,
                   sum(coalesce(x.qty_base, x.qty)) FILTER (WHERE i.kind = 'invoice') AS invoiced,
                   sum(coalesce(x.qty_base, x.qty)) FILTER (WHERE i.kind = 'invoice' AND i.status = 'posted') AS posted,
                   sum(coalesce(x.qty_base, x.qty)) FILTER (WHERE i.kind = 'credit_note') AS credited,
                   sum(coalesce(x.qty_base, x.qty)) FILTER (WHERE i.kind = 'credit_note' AND x.return_to IS NOT NULL) AS returned
              FROM public.invoice_lines x JOIN documents i ON i.id = x.invoice_id
             WHERE x.company_id = app.current_company_id() AND x.sales_order_line_id IN (SELECT id FROM picked)
             GROUP BY x.sales_order_line_id
          ),
          -- The notes are read once, not once per line.
          notes AS MATERIALIZED (SELECT id, status FROM public.delivery_notes WHERE company_id = app.current_company_id()),
          deliveries AS MATERIALIZED (
            SELECT d.id, d.sales_order_line_id, d.qty_base, n.status
              FROM public.delivery_note_lines d JOIN notes n ON n.id = d.delivery_note_id
             WHERE d.company_id = app.current_company_id() AND d.sales_order_line_id IN (SELECT id FROM picked)
          ),
          shipped AS (SELECT sales_order_line_id AS id, sum(qty_base) AS qty FROM deliveries WHERE status = 'posted' GROUP BY sales_order_line_id),
          returns AS (
            SELECT d.sales_order_line_id AS id, sum(rl.qty_base) AS qty
              FROM public.delivery_return_lines rl JOIN public.delivery_returns r ON r.company_id = rl.company_id AND r.id = rl.delivery_return_id
              JOIN deliveries d ON d.id = rl.delivery_note_line_id
             WHERE rl.company_id = app.current_company_id() AND r.status = 'posted' GROUP BY d.sales_order_line_id
          ),
          quantities AS (
            SELECT p.*, coalesce(d.qty, 0) AS shipped, coalesce(r.qty, 0) + coalesce(b.returned, 0) AS returned,
                   coalesce(b.invoiced, 0) - coalesce(b.credited, 0) AS invoiced, coalesce(b.posted, 0) AS posted_invoiced,
                   coalesce(b.credited, 0) AS credited
              FROM picked p LEFT JOIN billed b ON b.id = p.id LEFT JOIN shipped d ON d.id = p.id LEFT JOIN returns r ON r.id = p.id
          ),
          lines AS (
            SELECT q.*, CASE WHEN is_item THEN greatest(shipped - returned, 0) END AS delivered,
                   greatest((CASE WHEN is_item AND (invoice_policy = 'delivery' OR closed) THEN shipped ELSE ordered END) - returned, 0) AS basis
              FROM quantities q
          ),
          progress AS (
            SELECT x.sales_order_id,
                   bool_or(greatest(x.basis - x.invoiced, 0) > 0) AS any_left,
                   bool_and(x.invoiced >= greatest(x.ordered - x.returned, 0)) AS all_done,
                   sum(greatest(x.basis - x.invoiced, 0)) AS qty_left,
                   sum(round(x.ht_centimes * greatest(x.basis - x.invoiced, 0) / x.ordered))::bigint AS ht_left,
                   -- GA-15 + 0780 (D3): same credit-note rule as order_line_invoicing: a credit note with return lowers
                   -- both returned (and delivered) and invoiced -> 0 new to invoice, without return lowers invoiced only -> re-opens.
                   sum(round(x.ht_centimes * greatest(
                     CASE WHEN x.closed AND x.is_item THEN coalesce(x.delivered, 0)
                          ELSE greatest(x.ordered - x.returned, 0) END
                     - greatest(x.posted_invoiced - x.credited, 0),
                     0) / x.ordered))::bigint AS ht_unbilled
              FROM lines x GROUP BY x.sales_order_id
          ),
          base AS (
            SELECT o.status::text AS status, o.customer_id::text AS customer_id, o.customer_name, o.order_date AS d,
                   o.salesperson_user_id::text AS salesperson_id, u.display_name AS salesperson_name,
                   o.ht_centimes, o.vat_centimes, o.ttc_centimes,
                   CASE WHEN o.status = 'cancelled' THEN 0 ELSE coalesce(p.ht_left, 0) END AS ht_left,
                   CASE WHEN o.status = 'cancelled' THEN 0 ELSE coalesce(p.ht_unbilled, 0) END AS ht_unbilled
              FROM orders o LEFT JOIN progress p ON p.sales_order_id = o.id
              LEFT JOIN public.users u ON u.id = o.salesperson_user_id
             WHERE NOT ('to_invoice' = ANY ($3::text[])) OR (o.status <> 'cancelled' AND coalesce(p.any_left, false))
          ),
          keyed AS (
            SELECT CASE $1::text WHEN 'status' THEN b.status WHEN 'customer' THEN b.customer_id WHEN 'salesperson' THEN b.salesperson_id
                                 WHEN 'month' THEN to_char(b.d, 'YYYY-MM') ELSE to_char(b.d, 'YYYY') END AS rk,
                   CASE $1::text WHEN 'status' THEN b.status WHEN 'customer' THEN b.customer_name WHEN 'salesperson' THEN b.salesperson_name
                                 WHEN 'month' THEN to_char(b.d, 'YYYY-MM') ELSE to_char(b.d, 'YYYY') END AS rl,
                   CASE $2::text WHEN 'status' THEN b.status WHEN 'customer' THEN b.customer_id WHEN 'salesperson' THEN b.salesperson_id
                                 WHEN 'month' THEN to_char(b.d, 'YYYY-MM') WHEN 'year' THEN to_char(b.d, 'YYYY') END AS ck,
                   CASE $2::text WHEN 'status' THEN b.status WHEN 'customer' THEN b.customer_name WHEN 'salesperson' THEN b.salesperson_name
                                 WHEN 'month' THEN to_char(b.d, 'YYYY-MM') WHEN 'year' THEN to_char(b.d, 'YYYY') END AS cl,
                   b.ht_centimes, b.vat_centimes, b.ttc_centimes, b.ht_left, b.ht_unbilled
              FROM base b
          ),
          cells AS (
            SELECT rk, rl, ck, cl, count(*)::int AS n, sum(ht_centimes)::bigint AS ht, sum(vat_centimes)::bigint AS vat,
                   sum(ttc_centimes)::bigint AS ttc, sum(ht_left)::bigint AS left_ht, sum(ht_unbilled)::bigint AS unbilled_ht
              FROM keyed GROUP BY rk, rl, ck, cl
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM cells) AS ncells,
                 (SELECT json_agg(json_build_object('rowKey', x.rk, 'rowLabel', x.rl, 'colKey', x.ck, 'colLabel', x.cl, 'count', x.n,
                                                    'htCentimes', x.ht, 'vatCentimes', x.vat, 'ttcCentimes', x.ttc,
                                                    'toInvoiceHtCentimes', x.left_ht, 'notInvoicedHtCentimes', x.unbilled_ht)
                                  ORDER BY x.rl, x.rk, x.cl, x.ck)
                    FROM (SELECT * FROM cells ORDER BY rl, rk, cl, ck LIMIT 2000) x) AS list,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', coalesce(sum(ht_centimes), 0)::bigint,
                                           'vatCentimes', coalesce(sum(vat_centimes), 0)::bigint,
                                           'ttcCentimes', coalesce(sum(ttc_centimes), 0)::bigint,
                                           'toInvoiceHtCentimes', coalesce(sum(ht_left), 0)::bigint,
                                           'notInvoicedHtCentimes', coalesce(sum(ht_unbilled), 0)::bigint)
                    FROM base) AS totals
            FROM g`,
    params: aggParams,
    guard: { permission: 'sales.view' },
    map: aggMap,
  }),

  // Invoices (C-51): the filters / search of invoices.list (registry/invoicing.ts), written out here
  // (no shared SQL function for invoices); no status filter = all but cancelled; credit notes
  // negative (sgn); openings left out. $1 rows, $2 cols, $3 filters, $4 from, $5 to, $6 / $7 search.
  registerOp(invoicesAggregate, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS ok),
          customers AS MATERIALIZED (SELECT id, name FROM public.customers WHERE company_id = app.current_company_id()),
          base AS (
            SELECT i.status::text AS status, i.customer_id::text AS customer_id, c.name AS customer_name,
                   coalesce(i.invoice_date, i.created_at::date) AS d,
                   CASE WHEN i.kind = 'credit_note' THEN -1 ELSE 1 END AS sgn, i.ht_centimes, i.vat_centimes, i.ttc_centimes
              FROM public.invoices i
              JOIN customers c ON c.id = i.customer_id
             WHERE i.company_id = app.current_company_id()
               AND i.kind IN ('invoice', 'credit_note')
               AND (NOT ('mine' = ANY ($3::text[])) OR i.created_by = app.current_user_id())
               AND (CASE WHEN $3::text[] && ARRAY['draft', 'posted', 'cancelled'] THEN i.status::text = ANY ($3::text[])
                         ELSE i.status <> 'cancelled' END)
               AND (NOT ($3::text[] && ARRAY['invoices', 'credit_notes'])
                    OR ('invoices' = ANY ($3::text[]) AND i.kind = 'invoice')
                    OR ('credit_notes' = ANY ($3::text[]) AND i.kind = 'credit_note'))
               AND ($6::text IS NULL
                    OR ($6::text = 'customer' AND strpos(lower(c.name), lower($7::text)) > 0)
                    OR ($6::text = 'number' AND (i.display_number = $7::text OR i.number::text = $7::text)))
               AND ($4::date IS NULL OR coalesce(i.invoice_date, i.created_at::date) >= $4::date)
               AND ($5::date IS NULL OR coalesce(i.invoice_date, i.created_at::date) <= $5::date)
          ),
          keyed AS (
            SELECT CASE $1::text WHEN 'status' THEN b.status WHEN 'customer' THEN b.customer_id
                                 WHEN 'month' THEN to_char(b.d, 'YYYY-MM') ELSE to_char(b.d, 'YYYY') END AS rk,
                   CASE $1::text WHEN 'status' THEN b.status WHEN 'customer' THEN b.customer_name
                                 WHEN 'month' THEN to_char(b.d, 'YYYY-MM') ELSE to_char(b.d, 'YYYY') END AS rl,
                   CASE $2::text WHEN 'status' THEN b.status WHEN 'customer' THEN b.customer_id
                                 WHEN 'month' THEN to_char(b.d, 'YYYY-MM') WHEN 'year' THEN to_char(b.d, 'YYYY') END AS ck,
                   CASE $2::text WHEN 'status' THEN b.status WHEN 'customer' THEN b.customer_name
                                 WHEN 'month' THEN to_char(b.d, 'YYYY-MM') WHEN 'year' THEN to_char(b.d, 'YYYY') END AS cl,
                   b.sgn * b.ht_centimes AS ht, b.sgn * b.vat_centimes AS vat, b.sgn * b.ttc_centimes AS ttc
              FROM base b
          ),
          cells AS (
            SELECT rk, rl, ck, cl, count(*)::int AS n, sum(ht)::bigint AS ht, sum(vat)::bigint AS vat, sum(ttc)::bigint AS ttc
              FROM keyed GROUP BY rk, rl, ck, cl
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM cells) AS ncells,
                 (SELECT json_agg(json_build_object('rowKey', x.rk, 'rowLabel', x.rl, 'colKey', x.ck, 'colLabel', x.cl, 'count', x.n,
                                                    'htCentimes', x.ht, 'vatCentimes', x.vat, 'ttcCentimes', x.ttc)
                                  ORDER BY x.rl, x.rk, x.cl, x.ck)
                    FROM (SELECT * FROM cells ORDER BY rl, rk, cl, ck LIMIT 2000) x) AS list,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', coalesce(sum(ht), 0)::bigint,
                                           'vatCentimes', coalesce(sum(vat), 0)::bigint, 'ttcCentimes', coalesce(sum(ttc), 0)::bigint)
                    FROM keyed) AS totals
            FROM g`,
    params: aggParams,
    guard: { permission: 'sales.view' },
    map: aggMap,
  }),

  registerOp(quotesCalendar, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS ok),
          base AS (
            SELECT q.id, coalesce(q.quote_date, q.created_at::date) AS d, q.number, q.year, q.status, c.name AS customer_name, q.ttc_centimes
              FROM public.quotes q
              JOIN public.customers c ON c.company_id = q.company_id AND c.id = q.customer_id
             WHERE q.company_id = app.current_company_id()
               AND coalesce(q.quote_date, q.created_at::date) BETWEEN $1::date AND $2::date
               -- false: every status by default, as quotes.list.
               AND app._quote_list_match(q.status::text, q.created_by, q.year, q.number, c.name, $3::text[], $4::text, $5::text, false)
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS n,
                 (SELECT json_agg(json_build_object('id', x.id, 'date', x.d, 'number', x.number,
                                                    'displayNumber', app._doc_display_number('quote', x.year, x.number), 'status', x.status,
                                                    'customerName', x.customer_name, 'ttcCentimes', x.ttc_centimes) ORDER BY x.d, x.id)
                    FROM (SELECT * FROM base ORDER BY d, id LIMIT 500) x) AS list
            FROM g`,
    params: (i) => [i.dateFrom, i.dateTo, i.filters, i.search?.field ?? null, i.search?.text ?? null],
    guard: { permission: 'sales.view' },
    map: (rows) => ({ rows: arr(col(rows, 'list')), truncated: Number(col(rows, 'n') ?? 0) > 500 }) as never,
  }),

  // Orders of a period for the calendar (verdict V4 §3): order date in [$1, $2]; filters + search =
  // app._order_list_match (0057), to_invoice and invoiceStatus with the orders.list rule (lines /
  // progress as in registry/sales.ts and orders.aggregate above). At most 500 rows + truncated.
  registerOp(ordersCalendar, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS ok),
          -- 0077: the per-line figures of app.order_line_invoicing (basis by the item invoice policy,
          -- posted credit notes only), the same as the ceiling on invoices.create / update / post.
          picked AS (
            SELECT l.id, l.ht_centimes
              FROM public.sales_order_lines l
             WHERE l.company_id = app.current_company_id()
               AND l.sales_order_id IN (
                     SELECT o.id FROM public.sales_orders o
                      WHERE o.company_id = app.current_company_id()
                        AND o.order_date BETWEEN $1::date AND $2::date
                        AND app._order_list_match(o.status::text, o.created_by, o.year, o.number, NULL, NULL, $3::text[], NULL, NULL, false))
          ),
          returned AS (
            SELECT r.id, sum(r.q) AS q
              FROM (
                SELECT d.sales_order_line_id AS id, rl.qty_base AS q
                  FROM public.delivery_return_lines rl
                  JOIN public.delivery_returns dr ON dr.company_id = rl.company_id AND dr.id = rl.delivery_return_id
                  JOIN public.delivery_note_lines d ON d.company_id = rl.company_id AND d.id = rl.delivery_note_line_id
                 WHERE rl.company_id = app.current_company_id() AND d.sales_order_line_id IN (SELECT p.id FROM picked p) AND dr.status = 'posted'
                UNION ALL
                SELECT x.sales_order_line_id AS id, coalesce(x.qty_base, x.qty) AS q
                  FROM public.invoice_lines x
                  JOIN public.invoices i ON i.company_id = x.company_id AND i.id = x.invoice_id
                 WHERE x.company_id = app.current_company_id() AND x.sales_order_line_id IN (SELECT p.id FROM picked p)
                   AND i.kind = 'credit_note' AND i.status = 'posted' AND x.return_to IS NOT NULL
              ) r
             GROUP BY r.id
          ),
          lines AS (
            SELECT f.sales_order_id, p.ht_centimes, f.ordered, f.basis, f.invoiced, coalesce(rt.q, 0) AS returned
              FROM app.order_line_invoicing(ARRAY(SELECT p.id FROM picked p)) f
              JOIN picked p ON p.id = f.order_line_id
              LEFT JOIN returned rt ON rt.id = f.order_line_id
          ),
          progress AS (
            SELECT x.sales_order_id,
                   bool_or(greatest(x.basis - x.invoiced, 0) > 0) AS any_left,
                   bool_and(x.invoiced >= greatest(x.ordered - x.returned, 0)) AS all_done
              FROM lines x GROUP BY x.sales_order_id
          ),
          base AS (
            SELECT o.id, o.order_date AS d, o.number, o.year, o.status, c.name AS customer_name, o.ttc_centimes,
                   CASE WHEN o.status = 'cancelled' THEN 'nothing_to_invoice'
                        WHEN coalesce(p.any_left, false) THEN 'to_invoice'
                        WHEN coalesce(p.all_done, false) THEN 'fully_invoiced'
                        ELSE 'nothing_to_invoice' END AS invoice_status
              FROM public.sales_orders o
              JOIN public.customers c ON c.company_id = o.company_id AND c.id = o.customer_id
              LEFT JOIN progress p ON p.sales_order_id = o.id
             WHERE o.company_id = app.current_company_id()
               AND o.order_date BETWEEN $1::date AND $2::date
               AND app._order_list_match(o.status::text, o.created_by, o.year, o.number, c.name, coalesce(p.any_left, false),
                                         $3::text[], $4::text, $5::text, false)
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS n,
                 (SELECT json_agg(json_build_object('id', x.id, 'date', x.d, 'number', x.number,
                                                    'displayNumber', app._doc_display_number('sales_order', x.year, x.number),
                                                    'status', x.status, 'customerName', x.customer_name, 'ttcCentimes', x.ttc_centimes,
                                                    'invoiceStatus', x.invoice_status) ORDER BY x.d, x.id)
                    FROM (SELECT * FROM base ORDER BY d, id LIMIT 500) x) AS list
            FROM g`,
    params: (i) => [i.dateFrom, i.dateTo, i.filters, i.search?.field ?? null, i.search?.text ?? null],
    guard: { permission: 'sales.view' },
    map: (rows) => ({ rows: arr(col(rows, 'list')), truncated: Number(col(rows, 'n') ?? 0) > 500 }) as never,
  }),

  // costs.view: the estimate cost is read only through app.quote_margin (definer, costs.view inside);
  // quotes without an estimate have none and are left out. One call per quote of the filter: fine for
  // the pilot's volumes, revisit with an aggregate function if it grows.
  registerOp(quotesMarginAnalysis, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS sv, app.require_permission('costs.view') AS cv),
          base AS (
            SELECT q.status::text AS status, q.customer_id::text AS customer_id, c.name AS customer_name,
                   coalesce(q.quote_date, q.created_at::date) AS d, q.ht_centimes, m.estimate_cost_centimes AS cost
              FROM public.quotes q
              JOIN public.customers c ON c.company_id = q.company_id AND c.id = q.customer_id
              CROSS JOIN LATERAL app.quote_margin(q.id) m
             WHERE q.company_id = app.current_company_id()
               AND m.estimate_cost_centimes IS NOT NULL
               AND app._quote_list_match(q.status::text, q.created_by, q.year, q.number, c.name, $2::text[], NULL, NULL, true)
               AND ($3::date IS NULL OR coalesce(q.quote_date, q.created_at::date) >= $3::date)
               AND ($4::date IS NULL OR coalesce(q.quote_date, q.created_at::date) <= $4::date)
          ),
          cells AS (
            SELECT CASE $1::text WHEN 'status' THEN b.status WHEN 'customer' THEN b.customer_id
                                 WHEN 'month' THEN to_char(b.d, 'YYYY-MM') ELSE to_char(b.d, 'YYYY') END AS rk,
                   CASE $1::text WHEN 'status' THEN b.status WHEN 'customer' THEN b.customer_name
                                 WHEN 'month' THEN to_char(b.d, 'YYYY-MM') ELSE to_char(b.d, 'YYYY') END AS rl,
                   count(*)::int AS n, sum(b.ht_centimes)::bigint AS ht, sum(b.cost)::bigint AS cost
              FROM base b GROUP BY 1, 2
          )
          SELECT (g.sv IS NULL AND g.cv IS NULL) AS checked,
                 (SELECT json_agg(json_build_object('rowKey', x.rk, 'rowLabel', x.rl, 'count', x.n, 'htCentimes', x.ht,
                                                    'costCentimes', x.cost, 'marginCentimes', x.ht - x.cost) ORDER BY x.rl, x.rk)
                    FROM (SELECT * FROM cells ORDER BY rl, rk LIMIT 2000) x) AS list
            FROM g`,
    params: (i) => [i.rows, i.filters, i.dateFrom, i.dateTo],
    guard: { permission: 'costs.view' },
    map: (rows) => ({ cells: arr(col(rows, 'list')) }) as never,
  }),
];

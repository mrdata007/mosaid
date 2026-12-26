// Sales (Plan 4b S1): quotes, orders, VAT rates and the invoice posting gates. Writes are one app.*
// call each (0028 / 0029 / 0035); every amount, number and date comes from the database.
// Reads return one row: the first column calls app.require_permission (forbidden_role for a role
// without the code), the data is JSON built by the statement under RLS.
// quotes.list: every ListQuery value is an enum of the contract, passed as a parameter and compared
// inside this one fixed statement (no SQL text from the client, no dynamic ORDER BY). The filter /
// search condition is app._quote_list_match / app._order_list_match (0057), shared with the calendar
// and the aggregates (registry/analysis.ts). activityState: one app.record_activity_states call per
// page (0057), never one per row.
import {
  invoicesCreate,
  invoicesCreateDeposit,
  invoicesMissingChecks,
  invoicesMissingMentions,
  invoicesNextNumber,
  invoicesPost,
  invoicesRequestCheck,
  invoicesUpdate,
  ordersCancel,
  ordersClose,
  ordersGet,
  ordersList,
  ordersLock,
  ordersUnlock,
  quotesAccept,
  quotesCancel,
  quotesConfirm,
  quotesCreate,
  quotesGet,
  quotesList,
  quotesRefuse,
  quotesSend,
  quotesUpdate,
  vatRates,
  vatSaveRate,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, int, ok, pageOf, savedDraft, snakeKeys, str, withRevision } from '../rows.js';

const col = (rows: Record<string, unknown>[], name: string): unknown => rows[0]?.[name] ?? null;
const listOf = (rows: Record<string, unknown>[]): unknown[] => (Array.isArray(rows[0]?.list) ? (rows[0]!.list as unknown[]) : []);
const linesJson = (lines: readonly Record<string, unknown>[]): string => JSON.stringify(lines.map((l) => snakeKeys(l)));

export const SALES_ENTRIES = [
  registerOp(vatRates, {
    sql: `SELECT (SELECT json_agg(json_build_object('rateBp', r.rate_bp, 'label', r.label, 'active', r.active) ORDER BY r.rate_bp)
                    FROM public.vat_rates r WHERE r.company_id = app.current_company_id()) AS list`,
    params: () => [],
    guard: 'member_no_shop',
    map: (rows) => listOf(rows) as never,
  }),
  // 0217: add a rate or change its label / active flag (company.edit, fresh PIN). No delete op.
  // 0653: app.save_vat_rate dispatches: create = "Nouveau" (app.create_vat_rate: vat_rate_exists, never renames);
  // else "Modifier" (app.set_vat_rate).
  registerOp(vatSaveRate, {
    sql: `SELECT app.save_vat_rate($1::integer, $2::text, $3::boolean, $4::boolean)::text AS id`,
    params: (i) => [i.rateBp, i.label, i.active, i.create],
    guard: { permission: 'company.edit' },
    map: idOf,
  }),

  // $1 filters text[], $2 groupBy, $3 search field, $4 search text, $5 sort field, $6 sort dir,
  // $7 offset, $8 limit.
  registerOp(quotesList, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS ok),
          base AS (
            SELECT q.id, q.number, q.year, q.status, q.quote_date, q.valid_until, q.customer_id, c.name AS customer_name,
                   q.ht_centimes, q.vat_centimes, q.ttc_centimes, q.created_at
              FROM public.quotes q
              JOIN public.customers c ON c.company_id = q.company_id AND c.id = q.customer_id
             WHERE q.company_id = app.current_company_id()
               -- filters + search: the one condition shared with quotes.calendar / quotes.aggregate (0057).
               AND app._quote_list_match(q.status::text, q.created_by, q.year, q.number, c.name, $1::text[], $3::text, $4::text, false)
               -- $9 / $10: open one group (the key of the chosen groupBy, a bound value).
               AND (NOT $9::boolean OR ($2::text IS NOT NULL
                    AND (CASE $2::text WHEN 'customer' THEN q.customer_id::text ELSE q.status::text END) IS NOT DISTINCT FROM $10::text))
          ),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'date' AND $6::text = 'asc' THEN coalesce(b.quote_date, b.created_at::date) END ASC,
                     CASE WHEN $5::text = 'date' AND $6::text = 'desc' THEN coalesce(b.quote_date, b.created_at::date) END DESC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN b.year END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN b.number END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN b.year END DESC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN b.number END DESC,
                     CASE WHEN $5::text = 'customer' AND $6::text = 'asc' THEN lower(b.customer_name) END ASC,
                     CASE WHEN $5::text = 'customer' AND $6::text = 'desc' THEN lower(b.customer_name) END DESC,
                     CASE WHEN $5::text = 'total' AND $6::text = 'asc' THEN b.ttc_centimes END ASC,
                     CASE WHEN $5::text = 'total' AND $6::text = 'desc' THEN b.ttc_centimes END DESC,
                     CASE WHEN $5::text = 'status' AND $6::text = 'asc' THEN b.status END ASC,
                     CASE WHEN $5::text = 'status' AND $6::text = 'desc' THEN b.status END DESC,
                     b.created_at DESC, b.id) AS rn
              FROM base b
          ),
          page AS MATERIALIZED (SELECT r.* FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int),
          -- The clock of the page: ONE call for all its ids (0057, sales.view checked inside, once).
          st AS MATERIALIZED (
            SELECT s.record_id, s.activity_state
              FROM app.record_activity_states('quote', (SELECT coalesce(array_agg(p.id), '{}'::uuid[]) FROM page p)) s
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', coalesce(sum(ht_centimes), 0)::bigint,
                                           'ttcCentimes', coalesce(sum(ttc_centimes), 0)::bigint) FROM base) AS totals,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'number', r.number, 'year', r.year, 'displayNumber', app._doc_display_number('quote', r.year, r.number),
                           'status', r.status, 'quoteDate', r.quote_date,
                           'validUntil', r.valid_until, 'customerId', r.customer_id, 'customerName', r.customer_name,
                           'htCentimes', r.ht_centimes, 'vatCentimes', r.vat_centimes, 'ttcCentimes', r.ttc_centimes,
                           'createdAt', r.created_at, 'activityState', coalesce(st.activity_state, 'none')) ORDER BY r.rn)
                    FROM page r LEFT JOIN st ON st.record_id = r.id) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.label, 'count', x.n, 'htCentimes', x.ht, 'ttcCentimes', x.ttc)
                                  ORDER BY x.label, x.key)
                    FROM (SELECT CASE $2::text WHEN 'customer' THEN b.customer_id::text ELSE b.status::text END AS key,
                                 CASE $2::text WHEN 'customer' THEN b.customer_name ELSE b.status::text END AS label,
                                 count(*)::int AS n, sum(b.ht_centimes)::bigint AS ht, sum(b.ttc_centimes)::bigint AS ttc
                            FROM base b WHERE $2::text IS NOT NULL
                           GROUP BY 1, 2) x) AS groups
            FROM g`,
    params: (i) => [
      i.filters, i.groupBy, i.search?.field ?? null, i.search?.text ?? null, i.sort.field, i.sort.dir, i.offset, i.limit,
      i.groupKey !== null, i.groupKey?.value ?? null,
    ],
    guard: { permission: 'sales.view' },
    map: pageOf,
  }),

  registerOp(quotesGet, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', q.id, 'number', q.number, 'year', q.year, 'displayNumber', app._doc_display_number('quote', q.year, q.number),
                           'status', q.status, 'quoteDate', q.quote_date,
                           'validUntil', q.valid_until, 'customerId', q.customer_id, 'customerName', c.name,
                           'htCentimes', q.ht_centimes, 'vatCentimes', q.vat_centimes, 'ttcCentimes', q.ttc_centimes,
                           'createdAt', q.created_at, 'pricesIncludeVat', q.prices_include_vat, 'projectId', q.project_id,
                           'orderId', (SELECT o.id FROM public.sales_orders o WHERE o.company_id = q.company_id AND o.quote_id = q.id),
                           'orderDisplayNumber', (SELECT app._doc_display_number('sales_order', o.year, o.number)
                                                    FROM public.sales_orders o WHERE o.company_id = q.company_id AND o.quote_id = q.id),
                           'cancelledAt', q.cancelled_at,
                           -- 0166 (GW3): the Vendeur, the rep source and submission
                           'salespersonUserId', q.salesperson_user_id,
                           'salespersonName', (SELECT u.display_name FROM public.users u WHERE u.id = q.salesperson_user_id),
                           'source', q.source, 'submittedAt', q.submitted_at,
                           'lines', coalesce((
                             SELECT json_agg(json_build_object(
                                      'quoteLineId', l.id, 'position', l.position, 'itemId', l.item_id, 'description', l.description, 'unitId', l.unit_id,
                                      'qty', l.qty::text, 'unitPriceCentimes', l.unit_price_centimes, 'vatRateBp', l.vat_rate_bp,
                                      'htCentimes', l.ht_centimes, 'vatCentimes', l.vat_centimes, 'ttcCentimes', l.ttc_centimes,
                                      'listPriceCentimes', l.list_price_centimes, 'discountBp', l.discount_bp, 'priceRuleId', l.price_rule_id,
                                      'priceSource', l.price_source)
                                    ORDER BY l.position)
                               FROM public.quote_lines l WHERE l.company_id = q.company_id AND l.quote_id = q.id), '[]'::json))::jsonb
                    || CASE WHEN $2::boolean THEN jsonb_build_object('confirmRevision', app.quote_confirm_revision(q.id)) ELSE '{}'::jsonb END
                    FROM public.quotes q
                    JOIN public.customers c ON c.company_id = q.company_id AND c.id = q.customer_id
                   WHERE q.company_id = app.current_company_id() AND q.id = $1) AS quote
                 , CASE WHEN $3::boolean THEN app.draft_revision('quote', $1) END AS revision
            FROM g`,
    params: (i) => [i.quoteId, i.withConfirmRevision ?? false, i.withRevision ?? false],
    guard: { permission: 'sales.view' },
    map: (rows) => withRevision(col(rows, 'quote'), rows) as never,
  }),

  registerOp(quotesCreate, {
    // 0223: one function; with a clientEventId a repeat returns the same quote, without (NULL) a plain create as before.
    sql: `SELECT app.create_quote_checked_once($5::uuid, $1, $2::jsonb, $3, $4::date, $6::boolean)::text AS id`,
    params: (i) => [i.customerId, linesJson(i.lines), i.projectId, i.validUntil, i.clientEventId ?? null, i.expectedPricesIncludeVat ?? null],
    guard: { permission: 'sales.manage' },
    map: idOf,
  }),
  registerOp(quotesUpdate, {
    // 1608: refused (draft_changed) when the draft is no longer the one the person read
    sql: `SELECT app.save_quote_draft($4::uuid, $1, $2::jsonb, $3::date, $5::text) AS revision`,
    params: (i) => [i.quoteId, i.lines ? linesJson(i.lines) : null, i.validUntil, i.clientEventId ?? null, i.expectedRevision ?? null],
    guard: { permission: 'sales.manage' },
    map: savedDraft,
  }),
  registerOp(quotesSend, {
    sql: `SELECT app.send_quote_checked($1, $2::text) AS number`,
    params: (i) => [i.quoteId, i.expectedRevision ?? null],
    guard: { permission: 'sales.manage' },
    map: (rows) => ({ number: int(col(rows, 'number')) }),
  }),
  registerOp(quotesAccept, {
    sql: `SELECT app.accept_quote($1)::text AS order_id`,
    params: (i) => [i.quoteId],
    guard: { permission: 'sales.manage' },
    map: (rows) => ({ orderId: str(col(rows, 'order_id')) }),
  }),
  // One function = one transaction: send (draft only) then accept (0049).
  registerOp(quotesConfirm, {
    sql: `SELECT app.confirm_quote_checked_once($1::uuid, $2, $3::text)::text AS order_id`,
    params: (i) => [i.clientEventId ?? null, i.quoteId, i.expectedRevision ?? null],
    guard: { permission: 'sales.manage' },
    map: (rows) => ({ orderId: str(col(rows, 'order_id')) }),
  }),
  registerOp(quotesCancel, {
    sql: `SELECT app.cancel_quote($1, $2::boolean) AS done`,
    params: (i) => [i.quoteId, i.draftOnly ?? false],
    guard: { permission: 'sales.manage' },
    map: ok,
  }),
  registerOp(quotesRefuse, {
    sql: `SELECT app.refuse_quote($1) AS done`,
    params: (i) => [i.quoteId],
    guard: { permission: 'sales.manage' },
    map: ok,
  }),

  // Invoice status of an order (V-08 "Commandes à facturer"), from existing data only, the same
  // quantities as app.order_progress / app._order_line_delivered / app._order_line_invoiced (0028,
  // 0029, quantities only): per line (app.order_line_invoicing, 0077), invoiced = invoices that are
  // not cancelled, drafts included (Fable, W12a review: a draft already made from the order is not
  // "to invoice" again; app.order_progress in the database stays posted-only), minus POSTED credit
  // notes (base unit for items); basis by the item's invoice policy: delivered on posted notes for
  // 'delivery', the ordered quantity for 'order' and for a service line;
  // left = max(basis - invoiced, 0). Order: cancelled -> nothing_to_invoice; some line left > 0 ->
  // to_invoice; every line invoiced >= ordered -> fully_invoiced; else nothing_to_invoice (goods not
  // delivered yet). HT left = line HT x left / ordered, rounded, summed. Only the lines of the orders
  // the status / 'mine' filters keep are read.
  // Same parameters as quotes.list.
  registerOp(ordersList, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS ok),
          -- 0077: the per-line figures of app.order_line_invoicing (basis by the item invoice policy,
          -- posted credit notes only), the same as the ceiling on invoices.create / update / post.
          picked AS (
            SELECT l.id, l.ht_centimes
              FROM public.sales_order_lines l
             WHERE l.company_id = (SELECT app.current_company_id())
               AND l.sales_order_id IN (
                     SELECT o.id FROM public.sales_orders o
                      WHERE o.company_id = (SELECT app.current_company_id())
                        -- pre-filter (superset): to_invoice and search are applied in base. 'mine' and the status as in
                        -- app._order_list_match, written here: called for each order, it took most of the time of the list.
                        AND (NOT ('mine' = ANY ($1::text[])) OR o.created_by = (SELECT app.current_user_id()))
                        AND (NOT ($1::text[] && ARRAY['open', 'closed', 'cancelled']) OR o.status::text = ANY ($1::text[])))
          ),
          -- 0780: goods returned by posted bons de retour or posted credit notes with return to stock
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
                   bool_and(x.invoiced >= greatest(x.ordered - x.returned, 0)) AS all_done,
                   sum(greatest(x.basis - x.invoiced, 0)) AS qty_left,
                   sum(round(x.ht_centimes * greatest(x.basis - x.invoiced, 0) / x.ordered))::bigint AS ht_left
              FROM lines x GROUP BY x.sales_order_id
          ),
          base AS (
            SELECT o.id, o.number, o.year, o.status, o.order_date, o.customer_id, c.name AS customer_name, o.quote_id,
                   o.ht_centimes, o.vat_centimes, o.ttc_centimes, o.created_at,
                   CASE WHEN o.status = 'cancelled' THEN 'nothing_to_invoice'
                        WHEN coalesce(p.any_left, false) THEN 'to_invoice'
                        WHEN coalesce(p.all_done, false) THEN 'fully_invoiced'
                        ELSE 'nothing_to_invoice' END AS invoice_status,
                   coalesce(p.qty_left, 0) AS qty_left, coalesce(p.ht_left, 0) AS ht_left
              FROM public.sales_orders o
              JOIN public.customers c ON c.company_id = o.company_id AND c.id = o.customer_id
              LEFT JOIN progress p ON p.sales_order_id = o.id
             WHERE o.company_id = (SELECT app.current_company_id())
               -- filters + search: the one condition shared with orders.aggregate (0057).
               -- Without a search it is written here with the same answers, not called for each order.
               AND CASE WHEN $3::text IS NULL
                        THEN (NOT ('mine' = ANY ($1::text[])) OR o.created_by = (SELECT app.current_user_id()))
                             AND (NOT ($1::text[] && ARRAY['open', 'closed', 'cancelled']) OR o.status::text = ANY ($1::text[]))
                             AND (NOT ('to_invoice' = ANY ($1::text[])) OR (o.status <> 'cancelled' AND coalesce(p.any_left, false)))
                        ELSE app._order_list_match(o.status::text, o.created_by, o.year, o.number, c.name, coalesce(p.any_left, false),
                                                   $1::text[], $3::text, $4::text, false) END
               AND (NOT $9::boolean OR ($2::text IS NOT NULL
                    AND (CASE $2::text WHEN 'customer' THEN o.customer_id::text ELSE o.status::text END) IS NOT DISTINCT FROM $10::text))
          ),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'date' AND $6::text = 'asc' THEN b.order_date END ASC,
                     CASE WHEN $5::text = 'date' AND $6::text = 'desc' THEN b.order_date END DESC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN b.year END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN b.number END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN b.year END DESC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN b.number END DESC,
                     CASE WHEN $5::text = 'customer' AND $6::text = 'asc' THEN lower(b.customer_name) END ASC,
                     CASE WHEN $5::text = 'customer' AND $6::text = 'desc' THEN lower(b.customer_name) END DESC,
                     CASE WHEN $5::text = 'total' AND $6::text = 'asc' THEN b.ttc_centimes END ASC,
                     CASE WHEN $5::text = 'total' AND $6::text = 'desc' THEN b.ttc_centimes END DESC,
                     CASE WHEN $5::text = 'status' AND $6::text = 'asc' THEN b.status END ASC,
                     CASE WHEN $5::text = 'status' AND $6::text = 'desc' THEN b.status END DESC,
                     b.year DESC, b.number DESC, b.id) AS rn
              FROM base b
          ),
          page AS MATERIALIZED (SELECT r.* FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int),
          st AS MATERIALIZED (
            SELECT s.record_id, s.activity_state
              FROM app.record_activity_states('sales_order', (SELECT coalesce(array_agg(p.id), '{}'::uuid[]) FROM page p)) s
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', coalesce(sum(ht_centimes), 0)::bigint,
                                           'ttcCentimes', coalesce(sum(ttc_centimes), 0)::bigint) FROM base) AS totals,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'number', r.number, 'year', r.year, 'displayNumber', app._doc_display_number('sales_order', r.year, r.number),
                           'status', r.status, 'orderDate', r.order_date,
                           'customerId', r.customer_id, 'customerName', r.customer_name, 'quoteId', r.quote_id,
                           'htCentimes', r.ht_centimes, 'vatCentimes', r.vat_centimes, 'ttcCentimes', r.ttc_centimes,
                           'invoiceStatus', r.invoice_status, 'toInvoiceQty', r.qty_left::numeric(14,3)::text,
                           'toInvoiceHtCentimes', r.ht_left, 'activityState', coalesce(st.activity_state, 'none')) ORDER BY r.rn)
                    FROM page r LEFT JOIN st ON st.record_id = r.id) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.label, 'count', x.n, 'htCentimes', x.ht, 'ttcCentimes', x.ttc)
                                  ORDER BY x.label, x.key)
                    FROM (SELECT CASE $2::text WHEN 'customer' THEN b.customer_id::text ELSE b.status::text END AS key,
                                 CASE $2::text WHEN 'customer' THEN b.customer_name ELSE b.status::text END AS label,
                                 count(*)::int AS n, sum(b.ht_centimes)::bigint AS ht, sum(b.ttc_centimes)::bigint AS ttc
                            FROM base b WHERE $2::text IS NOT NULL
                           GROUP BY 1, 2) x) AS groups
            FROM g`,
    params: (i) => [
      i.filters, i.groupBy, i.search?.field ?? null, i.search?.text ?? null, i.sort.field, i.sort.dir, i.offset, i.limit,
      i.groupKey !== null, i.groupKey?.value ?? null,
    ],
    guard: { permission: 'sales.view' },
    map: pageOf,
  }),

  // One order: the same per-line rule as orders.list (app.order_line_invoicing, 0077: basis =
  // delivered on posted notes for an item with policy 'delivery', ordered for 'order' and for a
  // service line; invoiced = live invoices minus POSTED credit notes; left = max(basis - invoiced, 0))
  // and the same invoice status. Its delivery notes / invoices: linked by
  // the header or by a line.
  registerOp(ordersGet, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS ok),
          o AS (
            SELECT o.*, c.name AS customer_name FROM public.sales_orders o
              JOIN public.customers c ON c.company_id = o.company_id AND c.id = o.customer_id
             WHERE o.company_id = app.current_company_id() AND o.id = $1
          ),
          -- 1570: the order's deposit figures, one call (only when the order is found: the function answers not_found)
          dep AS (
            SELECT t.* FROM o CROSS JOIN LATERAL app.order_deposit_totals(o.id) t
          ),
          -- 0780: goods returned by posted bons de retour or posted credit notes with return to stock
          returned AS (
            SELECT r.id, sum(r.q) AS q
              FROM (
                SELECT d.sales_order_line_id AS id, rl.qty_base AS q
                  FROM public.delivery_return_lines rl
                  JOIN public.delivery_returns dr ON dr.company_id = rl.company_id AND dr.id = rl.delivery_return_id
                  JOIN public.delivery_note_lines d ON d.company_id = rl.company_id AND d.id = rl.delivery_note_line_id
                  JOIN public.sales_order_lines sol ON sol.company_id = d.company_id AND sol.id = d.sales_order_line_id
                  JOIN o ON o.id = sol.sales_order_id
                 WHERE rl.company_id = app.current_company_id() AND dr.status = 'posted'
                UNION ALL
                SELECT x.sales_order_line_id AS id, coalesce(x.qty_base, x.qty) AS q
                  FROM public.invoice_lines x
                  JOIN public.invoices i ON i.company_id = x.company_id AND i.id = x.invoice_id
                  JOIN public.sales_order_lines sol ON sol.company_id = x.company_id AND sol.id = x.sales_order_line_id
                  JOIN o ON o.id = sol.sales_order_id
                 WHERE x.company_id = app.current_company_id()
                   AND i.kind = 'credit_note' AND i.status = 'posted' AND x.return_to IS NOT NULL
              ) r
             GROUP BY r.id
          ),
          -- 0077 / 0780: app.order_line_invoicing (basis by the item invoice policy, posted credit notes with return lower delivered & basis).
          lines AS (
            SELECT l.*, f.ordered, f.invoice_policy, f.delivered, f.invoiced, f.basis, coalesce(rt.q, 0) AS returned,
                   coalesce(a.allocated, 0) AS allocated,
                   CASE WHEN l.qty_base IS NULL OR l.qty_base = 0 THEN 1::numeric ELSE l.qty / l.qty_base END AS to_line
              FROM public.sales_order_lines l JOIN o ON o.id = l.sales_order_id
              JOIN app.order_line_invoicing(ARRAY(SELECT x.id FROM public.sales_order_lines x JOIN o ON o.id = x.sales_order_id
                                                   WHERE x.company_id = app.current_company_id())) f ON f.order_line_id = l.id
              LEFT JOIN returned rt ON rt.id = l.id
               LEFT JOIN (SELECT order_line_id, sum(allocated) AS allocated
                            FROM app.draft_order_allocations('delivery', $1)
                           GROUP BY order_line_id) a ON a.order_line_id = l.id
             WHERE l.company_id = app.current_company_id()
          ),
          p AS (
            SELECT bool_or(greatest(x.basis - x.invoiced, 0) > 0) AS any_left,
                   bool_and(x.invoiced >= greatest(x.ordered - x.returned, 0)) AS all_done,
                   coalesce(sum(greatest(x.basis - x.invoiced, 0)), 0) AS qty_left,
                   coalesce(sum(round(x.ht_centimes * greatest(x.basis - x.invoiced, 0) / x.ordered)), 0)::bigint AS ht_left
              FROM lines x
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', o.id, 'number', o.number, 'year', o.year,
                           'displayNumber', app._doc_display_number('sales_order', o.year, o.number),
                           'status', o.status, 'orderDate', o.order_date, 'customerId', o.customer_id, 'customerName', o.customer_name,
                           'quoteId', o.quote_id, 'locked', o.locked,
                           'pricesIncludeVat', o.prices_include_vat,
                           'quoteDisplayNumber', (SELECT app._doc_display_number('quote', q.year, q.number) FROM public.quotes q
                                                   WHERE q.company_id = o.company_id AND q.id = o.quote_id),
                           'projectId', o.project_id, 'createdAt', o.created_at,
                           -- 0166 (GW3): the Vendeur
                           'salespersonUserId', o.salesperson_user_id,
                           'salespersonName', (SELECT u.display_name FROM public.users u WHERE u.id = o.salesperson_user_id),
                           'htCentimes', o.ht_centimes, 'vatCentimes', o.vat_centimes, 'ttcCentimes', o.ttc_centimes,
                           'invoiceStatus', CASE WHEN o.status = 'cancelled' THEN 'nothing_to_invoice'
                                                 WHEN coalesce(p.any_left, false) THEN 'to_invoice'
                                                 WHEN coalesce(p.all_done, false) THEN 'fully_invoiced'
                                                 ELSE 'nothing_to_invoice' END,
                           'toInvoiceQty', p.qty_left::numeric(14,3)::text, 'toInvoiceHtCentimes', p.ht_left,
                           -- 1570: what the next final invoice deducts (app.order_deposit_totals: posted deposits minus
                           -- draft and posted deductions, credited deductions given back)
                           'depositsAvailableCentimes', coalesce(dep.available_ttc_centimes, 0),
                           'depositsLiveCentimes', coalesce(dep.deposits_ttc_centimes, 0),
                           'depositRoomCentimes', coalesce(dep.max_new_deposit_ttc_centimes, 0),
                           'lines', coalesce((
                             SELECT json_agg(json_build_object(
                                      'orderLineId', l.id, 'position', l.position, 'itemId', l.item_id, 'description', l.description, 'unitId', l.unit_id,
                                      'qty', l.qty::text, 'unitPriceCentimes', l.unit_price_centimes, 'vatRateBp', l.vat_rate_bp,
                                      'htCentimes', l.ht_centimes, 'vatCentimes', l.vat_centimes, 'ttcCentimes', l.ttc_centimes,
                                      'listPriceCentimes', l.list_price_centimes, 'discountBp', l.discount_bp, 'priceRuleId', l.price_rule_id,
                                      'priceSource', l.price_source,
                                      'factorToBase', CASE WHEN l.item_id IS NOT NULL THEN coalesce((
                                        SELECT c.factor_to_base::text FROM public.item_unit_conversions c
                                         WHERE c.company_id = l.company_id AND c.item_id = l.item_id AND c.unit_id = l.unit_id
                                      ), '1') END,
                                      'orderedQty', l.ordered::numeric(14,3)::text, 'invoicePolicy', l.invoice_policy,
                                      'deliveredQty', l.delivered::numeric(14,3)::text,
                                      'invoicedQty', l.invoiced::numeric(14,3)::text,
                                      'toInvoiceQty', greatest(l.basis - l.invoiced, 0)::numeric(14,3)::text,
                                      -- Line unit (verdict V4 doubt a): base figure x qty / qty_base, 3 decimals,
                                      -- the base figure itself when the line has no base quantity.
                                      'deliveredLineQty', round(l.delivered * l.to_line, 3)::numeric(14,3)::text,
                                      'availableLineQty', CASE WHEN l.delivered IS NOT NULL THEN
                                        round(greatest(l.ordered - l.delivered - l.returned - l.allocated, 0) * l.to_line, 3)::numeric(14,3)::text END,
                                      'invoicedLineQty', round(l.invoiced * l.to_line, 3)::numeric(14,3)::text,
                                      'toInvoiceLineQty',
                                        round(greatest(l.basis - l.invoiced, 0) * l.to_line, 3)::numeric(14,3)::text,
                                      'returnedLineQty', round(l.returned * l.to_line, 3)::numeric(14,3)::text)
                                    ORDER BY l.position)
                               FROM lines l), '[]'::json),
                           'deliveries', coalesce((
                             SELECT json_agg(json_build_object('id', d.id, 'displayNumber', app._doc_display_number('delivery_note', d.year, d.number),
                                                               'status', d.status) ORDER BY d.created_at, d.id)
                               FROM public.delivery_notes d
                              WHERE d.company_id = o.company_id
                                AND (d.sales_order_id = o.id OR EXISTS (
                                       SELECT 1 FROM public.delivery_note_lines dl JOIN lines l ON l.id = dl.sales_order_line_id
                                        WHERE dl.company_id = d.company_id AND dl.delivery_note_id = d.id))), '[]'::json),
                           'invoices', coalesce((
                             SELECT json_agg(json_build_object('id', i.id, 'kind', i.kind, 'displayNumber', i.display_number, 'status', i.status,
                                                               'isDeposit', i.is_deposit)
                                             ORDER BY i.created_at, i.id)
                               FROM public.invoices i
                              WHERE i.company_id = o.company_id AND i.kind IN ('invoice', 'credit_note')
                                AND (i.sales_order_id = o.id OR EXISTS (
                                       SELECT 1 FROM public.invoice_lines il JOIN lines l ON l.id = il.sales_order_line_id
                                        WHERE il.company_id = i.company_id AND il.invoice_id = i.id))), '[]'::json))
                    FROM o CROSS JOIN p LEFT JOIN dep ON true) AS order_row
            FROM g`,
    params: (i) => [i.orderId],
    guard: { permission: 'sales.view' },
    map: (rows) => col(rows, 'order_row') as never,
  }),

  // Annuler / Clôturer an order (verdict V4 §4; close is not the lock, 0059): one app.* call each (0028 / 0029); no PIN, no
  // clientEventId (no money or stock moves; one way; a second call answers invalid_transition).
  registerOp(ordersCancel, {
    sql: `SELECT app.cancel_sales_order($1) AS done`,
    params: (i) => [i.orderId],
    guard: { permission: 'sales.manage' },
    map: ok,
  }),
  registerOp(ordersClose, {
    sql: `SELECT app.close_sales_order($1) AS done`,
    params: (i) => [i.orderId],
    guard: { permission: 'sales.manage' },
    map: ok,
  }),
  // Verrouiller / Déverrouiller (0059): one column beside the status; same rules as cancel (no PIN,
  // no clientEventId; a second call answers invalid_transition).
  registerOp(ordersLock, {
    sql: `SELECT app.lock_sales_order($1) AS done`,
    params: (i) => [i.orderId],
    guard: { permission: 'sales.manage' },
    map: ok,
  }),
  registerOp(ordersUnlock, {
    sql: `SELECT app.unlock_sales_order($1) AS done`,
    params: (i) => [i.orderId],
    guard: { permission: 'sales.manage' },
    map: ok,
  }),

  registerOp(invoicesCreate, {
    // 0074: replay-safe (same event + same content -> the same draft).
    // 1627: with a project, filed in it from the start.
    sql: `SELECT app.create_project_invoice_once($1, $2, $3::jsonb, $4::date, $5::date, $6, $7::boolean, $8)::text AS id`,
    params: (i) => [i.clientEventId, i.customerId, linesJson(i.lines), i.invoiceDate, i.dueDate, i.salesOrderId, i.expectedPricesIncludeVat ?? null, i.projectId ?? null],
    guard: { permission: 'sales.manage' },
    map: idOf,
  }),
  // 1570: a draft facture d'acompte on one open order (replay-safe like invoices.create). The mode's figure only;
  // the other one is null (the contract refuses both or neither). The amounts, VAT split and ceiling are the database's.
  registerOp(invoicesCreateDeposit, {
    sql: `SELECT app.create_deposit_invoice_once($1, $2, $3, $4::integer, $5::bigint, $6::date)::text AS id`,
    params: (i) => [
      i.clientEventId,
      i.salesOrderId,
      i.mode,
      i.mode === 'percent' ? (i.percentBp ?? null) : null,
      i.mode === 'amount' ? (i.amountTtcCentimes ?? null) : null,
      i.invoiceDate,
    ],
    guard: { permission: 'sales.manage' },
    map: (rows) => ({ invoiceId: str(col(rows, 'id')) }),
  }),
  // 0076: app.update_invoice_draft = app.update_invoice + the order's to-invoice ceiling
  // (over_invoiced). Only the header keys sent are passed (absent = unchanged, null = cleared).
  registerOp(invoicesUpdate, {
    // 1608: refused (draft_changed) when the draft is no longer the one the person read
    sql: `SELECT app.save_invoice_draft($5::uuid, $1, $2::jsonb, $3::jsonb, $4::jsonb, $6::text) AS revision`,
    params: (i) => [
      i.invoiceId,
      JSON.stringify(snakeKeys({ invoiceDate: i.invoiceDate, dueDate: i.dueDate, paymentTermsText: i.paymentTermsText })),
      i.lines === undefined ? null : linesJson(i.lines),
      i.vatExemptions ? JSON.stringify(i.vatExemptions.map(snakeKeys)) : null,
      i.clientEventId ?? null,
      i.expectedRevision ?? null,
    ],
    guard: { permission: 'sales.manage' },
    map: savedDraft,
  }),
  registerOp(invoicesRequestCheck, {
    sql: `SELECT app.request_invoice_check($1)::text AS check_id`,
    params: (i) => [i.invoiceId],
    guard: { permission: 'sales.manage' },
    map: (rows) => ({ checkId: str(col(rows, 'check_id')) }),
  }),
  // 0654: the missing legal mentions as rule keys (seller.* / buyer.* / document.*), sales.view inside.
  registerOp(invoicesMissingChecks, {
    sql: `SELECT app.invoice_missing_checks($1) AS checks`,
    params: (i) => [i.invoiceId],
    guard: { permission: 'sales.view' },
    map: (rows) => col(rows, 'checks') as never,
  }),
  registerOp(invoicesMissingMentions, {
    sql: `SELECT to_json(app.invoice_missing_mentions($1)) AS missing`,
    params: (i) => [i.invoiceId],
    guard: { permission: 'sales.view' },
    map: (rows) => ({ missing: Array.isArray(col(rows, 'missing')) ? (col(rows, 'missing') as string[]) : [] }),
  }),
  // 0946 (FW1): the printed number a draft would get if confirmed now (a read: no lock), sales.post inside.
  registerOp(invoicesNextNumber, {
    sql: `SELECT app.invoice_next_number($1) AS display_number`,
    params: (i) => [i.invoiceId],
    guard: { permission: 'sales.post' },
    map: (rows) => {
      const n = col(rows, 'display_number');
      return { displayNumber: typeof n === 'string' ? n : null };
    },
  }),
  registerOp(invoicesPost, {
    sql: `SELECT app.post_invoice_checked($1, $2, $3::jsonb, $4::text) AS number`,
    params: (i) => [i.invoiceId, i.deliverLocationId, i.vatExemptions ? JSON.stringify(i.vatExemptions.map(snakeKeys)) : null, i.expectedRevision ?? null],
    guard: { permission: 'sales.post' },
    map: (rows) => ({ number: int(col(rows, 'number')) }),
  }),
];

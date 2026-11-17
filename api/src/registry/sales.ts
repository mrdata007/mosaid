// Sales (Plan 4b S1): quotes, orders, VAT rates and the invoice posting gates. Writes are one app.*
// call each (0028 / 0029 / 0035); every amount, number and date comes from the database.
// Reads return one row: the first column calls app.require_permission (forbidden_role for a role
// without the code), the data is JSON built by the statement under RLS.
// quotes.list: every ListQuery value is an enum of the contract, passed as a parameter and compared
// inside this one fixed statement (no SQL text from the client, no dynamic ORDER BY).
import {
  invoicesCreate,
  invoicesPost,
  invoicesRequestCheck,
  ordersList,
  quotesAccept,
  quotesCreate,
  quotesGet,
  quotesList,
  quotesRefuse,
  quotesSend,
  quotesUpdate,
  vatRates,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, int, ok, pageOf, snakeKeys, str } from '../rows.js';

const col = (rows: Record<string, unknown>[], name: string): unknown => rows[0]?.[name] ?? null;
const listOf = (rows: Record<string, unknown>[]): unknown[] => (Array.isArray(rows[0]?.list) ? (rows[0]!.list as unknown[]) : []);
const linesJson = (lines: readonly Record<string, unknown>[]): string => JSON.stringify(lines.map((l) => snakeKeys(l)));

export const SALES_ENTRIES = [
  registerOp(vatRates, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_agg(json_build_object('rateBp', r.rate_bp, 'label', r.label, 'active', r.active) ORDER BY r.rate_bp)
                    FROM public.vat_rates r WHERE r.company_id = app.current_company_id()) AS list
            FROM g`,
    params: () => [],
    guard: { permission: 'sales.view' },
    map: (rows) => listOf(rows) as never,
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
               AND (NOT ('mine' = ANY ($1::text[])) OR q.created_by = app.current_user_id())
               AND (NOT ($1::text[] && ARRAY['draft', 'sent', 'accepted', 'refused', 'expired']) OR q.status::text = ANY ($1::text[]))
               AND ($3::text IS NULL
                    OR ($3::text = 'customer' AND strpos(lower(c.name), lower($4::text)) > 0)
                    OR ($3::text = 'number' AND q.number::text = $4::text))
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
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'number', r.number, 'year', r.year, 'status', r.status, 'quoteDate', r.quote_date,
                           'validUntil', r.valid_until, 'customerId', r.customer_id, 'customerName', r.customer_name,
                           'htCentimes', r.ht_centimes, 'vatCentimes', r.vat_centimes, 'ttcCentimes', r.ttc_centimes,
                           'createdAt', r.created_at) ORDER BY r.rn)
                    FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.label, 'count', x.n, 'htCentimes', x.ht, 'ttcCentimes', x.ttc)
                                  ORDER BY x.label, x.key)
                    FROM (SELECT CASE $2::text WHEN 'customer' THEN b.customer_id::text ELSE b.status::text END AS key,
                                 CASE $2::text WHEN 'customer' THEN b.customer_name ELSE b.status::text END AS label,
                                 count(*)::int AS n, sum(b.ht_centimes)::bigint AS ht, sum(b.ttc_centimes)::bigint AS ttc
                            FROM base b WHERE $2::text IS NOT NULL
                           GROUP BY 1, 2) x) AS groups
            FROM g`,
    params: (i) => [i.filters, i.groupBy, i.search?.field ?? null, i.search?.text ?? null, i.sort.field, i.sort.dir, i.offset, i.limit],
    guard: { permission: 'sales.view' },
    map: (rows) => ({
      rows: listOf(rows) as never,
      total: int(col(rows, 'total') ?? 0),
      groups: (Array.isArray(col(rows, 'groups')) ? col(rows, 'groups') : []) as never,
    }),
  }),

  registerOp(quotesGet, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', q.id, 'number', q.number, 'year', q.year, 'status', q.status, 'quoteDate', q.quote_date,
                           'validUntil', q.valid_until, 'customerId', q.customer_id, 'customerName', c.name,
                           'htCentimes', q.ht_centimes, 'vatCentimes', q.vat_centimes, 'ttcCentimes', q.ttc_centimes,
                           'createdAt', q.created_at, 'pricesIncludeVat', q.prices_include_vat, 'projectId', q.project_id,
                           'lines', coalesce((
                             SELECT json_agg(json_build_object(
                                      'position', l.position, 'itemId', l.item_id, 'description', l.description, 'unitId', l.unit_id,
                                      'qty', l.qty::text, 'unitPriceCentimes', l.unit_price_centimes, 'vatRateBp', l.vat_rate_bp,
                                      'htCentimes', l.ht_centimes, 'vatCentimes', l.vat_centimes, 'ttcCentimes', l.ttc_centimes)
                                    ORDER BY l.position)
                               FROM public.quote_lines l WHERE l.company_id = q.company_id AND l.quote_id = q.id), '[]'::json))
                    FROM public.quotes q
                    JOIN public.customers c ON c.company_id = q.company_id AND c.id = q.customer_id
                   WHERE q.company_id = app.current_company_id() AND q.id = $1) AS quote
            FROM g`,
    params: (i) => [i.quoteId],
    guard: { permission: 'sales.view' },
    map: (rows) => col(rows, 'quote') as never,
  }),

  registerOp(quotesCreate, {
    sql: `SELECT app.create_quote($1, $2::jsonb, $3, $4::date)::text AS id`,
    params: (i) => [i.customerId, linesJson(i.lines), i.projectId, i.validUntil],
    guard: { permission: 'sales.manage' },
    map: idOf,
  }),
  registerOp(quotesUpdate, {
    sql: `SELECT app.update_quote($1, $2::jsonb, $3::date) AS done`,
    params: (i) => [i.quoteId, linesJson(i.lines), i.validUntil],
    guard: { permission: 'sales.manage' },
    map: ok,
  }),
  registerOp(quotesSend, {
    sql: `SELECT app.send_quote($1) AS number`,
    params: (i) => [i.quoteId],
    guard: { permission: 'sales.manage' },
    map: (rows) => ({ number: int(col(rows, 'number')) }),
  }),
  registerOp(quotesAccept, {
    sql: `SELECT app.accept_quote($1)::text AS order_id`,
    params: (i) => [i.quoteId],
    guard: { permission: 'sales.manage' },
    map: (rows) => ({ orderId: str(col(rows, 'order_id')) }),
  }),
  registerOp(quotesRefuse, {
    sql: `SELECT app.refuse_quote($1) AS done`,
    params: (i) => [i.quoteId],
    guard: { permission: 'sales.manage' },
    map: ok,
  }),

  // Same parameters as quotes.list.
  registerOp(ordersList, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS ok),
          base AS (
            SELECT o.id, o.number, o.year, o.status, o.order_date, o.customer_id, c.name AS customer_name, o.quote_id,
                   o.ht_centimes, o.vat_centimes, o.ttc_centimes, o.created_at
              FROM public.sales_orders o
              JOIN public.customers c ON c.company_id = o.company_id AND c.id = o.customer_id
             WHERE o.company_id = app.current_company_id()
               AND (NOT ('mine' = ANY ($1::text[])) OR o.created_by = app.current_user_id())
               AND (NOT ($1::text[] && ARRAY['open', 'closed', 'cancelled']) OR o.status::text = ANY ($1::text[]))
               AND ($3::text IS NULL
                    OR ($3::text = 'customer' AND strpos(lower(c.name), lower($4::text)) > 0)
                    OR ($3::text = 'number' AND o.number::text = $4::text))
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
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'number', r.number, 'year', r.year, 'status', r.status, 'orderDate', r.order_date,
                           'customerId', r.customer_id, 'customerName', r.customer_name, 'quoteId', r.quote_id,
                           'htCentimes', r.ht_centimes, 'vatCentimes', r.vat_centimes, 'ttcCentimes', r.ttc_centimes) ORDER BY r.rn)
                    FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.label, 'count', x.n, 'htCentimes', x.ht, 'ttcCentimes', x.ttc)
                                  ORDER BY x.label, x.key)
                    FROM (SELECT CASE $2::text WHEN 'customer' THEN b.customer_id::text ELSE b.status::text END AS key,
                                 CASE $2::text WHEN 'customer' THEN b.customer_name ELSE b.status::text END AS label,
                                 count(*)::int AS n, sum(b.ht_centimes)::bigint AS ht, sum(b.ttc_centimes)::bigint AS ttc
                            FROM base b WHERE $2::text IS NOT NULL
                           GROUP BY 1, 2) x) AS groups
            FROM g`,
    params: (i) => [i.filters, i.groupBy, i.search?.field ?? null, i.search?.text ?? null, i.sort.field, i.sort.dir, i.offset, i.limit],
    guard: { permission: 'sales.view' },
    map: pageOf,
  }),

  registerOp(invoicesCreate, {
    sql: `SELECT app.create_invoice($1, $2::jsonb, $3::date, $4::date, $5)::text AS id`,
    params: (i) => [i.customerId, linesJson(i.lines), i.invoiceDate, i.dueDate, i.salesOrderId],
    guard: { permission: 'sales.manage' },
    map: idOf,
  }),
  registerOp(invoicesRequestCheck, {
    sql: `SELECT app.request_invoice_check($1)::text AS check_id`,
    params: (i) => [i.invoiceId],
    guard: { permission: 'sales.manage' },
    map: (rows) => ({ checkId: str(col(rows, 'check_id')) }),
  }),
  registerOp(invoicesPost, {
    sql: `SELECT app.post_invoice($1, $2) AS number`,
    params: (i) => [i.invoiceId, i.deliverLocationId],
    guard: { permission: 'sales.post' },
    map: (rows) => ({ number: int(col(rows, 'number')) }),
  }),
];

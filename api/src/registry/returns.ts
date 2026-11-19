// Bon de retour (G6, database 0168). Writes: one app.* call each (the *_once twins: replay-safe on
// clientEventId). Reads: the S1 pattern (permission CTE, JSON built under RLS). List parameters as
// invoicing.ts: $1 filters, $2 groupBy, $3 search field, $4 search text, $5 sort field, $6 sort dir,
// $7 offset, $8 limit.
import {
  deliveryReturnsCancel,
  deliveryReturnsCreate,
  deliveryReturnsGet,
  deliveryReturnsList,
  deliveryReturnsPost,
  deliveryReturnsUpdate,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, int, ok, pageOf, snakeKeys } from '../rows.js';

const col = (rows: Record<string, unknown>[], name: string): unknown => rows[0]?.[name] ?? null;
const lineJson = (lines: readonly { deliveryNoteLineId: string; qty: number; returnTo: string; batchId?: string | undefined }[]) =>
  JSON.stringify(lines.map((l) => snakeKeys(l)));

export const RETURNS_ENTRIES = [
  registerOp(deliveryReturnsList, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS ok),
          brs AS (
            SELECT r.id, r.number, r.year, r.status, r.reason, r.return_date, r.delivery_note_id,
                   app._doc_display_number('delivery_note', d.year, d.number) AS dn_number,
                   r.customer_id, c.name AS customer_name, r.created_at, r.created_by
              FROM public.delivery_returns r
              JOIN public.delivery_notes d ON d.company_id = r.company_id AND d.id = r.delivery_note_id
              JOIN public.customers c ON c.company_id = r.company_id AND c.id = r.customer_id
             WHERE r.company_id = app.current_company_id()
          ),
          base AS (
            SELECT b.* FROM brs b
             WHERE (NOT ('mine' = ANY ($1::text[])) OR b.created_by = app.current_user_id())
               AND (NOT ($1::text[] && ARRAY['draft', 'posted', 'cancelled']) OR b.status::text = ANY ($1::text[]))
               AND ($3::text IS NULL
                    OR ($3::text = 'customer' AND strpos(lower(b.customer_name), lower($4::text)) > 0)
                    OR ($3::text = 'number' AND app._dr_number_matches(b.year, b.number, $4::text)))
          ),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'date' AND $6::text = 'asc' THEN b.return_date END ASC,
                     CASE WHEN $5::text = 'date' AND $6::text = 'desc' THEN b.return_date END DESC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN b.year END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN b.number END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN b.year END DESC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN b.number END DESC,
                     CASE WHEN $5::text = 'customer' AND $6::text = 'asc' THEN lower(b.customer_name) END ASC,
                     CASE WHEN $5::text = 'customer' AND $6::text = 'desc' THEN lower(b.customer_name) END DESC,
                     CASE WHEN $5::text = 'status' AND $6::text = 'asc' THEN b.status END ASC,
                     CASE WHEN $5::text = 'status' AND $6::text = 'desc' THEN b.status END DESC,
                     b.created_at DESC, b.id) AS rn
              FROM base b
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'number', r.number, 'year', r.year, 'displayNumber', app._dr_display_number(r.year, r.number),
                           'status', r.status, 'reason', r.reason, 'returnDate', r.return_date,
                           'deliveryNoteId', r.delivery_note_id, 'deliveryNoteNumber', r.dn_number,
                           'customerId', r.customer_id, 'customerName', r.customer_name, 'createdAt', r.created_at) ORDER BY r.rn)
                    FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.label, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                                  ORDER BY x.label, x.key)
                    FROM (SELECT CASE $2::text WHEN 'customer' THEN b.customer_id::text WHEN 'reason' THEN b.reason ELSE b.status::text END AS key,
                                 CASE $2::text WHEN 'customer' THEN b.customer_name WHEN 'reason' THEN b.reason ELSE b.status::text END AS label,
                                 count(*)::int AS n
                            FROM base b WHERE $2::text IS NOT NULL
                           GROUP BY 1, 2) x) AS groups
            FROM g`,
    params: (i) => [i.filters, i.groupBy, i.search?.field ?? null, i.search?.text ?? null, i.sort.field, i.sort.dir, i.offset, i.limit],
    guard: { permission: 'sales.view' },
    map: pageOf,
  }),

  registerOp(deliveryReturnsGet, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', r.id, 'number', r.number, 'year', r.year, 'displayNumber', app._dr_display_number(r.year, r.number),
                           'status', r.status, 'reason', r.reason, 'returnDate', r.return_date,
                           'deliveryNoteId', r.delivery_note_id, 'deliveryNoteNumber', app._doc_display_number('delivery_note', d.year, d.number),
                           'customerId', r.customer_id, 'customerName', c.name, 'createdAt', r.created_at,
                           'locationId', r.location_id, 'note', r.note,
                           'lines', coalesce((
                             SELECT json_agg(json_build_object(
                                      'position', l.position, 'deliveryNoteLineId', l.delivery_note_line_id, 'itemId', l.item_id,
                                      'description', dl.description, 'unitId', l.unit_id, 'qty', l.qty::text,
                                      'returnTo', l.return_to, 'batchId', l.batch_id, 'deliveredQty', dl.qty::text,
                                      'returnedQty', coalesce(rt.returned_qty, 0)::numeric(14,3)::text) ORDER BY l.position)
                               FROM public.delivery_return_lines l
                               JOIN public.delivery_note_lines dl ON dl.company_id = l.company_id AND dl.id = l.delivery_note_line_id
                               LEFT JOIN app.delivery_note_line_returns(ARRAY(SELECT x.delivery_note_line_id FROM public.delivery_return_lines x
                                                                              WHERE x.company_id = r.company_id AND x.delivery_return_id = r.id)) rt
                                      ON rt.delivery_note_line_id = l.delivery_note_line_id
                              WHERE l.company_id = r.company_id AND l.delivery_return_id = r.id), '[]'::json))
                    FROM public.delivery_returns r
                    JOIN public.delivery_notes d ON d.company_id = r.company_id AND d.id = r.delivery_note_id
                    JOIN public.customers c ON c.company_id = r.company_id AND c.id = r.customer_id
                   WHERE r.company_id = app.current_company_id() AND r.id = $1) AS br
            FROM g`,
    params: (i) => [i.deliveryReturnId],
    guard: { permission: 'sales.view' },
    map: (rows) => col(rows, 'br') as never,
  }),

  registerOp(deliveryReturnsCreate, {
    sql: `SELECT app.create_delivery_return_once($1::uuid, $2, $3::jsonb, $4, $5::date, $6, $7)::text AS id`,
    params: (i) => [i.clientEventId, i.deliveryNoteId, lineJson(i.lines), i.reason, i.returnDate, i.locationId, i.note],
    guard: { permission: 'sales.manage' },
    map: idOf,
  }),
  registerOp(deliveryReturnsUpdate, {
    sql: `SELECT app.update_delivery_return($1, $2::jsonb, $3, $4::date, $5, $6) AS done`,
    params: (i) => [i.deliveryReturnId, lineJson(i.lines), i.reason, i.returnDate, i.locationId, i.note],
    guard: { permission: 'sales.manage' },
    map: ok,
  }),
  registerOp(deliveryReturnsPost, {
    sql: `SELECT app.post_delivery_return_once($1::uuid, $2) AS number`,
    params: (i) => [i.clientEventId, i.deliveryReturnId],
    guard: { permission: 'sales.post' },
    map: (rows) => ({ number: int(col(rows, 'number')) }),
  }),
  registerOp(deliveryReturnsCancel, {
    sql: `SELECT app.cancel_delivery_return_once($1::uuid, $2)::text AS done`,
    params: (i) => [i.clientEventId, i.deliveryReturnId],
    guard: { permission: 'sales.manage' },
    map: ok,
  }),
];

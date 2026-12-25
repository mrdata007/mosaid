// Delivery notes and invoices (Plan 4b S2). Writes: one app.* call each (0028 / 0029 / 0035).
// Reads: the S1 pattern (permission CTE, JSON built under RLS, ListQuery values compared inside one
// fixed statement). $1 filters, $2 groupBy, $3 search field, $4 search text, $5 sort field,
// $6 sort dir, $7 offset, $8 limit.
import {
  deliveriesCancel,
  deliveriesCreate,
  deliveriesGet,
  deliveriesList,
  deliveriesPost,
  deliveriesSetAllocation,
  deliveriesSetLocation,
  invoicesCancelDraft,
  invoicesCreateFromDeliveries,
  invoicesGet,
  invoicesList,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, int, ok, onlyWhereSet, pageOf, snakeKeys, withRevision } from '../rows.js';

const col = (rows: Record<string, unknown>[], name: string): unknown => rows[0]?.[name] ?? null;
/**
 * What only some invoices have is sent on those alone; every other invoice answers as before (a tab still open on an
 * older bundle parses strictly). creditNotes: an invoice with a posted credit note. withheldCentimes: a payment with VAT
 * withheld at source. 1571 creditLeftTtcCentimes: the lines of a posted deposit. 1601 refunds: money given back on it.
 * 1604 isService: the lines of a service.
 */
function withoutEmptyExtras(answer: unknown): unknown {
  const invoice = answer as { creditNotes?: unknown; refunds?: unknown; withheldExcessCentimes?: number; withheldExcessMinCentimes?: number; payments?: Record<string, unknown>[]; lines?: Record<string, unknown>[] } | null;
  if (invoice?.creditNotes === null) delete invoice.creditNotes;
  if (invoice?.refunds === null) delete invoice.refunds;
  if (!invoice?.withheldExcessCentimes) delete invoice?.withheldExcessCentimes;
  if (!invoice?.withheldExcessMinCentimes) delete invoice?.withheldExcessMinCentimes;
  for (const p of invoice?.payments ?? []) if (p.withheldCentimes === null) delete p.withheldCentimes;
  return onlyWhereSet(invoice, ['creditLeftTtcCentimes', 'isService']);
}
const listParams = (i: {
  filters: readonly string[];
  groupBy: string | null;
  search: { field: string; text: string } | null;
  sort: { field: string; dir: string };
  offset: number;
  limit: number;
}) => [i.filters, i.groupBy, i.search?.field ?? null, i.search?.text ?? null, i.sort.field, i.sort.dir, i.offset, i.limit];

export const INVOICING_ENTRIES = [
  registerOp(deliveriesList, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS ok),
          -- 0077: posted, no line on a live invoice, and something left to invoice by the policy.
          ti AS MATERIALIZED (
            SELECT v FROM app.delivery_notes_to_invoice(ARRAY(SELECT x.id FROM public.delivery_notes x
                                                            WHERE x.company_id = app.current_company_id() AND x.status = 'posted')) v
          ),
          notes AS (
            SELECT d.id, d.number, d.year, d.status, d.delivery_date, d.customer_id, c.name AS customer_name, d.sales_order_id,
                   app._doc_display_number('sales_order', so.year, so.number) AS sales_order_display_number,
                   d.created_at, d.created_by,
                   d.allocation_released, d.allocation_version,
                   EXISTS (SELECT 1 FROM ti WHERE ti.v = d.id) AS to_invoice
              FROM public.delivery_notes d
              JOIN public.customers c ON c.company_id = d.company_id AND c.id = d.customer_id
              LEFT JOIN public.sales_orders so ON so.company_id = d.company_id AND so.id = d.sales_order_id
             WHERE d.company_id = app.current_company_id()
          ),
          base AS (
            SELECT n.* FROM notes n
             WHERE (NOT ('mine' = ANY ($1::text[])) OR n.created_by = app.current_user_id())
               AND (NOT ($1::text[] && ARRAY['draft', 'posted', 'cancelled']) OR n.status::text = ANY ($1::text[]))
               AND (NOT ('to_invoice' = ANY ($1::text[])) OR n.to_invoice)
               AND ($3::text IS NULL
                    OR ($3::text = 'customer' AND strpos(lower(n.customer_name), lower($4::text)) > 0)
                    OR ($3::text = 'number' AND app._doc_number_matches('delivery_note', n.year, n.number, $4::text)))
          ),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'date' AND $6::text = 'asc' THEN b.delivery_date END ASC,
                     CASE WHEN $5::text = 'date' AND $6::text = 'desc' THEN b.delivery_date END DESC,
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
          ),
          page AS (SELECT r.* FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int),
          -- 0220: the live invoices of the page's notes (one call over the page ids, never the whole company).
          pinv AS MATERIALIZED (
            SELECT v.* FROM app.delivery_note_invoices(ARRAY(SELECT p.id FROM page p)) v
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'number', r.number, 'year', r.year, 'displayNumber', app._doc_display_number('delivery_note', r.year, r.number),
                           'status', r.status, 'deliveryDate', r.delivery_date,
                           'customerId', r.customer_id, 'customerName', r.customer_name, 'salesOrderId', r.sales_order_id,
                           'salesOrderDisplayNumber', r.sales_order_display_number,
                           'toInvoice', r.to_invoice, 'createdAt', r.created_at,
                           'allocationVersion', r.allocation_version, 'allocationReleased', r.allocation_released,
                           'invoices', coalesce((
                             SELECT json_agg(json_build_object('id', v.invoice_id, 'displayNumber', v.invoice_display_number, 'status', v.invoice_status)
                                             ORDER BY v.invoice_created_at, v.invoice_id)
                               FROM pinv v WHERE v.note_id = r.id), '[]'::json)) ORDER BY r.rn)
                    FROM page r) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.label, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                                  ORDER BY x.label, x.key)
                    FROM (SELECT CASE $2::text WHEN 'customer' THEN b.customer_id::text ELSE b.status::text END AS key,
                                 CASE $2::text WHEN 'customer' THEN b.customer_name ELSE b.status::text END AS label,
                                 count(*)::int AS n
                            FROM base b WHERE $2::text IS NOT NULL
                           GROUP BY 1, 2) x) AS groups
            FROM g`,
    params: listParams,
    guard: { permission: 'sales.view' },
    map: pageOf,
  }),

  registerOp(deliveriesGet, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', d.id, 'number', d.number, 'year', d.year, 'displayNumber', app._doc_display_number('delivery_note', d.year, d.number),
                           'status', d.status, 'deliveryDate', d.delivery_date,
                           'customerId', d.customer_id, 'customerName', c.name, 'salesOrderId', d.sales_order_id,
                           'salesOrderDisplayNumber', app._doc_display_number('sales_order', so.year, so.number),
                           'toInvoice', EXISTS (SELECT 1 FROM app.delivery_notes_to_invoice(ARRAY[d.id]) v),
                           'createdAt', d.created_at, 'locationId', d.location_id,
                           'allocationVersion', d.allocation_version, 'allocationReleased', d.allocation_released,
                           -- 0220: the live invoices holding a line of this note
                           'invoices', coalesce((
                             SELECT json_agg(json_build_object('id', v.invoice_id, 'displayNumber', v.invoice_display_number, 'status', v.invoice_status)
                                             ORDER BY v.invoice_created_at, v.invoice_id)
                               FROM app.delivery_note_invoices(ARRAY[d.id]) v), '[]'::json),
                           'lines', coalesce((
                             SELECT json_agg(json_build_object(
                                      'id', l.id, 'position', l.position, 'itemId', l.item_id, 'description', l.description, 'unitId', l.unit_id,
                                      'qty', l.qty::text, 'qtyBase', l.qty_base::text, 'baseUnitId', item.base_unit_id, 'salesOrderLineId', l.sales_order_line_id,
                                      'isService', CASE WHEN item.item_type = 'service' THEN true END, -- 1604
                                      'allocatedQtyBase', alloc.allocated::numeric(14,3)::text,
                                      'returnedQty', coalesce(rt.returned_qty, 0)::numeric(14,3)::text,
                                      'draftReturnQty', coalesce(rt.draft_qty, 0)::numeric(14,3)::text) ORDER BY l.position)
                               FROM public.delivery_note_lines l
                               JOIN public.items item ON item.company_id = l.company_id AND item.id = l.item_id
                               LEFT JOIN app.draft_order_allocations('delivery', d.sales_order_id) alloc
                                      ON alloc.document_id = d.id AND alloc.line_id = l.id
                               LEFT JOIN app.delivery_note_line_returns(ARRAY(SELECT x.id FROM public.delivery_note_lines x
                                                                              WHERE x.company_id = d.company_id AND x.delivery_note_id = d.id)) rt
                                      ON rt.delivery_note_line_id = l.id
                              WHERE l.company_id = d.company_id AND l.delivery_note_id = d.id), '[]'::json),
                           -- 0168: the note's bons de retour
                           'returns', coalesce((
                             SELECT json_agg(json_build_object(
                                      'id', r.id, 'displayNumber', app._dr_display_number(r.year, r.number), 'status', r.status,
                                      'returnDate', r.return_date) ORDER BY r.created_at, r.id)
                               FROM public.delivery_returns r WHERE r.company_id = d.company_id AND r.delivery_note_id = d.id), '[]'::json))
                    FROM public.delivery_notes d
                    JOIN public.customers c ON c.company_id = d.company_id AND c.id = d.customer_id
                    LEFT JOIN public.sales_orders so ON so.company_id = d.company_id AND so.id = d.sales_order_id
                   WHERE d.company_id = app.current_company_id() AND d.id = $1) AS note
            FROM g`,
    params: (i) => [i.deliveryNoteId],
    guard: { permission: 'sales.view' },
    map: (rows) => onlyWhereSet(col(rows, 'note'), ['isService']) as never,
  }),

  registerOp(deliveriesSetAllocation, {
    sql: `SELECT app.set_draft_allocation_once($1::uuid, 'delivery', $2::uuid[], $3::integer[], $4::boolean)::text AS id`,
    params: (i) => [i.clientEventId, i.drafts.map(d => d.id), i.drafts.map(d => d.version), i.allocate],
    guard: { permission: 'sales.manage' },
    map: idOf,
  }),
  registerOp(deliveriesCreate, {
    // 0102: the three delivery writes are replay-safe on clientEventId (none = the plain function).
    sql: `SELECT app.create_delivery_note_once($1::uuid, $2, $3::jsonb, $4, $5, $6)::text AS id`,
    params: (i) => [i.clientEventId ?? null, i.customerId, JSON.stringify(i.lines.map((l) => snakeKeys(l))), i.salesOrderId, i.projectId, i.locationId],
    guard: { permission: 'sales.manage' },
    map: idOf,
  }),
  registerOp(deliveriesSetLocation, {
    // 0745 (W3-D): change source store of a draft delivery note (null = active default warehouse).
    sql: `SELECT app.update_delivery_note_location($1, $2) AS done`,
    params: (i) => [i.deliveryNoteId, i.locationId],
    guard: { anyOf: ['sales.manage', 'sales.post'] },
    map: ok,
  }),
  registerOp(deliveriesPost, {
    sql: `SELECT app.post_delivery_note_once($1::uuid, $2) AS number`,
    params: (i) => [i.clientEventId ?? null, i.deliveryNoteId],
    guard: { permission: 'sales.post' },
    map: (rows) => ({ number: int(col(rows, 'number')) }),
  }),
  registerOp(deliveriesCancel, {
    sql: `SELECT app.cancel_delivery_note_once($1::uuid, $2, $3)::text AS done`,
    params: (i) => [i.clientEventId ?? null, i.deliveryNoteId, i.reason],
    guard: { permission: 'sales.post' },
    map: ok,
  }),

  registerOp(invoicesList, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS ok),
          -- G8 (ui-review 2026-11-30): the company and the user are read ONCE per call. Written in the WHERE, the
          -- planner kept "company_id = app.current_company_id()" as a per-row filter on invoices: one SECURITY
          -- DEFINER call (a memberships + users lookup) per invoice row read. MATERIALIZED so the planner cannot
          -- fold the call back into the scan. RLS on invoices / customers is unchanged.
          me AS MATERIALIZED (SELECT app.current_company_id() AS company_id, app.current_user_id() AS user_id),
          cand AS (
            SELECT i.id, i.kind, i.status, i.number, i.year, i.display_number, i.opening_ref, i.invoice_date, i.due_date, i.customer_id,
                   c.name AS customer_name, i.sales_order_id, i.ht_centimes, i.vat_centimes, i.ttc_centimes, i.created_at,
                   i.is_deposit
              FROM me
              JOIN public.invoices i ON i.company_id = me.company_id
              JOIN public.customers c ON c.company_id = i.company_id AND c.id = i.customer_id
             WHERE (NOT ('mine' = ANY ($1::text[])) OR i.created_by = me.user_id)
               AND (NOT ($1::text[] && ARRAY['draft', 'posted', 'cancelled']) OR i.status::text = ANY ($1::text[]))
               AND (NOT ($1::text[] && ARRAY['invoices', 'credit_notes'])
                    OR ('invoices' = ANY ($1::text[]) AND i.kind IN ('invoice', 'opening'))
                    OR ('credit_notes' = ANY ($1::text[]) AND i.kind = 'credit_note'))
               AND ($3::text IS NULL
                    OR ($3::text = 'customer' AND strpos(lower(c.name), lower($4::text)) > 0)
                    OR ($3::text = 'customerId' AND i.customer_id::text = $4::text)
                    OR ($3::text = 'number' AND (i.display_number = $4::text OR i.opening_ref = $4::text OR i.number::text = $4::text)))
               AND (NOT $9::boolean OR ($2::text IS NOT NULL
                    AND (CASE WHEN $2::text = 'customer' THEN i.customer_id::text
                              -- an opening balance is its own status group, as its rows say (only for a web that asks for openings apart)
                              WHEN $11::boolean AND i.kind = 'opening' THEN 'opening' ELSE i.status::text END) IS NOT DISTINCT FROM $10::text))
          ),
          -- Open amounts (0074 / 0076 one pass): ONE call over the candidate ids (never the whole
          -- company): it feeds the payment filters, the page's fields and the openCentimes sums.
          -- No rows without payments.view (pv: the sums are then null, not 0).
          po AS MATERIALIZED (
            SELECT o.* FROM app.document_open('in', (SELECT coalesce(array_agg(x.id), ARRAY[]::uuid[]) FROM cand x), app.today()) o
          ),
          pv AS MATERIALIZED (SELECT app.has_permission('payments.view') AS ok),
          base AS (
            SELECT x.*, o.open_centimes AS open_c, o.overdue_days AS overdue,
                   CASE WHEN o.state = 'paid' AND o.paid_centimes = 0 AND o.pending_centimes = 0 AND o.credited_centimes > 0
                        THEN 'credited' ELSE o.state END AS pay_state
              FROM cand x
              LEFT JOIN po o ON o.document_id = x.id
             WHERE NOT ($1::text[] && ARRAY['unpaid', 'paid', 'overdue'])
                OR ('unpaid' = ANY ($1::text[]) AND o.open_centimes > 0)
                OR ('paid' = ANY ($1::text[]) AND o.state IN ('paid', 'in_payment'))
                OR ('overdue' = ANY ($1::text[]) AND o.overdue_days > 0)
          ),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'date' AND $6::text = 'asc' THEN coalesce(b.invoice_date, b.created_at::date) END ASC,
                     CASE WHEN $5::text = 'date' AND $6::text = 'desc' THEN coalesce(b.invoice_date, b.created_at::date) END DESC,
                     CASE WHEN $5::text = 'due' AND $6::text = 'asc' THEN b.due_date END ASC,
                     CASE WHEN $5::text = 'due' AND $6::text = 'desc' THEN b.due_date END DESC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN b.year END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN b.number END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN coalesce(b.display_number, b.opening_ref) END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN b.year END DESC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN b.number END DESC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN coalesce(b.display_number, b.opening_ref) END DESC,
                     CASE WHEN $5::text = 'customer' AND $6::text = 'asc' THEN lower(b.customer_name) END ASC,
                     CASE WHEN $5::text = 'customer' AND $6::text = 'desc' THEN lower(b.customer_name) END DESC,
                     CASE WHEN $5::text = 'total' AND $6::text = 'asc' THEN b.ttc_centimes END ASC,
                     CASE WHEN $5::text = 'total' AND $6::text = 'desc' THEN b.ttc_centimes END DESC,
                     CASE WHEN $5::text = 'status' AND $6::text = 'asc' THEN b.status END ASC,
                     CASE WHEN $5::text = 'status' AND $6::text = 'desc' THEN b.status END DESC,
                     b.created_at DESC, b.id) AS rn
              FROM base b
          ),
          page AS (SELECT r.* FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int)
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 -- BTP-007 / FIN-04: the footer sums the POSTED documents shown (a draft or cancelled row is not
                 -- counted). An opening (kind 'opening', imported balance, posted) carries one amount (TTC, VAT not
                 -- split): in the TTC sum like its Total cell, out of the HT sum, where its cell is blank (null when
                 -- every posted row is an opening). Revenue reports still leave openings out. With withOpening (new
                 -- web only) openingCentimes = the openings' share of ttcCentimes, for the summary bar (TTC - openings
                 -- next to HT, openings apart). Without it the totals are exactly the old shape (older tabs parse them).
                 (SELECT CASE WHEN $11::boolean THEN (t.o::jsonb || jsonb_build_object('openingCentimes', t.op))::json ELSE t.o END
                    FROM (SELECT json_build_object('count', count(*)::int,
                                           'htCentimes', CASE WHEN bool_and(kind = 'opening') FILTER (WHERE status = 'posted') THEN NULL
                                                              ELSE coalesce(sum(ht_centimes) FILTER (WHERE status = 'posted' AND kind <> 'opening'), 0) END::bigint,
                                           'ttcCentimes', coalesce(sum(ttc_centimes) FILTER (WHERE status = 'posted'), 0)::bigint,
                                           'openCentimes', CASE WHEN (SELECT ok FROM pv) THEN coalesce(sum(open_c), 0)::bigint END) AS o,
                                 coalesce(sum(ttc_centimes) FILTER (WHERE status = 'posted' AND kind = 'opening'), 0)::bigint AS op
                            FROM base) t) AS totals,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'kind', r.kind, 'status', r.status, 'number', r.number, 'year', r.year,
                           'displayNumber', r.display_number, 'openingRef', r.opening_ref, 'invoiceDate', r.invoice_date, 'dueDate', r.due_date,
                           'customerId', r.customer_id, 'customerName', r.customer_name, 'salesOrderId', r.sales_order_id,
                           'htCentimes', r.ht_centimes, 'vatCentimes', r.vat_centimes, 'ttcCentimes', r.ttc_centimes,
                           'createdAt', r.created_at, 'openCentimes', r.open_c, 'paymentState', r.pay_state,
                           'overdueDays', r.overdue, 'isDeposit', r.is_deposit) ORDER BY r.rn)
                    FROM page r) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.label, 'count', x.n, 'htCentimes', x.ht, 'ttcCentimes', x.ttc,
                                                    'openCentimes', CASE WHEN (SELECT ok FROM pv) THEN x.open END)
                                  ORDER BY x.label, x.key)
                    FROM (SELECT CASE WHEN $2::text = 'customer' THEN b.customer_id::text
                                      WHEN $11::boolean AND b.kind = 'opening' THEN 'opening' ELSE b.status::text END AS key,
                                 CASE WHEN $2::text = 'customer' THEN b.customer_name
                                      WHEN $11::boolean AND b.kind = 'opening' THEN 'opening' ELSE b.status::text END AS label,
                                 count(*)::int AS n,
                                 CASE WHEN bool_and(b.kind = 'opening') FILTER (WHERE b.status = 'posted') THEN NULL
                                      ELSE coalesce(sum(b.ht_centimes) FILTER (WHERE b.status = 'posted' AND b.kind <> 'opening'), 0) END::bigint AS ht,
                                 coalesce(sum(b.ttc_centimes) FILTER (WHERE b.status = 'posted'), 0)::bigint AS ttc,
                                 coalesce(sum(b.open_c), 0)::bigint AS open
                            FROM base b WHERE $2::text IS NOT NULL
                           GROUP BY 1, 2) x) AS groups
            FROM g`,
    params: (i) => [...listParams(i), i.groupKey !== null, i.groupKey?.value ?? null, i.withOpening === true],
    guard: { permission: 'sales.view' },
    map: pageOf,
  }),

  registerOp(invoicesGet, {
    sql: `WITH g AS (SELECT app.require_permission('sales.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', i.id, 'kind', i.kind, 'status', i.status, 'number', i.number, 'year', i.year,
                           'displayNumber', i.display_number, 'openingRef', i.opening_ref, 'invoiceDate', i.invoice_date, 'dueDate', i.due_date,
                           'customerId', i.customer_id, 'customerName', c.name, 'salesOrderId', i.sales_order_id,
                           'htCentimes', i.ht_centimes, 'vatCentimes', i.vat_centimes, 'ttcCentimes', i.ttc_centimes,
                           'createdAt', i.created_at, 'pricesIncludeVat', i.prices_include_vat,
                           'openCentimes', o.open_centimes, 'overdueDays', o.overdue_days,
                           'paymentState', CASE WHEN o.state = 'paid' AND o.paid_centimes = 0 AND o.pending_centimes = 0 AND o.credited_centimes > 0
                                                THEN 'credited' ELSE o.state END,
                           'fiscalOperation', i.cgi_operation, 'creditCentimes', o.credit_centimes,
                           -- FIN-05.2 (CGI art. 145): the corrected invoice of a credit note
                           'corrects', (SELECT json_build_object('invoiceId', ci.id, 'displayNumber', ci.display_number, 'invoiceDate', ci.invoice_date,
                                                           'isDeposit', ci.is_deposit)
                                          FROM public.invoices ci WHERE ci.company_id = i.company_id AND ci.id = i.corrects_invoice_id),
                           'paymentTermsText', i.payment_terms_text,
                           -- 1570: a facture d'acompte names its order (number, date, TTC). 1568 keeps the percentage in the line text only
                           -- (percentBp null)
                           'isDeposit', i.is_deposit,
                           'depositOf', CASE WHEN i.is_deposit THEN (
                             SELECT json_build_object('salesOrderId', so.id, 'displayNumber', app._doc_display_number('sales_order', so.year, so.number),
                                                      'orderDate', so.order_date, 'orderTtcCentimes', so.ttc_centimes, 'percentBp', NULL::integer)
                               FROM public.sales_orders so WHERE so.company_id = i.company_id AND so.id = i.sales_order_id) END,
                           -- 1570: the deposits this document deducts (its lines with deducts_invoice_id), per deposit and rate
                           'deductions', coalesce((
                             SELECT json_agg(json_build_object('invoiceId', d.id, 'displayNumber', d.display_number, 'invoiceDate', d.invoice_date,
                                                               -- 1571: the bon de commande of the deposit (PDF block)
                                                               'orderDisplayNumber', (SELECT app._doc_display_number('sales_order', so.year, so.number)
                                                                                        FROM public.sales_orders so
                                                                                       WHERE so.company_id = d.company_id AND so.id = d.sales_order_id),
                                                               'htCentimes', x.ht, 'vatCentimes', x.vat, 'ttcCentimes', x.ttc, 'vatBreakdown', x.br)
                                             ORDER BY d.invoice_date, d.year, d.number, d.id)
                               FROM (SELECT r.did, sum(r.ht)::bigint AS ht, sum(r.vat)::bigint AS vat, sum(r.ttc)::bigint AS ttc,
                                            json_agg(json_build_object('vatRateBp', r.rate, 'htCentimes', r.ht, 'vatCentimes', r.vat) ORDER BY r.rate) AS br
                                       FROM (SELECT l.deducts_invoice_id AS did, l.vat_rate_bp AS rate, sum(l.ht_centimes)::bigint AS ht,
                                                    sum(l.vat_centimes)::bigint AS vat, sum(l.ttc_centimes)::bigint AS ttc
                                               FROM public.invoice_lines l
                                              WHERE l.company_id = i.company_id AND l.invoice_id = i.id AND l.deducts_invoice_id IS NOT NULL
                                              GROUP BY 1, 2) r
                                      GROUP BY r.did) x
                               JOIN public.invoices d ON d.company_id = i.company_id AND d.id = x.did), '[]'::json),
                           'deliveryNotes', coalesce((
                             SELECT json_agg(json_build_object('id', d.id, 'displayNumber',
                                      app._doc_display_number('delivery_note', d.year, d.number)) ORDER BY d.year, d.number, d.id)
                               FROM public.delivery_notes d
                              WHERE d.company_id = i.company_id AND d.number IS NOT NULL AND d.id IN (
                                SELECT dl.delivery_note_id FROM public.invoice_lines l
                                  JOIN public.delivery_note_lines dl ON dl.company_id = l.company_id AND dl.id = l.delivery_note_line_id
                                 WHERE l.company_id = i.company_id AND l.invoice_id = i.id
                              )), '[]'::json),
                           'ledgerEntries', CASE WHEN app.has_permission('ledger.view') THEN coalesce((
                             SELECT json_agg(json_build_object('id', e.id, 'date', e.entry_date, 'journal', j.code,
                                      'number', e.number, 'seq', e.seq) ORDER BY e.entry_date, e.seq)
                               FROM public.ledger_entries e JOIN public.ledger_journals j
                                 ON j.company_id = e.company_id AND j.id = e.journal_id
                              WHERE e.company_id = i.company_id AND e.source_type = 'invoice' AND e.source_id = i.id
                           ), '[]'::json) END,
                           -- W3-A1: VAT per rate, summed from the stored lines (display only)
                           'vatBreakdown', coalesce((
                             SELECT json_agg(json_build_object('vatRateBp', r.vat_rate_bp, 'htCentimes', r.ht, 'vatCentimes', r.vat) ORDER BY r.vat_rate_bp)
                               FROM (SELECT l.vat_rate_bp, sum(l.ht_centimes)::bigint AS ht, sum(l.vat_centimes)::bigint AS vat
                                       FROM public.invoice_lines l WHERE l.company_id = i.company_id AND l.invoice_id = i.id
                                      GROUP BY l.vat_rate_bp) r), '[]'::json),
                           -- the posted credit notes on this invoice: the very rows app.document_open (joined below) takes off
                           -- openCentimes today, named (null without any: the key is then not sent)
                           'creditNotes', (
                             SELECT json_agg(json_build_object('creditNoteId', cn.id, 'displayNumber', cn.display_number,
                                                               'invoiceDate', cn.invoice_date, 'ttcCentimes', cn.ttc_centimes)
                                             ORDER BY cn.invoice_date, cn.year, cn.number, cn.id)
                               FROM public.invoices cn
                              WHERE cn.company_id = i.company_id AND cn.corrects_invoice_id = i.id AND cn.kind = 'credit_note'
                                AND cn.status = 'posted' AND cn.invoice_date <= app.today()),
                           'payments', coalesce((
                             SELECT json_agg(json_build_object(
                                      'allocationId', a.id, 'paymentId', p.id, 'number', p.number, 'year', p.year, 'method', p.method,
                                      'status', p.status, 'paidOn', p.paid_on, 'amountCentimes', a.amount_centimes,
                                      -- VAT withheld at source (0900, as customers.statement): settled beyond the cash received
                                      'withheldCentimes', nullif(coalesce((a.fiscal_evidence->>'gross')::bigint, a.amount_centimes) - a.amount_centimes, 0),
                                      'released', a.released_at IS NOT NULL) ORDER BY p.paid_on, a.created_at, a.id)
                               FROM public.payment_allocations a
                               JOIN public.payments p ON p.company_id = a.company_id AND p.id = a.payment_id
                              WHERE a.company_id = i.company_id AND a.invoice_id = i.id), '[]'::json),
                           -- 1620: what he withheld beyond the VAT the invoice still has after its credit notes (not sent at 0)
                           'withheldExcessCentimes', x.excess_centimes, 'withheldExcessMinCentimes', x.least_centimes,
                           -- 1601: given back to the customer out of this invoice's credit (RLS: payments.view, null without any)
                           'refunds', (
                             SELECT json_agg(json_build_object('refundId', f.id, 'number', f.year::text || '/' || lpad(f.number::text, greatest(4, length(f.number::text)), '0'),
                                                               'refundedOn', f.refunded_on, 'amountCentimes', x.amt) ORDER BY f.refunded_on, f.year, f.number)
                               FROM (SELECT l.refund_id, sum(l.amount_centimes)::bigint AS amt FROM public.customer_refund_lines l
                                      WHERE l.company_id = i.company_id AND l.invoice_id = i.id GROUP BY l.refund_id) x
                               JOIN public.customer_refunds f ON f.company_id = i.company_id AND f.id = x.refund_id AND f.cancelled_at IS NULL),
                           'lines', coalesce((
                             SELECT json_agg(json_build_object(
                                      'lineId', l.id, 'position', l.position, 'itemId', l.item_id, 'description', l.description, 'unitId', l.unit_id,
                                      'qty', l.qty::text, 'qtyBase', l.qty_base::text, 'baseUnitId', item.base_unit_id, 'unitPriceCentimes', l.unit_price_centimes, 'vatRateBp', l.vat_rate_bp,
                                      'listPriceCentimes', l.list_price_centimes, 'discountBp', l.discount_bp,
                                      'htCentimes', l.ht_centimes, 'vatCentimes', l.vat_centimes, 'ttcCentimes', l.ttc_centimes,
                                      'vatOutOfScope', l.vat_out_of_scope, 'vatExemptionNote', l.vat_exemption_note,
                                      'legacyVatKindForReview', CASE WHEN l.vat_rate_bp=0 THEN app.ledger_sales_basis_review(l.id) END,
                                      'vatExemptionArticle', l.vat_exemption_article, 'vatExemptionReference', l.vat_exemption_reference,
                                      'deliveryNoteLineId', l.delivery_note_line_id, 'salesOrderLineId', l.sales_order_line_id,
                                      'deductsInvoiceId', l.deducts_invoice_id,
                                      'isService', CASE WHEN item.item_type = 'service' THEN true END, -- 1604
                                      -- 1571: a posted deposit's line: what a credit note may still take of it (TTC)
                                      'creditLeftTtcCentimes', dl.ttc_centimes)
                                    ORDER BY l.position)
                               FROM public.invoice_lines l
                               LEFT JOIN public.items item ON item.company_id = l.company_id AND item.id = l.item_id
                               LEFT JOIN app.deposit_credit_left(CASE WHEN i.is_deposit AND i.status = 'posted' THEN i.id END) dl
                                 ON dl.invoice_line_id = l.id
                              WHERE l.company_id = i.company_id AND l.invoice_id = i.id), '[]'::json))
                    FROM public.invoices i
                    JOIN public.customers c ON c.company_id = i.company_id AND c.id = i.customer_id
                    LEFT JOIN app.document_open('in', ARRAY[$1::uuid], app.today()) o ON o.document_id = i.id
                    CROSS JOIN LATERAL app.invoice_withheld_excess(i.id) x
                   WHERE i.company_id = app.current_company_id() AND i.id = $1) AS invoice
                 , CASE WHEN $2::boolean THEN app.draft_revision('invoice', $1) END AS revision
            FROM g`,
    params: (i) => [i.invoiceId, i.withRevision ?? false],
    guard: { permission: 'sales.view' },
    map: (rows) => withRevision(withoutEmptyExtras(col(rows, 'invoice')), rows) as never,
  }),

  registerOp(invoicesCreateFromDeliveries, {
    // 0074: replay-safe (the same note set in any order + same date -> the same draft).
    sql: `SELECT app.create_invoice_from_delivery_notes_once($1, $2::uuid[], $3::date)::text AS id`,
    params: (i) => [i.clientEventId, i.deliveryNoteIds, i.invoiceDate],
    guard: { permission: 'sales.manage' },
    map: idOf,
  }),
  registerOp(invoicesCancelDraft, {
    sql: `SELECT app.cancel_draft_invoice($1) AS done`,
    params: (i) => [i.invoiceId],
    guard: { permission: 'sales.manage' },
    map: ok,
  }),
];

// Comptabilité reads (Plan 4b). Existing tables / functions only; the S1 pattern (permission CTE,
// JSON built under RLS, ListQuery values compared inside one fixed statement).
// List params: $1 filters, $2 groupBy, $3 search field, $4 search text, $5 sort field, $6 dir,
// $7 offset, $8 limit, $9 group key on, $10 group key value.
import {
  accountingDashboard,
  accountingInvoiceGaps,
  billsGet,
  billsList,
  cashRegisters,
  cashRegistersCreate,
  cashSetDefaultRegister,
  paymentsGet,
  paymentsList,
  supplierPaymentsGet,
  payablesAging,
  receivablesAging,
  supplierPaymentsList,
  vatRecoverableExpenses,
  vatSummary,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, int, monthDays, onlyWhereSet, pageOf, str, strOrNull, withRevision } from '../rows.js';

const col = (rows: Record<string, unknown>[], name: string): unknown => rows[0]?.[name] ?? null;
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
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

/**
 * 1601: a customer payment carries refundedCentimes only when part of it was given back. The web client reads answers
 * strictly: a tab opened before the release would fail on a key it does not know, so nearly every row stays as it was.
 */
const onlyRefunded = (payment: { refundedCentimes?: number } | null) => {
  if (payment && !payment.refundedCentimes) delete payment.refundedCentimes;
  return payment;
};

const agingMap = (rows: Record<string, unknown>[]) =>
  rows.map((r) => ({
    partnerId: str(r.partner_id),
    partnerName: strOrNull(r.partner_name),
    totalOpenCentimes: int(r.total_open_centimes),
    notDueCentimes: int(r.not_due_centimes),
    d1To30Centimes: int(r.d1_30_centimes),
    d31To60Centimes: int(r.d31_60_centimes),
    d61To90Centimes: int(r.d61_90_centimes),
    d90PlusCentimes: int(r.d90_plus_centimes),
    pendingInstrumentsCentimes: int(r.pending_instruments_centimes),
    unallocatedCentimes: int(r.unallocated_centimes),
    creditCentimes: int(r.credit_centimes),
  }));

export const ACCOUNTING_ENTRIES = [
  // Comptabilité home cards (0076 brief). Each section only for a caller who may see it: the CASE
  // branch (and its sub-select) runs only then, so app.cash_position (which refuses without
  // cash.view) is never called for anyone else. unpaid / overdue: app.document_open over every
  // posted / confirmed document of the company, today (the same figures as the list fields).
  registerOp(accountingDashboard, {
    sql: `WITH g AS MATERIALIZED (
            SELECT app.require_member() AS ok, date_trunc('week', app.today()::timestamp)::date AS monday
          ),
          me AS MATERIALIZED (
            SELECT app.has_permission('sales.view') AND app.has_permission('payments.view') AS sales,
                   app.has_permission('purchases.view') AS bills,
                   app.has_permission('purchases.view') AND app.has_permission('supplier_payments.view') AS bill_pay,
                   app.has_permission('cash.view') AS cash
          ), totals AS MATERIALIZED (
            SELECT j.side, json_build_object('count', count(*) FILTER (WHERE o.open_centimes > 0)::int,
                                     'centimes', coalesce(sum(o.open_centimes) FILTER (WHERE o.open_centimes > 0), 0)::bigint) AS unpaid,
                   json_build_object('count', count(*) FILTER (WHERE o.overdue_days > 0)::int,
                                     'centimes', coalesce(sum(o.open_centimes) FILTER (WHERE o.overdue_days > 0), 0)::bigint) AS overdue,
                   CASE WHEN $1::boolean THEN json_build_object(
                     'earlier', coalesce(sum(o.open_centimes) FILTER (WHERE $1::boolean AND o.due_date < g.monday - 7), 0)::text,
                     'lastWeek', coalesce(sum(o.open_centimes) FILTER (WHERE $1::boolean AND o.due_date >= g.monday - 7 AND o.due_date < g.monday), 0)::text,
                     'thisWeek', coalesce(sum(o.open_centimes) FILTER (WHERE $1::boolean AND o.due_date >= g.monday AND o.due_date < g.monday + 7), 0)::text,
                     'nextWeek', coalesce(sum(o.open_centimes) FILTER (WHERE $1::boolean AND o.due_date >= g.monday + 7 AND o.due_date < g.monday + 14), 0)::text,
                     'week2', coalesce(sum(o.open_centimes) FILTER (WHERE $1::boolean AND o.due_date >= g.monday + 14 AND o.due_date < g.monday + 21), 0)::text,
                     'later', coalesce(sum(o.open_centimes) FILTER (WHERE $1::boolean AND o.due_date >= g.monday + 21), 0)::text,
                     'undated', coalesce(sum(o.open_centimes) FILTER (WHERE $1::boolean AND o.due_date IS NULL), 0)::text
                   ) END AS due
              FROM g CROSS JOIN me
              CROSS JOIN LATERAL (VALUES ('in', me.sales), ('out', me.bill_pay)) j(side, allowed)
              LEFT JOIN LATERAL app.document_open(j.side, NULL, app.today()) o ON true
             WHERE j.allowed
             GROUP BY j.side
          )
          SELECT g.ok IS NULL AS checked,
                 CASE WHEN me.sales THEN (
                   SELECT json_build_object(
                            'draft', (SELECT json_build_object('count', count(*)::int, 'centimes', coalesce(sum(i.ttc_centimes), 0)::bigint)
                                        FROM public.invoices i
                                       WHERE i.company_id = app.current_company_id() AND i.kind = 'invoice' AND i.status = 'draft'),
                            'unpaid', so.unpaid, 'overdue', so.overdue)) END AS sales,
                 CASE WHEN me.bills THEN json_build_object(
                   'toValidate', (SELECT json_build_object('count', count(*)::int, 'centimes', coalesce(sum(b.total_centimes), 0)::bigint)
                                    FROM public.supplier_invoices b
                                   WHERE b.company_id = app.current_company_id() AND b.status IN ('proposed', 'needs_check')),
                   'unpaid', CASE WHEN me.bill_pay THEN bo.unpaid END,
                   'overdue', CASE WHEN me.bill_pay THEN bo.overdue END) END AS bills,
                 CASE WHEN me.cash THEN (
                   SELECT json_build_object('cashCentimes', c.cash_centimes, 'bankCentimes', c.bank_centimes, 'bankAsOf', c.bank_as_of, 'bankAccounts', c.accounts)
                     FROM app.cash_position_detail() c) END AS cash,
                 CASE WHEN $1::boolean THEN json_build_object(
                   'sales', CASE WHEN me.sales THEN so.due END,
                   'bills', CASE WHEN me.bill_pay THEN bo.due END,
                   'positions', CASE WHEN me.cash THEN app.accounting_cash_history() END
                 ) END AS charts
            FROM g CROSS JOIN me
            LEFT JOIN totals so ON so.side = 'in'
            LEFT JOIN totals bo ON bo.side = 'out'`,
    params: (input) => [input.includeCharts === true],
    guard: 'member_no_shop',
    map: (rows) => ({
      sales: col(rows, 'sales'), bills: col(rows, 'bills'), cash: col(rows, 'cash'),
      ...(col(rows, 'charts') === null ? {} : { charts: col(rows, 'charts') }),
    }) as never,
  }),

  // Separate yearly sequences. Never expand a skipped range into individual numbers
  // or infer gaps from the starting number, drafts, openings or a reserved counter.
  registerOp(accountingInvoiceGaps, {
    sql: `WITH g AS MATERIALIZED (
            SELECT app.require_permission('sales.view') AS sales,
                   app.require_permission('payments.view') AS payments,
                   app.require_permission('numbering.view') AS numbering
          ), series AS (
            SELECT i.id, i.display_number, i.kind, i.year, i.number,
                   lag(i.id) OVER w AS prev_id, lag(i.display_number) OVER w AS prev_ref,
                   lag(i.number) OVER w AS prev
              FROM public.invoices i
             WHERE i.company_id = app.current_company_id() AND i.status = 'posted'
               AND i.kind IN ('invoice', 'credit_note') AND i.number IS NOT NULL
            WINDOW w AS (PARTITION BY i.kind, i.year ORDER BY i.number)
          ), gaps AS (
            SELECT * FROM series WHERE number - prev > 1
             ORDER BY year DESC, kind, number LIMIT 31 OFFSET $1::int
          )
          SELECT g.sales IS NULL AND g.payments IS NULL AND g.numbering IS NULL AS checked,
                 coalesce((SELECT json_agg(json_build_object(
                   'kind', kind, 'year', year, 'beforeId', prev_id, 'beforeRef', prev_ref,
                   'afterId', id, 'afterRef', display_number, 'first', prev + 1, 'last', number - 1
                 ) ORDER BY year DESC, kind, number) FROM gaps), '[]'::json) AS ranges
            FROM g`,
    params: (i) => [i.offset],
    guard: { allOf: ['sales.view', 'payments.view', 'numbering.view'] },
    map: (rows) => col(rows, 'ranges') as never,
  }),

  registerOp(paymentsList, {
    sql: `WITH g AS (SELECT app.require_permission('payments.view') AS ok),
          base AS (
            SELECT p.id, p.number, p.year, p.method::text AS method, p.status::text AS status, p.amount_centimes, p.paid_on, p.due_date,
                   p.customer_id AS partner_id, c.name AS partner_name, p.instrument_number, p.created_at,
                   (SELECT coalesce(sum(a.amount_centimes), 0) FROM public.payment_allocations a
                     WHERE a.company_id = p.company_id AND a.payment_id = p.id AND a.released_at IS NULL)::bigint AS allocated,
                   (SELECT coalesce(sum(l.amount_centimes), 0) FROM public.customer_refund_lines l
                      JOIN public.customer_refunds f ON f.company_id = l.company_id AND f.id = l.refund_id AND f.cancelled_at IS NULL
                     WHERE l.company_id = p.company_id AND l.payment_id = p.id)::bigint AS refunded
              FROM public.payments p
              LEFT JOIN public.customers c ON c.company_id = p.company_id AND c.id = p.customer_id
             WHERE p.company_id = app.current_company_id() AND p.direction = 'in'
               AND (NOT ($1::text[] && ARRAY['recorded', 'deposited', 'cleared', 'bounced', 'cancelled', 'endorsed']) OR p.status::text = ANY ($1::text[]))
               AND (NOT ($1::text[] && ARRAY['cash', 'cheque', 'transfer', 'lcn']) OR p.method::text = ANY ($1::text[]))
               AND ($3::text IS NULL
                    OR ($3::text = 'partner' AND strpos(lower(coalesce(c.name, '')), lower($4::text)) > 0)
                    OR ($3::text = 'number' AND (p.number::text = $4::text OR
                        p.year::text || '/' || lpad(p.number::text, greatest(4, length(p.number::text)), '0') = replace($4::text, '-', '/'))))
               AND (NOT $9::boolean OR ($2::text IS NOT NULL AND (CASE $2::text WHEN 'partner' THEN p.customer_id::text
                    WHEN 'status' THEN p.status::text ELSE p.method::text END) IS NOT DISTINCT FROM $10::text))
          ),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'date' AND $6::text = 'asc' THEN b.paid_on END ASC,
                     CASE WHEN $5::text = 'date' AND $6::text = 'desc' THEN b.paid_on END DESC,
                     CASE WHEN $5::text = 'amount' AND $6::text = 'asc' THEN b.amount_centimes END ASC,
                     CASE WHEN $5::text = 'amount' AND $6::text = 'desc' THEN b.amount_centimes END DESC,
                     CASE WHEN $5::text = 'partner' AND $6::text = 'asc' THEN lower(b.partner_name) END ASC,
                     CASE WHEN $5::text = 'partner' AND $6::text = 'desc' THEN lower(b.partner_name) END DESC,
                     CASE WHEN $5::text = 'status' AND $6::text = 'asc' THEN b.status END ASC,
                     CASE WHEN $5::text = 'status' AND $6::text = 'desc' THEN b.status END DESC,
                     b.created_at DESC, b.id) AS rn
              FROM base b
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', coalesce(sum(amount_centimes), 0)::bigint) FROM base) AS totals,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'number', r.number, 'year', r.year, 'method', r.method, 'status', r.status,
                           'amountCentimes', r.amount_centimes, 'allocatedCentimes', r.allocated, 'refundedCentimes', r.refunded, 'paidOn', r.paid_on, 'dueDate', r.due_date,
                           'partnerId', r.partner_id, 'partnerName', r.partner_name, 'instrumentNumber', r.instrument_number) ORDER BY r.rn)
                    FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.label, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', x.amt)
                                  ORDER BY x.label, x.key)
                    FROM (SELECT CASE $2::text WHEN 'partner' THEN b.partner_id::text WHEN 'status' THEN b.status ELSE b.method END AS key,
                                 CASE $2::text WHEN 'partner' THEN b.partner_name WHEN 'status' THEN b.status ELSE b.method END AS label,
                                 count(*)::int AS n, sum(b.amount_centimes)::bigint AS amt
                            FROM base b WHERE $2::text IS NOT NULL GROUP BY 1, 2) x) AS groups
            FROM g`,
    params: listParams,
    guard: { permission: 'payments.view' },
    map: (rows) => {
      for (const r of arr(rows[0]?.list)) onlyRefunded(r as { refundedCentimes?: number });
      return pageOf(rows);
    },
  }),

  registerOp(supplierPaymentsList, {
    sql: `WITH g AS (SELECT app.require_permission('supplier_payments.view') AS ok),
          base AS (
            SELECT p.id, p.number, p.year, p.method::text AS method, p.status::text AS status, p.amount_centimes, p.paid_on, p.due_date,
                   p.supplier_id AS partner_id, s.name AS partner_name, p.instrument_number, p.created_at,
                   (SELECT coalesce(sum(a.amount_centimes), 0) FROM public.payment_allocations a
                     WHERE a.company_id = p.company_id AND a.payment_id = p.id AND a.released_at IS NULL)::bigint AS allocated
              FROM public.payments p
              LEFT JOIN public.suppliers s ON s.company_id = p.company_id AND s.id = p.supplier_id
             WHERE p.company_id = app.current_company_id() AND p.direction = 'out'
               AND (NOT ($1::text[] && ARRAY['recorded', 'deposited', 'cleared', 'bounced', 'cancelled', 'endorsed']) OR p.status::text = ANY ($1::text[]))
               AND (NOT ($1::text[] && ARRAY['cash', 'cheque', 'transfer', 'lcn']) OR p.method::text = ANY ($1::text[]))
               AND ($3::text IS NULL
                    OR ($3::text = 'partner' AND strpos(lower(coalesce(s.name, '')), lower($4::text)) > 0)
                    OR ($3::text = 'number' AND (p.number::text = $4::text OR
                        p.year::text || '/' || lpad(p.number::text, greatest(4, length(p.number::text)), '0') = replace($4::text, '-', '/'))))
               AND (NOT $9::boolean OR ($2::text IS NOT NULL AND (CASE $2::text WHEN 'partner' THEN p.supplier_id::text
                    WHEN 'status' THEN p.status::text ELSE p.method::text END) IS NOT DISTINCT FROM $10::text))
          ),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'date' AND $6::text = 'asc' THEN b.paid_on END ASC,
                     CASE WHEN $5::text = 'date' AND $6::text = 'desc' THEN b.paid_on END DESC,
                     CASE WHEN $5::text = 'amount' AND $6::text = 'asc' THEN b.amount_centimes END ASC,
                     CASE WHEN $5::text = 'amount' AND $6::text = 'desc' THEN b.amount_centimes END DESC,
                     CASE WHEN $5::text = 'partner' AND $6::text = 'asc' THEN lower(b.partner_name) END ASC,
                     CASE WHEN $5::text = 'partner' AND $6::text = 'desc' THEN lower(b.partner_name) END DESC,
                     CASE WHEN $5::text = 'status' AND $6::text = 'asc' THEN b.status END ASC,
                     CASE WHEN $5::text = 'status' AND $6::text = 'desc' THEN b.status END DESC,
                     b.created_at DESC, b.id) AS rn
              FROM base b
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', coalesce(sum(amount_centimes), 0)::bigint) FROM base) AS totals,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'number', r.number, 'year', r.year, 'method', r.method, 'status', r.status,
                           'amountCentimes', r.amount_centimes, 'allocatedCentimes', r.allocated, 'paidOn', r.paid_on, 'dueDate', r.due_date,
                           'partnerId', r.partner_id, 'partnerName', r.partner_name, 'instrumentNumber', r.instrument_number) ORDER BY r.rn)
                    FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.label, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', x.amt)
                                  ORDER BY x.label, x.key)
                    FROM (SELECT CASE $2::text WHEN 'partner' THEN b.partner_id::text WHEN 'status' THEN b.status ELSE b.method END AS key,
                                 CASE $2::text WHEN 'partner' THEN b.partner_name WHEN 'status' THEN b.status ELSE b.method END AS label,
                                 count(*)::int AS n, sum(b.amount_centimes)::bigint AS amt
                            FROM base b WHERE $2::text IS NOT NULL GROUP BY 1, 2) x) AS groups
            FROM g`,
    params: listParams,
    guard: { permission: 'supplier_payments.view' },
    map: pageOf,
  }),

  // One per direction, as the payments policy: customer payments need payments.view, supplier
  // payments supplier_payments.view.
  registerOp(paymentsGet, {
    sql: `WITH g AS (SELECT app.require_permission('payments.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', p.id, 'number', p.number, 'year', p.year, 'method', p.method, 'status', p.status,
                           'amountCentimes', p.amount_centimes, 'paidOn', p.paid_on, 'dueDate', p.due_date, 'direction', p.direction,
                           'partnerId', coalesce(p.customer_id, p.supplier_id), 'partnerName', coalesce(c.name, s.name),
                           'instrumentNumber', p.instrument_number, 'bankName', p.bank_name, 'drawerName', p.drawer_name, 'note', p.note,
                           'rejectReasonCode', p.reject_reason_code, 'rejectReason', p.reject_reason,
                           'followUp', app.instrument_follow_up(p.id),
                           'createdAt', p.created_at,
                           'allocatedCentimes', (SELECT coalesce(sum(a.amount_centimes), 0) FROM public.payment_allocations a
                                                  WHERE a.company_id = p.company_id AND a.payment_id = p.id AND a.released_at IS NULL),
                           'refundedCentimes', (SELECT coalesce(sum(l.amount_centimes), 0) FROM public.customer_refund_lines l
                                                  JOIN public.customer_refunds f ON f.company_id = l.company_id AND f.id = l.refund_id AND f.cancelled_at IS NULL
                                                 WHERE l.company_id = p.company_id AND l.payment_id = p.id),
                           'allocations', coalesce((
                             SELECT json_agg(json_build_object(
                                      'documentId', coalesce(a.invoice_id, a.supplier_invoice_id),
                                      'displayNumber', coalesce(i.display_number, i.opening_ref, si.supplier_ref, si.opening_ref),
                                      'amountCentimes', a.amount_centimes, 'released', a.released_at IS NOT NULL) ORDER BY a.id)
                               FROM public.payment_allocations a
                               LEFT JOIN public.invoices i ON i.company_id = a.company_id AND i.id = a.invoice_id
                               LEFT JOIN public.supplier_invoices si ON si.company_id = a.company_id AND si.id = a.supplier_invoice_id
                              WHERE a.company_id = p.company_id AND a.payment_id = p.id), '[]'::json))
                    FROM public.payments p
                    LEFT JOIN public.customers c ON c.company_id = p.company_id AND c.id = p.customer_id
                    LEFT JOIN public.suppliers s ON s.company_id = p.company_id AND s.id = p.supplier_id
                   WHERE p.company_id = app.current_company_id() AND p.id = $1 AND p.direction = 'in') AS payment
            FROM g`,
    params: (i) => [i.paymentId],
    guard: { permission: 'payments.view' },
    map: (rows) => onlyRefunded(col(rows, 'payment') as { refundedCentimes?: number } | null) as never,
  }),

  registerOp(supplierPaymentsGet, {
    sql: `WITH g AS (SELECT app.require_permission('supplier_payments.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', p.id, 'number', p.number, 'year', p.year, 'method', p.method, 'status', p.status,
                           'amountCentimes', p.amount_centimes, 'paidOn', p.paid_on, 'dueDate', p.due_date, 'direction', p.direction,
                           'partnerId', coalesce(p.customer_id, p.supplier_id), 'partnerName', coalesce(c.name, s.name),
                           'instrumentNumber', p.instrument_number, 'bankName', p.bank_name, 'drawerName', p.drawer_name, 'note', p.note,
                           'rejectReasonCode', p.reject_reason_code, 'rejectReason', p.reject_reason,
                           'followUp', app.instrument_follow_up(p.id),
                           'createdAt', p.created_at,
                           'allocatedCentimes', (SELECT coalesce(sum(a.amount_centimes), 0) FROM public.payment_allocations a
                                                  WHERE a.company_id = p.company_id AND a.payment_id = p.id AND a.released_at IS NULL),
                           'allocations', coalesce((
                             SELECT json_agg(json_build_object(
                                      'documentId', coalesce(a.invoice_id, a.supplier_invoice_id),
                                      'displayNumber', coalesce(i.display_number, i.opening_ref, si.supplier_ref, si.opening_ref),
                                      'amountCentimes', a.amount_centimes, 'released', a.released_at IS NOT NULL) ORDER BY a.id)
                               FROM public.payment_allocations a
                               LEFT JOIN public.invoices i ON i.company_id = a.company_id AND i.id = a.invoice_id
                               LEFT JOIN public.supplier_invoices si ON si.company_id = a.company_id AND si.id = a.supplier_invoice_id
                              WHERE a.company_id = p.company_id AND a.payment_id = p.id), '[]'::json))
                    FROM public.payments p
                    LEFT JOIN public.customers c ON c.company_id = p.company_id AND c.id = p.customer_id
                    LEFT JOIN public.suppliers s ON s.company_id = p.company_id AND s.id = p.supplier_id
                   WHERE p.company_id = app.current_company_id() AND p.id = $1 AND p.direction = 'out') AS payment
            FROM g`,
    params: (i) => [i.paymentId],
    guard: { permission: 'supplier_payments.view' },
    map: (rows) => col(rows, 'payment') as never,
  }),

  registerOp(billsList, {
    sql: `WITH g AS (SELECT app.require_permission('purchases.view') AS ok),
          cand AS (
            SELECT b.id, b.kind::text AS kind, b.status::text AS status, b.number, b.year, b.supplier_id, s.name AS supplier_name,
                   b.supplier_ref, b.opening_ref, b.invoice_date, b.due_date, b.total_centimes, b.vat_centimes, b.proposed_at,
                   (b.kind <> 'opening' AND b.photo_path IS NULL) AS without_file
              FROM public.supplier_invoices b
              LEFT JOIN public.suppliers s ON s.company_id = b.company_id AND s.id = b.supplier_id
             WHERE b.company_id = app.current_company_id()
               AND ($11::uuid IS NULL OR b.supplier_id = $11)
               AND (NOT ('without_file' = ANY ($1::text[])) OR (b.kind <> 'opening' AND b.photo_path IS NULL))
               AND (NOT ($1::text[] && ARRAY['proposed', 'needs_check', 'confirmed', 'rejected', 'cancelled']) OR b.status::text = ANY ($1::text[]))
               AND (NOT ($1::text[] && ARRAY['invoices', 'credit_notes'])
                    -- BTP-003: opening unpaid bills are bills to pay: listed with the invoices (the dashboard and the
                    -- aged payables count them), so "N factures à payer / en retard" opens the same N rows.
                    OR ('invoices' = ANY ($1::text[]) AND b.kind IN ('invoice', 'opening')) OR ('credit_notes' = ANY ($1::text[]) AND b.kind = 'credit_note'))
               AND ($3::text IS NULL
                    OR ($3::text = 'supplier' AND strpos(lower(coalesce(s.name, '')), lower($4::text)) > 0)
                    -- FW2: the reference as duplicate_document compares it (0026 index: lower(btrim(supplier_ref)))
                    OR ($3::text = 'reference' AND (lower(btrim(b.supplier_ref)) = lower(btrim($4::text))
                        OR (b.kind = 'opening' AND lower(btrim(b.opening_ref)) = lower(btrim($4::text))))))
               AND (NOT $9::boolean OR ($2::text IS NOT NULL AND (CASE $2::text WHEN 'supplier' THEN b.supplier_id::text
                    ELSE b.status::text END) IS NOT DISTINCT FROM $10::text))
          ),
          -- Open amounts (0074 / 0076 one pass): ONE call over the candidate ids (never the whole
          -- company): it feeds the payment filters, the page's fields and the openCentimes sums.
          -- No rows without supplier_payments.view (pv: the sums are then null, not 0).
          po AS MATERIALIZED (
            SELECT o.* FROM app.document_open('out', (SELECT coalesce(array_agg(x.id), ARRAY[]::uuid[]) FROM cand x), app.today()) o
          ),
          pv AS MATERIALIZED (SELECT app.has_permission('supplier_payments.view') AS ok),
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
                     CASE WHEN $5::text = 'date' AND $6::text = 'asc' THEN coalesce(b.invoice_date, b.proposed_at::date) END ASC,
                     CASE WHEN $5::text = 'date' AND $6::text = 'desc' THEN coalesce(b.invoice_date, b.proposed_at::date) END DESC,
                     CASE WHEN $5::text = 'due' AND $6::text = 'asc' THEN b.due_date END ASC,
                     CASE WHEN $5::text = 'due' AND $6::text = 'desc' THEN b.due_date END DESC,
                     CASE WHEN $5::text = 'total' AND $6::text = 'asc' THEN b.total_centimes END ASC,
                     CASE WHEN $5::text = 'total' AND $6::text = 'desc' THEN b.total_centimes END DESC,
                     CASE WHEN $5::text = 'supplier' AND $6::text = 'asc' THEN lower(b.supplier_name) END ASC,
                     CASE WHEN $5::text = 'supplier' AND $6::text = 'desc' THEN lower(b.supplier_name) END DESC,
                     CASE WHEN $5::text = 'status' AND $6::text = 'asc' THEN b.status END ASC,
                     CASE WHEN $5::text = 'status' AND $6::text = 'desc' THEN b.status END DESC,
                     b.proposed_at DESC, b.id) AS rn
              FROM base b
          ),
          page AS (SELECT r.* FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int)
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 -- BTP-007 / FIN-04: the footer sums the CONFIRMED bills shown (a draft, rejected or cancelled row is
                 -- not counted). An opening bill (confirmed) carries one amount (TTC, no VAT split): in the TTC sum like
                 -- its Total cell, out of the HT sum (null when every confirmed row is an opening). With withOpening (new
                 -- web only) openingCentimes = the openings' share of ttcCentimes. Without it the totals keep the old shape.
                 (SELECT CASE WHEN $12::boolean THEN (t.o::jsonb || jsonb_build_object('openingCentimes', t.op))::json ELSE t.o END
                    FROM (SELECT json_build_object('count', count(*)::int,
                                           'htCentimes', CASE WHEN bool_and(kind = 'opening') FILTER (WHERE status = 'confirmed') THEN NULL
                                                              ELSE coalesce(sum(total_centimes - vat_centimes) FILTER (WHERE status = 'confirmed' AND kind <> 'opening'), 0) END::bigint,
                                           'ttcCentimes', coalesce(sum(total_centimes) FILTER (WHERE status = 'confirmed'), 0)::bigint,
                                           'openCentimes', CASE WHEN (SELECT ok FROM pv) THEN coalesce(sum(open_c), 0)::bigint END) AS o,
                                 coalesce(sum(total_centimes) FILTER (WHERE status = 'confirmed' AND kind = 'opening'), 0)::bigint AS op
                            FROM base) t) AS totals,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'kind', r.kind, 'status', r.status, 'number', r.number, 'year', r.year, 'supplierId', r.supplier_id,
                           'supplierName', r.supplier_name, 'supplierRef', r.supplier_ref, 'invoiceDate', r.invoice_date, 'dueDate', r.due_date,
                           'openingRef', r.opening_ref, 'totalCentimes', r.total_centimes,
                           'vatCentimes', r.vat_centimes, 'withoutFile', r.without_file,
                           'openCentimes', r.open_c, 'paymentState', r.pay_state, 'overdueDays', r.overdue) ORDER BY r.rn)
                    FROM page r) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.label, 'count', x.n, 'htCentimes', x.ht, 'ttcCentimes', x.ttc,
                                                    'openCentimes', CASE WHEN (SELECT ok FROM pv) THEN x.open END)
                                  ORDER BY x.label, x.key)
                    FROM (SELECT CASE $2::text WHEN 'supplier' THEN b.supplier_id::text ELSE b.status END AS key,
                                 CASE $2::text WHEN 'supplier' THEN b.supplier_name ELSE b.status END AS label,
                                 count(*)::int AS n,
                                 CASE WHEN bool_and(b.kind = 'opening') FILTER (WHERE b.status = 'confirmed') THEN NULL
                                      ELSE coalesce(sum(b.total_centimes - b.vat_centimes) FILTER (WHERE b.status = 'confirmed' AND b.kind <> 'opening'), 0) END::bigint AS ht,
                                 coalesce(sum(b.total_centimes) FILTER (WHERE b.status = 'confirmed'), 0)::bigint AS ttc,
                                 coalesce(sum(b.open_c), 0)::bigint AS open
                            FROM base b WHERE $2::text IS NOT NULL GROUP BY 1, 2) x) AS groups
            FROM g`,
    params: i => [...listParams(i), i.supplierId ?? null, i.withOpening === true],
    guard: { permission: 'purchases.view' },
    map: pageOf,
  }),

  registerOp(billsGet, {
    sql: `WITH g AS (SELECT app.require_permission('purchases.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', b.id, 'kind', b.kind, 'status', b.status, 'number', b.number, 'year', b.year, 'supplierId', b.supplier_id,
                           'supplierName', s.name, 'supplierRef', b.supplier_ref, 'invoiceDate', b.invoice_date, 'dueDate', b.due_date,
                           'openingRef', b.opening_ref, 'totalCentimes', b.total_centimes,
                           'vatCentimes', b.vat_centimes, 'checkReason', b.check_reason,
                           'photoPath', b.photo_path, 'withoutFile', (b.kind <> 'opening' AND b.photo_path IS NULL),
                           'inboxItemId', (SELECT i.id FROM public.inbox_items i
                              WHERE i.company_id = b.company_id AND i.linked_type = 'supplier_invoice'
                                AND i.linked_id = b.id AND i.binned_at IS NULL AND i.hr_gate = 'clear'
                                AND app.has_permission('inbox.view') ORDER BY i.id LIMIT 1),
                           'madeWithoutFile', b.made_without_file, 'fromPurchaseOrder', b.from_purchase_order, 'correctsId', b.corrects_id,
                           'fiscalOperation', b.cgi_operation, 'creditNoteReason', app.supplier_credit_note_reason(b.id),
                           'fileCheck', (SELECT json_build_object(
                                           'checkId', k.check_id, 'status', k.status, 'requestedBy', k.requested_by,
                                           'requestedByName', k.requested_by_name, 'requestedAt', k.requested_at,
                                           'decidedBy', k.decided_by, 'decidedByName', k.decided_by_name, 'decidedAt', k.decided_at,
                                           'selfApproved', k.self_approved, 'matchesCurrent', k.matches_current)
                                           FROM app.supplier_invoice_check_state(b.id) k),
                           'openCentimes', o.open_centimes, 'overdueDays', o.overdue_days,
                           'paymentState', CASE WHEN o.state = 'paid' AND o.paid_centimes = 0 AND o.pending_centimes = 0 AND o.credited_centimes > 0
                                                THEN 'credited' ELSE o.state END,
                           'creditCentimes', o.credit_centimes, 'withheldExcessCentimes', app.bill_withheld_excess(b.id),
                           'withheldExcessMinCentimes', app.bill_withheld_excess_min(b.id),
                           'payments', coalesce((
                             SELECT json_agg(json_build_object(
                                      'allocationId', a.id, 'paymentId', p.id, 'number', p.number, 'year', p.year, 'method', p.method,
                                      'status', p.status, 'paidOn', p.paid_on, 'amountCentimes', a.amount_centimes,
                                      'released', a.released_at IS NOT NULL) ORDER BY p.paid_on, a.created_at, a.id)
                               FROM public.payment_allocations a
                               JOIN public.payments p ON p.company_id = a.company_id AND p.id = a.payment_id
                              WHERE a.company_id = b.company_id AND a.supplier_invoice_id = b.id), '[]'::json),
                           'lines', coalesce((
                             SELECT json_agg(json_build_object(
                                      'id', l.id, 'originalLineId', l.original_line_id, 'position', l.position,
                                      'itemId', l.item_id, 'receiptLineId', l.receipt_line_id, 'poServiceLineId', l.po_service_line_id, 'projectId', l.project_id,
                                      'purchaseOrderId', po.id, 'receiptId', rc.id,
                                      'purchaseOrderNumber', CASE WHEN po.year IS NOT NULL AND po.number IS NOT NULL
                                                                  THEN app._doc_display_number('purchase_order', po.year, po.number) END,
                                      'receiptNumber', CASE WHEN rc.year IS NOT NULL AND rc.number IS NOT NULL
                                                            THEN app._doc_display_number('receipt', rc.year, rc.number) END,
                                      'receiptSourceNumber', CASE WHEN rc.id IS NOT NULL AND po.year IS NOT NULL AND po.number IS NOT NULL
                                                                  THEN app._doc_display_number('purchase_order', po.year, po.number)
                                                                  WHEN rc.year IS NOT NULL AND rc.number IS NOT NULL
                                                                  THEN app._doc_display_number('receipt', rc.year, rc.number) END,
                                      'description', coalesce(l.description, i.name), 'qty', l.qty::text,
                                      'isService', CASE WHEN i.item_type = 'service' THEN true END, -- 1604
                                      'lineTotalCentimes', l.line_total_centimes, 'vatCentimes', l.vat_centimes, 'vatRateBp', l.vat_rate_bp)
                                    ORDER BY l.position)
                               FROM public.supplier_invoice_lines l
                               LEFT JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
                               LEFT JOIN public.receipt_lines rl ON rl.company_id = l.company_id AND rl.id = l.receipt_line_id
                               LEFT JOIN public.receipts rc ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id
                               LEFT JOIN public.purchase_order_lines pl ON pl.company_id = l.company_id AND pl.id = l.po_service_line_id
                               LEFT JOIN public.purchase_orders po ON po.company_id = l.company_id AND po.id = coalesce(rc.purchase_order_id, pl.purchase_order_id)
                              WHERE l.company_id = b.company_id AND l.supplier_invoice_id = b.id), '[]'::json))
                    FROM public.supplier_invoices b
                    LEFT JOIN public.suppliers s ON s.company_id = b.company_id AND s.id = b.supplier_id
                    LEFT JOIN app.document_open('out', ARRAY[$1::uuid], app.today()) o ON o.document_id = b.id
                   WHERE b.company_id = app.current_company_id() AND b.id = $1) AS bill
                 , CASE WHEN $2::boolean THEN app.draft_revision('bill', $1) END AS revision
            FROM g`,
    params: (i) => [i.billId, i.withRevision ?? false],
    guard: { permission: 'purchases.view' },
    map: (rows) => withRevision(onlyWhereSet(col(rows, 'bill'), ['isService']), rows) as never,
  }),

  registerOp(receivablesAging, {
    sql: `SELECT a.customer_id::text AS partner_id, c.name AS partner_name, a.total_open_centimes, a.not_due_centimes, a.d1_30_centimes,
                 a.d31_60_centimes, a.d61_90_centimes, a.d90_plus_centimes, a.pending_instruments_centimes, a.unallocated_centimes,
                 a.customer_credit_centimes AS credit_centimes
            FROM app.receivables_aging(coalesce($1::date, app.today())) a
            LEFT JOIN public.customers c ON c.company_id = app.current_company_id() AND c.id = a.customer_id
           ORDER BY a.total_open_centimes DESC, a.customer_id`,
    params: (i) => [i.asOf],
    guard: { permission: 'payments.view' },
    map: agingMap,
  }),
  registerOp(payablesAging, {
    sql: `SELECT a.supplier_id::text AS partner_id, s.name AS partner_name, a.total_open_centimes, a.not_due_centimes, a.d1_30_centimes,
                 a.d31_60_centimes, a.d61_90_centimes, a.d90_plus_centimes, a.pending_instruments_centimes, a.unallocated_centimes,
                 a.supplier_credit_centimes AS credit_centimes
            FROM app.payables_aging(coalesce($1::date, app.today())) a
            LEFT JOIN public.suppliers s ON s.company_id = app.current_company_id() AND s.id = a.supplier_id
           ORDER BY a.total_open_centimes DESC, a.supplier_id`,
    params: (i) => [i.asOf],
    guard: { permission: 'supplier_payments.view' },
    map: agingMap,
  }),

  registerOp(vatSummary, {
    sql: `SELECT (SELECT json_agg(json_build_object('side', v.side, 'source', v.source, 'vatRateBp', v.vat_rate_bp,
                                                   'baseHtCentimes', v.base_ht_centimes, 'vatCentimes', v.vat_centimes)
                                 ORDER BY v.side, v.source, v.vat_rate_bp NULLS LAST)
                    FROM app.vat_summary_range($1::date, $2::date) v) AS lines,
                 (SELECT json_agg(json_build_object('side', s.side, 'vatCentimes', s.vat_centimes) ORDER BY s.side)
                    FROM app.vat_settled_summary_range($1::date, $2::date) s) AS settled,
                 (SELECT json_agg(json_build_object('side', o.side, 'count', o.payment_count, 'totalCentimes', o.total_centimes) ORDER BY o.side)
                    FROM app.vat_settled_opening_range($1::date, $2::date) o) AS opening_settled`,
    // { year, month } -> its first and last day (0601: the month functions are this same range), { from, to } as sent.
    params: (i) => ('year' in i ? monthDays(i.year, i.month) : [i.from, i.to]),
    guard: { permission: 'vat.view' },
    map: (rows) => ({ lines: arr(col(rows, 'lines')), settled: arr(col(rows, 'settled')), openingSettled: arr(col(rows, 'opening_settled')) }) as never,
  }),

  // 1600: the expenses whose VAT is recoverable (the expenses sheet of the accountant file)
  registerOp(vatRecoverableExpenses, {
    sql: `SELECT json_agg(json_build_object('expenseId', v.expense_id, 'vatCentimes', v.vat_centimes)) AS list
            FROM app.expense_recoverable_vat($1::date, $2::date) v`,
    params: (i) => [i.from, i.to],
    guard: { permission: 'vat.view' },
    map: (rows) => arr(col(rows, 'list')) as never,
  }),

  registerOp(cashRegisters, {
    sql: `WITH g AS (SELECT app.require_permission('cash.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_agg(json_build_object('id', r.id, 'name', r.name, 'photoPath', r.photo_path, 'active', r.active, 'isDefault', r.is_default,
                                                    'balanceCentimes', coalesce(b.balance_centimes, 0)) ORDER BY lower(r.name), r.id)
                    FROM public.cash_registers r
                    LEFT JOIN public.cash_register_balances b ON b.register_id = r.id
                   WHERE r.company_id = app.current_company_id()) AS list
            FROM g`,
    params: () => [],
    guard: { permission: 'cash.view' },
    map: (rows) => arr(col(rows, 'list')) as never,
  }),

  registerOp(cashSetDefaultRegister, {
    sql: 'SELECT app.set_default_cash_register_once($1::uuid, $2::uuid)::text AS id',
    params: (i) => [i.clientEventId, i.registerId],
    guard: { permission: 'cash.manage' },
    map: idOf,
  }),
  registerOp(cashRegistersCreate, {
    sql: 'SELECT app.create_cash_register_once($1::uuid, $2::text, $3::text)::text AS id',
    params: (i) => [i.clientEventId, i.name, i.photoPath],
    guard: { permission: 'cash.manage' },
    map: idOf,
  }),
];

// Money spent, summed for the assistant's reports: confirmed supplier bills and confirmed expenses. One fixed statement each, the
// sums made by the database, at most 2000 rows (truncated flag). $1 grouped by, $2 supplier name, $3 from, $4 to.
import { AGG_MAX_CELLS, expensesAggregate, supplierInvoicesAggregate } from '@erp/contract';
import { registerOp } from '../op-registry.js';

const params = (i: { rows: string; supplier: string | null; dateFrom: string | null; dateTo: string | null }) => [i.rows, i.supplier, i.dateFrom, i.dateTo];
const map = (rows: Record<string, unknown>[]) =>
  ({
    cells: rows[0]?.list ?? [],
    truncated: Number(rows[0]?.ncells ?? 0) > AGG_MAX_CELLS,
    totals: rows[0]?.totals ?? null,
  }) as never;

export const SENTENCE_REPORT_ENTRIES = [
  registerOp(supplierInvoicesAggregate, {
    sql: `WITH g AS (SELECT app.require_permission('purchases.view') AS ok),
      lines AS (
        SELECT CASE $1::text WHEN 'supplier' THEN b.supplier_id::text ELSE to_char(b.invoice_date, 'YYYY-MM') END AS k,
               CASE $1::text WHEN 'supplier' THEN s.name ELSE to_char(b.invoice_date, 'YYYY-MM') END AS l,
               CASE WHEN b.kind = 'credit_note' THEN -1 ELSE 1 END AS sgn, b.total_centimes AS total, coalesce(b.vat_centimes, 0) AS vat
          FROM public.supplier_invoices b
          LEFT JOIN public.suppliers s ON s.company_id = b.company_id AND s.id = b.supplier_id
         WHERE b.company_id = app.current_company_id() AND b.status = 'confirmed' AND b.kind IN ('invoice', 'credit_note')
           AND ($2::text IS NULL OR strpos(lower(s.name), lower($2::text)) > 0)
           AND ($3::date IS NULL OR b.invoice_date >= $3::date) AND ($4::date IS NULL OR b.invoice_date <= $4::date)),
      cells AS (
        SELECT k, l, count(*)::int AS n, sum(sgn * total)::bigint AS ttc, sum(sgn * vat)::bigint AS vat FROM lines GROUP BY k, l
      )
      SELECT g.ok IS NULL AS checked,
             (SELECT count(*)::int FROM cells) AS ncells,
             (SELECT json_agg(json_build_object('rowKey', x.k, 'rowLabel', x.l, 'count', x.n, 'htCentimes', x.ttc - x.vat,
                                                'vatCentimes', x.vat, 'ttcCentimes', x.ttc) ORDER BY x.ttc DESC, x.l, x.k)
                FROM (SELECT * FROM cells ORDER BY ttc DESC, l, k LIMIT 2000) x) AS list,
             (SELECT json_build_object('count', count(*)::int, 'htCentimes', coalesce(sum(sgn * (total - vat)), 0)::bigint,
                                       'vatCentimes', coalesce(sum(sgn * vat), 0)::bigint, 'ttcCentimes', coalesce(sum(sgn * total), 0)::bigint)
                FROM lines) AS totals
        FROM g`,
    params,
    guard: { permission: 'purchases.view' },
    map,
  }),
  registerOp(expensesAggregate, {
    sql: `WITH g AS (SELECT app.require_permission('expenses.view') AS ok),
      lines AS (
        SELECT CASE $1::text WHEN 'category' THEN e.category_id::text WHEN 'supplier' THEN e.supplier_id::text ELSE to_char(e.expense_date, 'YYYY-MM') END AS k,
               CASE $1::text WHEN 'category' THEN c.name WHEN 'supplier' THEN s.name ELSE to_char(e.expense_date, 'YYYY-MM') END AS l,
               1 AS sgn, e.total_centimes AS total, coalesce(e.vat_centimes, 0) AS vat
          FROM public.expenses e
          LEFT JOIN public.expense_categories c ON c.company_id = e.company_id AND c.id = e.category_id
          LEFT JOIN public.suppliers s ON s.company_id = e.company_id AND s.id = e.supplier_id
         WHERE e.company_id = app.current_company_id() AND e.status = 'confirmed'
           AND ($2::text IS NULL OR strpos(lower(s.name), lower($2::text)) > 0)
           AND ($3::date IS NULL OR e.expense_date >= $3::date) AND ($4::date IS NULL OR e.expense_date <= $4::date)),
      cells AS (
        SELECT k, l, count(*)::int AS n, sum(sgn * total)::bigint AS ttc, sum(sgn * vat)::bigint AS vat FROM lines GROUP BY k, l
      )
      SELECT g.ok IS NULL AS checked,
             (SELECT count(*)::int FROM cells) AS ncells,
             (SELECT json_agg(json_build_object('rowKey', x.k, 'rowLabel', x.l, 'count', x.n, 'htCentimes', x.ttc - x.vat,
                                                'vatCentimes', x.vat, 'ttcCentimes', x.ttc) ORDER BY x.ttc DESC, x.l, x.k)
                FROM (SELECT * FROM cells ORDER BY ttc DESC, l, k LIMIT 2000) x) AS list,
             (SELECT json_build_object('count', count(*)::int, 'htCentimes', coalesce(sum(sgn * (total - vat)), 0)::bigint,
                                       'vatCentimes', coalesce(sum(sgn * vat), 0)::bigint, 'ttcCentimes', coalesce(sum(sgn * total), 0)::bigint)
                FROM lines) AS totals
        FROM g`,
    params,
    guard: { permission: 'expenses.view' },
    map,
  }),
] as const;

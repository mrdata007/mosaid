-- 0601 (L4 exports, lead change): the two VAT summaries for an inclusive day range [p_from, p_to].
--
-- The accountant workbook (api/src/export/accountant.ts) asks vat.summary for whole months by
-- { year, month } and for the first / last partial month of its period by exact days. These are the
-- same two functions as 0036 (rules, permission, output), with the month bounds replaced by the range:
--   * app.vat_summary_range: by document date, every source of 0036 4. with its date in the range
--     (a cancelled expense: kept in its expense day, reversed on its cancellation day, Africa/Casablanca).
--   * app.vat_settled_summary_range: by the day money moved, per document
--     settled(p_to) - settled(p_from - 1), the same settled(D) rule as 0036 4.
-- Both refuse a missing bound or p_from > p_to (invalid_event). vat.view, as 0036.
--
-- New names, not overloads: callers such as app.vat_summary($1, $2) with untyped parameters would
-- become ambiguous between (integer, integer) and (date, date).
--
-- The month functions now call the range ones with [first day, last day] of the month, so a month
-- and its days are one rule written once. Same answer as before: the month bounds 0036 used were
-- v_from = first day, v_to = first day of the next month (exclusive), v_last = v_to - 1,
-- v_prev = v_from - 1; with p_from = first day and p_to = last day the range function computes exactly
-- these four dates.

CREATE FUNCTION app.vat_summary_range(p_from date, p_to date)
  RETURNS TABLE (side text, source text, vat_rate_bp integer, base_ht_centimes bigint, vat_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_from date;
    v_to date;
  BEGIN
    PERFORM app.require_permission('vat.view');
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_company := app.current_company_id();
    v_from := p_from;
    v_to := p_to + 1;
    RETURN QUERY
      SELECT x.side, x.source, x.rate, sum(x.base)::bigint, sum(x.vat)::bigint
        FROM (
          SELECT 'collected'::text AS side, i.kind::text AS source, l.vat_rate_bp AS rate,
                 CASE i.kind WHEN 'credit_note' THEN -l.ht_centimes ELSE l.ht_centimes END AS base,
                 CASE i.kind WHEN 'credit_note' THEN -l.vat_centimes ELSE l.vat_centimes END AS vat
            FROM public.invoice_lines l
            JOIN public.invoices i ON i.id = l.invoice_id
           WHERE l.company_id = v_company AND i.status = 'posted' AND i.kind IN ('invoice', 'credit_note')
             AND i.invoice_date >= v_from AND i.invoice_date < v_to
          UNION ALL
          SELECT 'deductible', CASE s.kind WHEN 'credit_note' THEN 'supplier_credit_note' ELSE 'supplier_invoice' END, l.vat_rate_bp,
                 CASE s.kind WHEN 'credit_note' THEN -1 ELSE 1 END * (coalesce(l.line_total_centimes, 0) - coalesce(l.vat_centimes, 0)),
                 CASE s.kind WHEN 'credit_note' THEN -1 ELSE 1 END * coalesce(l.vat_centimes, 0)
            FROM public.supplier_invoice_lines l
            JOIN public.supplier_invoices s ON s.id = l.supplier_invoice_id
           WHERE l.company_id = v_company AND s.status = 'confirmed' AND s.kind IN ('invoice', 'credit_note')
             AND s.invoice_date >= v_from AND s.invoice_date < v_to
          UNION ALL
          SELECT 'deductible', 'expense', e.vat_rate_bp, e.total_centimes - e.vat_centimes, e.vat_centimes
            FROM public.expenses e
           WHERE e.company_id = v_company AND e.status::text IN ('confirmed', 'cancelled')
             AND e.expense_date >= v_from AND e.expense_date < v_to
          UNION ALL
          SELECT 'deductible', 'expense_cancelled', e.vat_rate_bp, -(e.total_centimes - e.vat_centimes), -e.vat_centimes
            FROM public.expenses e
           WHERE e.company_id = v_company AND e.status::text = 'cancelled'
             AND (e.cancelled_at AT TIME ZONE 'Africa/Casablanca')::date >= v_from
             AND (e.cancelled_at AT TIME ZONE 'Africa/Casablanca')::date < v_to
        ) x
       GROUP BY x.side, x.source, x.rate
       ORDER BY x.side, x.source, x.rate NULLS LAST;
  END
  $$;

CREATE FUNCTION app.vat_settled_summary_range(p_from date, p_to date)
  RETURNS TABLE (side text, vat_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_from date;
    v_to date;
    v_last date;
    v_prev date;
  BEGIN
    PERFORM app.require_permission('vat.view');
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_company := app.current_company_id();
    v_from := p_from;
    v_to := p_to + 1;
    v_last := p_to;
    v_prev := p_from - 1;
    RETURN QUERY
      WITH alloc AS (
        SELECT a.direction AS dir, a.amount_centimes AS amt,
               coalesce(a.invoice_id, a.supplier_invoice_id) AS doc,
               (SELECT min(h.on_day) FROM public.payment_status_history h
                 WHERE h.company_id = a.company_id AND h.payment_id = a.payment_id AND h.status = 'cleared') AS cd,
               CASE WHEN a.released_at IS NULL THEN NULL
                    ELSE coalesce(a.released_on, (a.released_at AT TIME ZONE 'Africa/Casablanca')::date)
               END AS rd
          FROM public.payment_allocations a
         WHERE a.company_id = v_company
      ),
      counted AS (
        SELECT al.dir, al.amt, al.doc, al.cd, al.rd
          FROM alloc al
         WHERE al.cd IS NOT NULL AND (al.rd IS NULL OR al.rd > al.cd)
      ),
      cn AS (
        SELECT i.corrects_invoice_id AS doc, 'in'::text AS dir, i.invoice_date AS day, i.ttc_centimes AS ttc, i.vat_centimes AS vat
          FROM public.invoices i
         WHERE i.company_id = v_company AND i.kind = 'credit_note' AND i.status = 'posted'
        UNION ALL
        SELECT s.corrects_id, 'out', s.invoice_date, s.total_centimes, s.vat_centimes
          FROM public.supplier_invoices s
         WHERE s.company_id = v_company AND s.kind = 'credit_note' AND s.status = 'confirmed'
      ),
      docs AS (
        SELECT i.id, 'in'::text AS dir, i.ttc_centimes AS ttc, i.vat_centimes AS vat
          FROM public.invoices i
         WHERE i.company_id = v_company AND i.kind = 'invoice' AND i.status = 'posted'
        UNION ALL
        SELECT s.id, 'out', s.total_centimes, s.vat_centimes
          FROM public.supplier_invoices s
         WHERE s.company_id = v_company AND s.kind = 'invoice' AND s.status = 'confirmed'
      ),
      -- Documents with an event in the range; by_alloc: an allocation counted or released in it.
      touched AS (
        SELECT ev.doc, ev.dir, bool_or(ev.by_alloc) AS by_alloc
          FROM (
            SELECT c.doc, c.dir, true AS by_alloc FROM counted c
             WHERE (c.cd >= v_from AND c.cd < v_to) OR (c.rd >= v_from AND c.rd < v_to)
            UNION ALL
            SELECT x.doc, x.dir, false FROM cn x WHERE x.day >= v_from AND x.day < v_to
          ) ev
         GROUP BY ev.doc, ev.dir
      ),
      net AS (
        SELECT dc.id, dc.dir, tc.by_alloc, ad.d,
               dc.ttc - coalesce((SELECT sum(x.ttc) FROM cn x WHERE x.doc = dc.id AND x.dir = dc.dir AND x.day <= ad.d), 0) AS t,
               dc.vat - coalesce((SELECT sum(x.vat) FROM cn x WHERE x.doc = dc.id AND x.dir = dc.dir AND x.day <= ad.d), 0) AS v
          FROM docs dc
          JOIN touched tc ON tc.doc = dc.id AND tc.dir = dc.dir
         CROSS JOIN unnest(ARRAY[v_prev, v_last]) AS ad (d)
      ),
      settled_at AS (
        SELECT n.id, n.dir, n.by_alloc, n.d,
               CASE WHEN coalesce(sum(c.amt), 0) = 0 THEN 0::numeric
                    WHEN sum(c.amt) >= n.t THEN n.v::numeric
                    ELSE sum(round(c.amt::numeric * n.v / nullif(n.t, 0)))
               END AS s
          FROM net n
          LEFT JOIN counted c ON c.doc = n.id AND c.dir = n.dir AND c.cd <= n.d AND (c.rd IS NULL OR c.rd > n.d)
         GROUP BY n.id, n.dir, n.by_alloc, n.d, n.t, n.v
      ),
      delta AS (
        SELECT sa.dir, sa.by_alloc, sum(CASE WHEN sa.d = v_last THEN sa.s ELSE -sa.s END) AS share
          FROM settled_at sa
         GROUP BY sa.id, sa.dir, sa.by_alloc
      ),
      final AS (
        SELECT CASE dl.dir WHEN 'in' THEN 'collected' ELSE 'deductible' END AS side, dl.share
          FROM delta dl
         WHERE dl.by_alloc OR dl.share <> 0
        UNION ALL
        SELECT 'deductible', e.vat_centimes::numeric
          FROM public.expenses e
         WHERE e.company_id = v_company AND e.status::text IN ('confirmed', 'cancelled')
           AND e.expense_date >= v_from AND e.expense_date < v_to
        UNION ALL
        SELECT 'deductible', -e.vat_centimes::numeric
          FROM public.expenses e
         WHERE e.company_id = v_company AND e.status::text = 'cancelled'
           AND (e.cancelled_at AT TIME ZONE 'Africa/Casablanca')::date >= v_from
           AND (e.cancelled_at AT TIME ZONE 'Africa/Casablanca')::date < v_to
      )
      SELECT f.side, sum(f.share)::bigint
        FROM final f
       GROUP BY f.side
       ORDER BY f.side;
  END
  $$;

-- The month versions: the same permission first (as 0036), then the month check (_month_start), then
-- the range of that month. CREATE OR REPLACE keeps their owner and grants.
CREATE OR REPLACE FUNCTION app.vat_summary(p_year integer, p_month integer)
  RETURNS TABLE (side text, source text, vat_rate_bp integer, base_ht_centimes bigint, vat_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_from date;
  BEGIN
    PERFORM app.require_permission('vat.view');
    v_from := app._month_start(p_year, p_month);
    RETURN QUERY
      SELECT r.side, r.source, r.vat_rate_bp, r.base_ht_centimes, r.vat_centimes
        FROM app.vat_summary_range(v_from, ((v_from + interval '1 month')::date - 1)) r
       ORDER BY r.side, r.source, r.vat_rate_bp NULLS LAST;
  END
  $$;

CREATE OR REPLACE FUNCTION app.vat_settled_summary(p_year integer, p_month integer)
  RETURNS TABLE (side text, vat_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_from date;
  BEGIN
    PERFORM app.require_permission('vat.view');
    v_from := app._month_start(p_year, p_month);
    RETURN QUERY
      SELECT r.side, r.vat_centimes
        FROM app.vat_settled_summary_range(v_from, ((v_from + interval '1 month')::date - 1)) r
       ORDER BY r.side;
  END
  $$;

ALTER FUNCTION app.vat_summary_range(date, date) OWNER TO app_owner;
ALTER FUNCTION app.vat_settled_summary_range(date, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.vat_summary_range(date, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.vat_settled_summary_range(date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.vat_summary_range(date, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.vat_settled_summary_range(date, date) TO app_user;

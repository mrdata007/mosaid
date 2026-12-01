-- 1050 (issue #188, A1 Option 2, MONEY - Fable review): moving a payment from invoice A to invoice B after a
-- VAT return has been filed for A's period regularises the change at the release date in the open period;
-- the closed period stays frozen, and A and B are never both settled by the same money at the same time.
--
-- Also aligns app.late_supplier_bills.settled_on (0167:511) with app._document_open_rows (0906) so a held
-- allocation's payment date is not leaked onto a past day, and aligns app.customer_statement (0900) RAS lines
-- with applied_on.
--
-- Restated functions and sources:
--   * app.vat_settled_summary_range(date, date)        <- 0601_vat_summary_range.sql
--   * app.vat_settled_opening_range(date, date)        <- 0781_vat_settled_opening_range.sql
--   * app._ledger_vat_sales(uuid, date)                <- 0311_ledger_vat.sql
--   * app.set_opening_vat_once(...)                    <- 0311_ledger_vat.sql
--   * app.late_supplier_bills(date, date)              <- 0167_instrument_portfolio.sql
--   * app.customer_statement(uuid, date, date)         <- 0900_customer_statement_ras.sql
--   * app.tg_cgi_allocation()                          <- 0328_locked_payment_settlement.sql (applied when 0329 installed)
--   * app._ledger_vat_historical_state(...)            <- 0318_ledger_vat_frozen_rates.sql + 0331_vat_posted_account_history.sql (applied when 0331 installed)

-- Allow pre-0328 upgrade tests (which apply >= 0400 migrations before 0328/0329) to compile cleanly.
SET LOCAL check_function_bodies = off;

-- Shared helpers: for allocations created at or after a release on the same payment or same document,
-- return the latest prior release day (released_on when present, else Casablanca day of released_at).
CREATE FUNCTION app._alloc_hold_days(p_company uuid)
  RETURNS TABLE (allocation_id uuid, hold_day date)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH rel_src AS MATERIALIZED (
      SELECT r.id, r.payment_id, r.invoice_id, r.supplier_invoice_id, r.released_at,
             coalesce(r.released_on, app._casablanca_day(r.released_at)) AS rd
        FROM public.payment_allocations r
       WHERE r.company_id = p_company AND r.released_at IS NOT NULL
    )
    SELECT h.id, max(h.rd)::date
      FROM (
        SELECT a.id, r.rd
          FROM rel_src r
          JOIN public.payment_allocations a ON a.company_id = p_company AND a.payment_id = r.payment_id
         WHERE a.id <> r.id AND a.created_at >= r.released_at
        UNION ALL
        SELECT a.id, r.rd
          FROM rel_src r
          JOIN public.payment_allocations a ON a.company_id = p_company AND a.invoice_id = r.invoice_id
         WHERE r.invoice_id IS NOT NULL AND a.id <> r.id AND a.created_at >= r.released_at
        UNION ALL
        SELECT a.id, r.rd
          FROM rel_src r
          JOIN public.payment_allocations a ON a.company_id = p_company AND a.supplier_invoice_id = r.supplier_invoice_id
         WHERE r.supplier_invoice_id IS NOT NULL AND a.id <> r.id AND a.created_at >= r.released_at
      ) h
     GROUP BY h.id
  $$;

CREATE FUNCTION app._alloc_hold_day(
  p_company uuid,
  p_alloc_id uuid,
  p_payment_id uuid,
  p_invoice_id uuid,
  p_supplier_invoice_id uuid,
  p_created_at timestamptz
) RETURNS date
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT max(rd)::date
      FROM (
        SELECT coalesce(r.released_on, app._casablanca_day(r.released_at)) AS rd
          FROM public.payment_allocations r
         WHERE r.company_id = p_company AND r.payment_id = p_payment_id
           AND r.id <> p_alloc_id AND r.released_at IS NOT NULL AND r.released_at <= p_created_at
        UNION ALL
        SELECT coalesce(r.released_on, app._casablanca_day(r.released_at)) AS rd
          FROM public.payment_allocations r
         WHERE p_invoice_id IS NOT NULL AND r.company_id = p_company AND r.invoice_id = p_invoice_id
           AND r.id <> p_alloc_id AND r.released_at IS NOT NULL AND r.released_at <= p_created_at
        UNION ALL
        SELECT coalesce(r.released_on, app._casablanca_day(r.released_at)) AS rd
          FROM public.payment_allocations r
         WHERE p_supplier_invoice_id IS NOT NULL AND r.company_id = p_company AND r.supplier_invoice_id = p_supplier_invoice_id
           AND r.id <> p_alloc_id AND r.released_at IS NOT NULL AND r.released_at <= p_created_at
      ) h
  $$;

ALTER FUNCTION app._alloc_hold_days(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._alloc_hold_days(uuid) FROM PUBLIC, app_user;
ALTER FUNCTION app._alloc_hold_day(uuid, uuid, uuid, uuid, uuid, timestamptz) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._alloc_hold_day(uuid, uuid, uuid, uuid, uuid, timestamptz) FROM PUBLIC, app_user;

-- 1. app.vat_settled_summary_range (0601_vat_summary_range.sql)
CREATE OR REPLACE FUNCTION app.vat_settled_summary_range(p_from date, p_to date)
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
      WITH holds AS MATERIALIZED (
        SELECT * FROM app._alloc_hold_days(v_company)
      ),
      alloc AS (
        SELECT a.direction AS dir, a.amount_centimes AS amt,
               coalesce(a.invoice_id, a.supplier_invoice_id) AS doc,
               CASE WHEN x.raw_cd IS NOT NULL THEN greatest(x.raw_cd, coalesce(hd.hold_day, x.raw_cd)) END AS cd,  -- 1050 (#188)
               CASE WHEN a.released_at IS NULL THEN NULL
                    ELSE coalesce(a.released_on, (a.released_at AT TIME ZONE 'Africa/Casablanca')::date)
               END AS rd
          FROM public.payment_allocations a
          LEFT JOIN holds hd ON hd.allocation_id = a.id
          CROSS JOIN LATERAL (
            SELECT (SELECT min(h.on_day) FROM public.payment_status_history h
                     WHERE h.company_id = a.company_id AND h.payment_id = a.payment_id AND h.status = 'cleared') AS raw_cd
          ) x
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

ALTER FUNCTION app.vat_settled_summary_range(date, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.vat_settled_summary_range(date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.vat_settled_summary_range(date, date) TO app_user;

-- 2. app.vat_settled_opening_range (0781_vat_settled_opening_range.sql)
CREATE OR REPLACE FUNCTION app.vat_settled_opening_range(p_from date, p_to date)
  RETURNS TABLE (side text, payment_count integer, total_centimes bigint)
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
      WITH holds AS MATERIALIZED (
        SELECT * FROM app._alloc_hold_days(v_company)
      ),
      alloc AS (
        SELECT a.direction AS dir, a.payment_id, a.amount_centimes AS amt,
               coalesce(a.invoice_id, a.supplier_invoice_id) AS doc,
               CASE WHEN x.raw_cd IS NOT NULL THEN greatest(x.raw_cd, coalesce(hd.hold_day, x.raw_cd)) END AS cd,  -- 1050 (#188)
               CASE WHEN a.released_at IS NULL THEN NULL
                    ELSE coalesce(a.released_on, (a.released_at AT TIME ZONE 'Africa/Casablanca')::date)
               END AS rd
          FROM public.payment_allocations a
          LEFT JOIN holds hd ON hd.allocation_id = a.id
          CROSS JOIN LATERAL (
            SELECT (SELECT min(h.on_day) FROM public.payment_status_history h
                     WHERE h.company_id = a.company_id AND h.payment_id = a.payment_id AND h.status = 'cleared') AS raw_cd
          ) x
         WHERE a.company_id = v_company
      ),
      counted AS (
        SELECT al.dir, al.payment_id, al.amt, al.doc, al.cd, al.rd
          FROM alloc al
         WHERE al.cd IS NOT NULL AND (al.rd IS NULL OR al.rd > al.cd)
      ),
      openings AS (
        SELECT i.id, 'in'::text AS dir
          FROM public.invoices i
         WHERE i.company_id = v_company AND i.kind = 'opening' AND i.status = 'posted'
        UNION ALL
        SELECT s.id, 'out'::text AS dir
          FROM public.supplier_invoices s
         WHERE s.company_id = v_company AND s.kind = 'opening' AND s.status = 'confirmed'
      ),
      settled AS (
        SELECT CASE c.dir WHEN 'in' THEN 'collected' ELSE 'deductible' END AS side,
               c.payment_id,
               (CASE WHEN c.cd >= v_from AND c.cd < v_to THEN c.amt ELSE 0 END
                - CASE WHEN c.rd >= v_from AND c.rd < v_to THEN c.amt ELSE 0 END)::bigint AS delta,
               (c.cd >= v_from AND c.cd < v_to AND (c.rd IS NULL OR c.rd >= v_to)) AS active_new
          FROM counted c
          JOIN openings o ON o.id = c.doc AND o.dir = c.dir
         WHERE (c.cd >= v_from AND c.cd < v_to) OR (c.rd >= v_from AND c.rd < v_to)
      )
      SELECT s.side,
             count(DISTINCT s.payment_id) FILTER (WHERE s.active_new)::integer AS payment_count,
             sum(s.delta)::bigint AS total_centimes
        FROM settled s
       GROUP BY s.side
      HAVING sum(s.delta) <> 0
       ORDER BY s.side;
  END
  $$;

ALTER FUNCTION app.vat_settled_opening_range(date, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.vat_settled_opening_range(date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.vat_settled_opening_range(date, date) TO app_user;

-- 3. app._ledger_vat_sales (0311_ledger_vat.sql)
CREATE OR REPLACE FUNCTION app._ledger_vat_sales(p_company uuid, p_as_of date)
  RETURNS TABLE (r_line text, r_rate integer, r_base bigint, r_vat bigint, r_flag text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  SET enable_nestloop = off   -- the planner sees the CTEs as one row and picks a nested loop over thousands of rows (15 s); hash joins read each table once
  SET plan_cache_mode = force_custom_plan   -- never a cached generic plan for these (date and company change every call)
  SET jit = off               -- with nested loops off the cost estimate is huge and JIT compiles for seconds (3 s of a 4 s run)
  AS $$
  #variable_conflict use_column
  DECLARE
    v_b date;
  BEGIN
    SELECT s.books_start INTO v_b FROM public.ledger_settings s WHERE s.company_id = p_company;
    IF v_b IS NULL OR p_as_of < v_b THEN
      RETURN;
    END IF;
    RETURN QUERY
    WITH cfg AS MATERIALIZED (SELECT * FROM app._ledger_vat_cfgs(p_company)),
    pay AS MATERIALIZED (SELECT * FROM app._ledger_vat_pays(p_company)),
    holds AS MATERIALIZED (SELECT * FROM app._alloc_hold_days(p_company)),  -- 1050 (#188)
    -- Regime debit: the VAT lines of the documents of the period (credit notes negative).
    deb AS (
      SELECT CASE WHEN x.rate = 0 THEN 'exempt:' || x.kind ELSE 'sales' END AS line, x.rate, sum(x.base)::bigint AS base, sum(x.vat)::bigint AS vat,
             NULL::text AS flag
        FROM (
          SELECT l.vat_rate_bp AS rate,
                 CASE WHEN l.vat_rate_bp = 0
                      THEN coalesce(app._ledger_vat_exempt_kind(i.company_id, l.id, l.invoice_id, l.position, l.description), c.default_exemption_kind) END AS kind,
                 CASE WHEN i.kind::text = 'credit_note' THEN -l.ht_centimes ELSE l.ht_centimes END AS base,
                 CASE WHEN i.kind::text = 'credit_note' THEN -l.vat_centimes ELSE l.vat_centimes END AS vat
            FROM public.invoices i
            JOIN cfg c ON i.invoice_date >= c.f AND i.invoice_date < c.t AND c.vat_regime = 'debit'
            JOIN public.invoice_lines l ON l.company_id = i.company_id AND l.invoice_id = i.id
           WHERE i.company_id = p_company AND i.status::text = 'posted' AND i.kind::text IN ('invoice', 'credit_note')
             AND i.invoice_date >= v_b AND i.invoice_date <= p_as_of
        ) x
       GROUP BY x.rate, x.kind
    ),
    -- Regime encaissement: per document, the VAT settled at p_as_of (0036 rule, D7 a, c, d, e, f).
    doc AS MATERIALIZED (
      SELECT i.id, i.kind::text AS kind, i.ttc_centimes AS ttc, i.vat_centimes AS vat,
             c.penalty_vat_due AS pen_due, c.default_exemption_kind AS dek, c.advance_vat_rate_bp AS adv
        FROM public.invoices i
        JOIN cfg c ON i.invoice_date >= c.f AND i.invoice_date < c.t AND c.vat_regime = 'encaissement'
       WHERE i.company_id = p_company AND i.status::text = 'posted' AND i.kind::text IN ('invoice', 'opening') AND i.invoice_date <= p_as_of
    ),
    cn AS (
      SELECT k.corrects_invoice_id AS id, sum(k.ttc_centimes)::bigint AS ttc, sum(k.vat_centimes)::bigint AS vat
        FROM public.invoices k
       WHERE k.company_id = p_company AND k.kind::text = 'credit_note' AND k.status::text = 'posted' AND k.invoice_date <= p_as_of
         AND k.corrects_invoice_id IN (SELECT doc.id FROM doc)
       GROUP BY k.corrects_invoice_id
    ),
    wh AS (
      SELECT w.invoice_id AS id, sum(w.amount_centimes)::bigint AS s, count(*) AS n
        FROM public.ledger_vat_withholdings w
       WHERE w.company_id = p_company AND w.invoice_id IN (SELECT doc.id FROM doc) AND w.withheld_on >= v_b AND w.withheld_on <= p_as_of
         AND (w.cancelled_on IS NULL OR w.cancelled_on > p_as_of)
       GROUP BY w.invoice_id
    ),
    hb AS (
      SELECT h.invoice_id AS id,
             coalesce(max(h.amount_centimes) FILTER (WHERE h.kind = 'retenue_source' AND h.amount_centimes > 0), 0)::bigint AS rs,
             coalesce(max(h.amount_centimes) FILTER (WHERE h.kind = 'penalite' AND h.amount_centimes > 0), 0)::bigint AS pen
        FROM public.invoice_holdbacks h
       WHERE h.company_id = p_company AND h.invoice_id IN (SELECT doc.id FROM doc)
       GROUP BY h.invoice_id
    ),
    s2 AS MATERIALIZED (
      SELECT d.id, d.kind, d.dek, d.pen_due,
             CASE WHEN d.kind = 'opening' THEN d.ttc ELSE d.ttc - coalesce(cn.ttc, 0) END AS t,
             CASE WHEN d.kind = 'opening'
                  THEN CASE WHEN ov.id IS NOT NULL THEN least(ov.vat_centimes, d.ttc)
                            ELSE round(d.ttc::numeric * d.adv / (10000 + d.adv))::bigint END
                  ELSE d.vat - coalesce(cn.vat, 0) END AS v,
             CASE WHEN d.kind = 'opening' THEN coalesce(ov.vat_rate_bp, d.adv) END AS orate,
             CASE WHEN d.kind = 'opening' AND ov.id IS NULL THEN 'opening_vat_unconfirmed' END AS flag,
             -- VAT withheld at source on this invoice: the recorded withholdings counted at p_as_of, else the décompte's holdback.
             CASE WHEN d.kind <> 'invoice' THEN 0::bigint WHEN coalesce(wh.s, 0) = 0 THEN coalesce(hb.rs, 0) ELSE wh.s END AS rs,
             CASE WHEN d.kind = 'invoice' THEN coalesce(hb.pen, 0) ELSE 0::bigint END AS pen_full,
             coalesce(wh.n, 0) AS wh_n
        FROM doc d
        LEFT JOIN cn ON cn.id = d.id
        LEFT JOIN wh ON wh.id = d.id
        LEFT JOIN hb ON hb.id = d.id
        LEFT JOIN public.ledger_opening_vat ov ON ov.company_id = p_company AND ov.invoice_id = d.id AND d.kind = 'opening'
    ),
    s3 AS MATERIALIZED (
      SELECT q.*, q.t - q.rs AS tp, greatest(q.v - q.rs, 0) AS vp FROM s2 q WHERE q.t - q.rs > 0
    ),
    al AS (
      SELECT a.invoice_id AS id, a.amount_centimes AS amt
        FROM public.payment_allocations a
        JOIN pay x ON x.payment_id = a.payment_id
        LEFT JOIN holds hd ON hd.allocation_id = a.id
       WHERE a.company_id = p_company AND a.invoice_id IN (SELECT s3.id FROM s3)
         AND x.eff IS NOT NULL AND x.eff >= v_b AND greatest(x.eff, coalesce(hd.hold_day, x.eff)) <= p_as_of  -- 1050 (#188)
         AND (x.ended IS NULL OR x.ended > p_as_of)
         AND (a.released_at IS NULL
              OR (coalesce(a.released_on, app._casablanca_day(a.released_at)) > p_as_of
                  AND coalesce(a.released_on, app._casablanca_day(a.released_at)) > greatest(x.eff, coalesce(hd.hold_day, x.eff))))
    ),
    s4 AS MATERIALIZED (
      SELECT q.*, g.sum_a,
             -- The penalty holdback always counts toward "fully paid" (the last allocation takes the rest); its own share is declared
             -- at the first payment only while penalty_vat_due is on (verdict Task 13 F1: off means "with the last payment").
             CASE WHEN q.pen_due THEN q.pen_full ELSE 0::bigint END AS pen
        FROM s3 q
        JOIN (SELECT a.id, sum(a.amt)::bigint AS sum_a
                FROM al a JOIN s3 z ON z.id = a.id GROUP BY a.id) g ON g.id = q.id
    ),
    s5 AS MATERIALIZED (
      SELECT q.*, q.sum_a + q.pen AS tot_a, (q.sum_a + q.pen_full >= q.tp) AS is_full,
             CASE WHEN q.sum_a + q.pen_full >= q.tp THEN q.vp
                  ELSE least(q.vp, greatest(0, round((q.sum_a + q.pen)::numeric * q.vp / q.tp)::bigint)) END AS sv  -- exact cumulative entitlement bounded by the invoiced VAT (0314 finding 1)
        FROM s4 q
    ),
    ln AS (
      SELECT z.id, z.rate, z.kind, sum(z.vat)::bigint AS v, sum(z.ht)::bigint AS b
        FROM (
          SELECT s.id, l.vat_rate_bp AS rate,
                 CASE WHEN l.vat_rate_bp = 0
                      THEN coalesce(app._ledger_vat_exempt_kind(l.company_id, l.id, l.invoice_id, l.position, l.description), s.dek) END AS kind,
                 l.vat_centimes AS vat, l.ht_centimes AS ht
            FROM s5 s JOIN public.invoice_lines l ON l.company_id = p_company AND l.invoice_id = s.id
           WHERE s.kind <> 'opening'
          UNION ALL
          SELECT s.id, l.vat_rate_bp,
                 CASE WHEN l.vat_rate_bp = 0
                      THEN coalesce(app._ledger_vat_exempt_kind(l.company_id, l.id, l.invoice_id, l.position, l.description), s.dek) END,
                 -l.vat_centimes, -l.ht_centimes
            FROM s5 s
            JOIN public.invoices k ON k.company_id = p_company AND k.corrects_invoice_id = s.id AND k.kind::text = 'credit_note'
                                  AND k.status::text = 'posted' AND k.invoice_date <= p_as_of
            JOIN public.invoice_lines l ON l.company_id = k.company_id AND l.invoice_id = k.id
           WHERE s.kind <> 'opening'
        ) z GROUP BY z.id, z.rate, z.kind
    ),
    arr AS (
      SELECT y.id, array_agg(y.rate ORDER BY y.rate, y.kind NULLS FIRST) AS rates, array_agg(y.v ORDER BY y.rate, y.kind NULLS FIRST) AS vats,
             array_agg(y.b ORDER BY y.rate, y.kind NULLS FIRST) AS bases, array_agg(y.kind ORDER BY y.rate, y.kind NULLS FIRST) AS kinds
        FROM ln y GROUP BY y.id
    ),
    fin AS (
      SELECT s.id, s.kind, s.flag, s.is_full, s.tot_a, s.tp, s.sv,
             CASE WHEN s.kind = 'opening' THEN ARRAY[s.orate] ELSE r.rates END AS rates,
             CASE WHEN s.kind = 'opening' THEN ARRAY[s.v] ELSE r.vats END AS vats,
             CASE WHEN s.kind = 'opening' THEN ARRAY[s.t - s.v] ELSE r.bases END AS bases,
             CASE WHEN s.kind = 'opening' THEN ARRAY[NULL::text] ELSE r.kinds END AS kinds
        FROM s5 s LEFT JOIN arr r ON r.id = s.id
    ),
    fin2 AS (
      SELECT f.*, app._ledger_vat_split_mono(f.sv, f.vats) AS shares FROM fin f
    ),
    -- (b) Advances: the part of a counted customer payment not allocated at p_as_of, taxed on its day at its own rate.
    adv AS MATERIALIZED (
      SELECT p.id, p.amount_centimes AS amt, x.eff, c.advance_vat_rate_bp AS cadv
        FROM public.payments p
        JOIN pay x ON x.payment_id = p.id
        JOIN cfg c ON x.eff >= c.f AND x.eff < c.t AND c.vat_regime = 'encaissement'
       WHERE p.company_id = p_company AND p.direction = 'in' AND x.eff IS NOT NULL AND x.eff >= v_b AND x.eff <= p_as_of
         AND (x.ended IS NULL OR x.ended > p_as_of)
    ),
    aal AS (
      SELECT a.payment_id AS id, sum(a.amount_centimes)::bigint AS s
        FROM public.payment_allocations a
        JOIN adv ON adv.id = a.payment_id
        JOIN public.invoices iv ON iv.company_id = a.company_id AND iv.id = a.invoice_id
        LEFT JOIN holds hd ON hd.allocation_id = a.id
       WHERE a.company_id = p_company AND iv.status::text = 'posted' AND iv.invoice_date <= p_as_of
         AND (hd.hold_day IS NULL OR hd.hold_day <= p_as_of)  -- 1050 (#188)
         AND (a.released_at IS NULL
              OR (coalesce(a.released_on, app._casablanca_day(a.released_at)) > p_as_of
                  AND coalesce(a.released_on, app._casablanca_day(a.released_at)) > greatest(adv.eff, coalesce(hd.hold_day, adv.eff))))
       GROUP BY a.payment_id
    ),
    adv2 AS (
      SELECT q.*, round(q.un::numeric * q.rate / (10000 + q.rate))::bigint AS vat
        FROM (SELECT a.id, a.amt - coalesce(g.s, 0) AS un, coalesce(o.advance_vat_rate_bp, a.cadv) AS rate,
                     CASE WHEN o.advance_vat_rate_bp IS NULL THEN 'advance_rate_unconfirmed' END AS flag
                FROM adv a
                LEFT JOIN aal g ON g.id = a.id
                LEFT JOIN public.ledger_document_options o ON o.company_id = p_company AND o.target_type = 'payment' AND o.target_id = a.id) q
       WHERE q.un > 0
    )
    SELECT d.line, d.rate, d.base, d.vat, d.flag FROM deb d
    UNION ALL
    SELECT 'flag:withholding_not_recorded'::text, 0, 0::bigint, s.rs, 'withholding_not_recorded'::text
      FROM s5 s
     WHERE s.kind = 'invoice' AND s.is_full AND s.rs > 0 AND s.wh_n = 0
    UNION ALL
    SELECT CASE WHEN f.kind = 'opening' THEN 'old_invoice' WHEN f.rates[gs.i] = 0 THEN 'exempt:' || f.kinds[gs.i] ELSE 'sales' END,
           f.rates[gs.i],
           CASE WHEN f.is_full THEN f.bases[gs.i]
                ELSE least(f.bases[gs.i], greatest(0, round(f.bases[gs.i]::numeric * f.tot_a / f.tp)::bigint)) END,
           f.shares[gs.i], f.flag
      FROM fin2 f CROSS JOIN LATERAL generate_series(1, coalesce(array_length(f.rates, 1), 0)) AS gs (i)
    UNION ALL
    SELECT 'advance'::text, a.rate, a.un - a.vat, a.vat, a.flag FROM adv2 a
    UNION ALL
    -- (d) VAT withheld at source, on its own date: collected (encaissement documents) and already paid (all documents).
    SELECT 'withheld_collected'::text, 0, 0::bigint, sum(w.amount_centimes)::bigint, NULL::text
      FROM public.ledger_vat_withholdings w
      JOIN public.invoices i ON i.company_id = w.company_id AND i.id = w.invoice_id
      JOIN cfg c ON i.invoice_date >= c.f AND i.invoice_date < c.t AND c.vat_regime = 'encaissement'
     WHERE w.company_id = p_company AND w.withheld_on >= v_b AND w.withheld_on <= p_as_of
       AND (w.cancelled_on IS NULL OR w.cancelled_on > p_as_of)
    HAVING sum(w.amount_centimes) > 0
    UNION ALL
    SELECT 'withheld'::text, 0, 0::bigint, sum(w.amount_centimes)::bigint, NULL::text
      FROM public.ledger_vat_withholdings w
     WHERE w.company_id = p_company AND w.withheld_on >= v_b AND w.withheld_on <= p_as_of
       AND (w.cancelled_on IS NULL OR w.cancelled_on > p_as_of)
    HAVING sum(w.amount_centimes) > 0;
  END
  $$;

ALTER FUNCTION app._ledger_vat_sales(uuid, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_sales(uuid, date) FROM PUBLIC;

-- 4. app.set_opening_vat_once (0311_ledger_vat.sql)
CREATE OR REPLACE FUNCTION app.set_opening_vat_once(p_event uuid, p_kind text, p_document_id uuid, p_vat_centimes bigint, p_rate_bp integer) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    v_total   bigint;
    v_decl    date;
    v_id      uuid;
  BEGIN
    PERFORM app.require_permission('ledger.setup');
    v_company := app.current_company_id();
    IF p_kind IS NULL OR p_kind NOT IN ('invoice', 'supplier_invoice') OR p_document_id IS NULL OR p_rate_bp IS NULL
       OR p_rate_bp NOT BETWEEN 0 AND 10000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_vat_centimes IS NULL OR p_vat_centimes < 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    h := md5(jsonb_build_array(p_kind, p_document_id, p_vat_centimes, p_rate_bp)::text);
    v := app._event_begin(p_event, 'ledger_opening_vat', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_kind = 'invoice' THEN
      SELECT i.ttc_centimes INTO v_total FROM public.invoices i
       WHERE i.company_id = v_company AND i.id = p_document_id AND i.kind::text = 'opening' AND i.status::text = 'posted' FOR UPDATE;
    ELSE
      SELECT s.total_centimes INTO v_total FROM public.supplier_invoices s
       WHERE s.company_id = v_company AND s.id = p_document_id AND s.kind::text = 'opening' AND s.status::text = 'confirmed' FOR UPDATE;
    END IF;
    IF v_total IS NULL THEN
      IF EXISTS (SELECT 1 FROM public.invoices i WHERE i.company_id = v_company AND i.id = p_document_id AND p_kind = 'invoice')
         OR EXISTS (SELECT 1 FROM public.supplier_invoices s WHERE s.company_id = v_company AND s.id = p_document_id AND p_kind = 'supplier_invoice') THEN
        RAISE EXCEPTION 'invalid_event';   -- not an opening document
      END IF;
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_vat_centimes > v_total THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    v_decl := app._ledger_vat_declared_through(v_company);
    IF v_decl IS NOT NULL AND EXISTS (
         SELECT 1 FROM public.payment_allocations al
          CROSS JOIN LATERAL (
            SELECT app._ledger_vat_pay_eff(al.company_id, al.payment_id) AS peff,
                   app._alloc_hold_day(al.company_id, al.id, al.payment_id, al.invoice_id, al.supplier_invoice_id, al.created_at) AS hday
          ) d
          WHERE al.company_id = v_company AND (al.invoice_id = p_document_id OR al.supplier_invoice_id = p_document_id)
            AND d.peff IS NOT NULL AND greatest(d.peff, coalesce(d.hday, d.peff)) <= v_decl) THEN  -- 1050 (#188)
      RAISE EXCEPTION 'document_linked';
    END IF;
    IF p_kind = 'invoice' THEN
      INSERT INTO public.ledger_opening_vat (company_id, invoice_id, vat_centimes, vat_rate_bp, created_by)
      VALUES (v_company, p_document_id, p_vat_centimes, p_rate_bp, app.current_user_id())
      ON CONFLICT (company_id, invoice_id) DO UPDATE SET vat_centimes = EXCLUDED.vat_centimes, vat_rate_bp = EXCLUDED.vat_rate_bp
      RETURNING id INTO v_id;
    ELSE
      INSERT INTO public.ledger_opening_vat (company_id, supplier_invoice_id, vat_centimes, vat_rate_bp, created_by)
      VALUES (v_company, p_document_id, p_vat_centimes, p_rate_bp, app.current_user_id())
      ON CONFLICT (company_id, supplier_invoice_id) DO UPDATE SET vat_centimes = EXCLUDED.vat_centimes, vat_rate_bp = EXCLUDED.vat_rate_bp
      RETURNING id INTO v_id;
    END IF;
    RETURN app._event_end(p_event, 'ledger_opening_vat', h, v_id);
  END
  $$;

ALTER FUNCTION app.set_opening_vat_once(uuid, text, uuid, bigint, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_opening_vat_once(uuid, text, uuid, bigint, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_opening_vat_once(uuid, text, uuid, bigint, integer) TO app_user;

-- 5. app.late_supplier_bills (0167_instrument_portfolio.sql, aligned with 0906 app._document_open_rows)
CREATE OR REPLACE FUNCTION app.late_supplier_bills(p_as_of date, p_from date DEFAULT NULL)
  RETURNS TABLE (bill_id uuid, kind text, supplier_id uuid, supplier_name text, supplier_ref text, year integer, number integer,
                 invoice_date date, due_date date, total_centimes bigint, open_centimes bigint, settled_on date,
                 days_to_pay integer, band text, first_days integer, second_days integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_first integer;
    v_second integer;
  BEGIN
    PERFORM app.require_permission('supplier_payments.view');
    IF p_as_of IS NULL OR (p_from IS NOT NULL AND p_from > p_as_of) THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT c.late_bill_days_first, c.late_bill_days_second INTO v_first, v_second FROM public.companies c WHERE c.id = v_company;
    RETURN QUERY
      WITH r AS (SELECT * FROM app._document_open_rows('out', NULL, p_as_of)),
      -- 1050 (#188): mirror 0906 rel/held so settled_on never takes the payment date of a held allocation.
      rel AS MATERIALIZED (
        SELECT b.company_id, b.id, b.payment_id, b.supplier_invoice_id AS doc, b.released_at
          FROM public.payment_allocations b
          JOIN public.payments q ON q.company_id = b.company_id AND q.id = b.payment_id
          JOIN public.supplier_invoices si ON si.company_id = b.company_id AND si.id = b.supplier_invoice_id
         WHERE b.company_id = v_company AND b.direction = 'out' AND b.released_on > p_as_of
           AND q.paid_on <= p_as_of AND si.invoice_date <= p_as_of
      ),
      held AS MATERIALIZED (
        SELECT a.id FROM rel r JOIN public.payment_allocations a ON a.company_id = r.company_id AND a.payment_id = r.payment_id
         WHERE a.id <> r.id AND a.created_at >= r.released_at
        UNION
        SELECT a.id FROM rel r JOIN public.payment_allocations a ON a.company_id = r.company_id AND a.supplier_invoice_id = r.doc
         WHERE a.id <> r.id AND a.created_at >= r.released_at
      ),
      b AS (
        SELECT s.id, s.kind::text AS kind, s.supplier_id, s.supplier_ref, s.year, s.number, s.invoice_date, s.due_date,
               r.total_centimes, r.open_centimes,
               CASE WHEN r.open_centimes <= 0 THEN coalesce(greatest(
                 (SELECT max(x.paid_on) FROM public.payment_allocations a
                    JOIN public.payments x ON x.company_id = a.company_id AND x.id = a.payment_id
                    CROSS JOIN LATERAL (
                      SELECT y.status FROM public.payment_status_history y
                       WHERE y.company_id = x.company_id AND y.payment_id = x.id AND y.on_day <= p_as_of
                       ORDER BY y.on_day DESC, y.seq DESC LIMIT 1) hs
                   WHERE a.company_id = s.company_id AND a.supplier_invoice_id = s.id AND x.paid_on <= p_as_of
                     AND (a.released_at IS NULL OR a.released_on > p_as_of) AND hs.status NOT IN ('bounced', 'cancelled')
                     AND a.id NOT IN (SELECT h.id FROM held h)),  -- 1050 (#188)
                 (SELECT max(cn.invoice_date) FROM public.supplier_invoices cn
                   WHERE cn.company_id = s.company_id AND cn.corrects_id = s.id AND cn.kind = 'credit_note'
                     AND cn.status = 'confirmed' AND cn.invoice_date <= p_as_of)), s.invoice_date) END AS settled_on
          FROM r
          JOIN public.supplier_invoices s ON s.company_id = v_company AND s.id = r.document_id
         WHERE p_from IS NULL OR s.invoice_date >= p_from
      )
      SELECT b.id, b.kind, b.supplier_id, sp.name, b.supplier_ref, b.year, b.number, b.invoice_date, b.due_date,
             b.total_centimes, greatest(b.open_centimes, 0)::bigint, b.settled_on,
             (coalesce(b.settled_on, p_as_of) - b.invoice_date)::integer,
             CASE WHEN coalesce(b.settled_on, p_as_of) - b.invoice_date > v_second THEN 'over_second' ELSE 'over_first' END,
             v_first, v_second
        FROM b
        JOIN public.suppliers sp ON sp.company_id = v_company AND sp.id = b.supplier_id
       WHERE coalesce(b.settled_on, p_as_of) - b.invoice_date > v_first
       ORDER BY coalesce(b.settled_on, p_as_of) - b.invoice_date DESC, b.invoice_date, b.id;
  END
  $$;

ALTER FUNCTION app.late_supplier_bills(date, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.late_supplier_bills(date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.late_supplier_bills(date, date) TO app_user;

-- 6. app.customer_statement (0900_customer_statement_ras.sql)
CREATE OR REPLACE FUNCTION app.customer_statement(p_customer_id uuid, p_from date, p_to date) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_name text;
    v_opening bigint;
    v_lines jsonb;
    v_closing bigint;
  BEGIN
    PERFORM app.require_permission('payments.view');
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT c.name INTO v_name FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    WITH ras AS (
      -- Customer allocations whose discharged gross is above the cash: the withheld part (certified or not).
      -- 1050 (#188): use applied_on (release day for re-allocations) so RAS never overlaps with the released one.
      SELECT x.id AS payment_id, a.id AS allocation_id, x.year, x.number, a.created_at,
             coalesce((a.fiscal_evidence ->> 'applied_on')::date, greatest(x.paid_on, i.invoice_date)) AS on_day,
             nullif(btrim(a.fiscal_evidence ->> 'certificate_ref'), '') AS certificate_ref,
             (a.fiscal_evidence ->> 'gross')::bigint - a.amount_centimes AS withheld,
             CASE WHEN a.released_at IS NOT NULL
                  THEN greatest(coalesce(a.released_on, app._casablanca_day(a.released_at)),
                                coalesce((a.fiscal_evidence ->> 'applied_on')::date, greatest(x.paid_on, i.invoice_date))) END AS released_day,
             a.released_at
        FROM public.payment_allocations a
        JOIN public.payments x ON x.company_id = a.company_id AND x.id = a.payment_id
        JOIN public.invoices i ON i.company_id = a.company_id AND i.id = a.invoice_id
       WHERE a.company_id = v_company AND x.direction = 'in' AND x.customer_id = p_customer_id
         AND a.invoice_id IS NOT NULL AND a.fiscal_evidence IS NOT NULL
         AND (a.fiscal_evidence ->> 'gross')::bigint > a.amount_centimes
    ),
    mv AS (
      SELECT i.invoice_date AS on_day, CASE WHEN i.kind = 'credit_note' THEN 2 ELSE 1 END AS ord, i.kind::text AS kind,
             i.id AS document_id, coalesce(i.display_number, i.opening_ref) AS number, NULL::app.payment_method AS method, NULL::text AS instrument_number,
             NULL::app.payment_status AS payment_status, i.due_date,
             CASE WHEN i.kind = 'credit_note' THEN 0 ELSE i.ttc_centimes END AS debit,
             CASE WHEN i.kind = 'credit_note' THEN i.ttc_centimes ELSE 0 END AS credit,
             coalesce(i.year, 0) AS y, coalesce(i.number, 0) AS n, i.created_at AS at, 0 AS sub, NULL::uuid AS tie
        FROM public.invoices i
       WHERE i.company_id = v_company AND i.customer_id = p_customer_id AND i.status = 'posted'
         AND i.kind IN ('invoice', 'opening', 'credit_note') AND i.invoice_date <= p_to
      UNION ALL
      SELECT x.paid_on, 3, 'payment', x.id, x.year::text || '-' || lpad(x.number::text, 4, '0'), x.method, x.instrument_number,
             x.status, x.due_date, 0, x.amount_centimes, x.year, x.number, x.created_at, 0, NULL::uuid
        FROM public.payments x
       WHERE x.company_id = v_company AND x.direction = 'in' AND x.customer_id = p_customer_id AND x.paid_on <= p_to
      UNION ALL
      SELECT r.on_day, 3, 'ras', r.payment_id, r.certificate_ref, NULL::app.payment_method, NULL::text,
             NULL::app.payment_status, NULL::date, 0, r.withheld, r.year, r.number, r.created_at, 1, r.allocation_id
        FROM ras r
       WHERE r.on_day <= p_to
      UNION ALL
      SELECT h.on_day, 4, CASE WHEN h.status = 'bounced' THEN 'payment_bounced' ELSE 'payment_cancelled' END, x.id,
             x.year::text || '-' || lpad(x.number::text, 4, '0'), x.method, x.instrument_number, x.status, x.due_date,
             x.amount_centimes, 0, x.year, x.number, h.changed_at, 0, NULL::uuid
        FROM public.payments x
        CROSS JOIN LATERAL (
          SELECT y.on_day, y.status, y.changed_at FROM public.payment_status_history y
           WHERE y.company_id = x.company_id AND y.payment_id = x.id AND y.status IN ('bounced', 'cancelled')
           ORDER BY y.on_day, y.seq LIMIT 1) h
       WHERE x.company_id = v_company AND x.direction = 'in' AND x.customer_id = p_customer_id AND h.on_day <= p_to
      UNION ALL
      SELECT r.released_day, 4, 'ras_reversed', r.payment_id, r.certificate_ref, NULL::app.payment_method, NULL::text,
             NULL::app.payment_status, NULL::date, r.withheld, 0, r.year, r.number, r.released_at, 1, r.allocation_id
        FROM ras r
       WHERE r.released_day <= p_to
    ),
    opening AS (SELECT coalesce(sum(m.debit - m.credit), 0)::bigint AS v FROM mv m WHERE m.on_day < p_from),
    period AS (
      SELECT m.*, (SELECT o.v FROM opening o)
                  + sum(m.debit - m.credit) OVER (ORDER BY m.on_day, m.ord, m.y, m.n, m.at, m.document_id, m.sub, m.tie
                                                  ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS balance
        FROM mv m WHERE m.on_day >= p_from
    )
    SELECT (SELECT o.v FROM opening o),
           coalesce(jsonb_agg(jsonb_build_object(
             'date', p.on_day, 'kind', p.kind, 'documentId', p.document_id, 'number', p.number, 'method', p.method,
             'instrumentNumber', p.instrument_number, 'paymentStatus', p.payment_status, 'dueDate', p.due_date,
             'debitCentimes', p.debit, 'creditCentimes', p.credit, 'balanceCentimes', p.balance::bigint)
             ORDER BY p.on_day, p.ord, p.y, p.n, p.at, p.document_id, p.sub, p.tie), '[]'::jsonb)
      INTO v_opening, v_lines
      FROM period p;
    v_closing := v_opening + coalesce((SELECT sum((e ->> 'debitCentimes')::bigint - (e ->> 'creditCentimes')::bigint)
                                         FROM jsonb_array_elements(v_lines) e), 0);
    RETURN jsonb_build_object('customerId', p_customer_id, 'customerName', v_name, 'from', p_from, 'to', p_to,
                              'openingCentimes', v_opening, 'closingCentimes', v_closing, 'lines', v_lines);
  END
  $$;

ALTER FUNCTION app.customer_statement(uuid, date, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.customer_statement(uuid, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.customer_statement(uuid, date, date) TO app_user;

-- 7. app.tg_cgi_allocation (0328_locked_payment_settlement.sql) & app._ledger_vat_historical_state (0318 + 0331)
-- Guarded on 0329/0331 in schema_migrations so pre-0328/0329 upgrade tests (which apply >= 0400 before 0328/0329) are unaffected.
DO $migration$
BEGIN
  IF EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '0329') THEN
    EXECUTE $ddl$
CREATE OR REPLACE FUNCTION app.tg_cgi_allocation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,app,public AS $$
DECLARE
  p public.payments; co public.companies; inv public.invoices; bill public.supplier_invoices;
  cust public.customers; supplier public.suppliers; terms jsonb; result jsonb; lines jsonb; credit jsonb;
  evidence jsonb:=coalesce(NEW.fiscal_evidence,'{}'); gross bigint; total bigint; tax bigint; issued date; op text;
  doc uuid:=coalesce(NEW.invoice_id,NEW.supplier_invoice_id); is_invoice boolean; cited text; live boolean;
  slot bigint; v_rel_day date;
BEGIN
  SELECT * INTO STRICT p FROM public.payments WHERE company_id=NEW.company_id AND id=NEW.payment_id;
  PERFORM app._json_keys(evidence,ARRAY['gross_centimes','certificate_ref','cash_exception','exception_reference','between_traders']);
  IF p.direction='out' THEN
    SELECT * INTO STRICT bill FROM public.supplier_invoices WHERE company_id=p.company_id AND id=doc FOR UPDATE;
    issued:=bill.invoice_date; total:=bill.total_centimes; tax:=coalesce(bill.vat_centimes,0); op:=bill.cgi_operation; is_invoice:=bill.kind='invoice';
  ELSE
    SELECT * INTO STRICT inv FROM public.invoices WHERE company_id=p.company_id AND id=doc FOR UPDATE;
    issued:=inv.invoice_date; total:=inv.ttc_centimes; tax:=inv.vat_centimes; op:=inv.cgi_operation; is_invoice:=inv.kind='invoice';
  END IF;
  IF NOT is_invoice OR p.paid_on<DATE '2026-01-01' THEN
    IF evidence<>'{}' THEN RAISE EXCEPTION 'invalid_event'; END IF;
    NEW.fiscal_evidence:=NULL; RETURN NEW;
  END IF;
  -- Mosaid can apply a dated advance to a later invoice. The cash cap and ARF use the
  -- original value date; fiscal journal lines on the invoice start at its issue date
  -- (or the release day if this allocation reuses released capacity, 1050 #188).
  PERFORM app._cgi_lock_document_months(p.company_id,coalesce(p.supplier_id,p.customer_id),p.direction,p.paid_on,ARRAY[doc]);
  SELECT coalesce(s.live,false) INTO live FROM public.ledger_settings s WHERE s.company_id=p.company_id FOR SHARE;
  SELECT * INTO STRICT co FROM public.companies WHERE id=p.company_id FOR SHARE;
  IF p.direction='out' THEN
    SELECT * INTO STRICT supplier FROM public.suppliers WHERE company_id=p.company_id AND id=p.supplier_id FOR SHARE;
    terms:=jsonb_build_object('seller_kind',supplier.cgi_kind,'buyer_kind',co.cgi_kind,'public_procurement',co.cgi_public_procurement,
      'turnover_centimes',co.cgi_turnover_centimes,
      'arf_issued_on',app._cgi_arf_as_of(p.company_id,supplier.id,supplier.tax_certificate_date,p.paid_on));
  ELSE
    SELECT * INTO STRICT cust FROM public.customers WHERE company_id=p.company_id AND id=p.customer_id FOR SHARE;
    terms:=jsonb_build_object('seller_kind',co.cgi_kind,'buyer_kind',cust.cgi_kind,'public_procurement',cust.cgi_public_procurement,
      'turnover_centimes',cust.cgi_turnover_centimes,
      'arf_issued_on',app._cgi_arf_as_of(p.company_id,NULL,co.tax_certificate_date,p.paid_on));
  END IF;
  lines:=app._cgi_document_lines(p.company_id,p.direction,doc,total,tax);
  IF (SELECT sum((l->>'gross')::bigint) FROM jsonb_array_elements(lines) l)<>total OR
     (SELECT sum((l->>'vat')::bigint) FROM jsonb_array_elements(lines) l)<>tax THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  IF evidence->>'cash_exception' IS NOT NULL AND evidence->>'cash_exception' NOT IN ('RAW_AGRI','RETURNED_CHECK','DEPOT_BANCAIRE_JUSTIFIE') THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  gross:=coalesce((evidence->>'gross_centimes')::bigint,NEW.amount_centimes);
  -- Ledger off: RAS is evidence only. Nothing is required and net = paid, unless the user
  -- declares a withholding (gross above the cash paid), which is then checked as usual.
  terms:=terms||jsonb_build_object('document_total',total,'operation',op,'direction',p.direction,'method',p.method,'paid_on',p.paid_on,
    'cash_exception',evidence->'cash_exception','exception_reference',evidence->'exception_reference','between_traders',evidence->'between_traders',
    'enforce_art_193',coalesce(live,false),'enforce_ras',coalesce(live,false) OR gross<>NEW.amount_centimes);
  IF gross>app._document_open(p.direction,doc) THEN RAISE EXCEPTION 'over_allocated'; END IF;
  slot:=nextval('app.cgi_cash_order');
  credit:=app._cgi_credit_lines(p.company_id,p.direction,doc,lines);
  result:=app._cgi_replay(p,doc,slot,NEW.id,terms,lines,credit,gross);
  IF result->>'status'='BLOCKED' THEN RAISE EXCEPTION '%',result->'errors'->>0; END IF;
  cited:=nullif(btrim(evidence->>'certificate_ref'),'');
  v_rel_day:=app._alloc_hold_day(NEW.company_id,NEW.id,NEW.payment_id,NEW.invoice_id,NEW.supplier_invoice_id,coalesce(NEW.created_at,now()));
  NEW.fiscal_evidence:=result||jsonb_build_object('terms',terms,'document_total',total,'certificate_ref',cited,
    'source_lines',lines,'credit_lines',credit,'slot',slot,
    'applied_on',greatest(issued,p.paid_on,v_rel_day),
    -- 0318 owns the rounded per-rate shares of a previously filed payment stream.
    -- An ordinary transfer against it has no statutory adjustment to substitute.
    'preserve_filed_split',p.direction='out' AND p.method<>'cash' AND (result->>'ras')::bigint=0
      AND (result->>'excluded')::bigint=0 AND EXISTS (SELECT 1 FROM public.payment_allocations earlier
        WHERE earlier.company_id=p.company_id AND earlier.supplier_invoice_id=doc AND earlier.fiscal_evidence IS NULL));
  RETURN NEW;
END $$;
    $ddl$;
    ALTER FUNCTION app.tg_cgi_allocation() OWNER TO app_owner;
    REVOKE ALL ON FUNCTION app.tg_cgi_allocation() FROM PUBLIC;
  END IF;

  IF EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '0331')
     AND to_regprocedure('app._ledger_vat_historical_state(uuid,date,timestamptz,uuid[])') IS NOT NULL THEN
    EXECUTE $ddl$
CREATE OR REPLACE FUNCTION app._ledger_vat_historical_state(p_company uuid, p_as_of date, p_known_at timestamptz DEFAULT NULL,
                                    p_omit uuid[] DEFAULT '{}'::uuid[])
  RETURNS TABLE (r_kind text, r_doc uuid, r_pay uuid, r_eff date, r_rate integer, r_assets boolean, r_base bigint, r_vat bigint,
                 r_lost bigint, r_prorata integer, r_excluded text, r_flag text,
                 aid uuid, first_end date, model_base bigint, model_vat bigint, model_lost bigint, bill_basis jsonb, cash_excess bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  SET enable_nestloop = off   -- the planner sees the CTEs as one row and picks a nested loop over thousands of rows (15 s); hash joins read each table once
  SET plan_cache_mode = force_custom_plan   -- never a cached generic plan for these (date and company change every call)
  SET jit = off               -- with nested loops off the cost estimate is huge and JIT compiles for seconds (3 s of a 4 s run)
  AS $$
  #variable_conflict use_column
  DECLARE
    v_b       date;
    v_filed_audit bigint;
  BEGIN
    SELECT s.books_start INTO v_b FROM public.ledger_settings s WHERE s.company_id = p_company;
    IF v_b IS NULL OR p_as_of < v_b THEN
      RETURN;
    END IF;

    IF p_known_at IS NOT NULL THEN
      SELECT e.id INTO v_filed_audit
        FROM public.vat_returns r JOIN public.audit_log e
          ON e.company_id = r.company_id AND e.table_name = 'vat_returns' AND e.row_id = r.id::text AND e.action = 'insert'
       WHERE r.company_id = p_company AND r.period_end = p_as_of;
    END IF;

    RETURN QUERY
    WITH cfg AS MATERIALIZED (SELECT * FROM app._ledger_vat_cfgs(p_company)),
    -- p_known_at is used only to bootstrap returns filed before this migration.
    -- A backdated allocation, clearance, cancellation or credit entered after filing
    -- belongs to a later draft, even if its business date precedes period_end.
    pay AS MATERIALIZED (
      SELECT x.* FROM app._ledger_vat_pays(p_company) x WHERE p_known_at IS NULL
      UNION ALL
      SELECT p.id, CASE WHEN p.method IN ('cheque', 'lcn') AND c.instrument_vat_date = 'recorded'
                        THEN p.paid_on ELSE h.cleared END, h.ended
        FROM public.payments p
        LEFT JOIN cfg c ON p.paid_on >= c.f AND p.paid_on < c.t
        LEFT JOIN (
          SELECT sh.payment_id, min(sh.on_day) FILTER (WHERE sh.status = 'cleared') AS cleared,
                 min(sh.on_day) FILTER (WHERE sh.status IN ('bounced','cancelled')) AS ended
            FROM public.payment_status_history sh
           WHERE sh.company_id = p_company AND p_known_at IS NOT NULL
             AND app._ledger_vat_event_before_filing(p_company, 'payments', sh.payment_id, 'status', sh.status::text,
                     sh.changed_at, p_known_at, v_filed_audit)
           GROUP BY sh.payment_id
        ) h ON h.payment_id = p.id
       WHERE p.company_id = p_company AND p_known_at IS NOT NULL
         AND app._ledger_vat_event_before_filing(p_company, 'payments', p.id, NULL, NULL,
                     p.created_at, p_known_at, v_filed_audit)
    ),
    holds AS MATERIALIZED (SELECT * FROM app._alloc_hold_days(p_company)),  -- 1050 (#188)
    -- Bills: by the allocations of cleared payments (same rule as sales); cash above the ceiling loses its VAT share.
    al AS MATERIALIZED (
      SELECT a.id AS aid, a.supplier_invoice_id AS doc, a.amount_centimes AS amt, a.payment_id AS pid,
             greatest(x.eff, coalesce(hd.hold_day, x.eff)) AS eff, p.method::text AS method,  -- 1050 (#188)
             p.paid_on, p.amount_centimes AS pamt, p.created_at AS pts
        FROM public.payment_allocations a
        JOIN public.payments p ON p.company_id = a.company_id AND p.id = a.payment_id
        JOIN pay x ON x.payment_id = a.payment_id
        LEFT JOIN holds hd ON hd.allocation_id = a.id
       WHERE a.company_id = p_company AND a.supplier_invoice_id IS NOT NULL
         AND a.id <> ALL (p_omit)
         AND (p_known_at IS NULL OR app._ledger_vat_event_before_filing(p_company, 'payment_allocations', a.id, NULL, NULL,
                     a.created_at, p_known_at, v_filed_audit))
         AND x.eff IS NOT NULL AND x.eff >= v_b AND greatest(x.eff, coalesce(hd.hold_day, x.eff)) <= p_as_of  -- 1050 (#188)
         AND (x.ended IS NULL OR x.ended > p_as_of)
         AND (a.released_at IS NULL OR (p_known_at IS NOT NULL AND NOT app._ledger_vat_event_before_filing(p_company, 'payment_allocations', a.id, 'released_at', NULL,
                     a.released_at, p_known_at, v_filed_audit))
              OR (coalesce(a.released_on, app._casablanca_day(a.released_at)) > p_as_of
                  AND coalesce(a.released_on, app._casablanca_day(a.released_at)) > greatest(x.eff, coalesce(hd.hold_day, x.eff))))
    ),
    previous AS MATERIALIZED (
      SELECT x.*
        FROM (SELECT h.allocations FROM app.vat_deduction_checkpoints h
               WHERE h.company_id = p_company AND h.period_end <= p_as_of
               ORDER BY h.period_end DESC LIMIT 1) h
        CROSS JOIN LATERAL jsonb_to_recordset(h.allocations) AS x
          (aid uuid, first_end date, rate integer, assets boolean, base bigint, vat bigint, lost bigint,
           model_base bigint, model_vat bigint, model_lost bigint, bill_basis jsonb, cash_excess bigint)
    ),
    rk AS MATERIALIZED (SELECT aid, min(first_end) AS rk FROM previous GROUP BY aid),
    -- Reconstruct the ceiling as it was known to a legacy filing. Include loose cash
    -- and expenses for the supplier, exactly as _ledger_vat_cash_over does on live reads.
    legacy_cash AS (
      SELECT p.supplier_id, p.id, p.paid_on AS day, p.created_at AS ts, p.amount_centimes AS amt
        FROM public.payments p JOIN pay x ON x.payment_id = p.id
       WHERE p_known_at IS NOT NULL AND p.company_id = p_company AND p.direction = 'out'
         AND p.method = 'cash' AND x.eff <= p_as_of AND (x.ended IS NULL OR x.ended > p_as_of)
      UNION ALL
      SELECT e.supplier_id, e.id, e.expense_date, coalesce(e.decided_at,e.proposed_at), e.total_centimes
        FROM public.expenses e
       WHERE e.company_id = p_company AND e.paid_from = 'cash' AND e.expense_date <= p_as_of
         AND p_known_at IS NOT NULL
         AND app._ledger_vat_event_before_filing(p_company, 'expenses', e.id, 'status', 'confirmed',
                     coalesce(e.decided_at,e.proposed_at), p_known_at, v_filed_audit)
         AND (e.status = 'confirmed' OR (e.status = 'cancelled'
              AND (NOT app._ledger_vat_event_before_filing(p_company, 'expenses', e.id, 'status', 'cancelled',
                     e.cancelled_at, p_known_at, v_filed_audit) OR app._casablanca_day(e.cancelled_at) > p_as_of)))
    ),
    legacy_cash_running AS (
      SELECT e.*,
             sum(amt) OVER (PARTITION BY supplier_id, day ORDER BY ts, id ROWS UNBOUNDED PRECEDING) AS daily,
             sum(amt) OVER (PARTITION BY supplier_id, date_trunc('month', day::timestamp)
                            ORDER BY day, ts, id ROWS UNBOUNDED PRECEDING) AS monthly
        FROM legacy_cash e WHERE supplier_id IS NOT NULL
    ),
    legacy_over AS (
      SELECT e.id, CASE WHEN s.cash_deduction_mode = 'off' THEN 0
                        WHEN s.cash_deduction_mode = 'all' AND v.excess > 0 THEN e.amt
                        ELSE v.excess END AS excess
        FROM legacy_cash_running e
        CROSS JOIN LATERAL app._ledger_vat_cfg(p_company, e.day) s
        CROSS JOIN LATERAL (SELECT least(e.amt, greatest(0, e.daily - s.cash_deduction_day_limit_centimes,
                                         e.monthly - s.cash_deduction_month_limit_centimes))::bigint AS excess) v
    ),
    bill AS MATERIALIZED (
      SELECT s.id, s.kind::text AS kind, s.supplier_id, s.supplier_ref, s.invoice_date AS idate, s.total_centimes AS total
        FROM public.supplier_invoices s
       WHERE s.company_id = p_company AND s.status::text = 'confirmed' AND s.kind::text IN ('invoice', 'opening')
         AND (p_known_at IS NULL OR app._ledger_vat_event_before_filing(p_company, 'supplier_invoices', s.id, 'status', 'confirmed',
                     s.decided_at, p_known_at, v_filed_audit))
         AND s.invoice_date <= p_as_of AND s.id IN (SELECT al.doc FROM al)
    ),
    cn AS MATERIALIZED (
      SELECT c.id AS cid, c.corrects_id AS bid, c.total_centimes AS total
        FROM public.supplier_invoices c
        JOIN bill ON bill.id = c.corrects_id AND bill.kind = 'invoice'
       WHERE c.company_id = p_company AND c.kind::text = 'credit_note' AND c.status::text = 'confirmed' AND c.invoice_date <= p_as_of
         AND (p_known_at IS NULL OR app._ledger_vat_event_before_filing(p_company, 'supplier_invoices', c.id, 'status', 'confirmed',
                     c.decided_at, p_known_at, v_filed_audit))
    ),
    frozen_bill_class AS MATERIALIZED (
      SELECT a.supplier_invoice_id AS doc,p.rate,bool_and(p.assets) AS filed_assets
        FROM previous p JOIN public.payment_allocations a ON (a.company_id,a.id)=(p_company,p.aid)
       WHERE a.supplier_invoice_id IN (SELECT b.id FROM bill b)
       GROUP BY 1,2 HAVING bool_and(p.assets)=bool_or(p.assets)
    ),
    bl AS (
      SELECT m.bid, l.vat_rate_bp AS rate, coalesce(f.filed_assets,d.assets,h.assets,app._ledger_posted_purchase_vat_assets(
              p_company,l.account_id,l.vat_rate_bp,e.created_at,e.source_type,e.source_id,e.source_event,
              CASE WHEN m.sid<>m.bid THEN m.bid END)) AS assets,
             sum(coalesce(h.vat,l.debit_centimes-l.credit_centimes))::bigint AS v,
             sum(coalesce(h.base,CASE WHEN l.debit_centimes>0 THEN l.vat_base_centimes ELSE -l.vat_base_centimes END))::bigint AS b
        FROM (SELECT bill.id AS sid, bill.id AS bid FROM bill WHERE bill.kind = 'invoice'
              UNION ALL
              SELECT cn.cid, cn.bid FROM cn) m
        JOIN public.ledger_entries e ON e.company_id = p_company AND e.origin = 'auto' AND e.source_type = 'supplier_invoice'
                                    AND e.source_event = 'confirm' AND e.source_id = m.sid
        JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
        LEFT JOIN frozen_bill_class f ON f.doc=m.bid AND f.rate=l.vat_rate_bp
        LEFT JOIN app.vat_posted_dual_classes d ON d.company_id=p_company
          AND d.bill_id=m.bid AND d.rate=l.vat_rate_bp AND d.account_id=l.account_id AND d.period_end<=p_as_of
        LEFT JOIN LATERAL (
          SELECT x.* FROM app._ledger_posted_bill_vat_slices(p_company,m.bid,
            CASE WHEN coalesce(f.filed_assets,d.assets) IS NULL THEN m.sid END,l.account_id,l.vat_rate_bp,
            CASE WHEN l.debit_centimes>0 THEN l.vat_base_centimes ELSE -l.vat_base_centimes END,
            l.debit_centimes-l.credit_centimes) x
        ) h ON true
       WHERE l.vat_base_centimes IS NOT NULL AND l.vat_rate_bp IS NOT NULL
       GROUP BY 1,2,3
    ),
    barr AS (
      SELECT y.bid, array_agg(y.rate ORDER BY y.rate, y.assets) AS rates, array_agg(y.assets ORDER BY y.rate, y.assets) AS assets,
             array_agg(y.v ORDER BY y.rate, y.assets) AS vats, array_agg(y.b ORDER BY y.rate, y.assets) AS bases
        FROM bl y GROUP BY y.bid
    ),
    cnt AS (SELECT cn.bid, sum(cn.total)::bigint AS total FROM cn GROUP BY cn.bid),
    bfin0 AS (
      SELECT d.id, d.kind, d.supplier_id, d.idate,
             CASE WHEN d.kind = 'opening' THEN CASE WHEN ov.id IS NOT NULL THEN ARRAY[ov.vat_rate_bp] ELSE ARRAY[0] END ELSE r.rates END AS rates,
             CASE WHEN d.kind = 'opening' THEN ARRAY[false] ELSE r.assets END AS assets,
             CASE WHEN d.kind = 'opening' THEN CASE WHEN ov.id IS NOT NULL THEN ARRAY[least(ov.vat_centimes, d.total)] ELSE ARRAY[0::bigint] END
                  ELSE r.vats END AS vats,
             CASE WHEN d.kind = 'opening' THEN CASE WHEN ov.id IS NOT NULL THEN ARRAY[d.total - least(ov.vat_centimes, d.total)] ELSE ARRAY[d.total] END
                  ELSE r.bases END AS bases,
             CASE WHEN d.kind = 'opening' THEN d.total ELSE d.total - coalesce(t.total, 0) END AS t,
             CASE WHEN d.kind = 'opening' AND ov.id IS NULL THEN 'opening_vat_unconfirmed' END AS flag,
             -- What a supplier document lacks for the Simpl-TVA relevé (NULL = complete): same text as _ledger_vat_missing.
             nullif(array_to_string(ARRAY[
               CASE WHEN sp.id IS NULL OR btrim(coalesce(CASE WHEN hs.id IS NULL THEN sp.ice ELSE hs.new_row->>'ice' END, '')) = '' THEN 'ICE manquant' END,
               CASE WHEN sp.id IS NULL OR btrim(coalesce(CASE WHEN hs.id IS NULL THEN sp.tax_id ELSE hs.new_row->>'tax_id' END, '')) = '' THEN 'IF manquant' END,
               CASE WHEN d.kind <> 'opening' AND btrim(coalesce(d.supplier_ref, '')) = '' THEN 'N° de facture manquant' END], ', '), '') AS miss
        FROM bill d
        LEFT JOIN barr r ON r.bid = d.id
        LEFT JOIN cnt t ON t.bid = d.id
        LEFT JOIN public.ledger_opening_vat ov ON ov.company_id = p_company AND ov.supplier_invoice_id = d.id AND d.kind = 'opening'
                                         AND (p_known_at IS NULL OR app._ledger_vat_event_before_filing(p_company, 'ledger_opening_vat', ov.id, NULL, NULL,
                     ov.created_at, p_known_at, v_filed_audit))
        LEFT JOIN public.suppliers sp ON sp.company_id = p_company AND sp.id = d.supplier_id
        LEFT JOIN LATERAL (
          SELECT e.id, e.new_row FROM public.audit_log e
           WHERE p_known_at IS NOT NULL AND e.company_id = p_company AND e.table_name = 'suppliers'
             AND e.row_id = d.supplier_id::text AND e.id < v_filed_audit ORDER BY e.id DESC LIMIT 1
        ) hs ON true
    ),
    bfin AS MATERIALIZED (
      SELECT f.*, jsonb_build_array(f.t, f.rates, f.assets, f.bases, f.vats) AS bill_basis, array_length(f.rates, 1) AS n, (SELECT coalesce(sum(x), 0) FROM unnest(f.vats) x)::bigint AS v
        FROM bfin0 f WHERE f.rates IS NOT NULL AND f.t > 0
    ),
    l1 AS (
      SELECT f.id AS doc, f.kind, f.idate, f.t, f.v, f.n, f.rates, f.assets, f.vats, f.bases, f.flag, f.miss, f.bill_basis,
             a.aid, a.amt, a.pid, a.eff, a.pts, a.pamt, coalesce(k.rk, 'infinity'::date) AS rk,
             (sum(a.amt) OVER w)::bigint AS cum_a,
             CASE WHEN a.method <> 'cash' THEN 0::bigint
                  WHEN p_known_at IS NOT NULL THEN coalesce(h.excess, 0)
                  ELSE app._ledger_vat_cash_over(p_company, f.supplier_id, a.paid_on, a.pts, a.pid, a.pamt, p_as_of) END AS over
        FROM al a JOIN bfin f ON f.id = a.doc
        LEFT JOIN rk k ON k.aid = a.aid
        LEFT JOIN legacy_over h ON h.id = a.pid
      WINDOW w AS (PARTITION BY f.id ORDER BY coalesce(k.rk, 'infinity'::date), a.eff, a.pts, a.aid ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)
    ),
    l2 AS (
      SELECT q.*, CASE WHEN q.cum_a >= q.t THEN q.v ELSE least(q.v, greatest(0, round(q.cum_a::numeric * q.v / q.t)::bigint)) END AS s_cum FROM l1 q
    ),
    l3 AS (
      SELECT q.*, q.s_cum - coalesce(lag(q.s_cum) OVER w, 0) AS share
        FROM l2 q
      WINDOW w AS (PARTITION BY q.doc ORDER BY q.rk, q.eff, q.pts, q.aid)
    ),
    l4 AS (
      SELECT q.*, CASE WHEN q.over > 0 THEN round(q.share::numeric * q.over / q.pamt)::bigint ELSE 0::bigint END AS lost_i FROM l3 q
    ),
    -- Per-rate increments along the entitlement curve; the first unfiled allocation
    -- follows all surviving filed allocations regardless of its payment date.
    l6 AS (
      SELECT q.*, app._ledger_vat_split_mono(q.s_cum, q.vats) AS sc FROM l4 q
    ),
    l7 AS (
      SELECT q.*, coalesce(lag(q.sc) OVER w, array_fill(0::bigint, ARRAY[q.n])) AS sp
        FROM l6 q
      WINDOW w AS (PARTITION BY q.doc ORDER BY q.rk, q.eff, q.pts, q.aid)
    ),
    -- 0317: split cash loss over each payment's own gross VAT, never the bill-wide weights.
    l8 AS (
      SELECT q.*, CASE WHEN q.lost_i = 0 THEN array_fill(0::bigint, ARRAY[q.n])
                       ELSE app._ledger_vat_split_mono(q.lost_i, (SELECT array_agg(u.a - u.b ORDER BY u.o) FROM unnest(q.sc, q.sp) WITH ORDINALITY AS u (a, b, o)))
                  END AS lc
        FROM l7 q
    ),
    model AS (
      SELECT l.doc, l.pid, l.aid, l.eff, l.rk, l.idate, l.pts, l.kind, l.miss, l.flag, l.pamt, l.over, l.bill_basis,
             gs.i, l.rates[gs.i] AS rate, l.assets[gs.i] AS assets, l.bases[gs.i] AS max_base, l.vats[gs.i] AS max_vat,
             b.cum_base, l.sc[gs.i] AS cum_vat,
             b.cum_base - CASE WHEN l.cum_a - l.amt >= l.t THEN l.bases[gs.i]
               ELSE least(l.bases[gs.i], greatest(0, round(l.bases[gs.i]::numeric * (l.cum_a - l.amt) / l.t)::bigint)) END AS mb,
             l.sc[gs.i] - l.sp[gs.i] AS mv, l.lc[gs.i] AS ml
        FROM l8 l CROSS JOIN LATERAL generate_series(1, l.n) AS gs(i)
        CROSS JOIN LATERAL (SELECT CASE WHEN l.cum_a >= l.t THEN l.bases[gs.i]
             ELSE least(l.bases[gs.i], greatest(0, round(l.bases[gs.i]::numeric * l.cum_a / l.t)::bigint)) END AS cum_base) b
    ),
    -- Releasing a neighbour changes the position on the cumulative curve, not
    -- the surviving payment. Revalue a filed share only when the bill itself
    -- changes (for example a credit note), or its own cash ceiling changes.
    retained AS (
      SELECT m.*, p.lost AS filed_lost, p.model_lost AS prior_ml, p.vat AS prior_vat,
             p.bill_basis AS prior_basis, p.cash_excess AS prior_over,
             CASE WHEN p.bill_basis = m.bill_basis THEN p.base
                  WHEN p.base IS NULL OR p.base = p.model_base THEN m.mb
                  WHEN m.mb = p.model_base THEN p.base
                  ELSE greatest(0, least(m.max_base, p.base + (m.mb - p.model_base))) END AS kept_base,
             CASE WHEN p.bill_basis = m.bill_basis THEN p.vat
                  WHEN p.vat IS NULL OR p.vat = p.model_vat THEN m.mv
                  WHEN m.mv = p.model_vat THEN p.vat
                  ELSE greatest(0, least(m.max_vat, p.vat + (m.mv - p.model_vat))) END AS kept_vat
        FROM model m LEFT JOIN previous p ON (p.aid,p.rate,p.assets) = (m.aid,m.rate,m.assets)
    ),
    residual AS (
      SELECT q.*,
             coalesce(sum(kept_base) FILTER (WHERE rk <> 'infinity') OVER bucket,0)::bigint AS filed_base,
             coalesce(sum(kept_vat) FILTER (WHERE rk <> 'infinity') OVER bucket,0)::bigint AS filed_vat,
             coalesce(sum(kept_base - mb) FILTER (WHERE rk <> 'infinity') OVER bucket,0) AS base_diff,
             coalesce(sum(kept_vat - mv) FILTER (WHERE rk <> 'infinity') OVER bucket,0) AS vat_diff,
             row_number() OVER (PARTITION BY doc,rate,assets,(rk = 'infinity') ORDER BY rk,eff,pts,aid) AS seq
        FROM retained q WINDOW bucket AS (PARTITION BY doc,rate,assets)
    ),
    -- Where an older filing differs from the model, a new allocation only takes
    -- entitlement beyond the surviving filed base/gross, bucket by bucket.
    shares AS MATERIALIZED (
      SELECT q.*,
             CASE WHEN rk <> 'infinity' THEN kept_base WHEN base_diff = 0 THEN mb
                  ELSE greatest(0,cum_base - filed_base) -
                       CASE WHEN seq = 1 THEN 0 ELSE greatest(0,cum_base - mb - filed_base) END END AS b,
             CASE WHEN rk <> 'infinity' THEN kept_vat WHEN vat_diff = 0 THEN mv
                  ELSE greatest(0,cum_vat - filed_vat) -
                       CASE WHEN seq = 1 THEN 0 ELSE greatest(0,cum_vat - mv - filed_vat) END END AS v
        FROM residual q
    ),
    -- Any change from model gross needs the cash-loss split over this allocation's actual gross.
    corrected_loss AS (
      SELECT aid, app._ledger_vat_split_mono(round(sum(v) * max(over) / max(pamt))::bigint,
                       array_agg(v ORDER BY i)) AS losses
        FROM shares WHERE over > 0 GROUP BY aid HAVING bool_or(v <> mv)
    ),
    brow AS (
      SELECT CASE WHEN s.kind = 'opening' THEN 'old_bill' ELSE 'bill' END AS r_kind, s.doc AS r_doc, s.pid AS r_pay,
             s.eff AS r_eff, s.rate AS r_rate, s.assets AS r_assets, s.b AS r_base, s.v AS r_vat,
             CASE WHEN s.filed_lost IS NULL THEN loss.amount
                  WHEN s.over = s.prior_over AND (s.bill_basis = s.prior_basis
                    OR (s.v = s.prior_vat AND loss.amount = s.prior_ml)) THEN s.filed_lost
                  WHEN s.over = 0 THEN 0 WHEN s.over = s.pamt THEN s.v
                  ELSE greatest(0, least(s.v, s.filed_lost + (loss.amount - s.prior_ml))) END AS r_lost,
             c.vat_prorata_bp AS r_prorata, s.miss AS r_excluded, s.flag AS r_flag,
             s.aid, nullif(s.rk, 'infinity'::date) AS first_end, s.mb AS model_base, s.mv AS model_vat, loss.amount AS model_lost,
             s.bill_basis, s.over AS cash_excess,
             1 AS g, s.idate AS k1, s.doc AS k2, s.eff AS k3, s.pts AS k4, s.aid AS k5, s.i::bigint AS k6, 0 AS k7
        FROM shares s LEFT JOIN corrected_loss cl ON cl.aid = s.aid
        CROSS JOIN LATERAL (SELECT coalesce(cl.losses[s.i], s.ml) AS amount) loss
        LEFT JOIN cfg c ON s.eff >= c.f AND s.eff < c.t
    ),
    -- Expenses: paid on the spot, so deducted on their own date; a cancelled one nets to zero from its cancel day.
    ex AS MATERIALIZED (
      SELECT e.id, e.supplier_id, e.expense_date, e.paid_from, e.total_centimes AS total, coalesce(e.decided_at, e.proposed_at) AS ts,
             CASE WHEN e.status::text = 'cancelled' THEN app._casablanca_day(e.cancelled_at) END AS cancel_day
        FROM public.expenses e
       WHERE p_known_at IS NULL AND e.company_id = p_company AND e.status::text IN ('confirmed', 'cancelled')
         AND e.expense_date >= v_b AND e.expense_date <= p_as_of
    ),
    frozen_expense_class AS MATERIALIZED (
      SELECT DISTINCT ON (d.doc,d.rate) d.doc,d.rate,d.assets AS filed_assets
        FROM public.vat_returns r CROSS JOIN LATERAL jsonb_to_recordset(r.deductions)
             d(kind text,doc uuid,rate integer,assets boolean,vat bigint)
       WHERE r.company_id=p_company AND r.period_end<=p_as_of AND d.kind='expense' AND d.vat>0
         AND d.doc IN (SELECT x.id FROM ex x)
       ORDER BY d.doc,d.rate,r.period_end DESC,d.assets
    ),
    el AS MATERIALIZED (
      SELECT x.id, l.vat_rate_bp AS rate, coalesce(f.filed_assets,app._ledger_posted_purchase_vat_assets(
              p_company,l.account_id,l.vat_rate_bp,e.created_at,e.source_type,e.source_id,e.source_event,
              CASE WHEN e.source_event='cancel' THEN x.id END)) AS assets,
             sum(l.debit_centimes - l.credit_centimes)::bigint AS v,
             sum(CASE WHEN l.debit_centimes > 0 THEN 1 ELSE -1 END * coalesce(l.vat_base_centimes, 0))::bigint AS b
        FROM ex x
        JOIN public.ledger_entries e ON e.company_id = p_company AND e.origin = 'auto' AND e.source_type = 'expense' AND e.source_id = x.id
                                    AND ((e.source_event = 'confirm') OR (e.source_event = 'cancel' AND x.cancel_day <= p_as_of))
        JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
        LEFT JOIN frozen_expense_class f ON f.doc=x.id AND f.rate=l.vat_rate_bp
       WHERE l.vat_base_centimes IS NOT NULL AND l.vat_rate_bp IS NOT NULL
       GROUP BY 1,2,3
      HAVING sum(l.debit_centimes - l.credit_centimes) <> 0
    ),
    exo AS MATERIALIZED (
      SELECT x.id, x.expense_date, x.total,
             CASE WHEN x.paid_from = 'cash' AND x.supplier_id IS NOT NULL AND x.total > 0
                  THEN app._ledger_vat_cash_over(p_company, x.supplier_id, x.expense_date, x.ts, x.id, x.total, p_as_of) ELSE 0::bigint END AS over,
             nullif(array_to_string(ARRAY[
               CASE WHEN sp.id IS NULL OR btrim(coalesce(sp.ice, '')) = '' THEN 'ICE manquant' END,
               CASE WHEN sp.id IS NULL OR btrim(coalesce(sp.tax_id, '')) = '' THEN 'IF manquant' END], ', '), '') AS miss
        FROM ex x
        LEFT JOIN public.suppliers sp ON sp.company_id = p_company AND sp.id = x.supplier_id
       WHERE x.id IN (SELECT el.id FROM el)
    ),
    erow AS (
      SELECT 'expense'::text AS r_kind, o.id AS r_doc, NULL::uuid AS r_pay, o.expense_date AS r_eff, g.rate AS r_rate, g.assets AS r_assets,
             g.b AS r_base, g.v AS r_vat,
             CASE WHEN o.over > 0 THEN round(g.v::numeric * o.over / o.total)::bigint ELSE 0::bigint END AS r_lost,
             c.vat_prorata_bp AS r_prorata, o.miss AS r_excluded, NULL::text AS r_flag,
             NULL::uuid AS aid, NULL::date AS first_end, NULL::bigint AS model_base, NULL::bigint AS model_vat, NULL::bigint AS model_lost,
             NULL::jsonb AS bill_basis, NULL::bigint AS cash_excess,
             2 AS g, o.expense_date AS k1, o.id AS k2, NULL::date AS k3, NULL::timestamptz AS k4, NULL::uuid AS k5, g.rate::bigint AS k6,
             CASE WHEN g.assets THEN 1 ELSE 0 END AS k7
        FROM el g
        JOIN exo o ON o.id = g.id
        LEFT JOIN cfg c ON o.expense_date >= c.f AND o.expense_date < c.t
    )
    SELECT z.r_kind, z.r_doc, z.r_pay, z.r_eff, z.r_rate, z.r_assets, z.r_base, z.r_vat, z.r_lost, z.r_prorata, z.r_excluded, z.r_flag,
           z.aid, z.first_end, z.model_base, z.model_vat, z.model_lost, z.bill_basis, z.cash_excess
      FROM (SELECT * FROM brow UNION ALL SELECT * FROM erow) z
     ORDER BY z.g, z.k1, z.k2, z.k3, z.k4, z.k5, z.k6, z.k7;
  END
  $$;
    $ddl$;
    ALTER FUNCTION app._ledger_vat_historical_state(uuid, date, timestamptz, uuid[]) OWNER TO app_owner;
    REVOKE ALL ON FUNCTION app._ledger_vat_historical_state(uuid, date, timestamptz, uuid[]) FROM PUBLIC, app_user;
  END IF;
END
$migration$;

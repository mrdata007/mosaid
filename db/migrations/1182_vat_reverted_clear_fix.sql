-- W4-7a (MONEY - Fable review S1): ignore reverted 'cleared' rows in payment_status_history across
-- all 5 VAT readers when app.issued_unlink_bank_line_once reverts a cleared payment back to
-- 'recorded' or 'deposited'.
--
-- For any payment, its effective cleared day is min(on_day) over 'cleared' rows whose seq is
-- strictly greater than the latest 'recorded'/'deposited' seq for that payment (0 if none).
-- Thus:
--   * recorded(1) -> cleared(2)                                  => cleared on day(2)
--   * recorded(1) -> cleared(2) -> recorded(3)                   => NULL (not cleared)
--   * recorded(1) -> cleared(2) -> recorded(3) -> cleared(4)     => cleared on day(4)
--   * recorded(1) -> cleared(2) -> bounced(3)                    => cleared on day(2), ended day(3)
--
-- Restated functions (APPLIED LAST sources on origin/main, OWNER & REVOKE/GRANT restated):
--   1. app._ledger_vat_pay_eff(uuid, uuid)                                  <- 0311_ledger_vat.sql:368
--   2. app._ledger_vat_pays(uuid)                                           <- 0311_ledger_vat.sql:510
--   3. app.vat_settled_summary_range(date, date)                            <- 1050_vat_reallocation_release_date.sql:91
--   4. app.vat_settled_opening_range(date, date)                            <- 1050_vat_reallocation_release_date.sql:216
--   5. app._ledger_vat_historical_state(uuid, date, timestamptz, uuid[])    <- 1050_vat_reallocation_release_date.sql:839

-- 1. app._ledger_vat_pay_eff (0311_ledger_vat.sql:368)
CREATE OR REPLACE FUNCTION app._ledger_vat_pay_eff(p_company uuid, p_payment uuid) RETURNS date
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN p.method::text IN ('cheque', 'lcn') AND (app._ledger_vat_cfg(p.company_id, p.paid_on)).instrument_vat_date = 'recorded'
                THEN p.paid_on
                ELSE (SELECT min(h.on_day) FROM public.payment_status_history h
                       WHERE h.company_id = p.company_id AND h.payment_id = p.id AND h.status::text = 'cleared'
                         AND h.seq > coalesce((
                           SELECT max(r.seq) FROM public.payment_status_history r
                            WHERE r.company_id = p.company_id AND r.payment_id = p.id
                              AND r.status::text IN ('recorded', 'deposited')
                         ), 0))
           END
      FROM public.payments p WHERE p.company_id = p_company AND p.id = p_payment
  $$;

ALTER FUNCTION app._ledger_vat_pay_eff(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_vat_pay_eff(uuid, uuid) FROM PUBLIC, app_user;

-- 2. app._ledger_vat_pays (0311_ledger_vat.sql:510)
CREATE OR REPLACE FUNCTION app._ledger_vat_pays(p_company uuid)
  RETURNS TABLE (payment_id uuid, eff date, ended date)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH c AS (SELECT * FROM app._ledger_vat_cfgs(p_company)),
         h0 AS (SELECT sh.payment_id AS pid, sh.on_day, sh.status::text AS status, sh.seq,
                       coalesce(max(sh.seq) FILTER (WHERE sh.status::text IN ('recorded', 'deposited'))
                                OVER (PARTITION BY sh.payment_id), 0) AS last_open_seq
                  FROM public.payment_status_history sh WHERE sh.company_id = p_company),
         h AS (SELECT h0.pid,
                      min(h0.on_day) FILTER (WHERE h0.status = 'cleared' AND h0.seq > h0.last_open_seq) AS cleared,
                      min(h0.on_day) FILTER (WHERE h0.status IN ('bounced', 'cancelled')) AS ended
                 FROM h0 GROUP BY h0.pid)
    SELECT p.id,
           CASE WHEN p.method::text IN ('cheque', 'lcn') AND c.instrument_vat_date = 'recorded' THEN p.paid_on ELSE h.cleared END,
           h.ended
      FROM public.payments p
      LEFT JOIN c ON p.paid_on >= c.f AND p.paid_on < c.t
      LEFT JOIN h ON h.pid = p.id
     WHERE p.company_id = p_company
  $$;

ALTER FUNCTION app._ledger_vat_pays(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_vat_pays(uuid) FROM PUBLIC, app_user;

-- 3. app.vat_settled_summary_range (1050_vat_reallocation_release_date.sql:91)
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
                     WHERE h.company_id = a.company_id AND h.payment_id = a.payment_id AND h.status = 'cleared'
                       AND h.seq > coalesce((
                         SELECT max(r.seq) FROM public.payment_status_history r
                          WHERE r.company_id = a.company_id AND r.payment_id = a.payment_id
                            AND r.status IN ('recorded', 'deposited')
                       ), 0)) AS raw_cd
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

-- 4. app.vat_settled_opening_range (1050_vat_reallocation_release_date.sql:216)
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
                     WHERE h.company_id = a.company_id AND h.payment_id = a.payment_id AND h.status = 'cleared'
                       AND h.seq > coalesce((
                         SELECT max(r.seq) FROM public.payment_status_history r
                          WHERE r.company_id = a.company_id AND r.payment_id = a.payment_id
                            AND r.status IN ('recorded', 'deposited')
                       ), 0)) AS raw_cd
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

-- 5. app._ledger_vat_historical_state (1050_vat_reallocation_release_date.sql:839)
DO $migration$
BEGIN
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
          SELECT s.payment_id,
                 min(s.on_day) FILTER (WHERE s.status = 'cleared' AND s.seq > s.last_open_seq) AS cleared,
                 min(s.on_day) FILTER (WHERE s.status IN ('bounced','cancelled')) AS ended
            FROM (
              SELECT sh.payment_id, sh.on_day, sh.status, sh.seq,
                     coalesce(max(sh.seq) FILTER (WHERE sh.status IN ('recorded', 'deposited'))
                              OVER (PARTITION BY sh.payment_id), 0) AS last_open_seq
                FROM public.payment_status_history sh
               WHERE sh.company_id = p_company AND p_known_at IS NOT NULL
                 AND app._ledger_vat_event_before_filing(p_company, 'payments', sh.payment_id, 'status', sh.status::text,
                         sh.changed_at, p_known_at, v_filed_audit)
            ) s
           GROUP BY s.payment_id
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

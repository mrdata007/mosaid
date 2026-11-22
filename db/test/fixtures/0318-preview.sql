-- 0318: VAT, declared per-rate figures are frozen (Codex 0317 re-review, STOP at 23bd7f23: a late allocation of an earlier-dated,
-- fully disallowed cash payment moved one centime of a declared transfer from 10 % to 20 % in the next month, modes all and excess).
--
-- Cause: _ledger_vat_ded_rows (0311, restated in 0317) gives each allocation of a bill its gross VAT per rate as the difference of two
-- consecutive cumulative splits of the bill's entitlement, in the order of the allocations by PAYMENT DATE. A payment dated before a
-- declared one but allocated after the declaration was slotted in front of it, so the declared allocation was split again from a
-- different starting point ([1, 0] became [0, 1]) and the next month carried -1 / +1 while nothing had happened to it.
--
-- Rule now (general, not for one case): what a declared return holds per payment and rate is fixed. The running split of a bill takes
-- the allocations already frozen first, in the order they were frozen (first declared period that counted them, read from the stored
-- relevé rows vat_returns.deductions, then payment date), and the allocations not frozen yet after them by payment date. Each frozen
-- allocation is therefore recomputed exactly as it was declared (same cumulative amount before it, same split), the next month's
-- figure (cumulative now minus the frozen rows, _ledger_vat_ded_period, unchanged) is zero for it, and a late allocation only takes
-- what is left of the bill's entitlement, per rate. A later change shows only through a real event on the bill or the allocation
-- (release, bounce, credit note, new allocation of the same payment). The cash ceiling still reads each payment's own day; the loss
-- is still split over the payment's own gross VAT per rate (0317). Totals per bill are unchanged (the entitlement is cumulative).
-- Sales (_ledger_vat_sales) need no change: the collected VAT of an invoice is a function of the counted allocations' sum, never of
-- their order, split with the monotone split, so a declared rate can't move without a new allocation, credit note or reversal.
-- Same set-based statement plus two small CTEs (fz, rk); 0300-0317 are not edited. Owner and privileges are kept by CREATE OR REPLACE.

CREATE OR REPLACE FUNCTION app._ledger_vat_ded_rows(p_company uuid, p_as_of date)
  RETURNS TABLE (r_kind text, r_doc uuid, r_pay uuid, r_eff date, r_rate integer, r_assets boolean, r_base bigint, r_vat bigint,
                 r_lost bigint, r_prorata integer, r_excluded text, r_flag text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  SET enable_nestloop = off   -- the planner sees the CTEs as one row and picks a nested loop over thousands of rows (15 s); hash joins read each table once
  SET plan_cache_mode = force_custom_plan   -- never a cached generic plan for these (date and company change every call)
  SET jit = off               -- with nested loops off the cost estimate is huge and JIT compiles for seconds (3 s of a 4 s run)
  AS $$
  #variable_conflict use_column
  DECLARE
    v_b       date;
    v_acc_all uuid[];
    v_acc_ass uuid[];
  BEGIN
    SELECT s.books_start INTO v_b FROM public.ledger_settings s WHERE s.company_id = p_company;
    IF v_b IS NULL OR p_as_of < v_b THEN
      RETURN;
    END IF;
    SELECT coalesce(array_agg(DISTINCT r.account_id), '{}') INTO v_acc_all FROM public.ledger_account_rules r
     WHERE r.company_id = p_company AND r.key IN ('vat_deductible', 'vat_deductible_assets');
    SELECT coalesce(array_agg(DISTINCT r.account_id), '{}') INTO v_acc_ass FROM public.ledger_account_rules r
     WHERE r.company_id = p_company AND r.key = 'vat_deductible_assets';

    RETURN QUERY
    WITH cfg AS MATERIALIZED (SELECT * FROM app._ledger_vat_cfgs(p_company)),
    pay AS MATERIALIZED (SELECT * FROM app._ledger_vat_pays(p_company)),
    -- Bills: by the allocations of cleared payments (same rule as sales); cash above the ceiling loses its VAT share.
    al AS MATERIALIZED (
      SELECT a.id AS aid, a.supplier_invoice_id AS doc, a.amount_centimes AS amt, a.payment_id AS pid, x.eff, p.method::text AS method,
             p.paid_on, p.amount_centimes AS pamt, p.created_at AS pts, a.created_at AS ats
        FROM public.payment_allocations a
        JOIN public.payments p ON p.company_id = a.company_id AND p.id = a.payment_id
        JOIN pay x ON x.payment_id = a.payment_id
       WHERE a.company_id = p_company AND a.supplier_invoice_id IS NOT NULL
         AND x.eff IS NOT NULL AND x.eff >= v_b AND x.eff <= p_as_of
         AND (x.ended IS NULL OR x.ended > p_as_of)
         AND (a.released_at IS NULL
              OR (coalesce(a.released_on, app._casablanca_day(a.released_at)) > p_as_of
                  AND coalesce(a.released_on, app._casablanca_day(a.released_at)) > x.eff))
    ),
    -- 0318: the (bill, payment) pairs already frozen in a declared return, with the end of that period and when it was declared,
    -- read from the stored relevé rows (vat_returns.deductions). Declarations run in period order, so these are the facts each
    -- earlier computation saw.
    fz AS MATERIALIZED (
      SELECT DISTINCT (d.e->>'doc')::uuid AS doc, (d.e->>'pay')::uuid AS pid, r.period_end AS pe, r.declared_at AS dat
        FROM public.vat_returns r
        CROSS JOIN LATERAL jsonb_array_elements(r.deductions) AS d (e)
       WHERE r.company_id = p_company AND r.period_end <= p_as_of
         AND d.e->>'kind' IN ('bill', 'old_bill') AND d.e->>'pay' IS NOT NULL
    ),
    -- Freeze rank of an allocation: the end of the first declared period that counted it (a frozen row for its bill and payment, in
    -- a return declared after the allocation was made, covering the payment's day). NULL = not frozen yet. The running split of a
    -- bill takes the frozen allocations first, in the order they were frozen, then the others by payment date: an allocation made
    -- after a declaration (even of a payment dated earlier) can only take what is left of the bill's entitlement, never re-split
    -- what a declared return already holds.
    rk AS MATERIALIZED (
      SELECT a.aid, min(f.pe) AS rk
        FROM al a JOIN fz f ON f.doc = a.doc AND f.pid = a.pid AND f.dat > a.ats AND f.pe >= a.eff
       GROUP BY a.aid
    ),
    bill AS MATERIALIZED (
      SELECT s.id, s.kind::text AS kind, s.supplier_id, s.supplier_ref, s.invoice_date AS idate, s.total_centimes AS total
        FROM public.supplier_invoices s
       WHERE s.company_id = p_company AND s.status::text = 'confirmed' AND s.kind::text IN ('invoice', 'opening')
         AND s.invoice_date <= p_as_of AND s.id IN (SELECT al.doc FROM al)
    ),
    cn AS MATERIALIZED (
      SELECT c.id AS cid, c.corrects_id AS bid, c.total_centimes AS total
        FROM public.supplier_invoices c
        JOIN bill ON bill.id = c.corrects_id AND bill.kind = 'invoice'
       WHERE c.company_id = p_company AND c.kind::text = 'credit_note' AND c.status::text = 'confirmed' AND c.invoice_date <= p_as_of
    ),
    bl AS (
      SELECT m.bid, l.vat_rate_bp AS rate, (l.account_id = ANY (v_acc_ass)) AS assets,
             sum(l.debit_centimes - l.credit_centimes)::bigint AS v,
             sum(CASE WHEN l.debit_centimes > 0 THEN 1 ELSE -1 END * coalesce(l.vat_base_centimes, 0))::bigint AS b
        FROM (SELECT bill.id AS sid, bill.id AS bid FROM bill WHERE bill.kind = 'invoice'
              UNION ALL
              SELECT cn.cid, cn.bid FROM cn) m
        JOIN public.ledger_entries e ON e.company_id = p_company AND e.origin = 'auto' AND e.source_type = 'supplier_invoice'
                                    AND e.source_event = 'confirm' AND e.source_id = m.sid
        JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
       WHERE l.account_id = ANY (v_acc_all) AND l.vat_rate_bp IS NOT NULL
       GROUP BY m.bid, l.vat_rate_bp, (l.account_id = ANY (v_acc_ass))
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
               CASE WHEN sp.id IS NULL OR btrim(coalesce(sp.ice, '')) = '' THEN 'ICE manquant' END,
               CASE WHEN sp.id IS NULL OR btrim(coalesce(sp.tax_id, '')) = '' THEN 'IF manquant' END,
               CASE WHEN d.kind <> 'opening' AND btrim(coalesce(d.supplier_ref, '')) = '' THEN 'N° de facture manquant' END], ', '), '') AS miss
        FROM bill d
        LEFT JOIN barr r ON r.bid = d.id
        LEFT JOIN cnt t ON t.bid = d.id
        LEFT JOIN public.ledger_opening_vat ov ON ov.company_id = p_company AND ov.supplier_invoice_id = d.id AND d.kind = 'opening'
        LEFT JOIN public.suppliers sp ON sp.company_id = p_company AND sp.id = d.supplier_id
    ),
    bfin AS MATERIALIZED (
      SELECT f.*, array_length(f.rates, 1) AS n, (SELECT coalesce(sum(x), 0) FROM unnest(f.vats) x)::bigint AS v
        FROM bfin0 f WHERE f.rates IS NOT NULL AND f.t > 0
    ),
    l1 AS (
      SELECT f.id AS doc, f.kind, f.idate, f.t, f.v, f.n, f.rates, f.assets, f.vats, f.bases, f.flag, f.miss,
             a.aid, a.amt, a.pid, a.eff, a.pts, a.pamt, coalesce(k.rk, 'infinity'::date) AS rk,
             (sum(a.amt) OVER w)::bigint AS cum_a,
             CASE WHEN a.method = 'cash' THEN app._ledger_vat_cash_over(p_company, f.supplier_id, a.paid_on, a.pts, a.pid, a.pamt, p_as_of) ELSE 0::bigint END AS over
        FROM al a JOIN bfin f ON f.id = a.doc
        LEFT JOIN rk k ON k.aid = a.aid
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
    -- Gross VAT of the payment per rate: the cumulative entitlement split (monotone) minus the previous cumulative split. It only grows
    -- rate by rate, so it is fixed once the month is declared.
    l6 AS (
      SELECT q.*, app._ledger_vat_split_mono(q.s_cum, q.vats) AS sc FROM l4 q
    ),
    l7 AS (
      SELECT q.*, coalesce(lag(q.sc) OVER w, array_fill(0::bigint, ARRAY[q.n])) AS sp
        FROM l6 q
      WINDOW w AS (PARTITION BY q.doc ORDER BY q.rk, q.eff, q.pts, q.aid)
    ),
    -- Cash loss of the payment per rate: the payment's own loss split over the payment's own gross VAT per rate (never over the bill's
    -- cumulative weights, which let a centime of loss land on another rate than the centime of VAT it removes). A rate loses at most
    -- what it received in this payment, so a declared per-rate deduction never changes and none goes negative.
    l8 AS (
      SELECT q.*, CASE WHEN q.lost_i = 0 THEN array_fill(0::bigint, ARRAY[q.n])
                       ELSE app._ledger_vat_split_mono(q.lost_i, (SELECT array_agg(u.a - u.b ORDER BY u.o) FROM unnest(q.sc, q.sp) WITH ORDINALITY AS u (a, b, o)))
                  END AS lc
        FROM l7 q
    ),
    brow AS (
      SELECT CASE WHEN l.kind = 'opening' THEN 'old_bill' ELSE 'bill' END AS r_kind, l.doc AS r_doc, l.pid AS r_pay, l.eff AS r_eff,
             l.rates[gs.i] AS r_rate, l.assets[gs.i] AS r_assets,
             (CASE WHEN l.cum_a >= l.t THEN l.bases[gs.i] ELSE least(l.bases[gs.i], greatest(0, round(l.bases[gs.i]::numeric * l.cum_a / l.t)::bigint)) END)
               - (CASE WHEN l.cum_a - l.amt >= l.t THEN l.bases[gs.i] ELSE least(l.bases[gs.i], greatest(0, round(l.bases[gs.i]::numeric * (l.cum_a - l.amt) / l.t)::bigint)) END) AS r_base,
             l.sc[gs.i] - l.sp[gs.i] AS r_vat, l.lc[gs.i] AS r_lost,
             c.vat_prorata_bp AS r_prorata, l.miss AS r_excluded, l.flag AS r_flag,
             1 AS g, l.idate AS k1, l.doc AS k2, l.eff AS k3, l.pts AS k4, l.aid AS k5, gs.i::bigint AS k6, 0 AS k7
        FROM l8 l
        CROSS JOIN LATERAL generate_series(1, l.n) AS gs (i)
        LEFT JOIN cfg c ON l.eff >= c.f AND l.eff < c.t
    ),
    -- Expenses: paid on the spot, so deducted on their own date; a cancelled one nets to zero from its cancel day.
    ex AS MATERIALIZED (
      SELECT e.id, e.supplier_id, e.expense_date, e.paid_from, e.total_centimes AS total, coalesce(e.decided_at, e.proposed_at) AS ts,
             CASE WHEN e.status::text = 'cancelled' THEN app._casablanca_day(e.cancelled_at) END AS cancel_day
        FROM public.expenses e
       WHERE e.company_id = p_company AND e.status::text IN ('confirmed', 'cancelled')
         AND e.expense_date >= v_b AND e.expense_date <= p_as_of
    ),
    el AS MATERIALIZED (
      SELECT x.id, l.vat_rate_bp AS rate, (l.account_id = ANY (v_acc_ass)) AS assets,
             sum(l.debit_centimes - l.credit_centimes)::bigint AS v,
             sum(CASE WHEN l.debit_centimes > 0 THEN 1 ELSE -1 END * coalesce(l.vat_base_centimes, 0))::bigint AS b
        FROM ex x
        JOIN public.ledger_entries e ON e.company_id = p_company AND e.origin = 'auto' AND e.source_type = 'expense' AND e.source_id = x.id
                                    AND ((e.source_event = 'confirm') OR (e.source_event = 'cancel' AND x.cancel_day <= p_as_of))
        JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
       WHERE l.account_id = ANY (v_acc_all) AND l.vat_rate_bp IS NOT NULL
       GROUP BY x.id, l.vat_rate_bp, (l.account_id = ANY (v_acc_ass))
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
             2 AS g, o.expense_date AS k1, o.id AS k2, NULL::date AS k3, NULL::timestamptz AS k4, NULL::uuid AS k5, g.rate::bigint AS k6,
             CASE WHEN g.assets THEN 1 ELSE 0 END AS k7
        FROM el g
        JOIN exo o ON o.id = g.id
        LEFT JOIN cfg c ON o.expense_date >= c.f AND o.expense_date < c.t
    )
    SELECT z.r_kind, z.r_doc, z.r_pay, z.r_eff, z.r_rate, z.r_assets, z.r_base, z.r_vat, z.r_lost, z.r_prorata, z.r_excluded, z.r_flag
      FROM (SELECT * FROM brow UNION ALL SELECT * FROM erow) z
     ORDER BY z.g, z.k1, z.k2, z.k3, z.k4, z.k5, z.k6, z.k7;
  END
  $$;

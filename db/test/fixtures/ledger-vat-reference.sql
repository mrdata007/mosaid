-- TEST-ONLY reference for ledger-vat-speed.test.ts: the per-document loops of the VAT figures as they were before speed fix B
-- (commit 03b600fa), carrying the 0314 / 0315 review fixes (exact cumulative VAT on instalments, cash ceiling as of p_as_of, monotone split),
-- renamed app._ref_vat_sales / app._ref_vat_ded_rows. They are NOT in any migration and never run in production.
CREATE FUNCTION app._ref_vat_sales(p_company uuid, p_as_of date)
  RETURNS TABLE (r_line text, r_rate integer, r_base bigint, r_vat bigint, r_flag text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    b          date;
    d          record;
    a          record;
    g          public.ledger_vat_settings_history;
    v_cn_ttc   bigint;
    v_cn_vat   bigint;
    v_t        bigint;
    v_v        bigint;
    v_rs       bigint;
    v_tp       bigint;
    v_vp       bigint;
    v_n        integer;
    v_sum_a    bigint;
    v_pen      bigint;
    v_pen_full bigint;
    v_full     boolean;
    v_tot_a    bigint;
    v_s        bigint;
    v_rates    integer[];
    v_vats     bigint[];
    v_bases    bigint[];
    v_kinds    text[];
    v_shares   bigint[];
    v_flag     text;
    v_rate     integer;
    v_ov       public.ledger_opening_vat;
    v_alloc    bigint;
    v_un       bigint;
    v_vat      bigint;
    i          integer;
  BEGIN
    SELECT s.books_start INTO b FROM public.ledger_settings s WHERE s.company_id = p_company;
    IF b IS NULL THEN
      RETURN;
    END IF;

    -- Regime debit: the VAT lines of the documents of the period (credit notes negative).
    RETURN QUERY
      SELECT CASE WHEN x.rate = 0 THEN 'exempt:' || x.kind ELSE 'sales' END, x.rate, sum(x.base)::bigint, sum(x.vat)::bigint, NULL::text
        FROM (
          SELECT l.vat_rate_bp AS rate,
                 CASE WHEN l.vat_rate_bp = 0
                      THEN coalesce(app._ledger_vat_exempt_kind(i.company_id, l.id, l.invoice_id, l.position, l.description),
                                    (app._ledger_vat_cfg(i.company_id, i.invoice_date)).default_exemption_kind) END AS kind,
                 CASE WHEN i.kind::text = 'credit_note' THEN -l.ht_centimes ELSE l.ht_centimes END AS base,
                 CASE WHEN i.kind::text = 'credit_note' THEN -l.vat_centimes ELSE l.vat_centimes END AS vat
            FROM public.invoices i
            JOIN public.invoice_lines l ON l.company_id = i.company_id AND l.invoice_id = i.id
           WHERE i.company_id = p_company AND i.status::text = 'posted' AND i.kind::text IN ('invoice', 'credit_note')
             AND i.invoice_date >= b AND i.invoice_date <= p_as_of
             AND (app._ledger_vat_cfg(i.company_id, i.invoice_date)).vat_regime = 'debit'
        ) x
       GROUP BY x.rate, x.kind;

    -- Regime encaissement: per document, exact cumulative VAT settled at p_as_of (bounded by invoiced VAT).
    FOR d IN
      SELECT i.id, i.kind::text AS kind, i.invoice_date, i.ttc_centimes AS ttc, i.vat_centimes AS vat
        FROM public.invoices i
       WHERE i.company_id = p_company AND i.status::text = 'posted' AND i.kind::text IN ('invoice', 'opening')
         AND i.invoice_date <= p_as_of
         AND (app._ledger_vat_cfg(i.company_id, i.invoice_date)).vat_regime = 'encaissement'
       ORDER BY i.invoice_date, i.id
    LOOP
      g := app._ledger_vat_cfg(p_company, d.invoice_date);
      v_flag := NULL;
      SELECT coalesce(sum(c.ttc_centimes), 0), coalesce(sum(c.vat_centimes), 0) INTO v_cn_ttc, v_cn_vat
        FROM public.invoices c
       WHERE c.company_id = p_company AND c.kind::text = 'credit_note' AND c.status::text = 'posted'
         AND c.corrects_invoice_id = d.id AND c.invoice_date <= p_as_of;
      v_t := d.ttc - v_cn_ttc;
      v_v := d.vat - v_cn_vat;
      IF d.kind = 'opening' THEN
        SELECT * INTO v_ov FROM public.ledger_opening_vat o WHERE o.company_id = p_company AND o.invoice_id = d.id;
        IF FOUND THEN
          v_v := least(v_ov.vat_centimes, d.ttc);
          v_rate := v_ov.vat_rate_bp;
        ELSE
          v_rate := g.advance_vat_rate_bp;
          v_v := round(d.ttc::numeric * v_rate / (10000 + v_rate))::bigint;
          v_flag := 'opening_vat_unconfirmed';
        END IF;
        v_t := d.ttc;
      END IF;

      -- VAT withheld at source on this invoice: the recorded withholdings counted at p_as_of, else the décompte's holdback.
      v_rs := 0;
      IF d.kind = 'invoice' THEN
        SELECT coalesce(sum(w.amount_centimes), 0) INTO v_rs FROM public.ledger_vat_withholdings w
         WHERE w.company_id = p_company AND w.invoice_id = d.id AND w.withheld_on >= b AND w.withheld_on <= p_as_of
           AND (w.cancelled_on IS NULL OR w.cancelled_on > p_as_of);
        IF v_rs = 0 THEN
          SELECT coalesce(max(h.amount_centimes), 0) INTO v_rs FROM public.invoice_holdbacks h
           WHERE h.company_id = p_company AND h.invoice_id = d.id AND h.kind = 'retenue_source' AND h.amount_centimes > 0;
        END IF;
      END IF;
      v_tp := v_t - v_rs;
      v_vp := greatest(v_v - v_rs, 0);
      CONTINUE WHEN v_tp <= 0;

      SELECT count(*), coalesce(sum(al.amount_centimes), 0)
        INTO v_n, v_sum_a
        FROM public.payment_allocations al
        CROSS JOIN LATERAL (SELECT app._ledger_vat_pay_eff(al.company_id, al.payment_id) AS eff,
                                   app._ledger_vat_pay_end(al.company_id, al.payment_id) AS ended,
                                   app._alloc_hold_day(al.company_id, al.id, al.payment_id, al.invoice_id, al.supplier_invoice_id, al.created_at) AS hday) x
       WHERE al.company_id = p_company AND al.invoice_id = d.id
         AND x.eff IS NOT NULL AND x.eff >= b AND greatest(x.eff, coalesce(x.hday, x.eff)) <= p_as_of
         AND (x.ended IS NULL OR x.ended > p_as_of)
         AND (al.released_at IS NULL
              OR (coalesce(al.released_on, app._casablanca_day(al.released_at)) > p_as_of
                  AND coalesce(al.released_on, app._casablanca_day(al.released_at)) > greatest(x.eff, coalesce(x.hday, x.eff))));
      CONTINUE WHEN v_n = 0;

      v_pen := 0;
      v_pen_full := 0;
      IF d.kind = 'invoice' THEN
        SELECT coalesce(max(h.amount_centimes), 0) INTO v_pen_full FROM public.invoice_holdbacks h
         WHERE h.company_id = p_company AND h.invoice_id = d.id AND h.kind = 'penalite' AND h.amount_centimes > 0;
        IF g.penalty_vat_due THEN
          v_pen := v_pen_full;
        END IF;
      END IF;
      v_tot_a := v_sum_a + v_pen;
      v_full := v_sum_a + v_pen_full >= v_tp;
      IF d.kind = 'invoice' AND v_full AND v_rs > 0 AND NOT EXISTS (
           SELECT 1 FROM public.ledger_vat_withholdings w
            WHERE w.company_id = p_company AND w.invoice_id = d.id AND w.withheld_on >= b AND w.withheld_on <= p_as_of
              AND (w.cancelled_on IS NULL OR w.cancelled_on > p_as_of)) THEN
        r_line := 'flag:withholding_not_recorded'; r_rate := 0; r_base := 0; r_vat := v_rs; r_flag := 'withholding_not_recorded';
        RETURN NEXT;
      END IF;
      -- Exact cumulative VAT entitlement bounded by v_vp (never accumulates per-allocation rounding drift).
      v_s := CASE WHEN v_full THEN v_vp
                  ELSE least(v_vp, greatest(0, round(v_tot_a::numeric * v_vp / v_tp)::bigint)) END;

      IF d.kind = 'opening' THEN
        v_rates := ARRAY[v_rate]; v_vats := ARRAY[v_v]; v_bases := ARRAY[d.ttc - v_v]; v_kinds := ARRAY[NULL::text];
      ELSE
        SELECT array_agg(y.rate ORDER BY y.rate, y.kind NULLS FIRST), array_agg(y.v ORDER BY y.rate, y.kind NULLS FIRST),
               array_agg(y.b ORDER BY y.rate, y.kind NULLS FIRST), array_agg(y.kind ORDER BY y.rate, y.kind NULLS FIRST)
          INTO v_rates, v_vats, v_bases, v_kinds
          FROM (
            SELECT z.rate, z.kind, sum(z.vat)::bigint AS v, sum(z.ht)::bigint AS b
              FROM (
                SELECT l.vat_rate_bp AS rate,
                       CASE WHEN l.vat_rate_bp = 0
                            THEN coalesce(app._ledger_vat_exempt_kind(l.company_id, l.id, l.invoice_id, l.position, l.description), g.default_exemption_kind) END AS kind,
                       l.vat_centimes AS vat, l.ht_centimes AS ht
                  FROM public.invoice_lines l WHERE l.company_id = p_company AND l.invoice_id = d.id
                UNION ALL
                SELECT l.vat_rate_bp,
                       CASE WHEN l.vat_rate_bp = 0
                            THEN coalesce(app._ledger_vat_exempt_kind(l.company_id, l.id, l.invoice_id, l.position, l.description), g.default_exemption_kind) END,
                       -l.vat_centimes, -l.ht_centimes
                  FROM public.invoices c
                  JOIN public.invoice_lines l ON l.company_id = c.company_id AND l.invoice_id = c.id
                 WHERE c.company_id = p_company AND c.corrects_invoice_id = d.id AND c.kind::text = 'credit_note'
                   AND c.status::text = 'posted' AND c.invoice_date <= p_as_of
              ) z GROUP BY z.rate, z.kind
          ) y;
      END IF;
      v_shares := app._ledger_vat_split_mono(v_s, v_vats);
      FOR i IN 1 .. coalesce(array_length(v_rates, 1), 0) LOOP
        r_line := CASE WHEN d.kind = 'opening' THEN 'old_invoice' WHEN v_rates[i] = 0 THEN 'exempt:' || v_kinds[i] ELSE 'sales' END;
        r_rate := v_rates[i];
        r_base := CASE WHEN v_full THEN v_bases[i]
                       ELSE least(v_bases[i], greatest(0, round(v_bases[i]::numeric * v_tot_a / v_tp)::bigint)) END;
        r_vat := v_shares[i];
        r_flag := v_flag;
        RETURN NEXT;
      END LOOP;
    END LOOP;

    -- (b) Advances: the part of a counted customer payment not allocated at p_as_of, taxed on its day at its own rate.
    FOR a IN
      SELECT p.id, p.amount_centimes AS amt, x.eff
        FROM public.payments p
        CROSS JOIN LATERAL (SELECT app._ledger_vat_pay_eff(p.company_id, p.id) AS eff,
                                   app._ledger_vat_pay_end(p.company_id, p.id) AS ended) x
       WHERE p.company_id = p_company AND p.direction = 'in' AND x.eff IS NOT NULL AND x.eff >= b AND x.eff <= p_as_of
         AND (x.ended IS NULL OR x.ended > p_as_of)
         AND (app._ledger_vat_cfg(p.company_id, x.eff)).vat_regime = 'encaissement'
       ORDER BY x.eff, p.id
    LOOP
      SELECT coalesce(sum(al.amount_centimes), 0) INTO v_alloc
        FROM public.payment_allocations al
        JOIN public.invoices iv ON iv.company_id = al.company_id AND iv.id = al.invoice_id
        CROSS JOIN LATERAL (SELECT app._alloc_hold_day(al.company_id, al.id, al.payment_id, al.invoice_id, al.supplier_invoice_id, al.created_at) AS hday) hd
       WHERE al.company_id = p_company AND al.payment_id = a.id AND iv.status::text = 'posted' AND iv.invoice_date <= p_as_of
         AND (hd.hday IS NULL OR hd.hday <= p_as_of)
         AND (al.released_at IS NULL
              OR (coalesce(al.released_on, app._casablanca_day(al.released_at)) > p_as_of
                  AND coalesce(al.released_on, app._casablanca_day(al.released_at)) > greatest(a.eff, coalesce(hd.hday, a.eff))));
      v_un := a.amt - v_alloc;
      CONTINUE WHEN v_un <= 0;
      g := app._ledger_vat_cfg(p_company, a.eff);
      SELECT o.advance_vat_rate_bp INTO v_rate FROM public.ledger_document_options o
       WHERE o.company_id = p_company AND o.target_type = 'payment' AND o.target_id = a.id;
      IF v_rate IS NULL THEN
        v_rate := g.advance_vat_rate_bp;
        v_flag := 'advance_rate_unconfirmed';
      ELSE
        v_flag := NULL;
      END IF;
      v_vat := round(v_un::numeric * v_rate / (10000 + v_rate))::bigint;
      r_line := 'advance'; r_rate := v_rate; r_base := v_un - v_vat; r_vat := v_vat; r_flag := v_flag;
      RETURN NEXT;
    END LOOP;

    -- (d) VAT withheld at source, on its own date: collected (encaissement documents) and already paid (all documents).
    RETURN QUERY
      SELECT 'withheld_collected'::text, 0, 0::bigint, sum(w.amount_centimes)::bigint, NULL::text
        FROM public.ledger_vat_withholdings w
        JOIN public.invoices i ON i.company_id = w.company_id AND i.id = w.invoice_id
       WHERE w.company_id = p_company AND w.withheld_on >= b AND w.withheld_on <= p_as_of
         AND (w.cancelled_on IS NULL OR w.cancelled_on > p_as_of)
         AND (app._ledger_vat_cfg(i.company_id, i.invoice_date)).vat_regime = 'encaissement'
      HAVING sum(w.amount_centimes) > 0;
    RETURN QUERY
      SELECT 'withheld'::text, 0, 0::bigint, sum(w.amount_centimes)::bigint, NULL::text
        FROM public.ledger_vat_withholdings w
       WHERE w.company_id = p_company AND w.withheld_on >= b AND w.withheld_on <= p_as_of
         AND (w.cancelled_on IS NULL OR w.cancelled_on > p_as_of)
      HAVING sum(w.amount_centimes) > 0;
  END
  $$;

CREATE FUNCTION app._ref_vat_ded_rows(p_company uuid, p_as_of date, p_decl date)
  RETURNS TABLE (r_kind text, r_doc uuid, r_pay uuid, r_eff date, r_rate integer, r_assets boolean,
                 r_base bigint, r_vat bigint, r_lost bigint, r_prorata integer, r_excluded text, r_flag text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    b          date;
    v_acc_all  uuid[];
    v_acc_ass  uuid[];
    d          record;
    a          record;
    v_ids      uuid[];
    v_rates    integer[];
    v_assets   boolean[];
    v_vats     bigint[];
    v_bases    bigint[];
    v_t        bigint;
    v_v        bigint;
    v_cn_total bigint;
    v_cum_a    bigint;
    v_s_cum    bigint;
    v_s_prev   bigint;
    v_l_cum    bigint;
    v_gross    bigint[];
    v_sp       bigint[];
    v_sc       bigint[];
    v_lp       bigint[];
    v_lc       bigint[];
    v_share    bigint;
    v_over     bigint;
    v_lost_i   bigint;
    v_miss     text;
    v_flag     text;
    v_ov       public.ledger_opening_vat;
    v_n        integer;
    i          integer;
  BEGIN
    SELECT s.books_start INTO b FROM public.ledger_settings s WHERE s.company_id = p_company;
    IF b IS NULL THEN
      RETURN;
    END IF;
    SELECT coalesce(array_agg(DISTINCT r.account_id), '{}'),
           coalesce(array_agg(DISTINCT r.account_id) FILTER (WHERE r.key = 'vat_deductible_assets'), '{}')
      INTO v_acc_all, v_acc_ass
      FROM public.ledger_account_rules r
     WHERE r.company_id = p_company AND r.key IN ('vat_deductible', 'vat_deductible_assets');

    -- Supplier bills (regular and opening).
    FOR d IN
      SELECT s.id, s.kind::text AS kind, s.supplier_id, s.supplier_ref, s.invoice_date, s.total_centimes AS total
        FROM public.supplier_invoices s
       WHERE s.company_id = p_company AND s.status::text = 'confirmed' AND s.kind::text IN ('invoice', 'opening')
         AND s.invoice_date <= p_as_of
       ORDER BY s.invoice_date, s.id
    LOOP
      v_flag := NULL;
      v_miss := NULL;
      IF d.kind = 'opening' THEN
        SELECT * INTO v_ov FROM public.ledger_opening_vat o WHERE o.company_id = p_company AND o.supplier_invoice_id = d.id;
        IF FOUND THEN
          v_rates := ARRAY[v_ov.vat_rate_bp]; v_assets := ARRAY[false]; v_vats := ARRAY[least(v_ov.vat_centimes, d.total)];
          v_bases := ARRAY[d.total - least(v_ov.vat_centimes, d.total)];
        ELSE
          v_rates := ARRAY[0]; v_assets := ARRAY[false]; v_vats := ARRAY[0::bigint]; v_bases := ARRAY[d.total];
          v_flag := 'opening_vat_unconfirmed';
        END IF;
        v_t := d.total;
        v_miss := app._ledger_vat_missing(p_company, d.supplier_id, NULL, false);
      ELSE
        SELECT coalesce(array_agg(c.id), '{}') INTO v_ids FROM public.supplier_invoices c
         WHERE c.company_id = p_company AND c.corrects_id = d.id AND c.kind::text = 'credit_note' AND c.status::text = 'confirmed'
           AND c.invoice_date <= p_as_of;
        SELECT array_agg(y.rate ORDER BY y.rate, y.assets), array_agg(y.assets ORDER BY y.rate, y.assets),
               array_agg(y.v ORDER BY y.rate, y.assets), array_agg(y.b ORDER BY y.rate, y.assets)
          INTO v_rates, v_assets, v_vats, v_bases
          FROM (
            SELECT l.vat_rate_bp AS rate, (l.account_id = ANY (v_acc_ass)) AS assets,
                   sum(l.debit_centimes - l.credit_centimes)::bigint AS v,
                   sum(CASE WHEN l.debit_centimes > 0 THEN 1 ELSE -1 END * coalesce(l.vat_base_centimes, 0))::bigint AS b
              FROM public.ledger_entries e
              JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
             WHERE e.company_id = p_company AND e.origin = 'auto' AND e.source_type = 'supplier_invoice' AND e.source_event = 'confirm'
               AND (e.source_id = d.id OR e.source_id = ANY (v_ids))
               AND l.account_id = ANY (v_acc_all) AND l.vat_rate_bp IS NOT NULL
             GROUP BY l.vat_rate_bp, (l.account_id = ANY (v_acc_ass))
          ) y;
        CONTINUE WHEN v_rates IS NULL;
        SELECT coalesce(sum(c.total_centimes), 0) INTO v_cn_total FROM public.supplier_invoices c WHERE c.id = ANY (v_ids);
        v_t := d.total - v_cn_total;
        v_miss := app._ledger_vat_missing(p_company, d.supplier_id, d.supplier_ref, true);
      END IF;
      SELECT coalesce(sum(x), 0) INTO v_v FROM unnest(v_vats) x;
      CONTINUE WHEN v_t <= 0;
      v_n := array_length(v_rates, 1);
      v_cum_a := 0; v_s_prev := 0; v_l_cum := 0;
      v_sp := array_fill(0::bigint, ARRAY[v_n]); v_lp := array_fill(0::bigint, ARRAY[v_n]);

      FOR a IN
        SELECT al.id AS aid, al.amount_centimes AS amt, al.payment_id AS pid,
               greatest(x.eff, coalesce(x.hday, x.eff)) AS eff, p.method::text AS method,
               p.paid_on, p.amount_centimes AS pamt, p.created_at AS pts,
               -- The loop models the amounts itself. Filing order comes from the recorded
               -- allocation IDs, including an allocation whose amounts all rounded to zero.
               coalesce((SELECT x.first_end
                           FROM (SELECT h.allocations FROM app.vat_deduction_checkpoints h
                                  WHERE h.company_id = p_company AND h.period_end <= p_as_of
                                  ORDER BY h.period_end DESC LIMIT 1) h
                           CROSS JOIN LATERAL jsonb_to_recordset(h.allocations) AS x(aid uuid, first_end date)
                          WHERE x.aid = al.id LIMIT 1), 'infinity'::date) AS rk
          FROM public.payment_allocations al
          JOIN public.payments p ON p.company_id = al.company_id AND p.id = al.payment_id
          CROSS JOIN LATERAL (SELECT app._ledger_vat_pay_eff(al.company_id, al.payment_id) AS eff,
                                     app._ledger_vat_pay_end(al.company_id, al.payment_id) AS ended,
                                     app._alloc_hold_day(al.company_id, al.id, al.payment_id, al.invoice_id, al.supplier_invoice_id, al.created_at) AS hday) x
         WHERE al.company_id = p_company AND al.supplier_invoice_id = d.id
           AND x.eff IS NOT NULL AND x.eff >= b AND greatest(x.eff, coalesce(x.hday, x.eff)) <= p_as_of
           AND (x.ended IS NULL OR x.ended > p_as_of)
           AND (al.released_at IS NULL
                OR (coalesce(al.released_on, app._casablanca_day(al.released_at)) > p_as_of
                    AND coalesce(al.released_on, app._casablanca_day(al.released_at)) > greatest(x.eff, coalesce(x.hday, x.eff))))
         ORDER BY 9, 4, p.created_at, al.id   -- 9 = rk, 4 = eff
      LOOP
        v_cum_a := v_cum_a + a.amt;
        -- Exact cumulative VAT entitlement bounded by v_v (never accumulates per-allocation rounding drift).
        v_s_cum := CASE WHEN v_cum_a >= v_t THEN v_v
                        ELSE least(v_v, greatest(0, round(v_cum_a::numeric * v_v / v_t)::bigint)) END;
        v_share := v_s_cum - v_s_prev;
        v_over := 0;
        IF a.method = 'cash' THEN
          v_over := app._ledger_vat_cash_over(p_company, d.supplier_id, a.paid_on, a.pts, a.pid, a.pamt, p_as_of);
        END IF;
        v_lost_i := CASE WHEN v_over > 0 THEN round(v_share::numeric * v_over / a.pamt)::bigint ELSE 0 END;
        v_l_cum := v_l_cum + v_lost_i;
        v_sc := app._ledger_vat_split_mono(v_s_cum, v_vats);
        -- 0317: the payment's own loss is split over the payment's own gross VAT per rate (not the cumulative loss over the bill's weights)
        v_gross := array_fill(0::bigint, ARRAY[v_n]);
        FOR i IN 1 .. v_n LOOP v_gross[i] := v_sc[i] - v_sp[i]; END LOOP;
        v_lc := CASE WHEN v_lost_i = 0 THEN array_fill(0::bigint, ARRAY[v_n]) ELSE app._ledger_vat_split_mono(v_lost_i, v_gross) END;
        FOR i IN 1 .. v_n LOOP
          r_kind := CASE WHEN d.kind = 'opening' THEN 'old_bill' ELSE 'bill' END;
          r_doc := d.id; r_pay := a.pid; r_eff := a.eff; r_rate := v_rates[i]; r_assets := v_assets[i];
          r_base := (CASE WHEN v_cum_a >= v_t THEN v_bases[i] ELSE least(v_bases[i], greatest(0, round(v_bases[i]::numeric * v_cum_a / v_t)::bigint)) END)
                    - (CASE WHEN v_cum_a - a.amt >= v_t THEN v_bases[i] ELSE least(v_bases[i], greatest(0, round(v_bases[i]::numeric * (v_cum_a - a.amt) / v_t)::bigint)) END);
          r_vat := v_sc[i] - v_sp[i];
          r_lost := v_lc[i];
          r_prorata := (app._ledger_vat_cfg(p_company, a.eff)).vat_prorata_bp;
          r_excluded := v_miss;
          r_flag := v_flag;
          RETURN NEXT;
        END LOOP;
        v_s_prev := v_s_cum; v_sp := v_sc;
      END LOOP;
    END LOOP;

    -- Expenses: paid on the spot, so deducted on their own date; a cancelled one nets to zero from its cancel day.
    FOR d IN
      SELECT e.id, e.supplier_id, e.expense_date, e.paid_from, e.total_centimes AS total, e.number, e.year, e.status::text AS status,
             e.category_id, coalesce(e.decided_at, e.proposed_at) AS ts,
             CASE WHEN e.status::text = 'cancelled' THEN app._casablanca_day(e.cancelled_at) END AS cancel_day
        FROM public.expenses e
       WHERE e.company_id = p_company AND e.status::text IN ('confirmed', 'cancelled')
         AND e.expense_date >= b AND e.expense_date <= p_as_of
       ORDER BY e.expense_date, e.id
    LOOP
      SELECT array_agg(y.rate ORDER BY y.rate, y.assets), array_agg(y.assets ORDER BY y.rate, y.assets),
             array_agg(y.v ORDER BY y.rate, y.assets), array_agg(y.b ORDER BY y.rate, y.assets)
        INTO v_rates, v_assets, v_vats, v_bases
        FROM (
          SELECT l.vat_rate_bp AS rate, (l.account_id = ANY (v_acc_ass)) AS assets,
                 sum(l.debit_centimes - l.credit_centimes)::bigint AS v,
                 sum(CASE WHEN l.debit_centimes > 0 THEN 1 ELSE -1 END * coalesce(l.vat_base_centimes, 0))::bigint AS b
            FROM public.ledger_entries e
            JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
           WHERE e.company_id = p_company AND e.origin = 'auto' AND e.source_type = 'expense' AND e.source_id = d.id
             AND ((e.source_event = 'confirm') OR (e.source_event = 'cancel' AND d.cancel_day <= p_as_of))
             AND l.account_id = ANY (v_acc_all) AND l.vat_rate_bp IS NOT NULL
           GROUP BY l.vat_rate_bp, (l.account_id = ANY (v_acc_ass))
          HAVING sum(l.debit_centimes - l.credit_centimes) <> 0
        ) y;
      CONTINUE WHEN v_rates IS NULL;
      v_miss := app._ledger_vat_missing(p_company, d.supplier_id, NULL, false);
      v_over := 0;
      IF d.paid_from = 'cash' AND d.supplier_id IS NOT NULL AND d.total > 0 THEN
        v_over := app._ledger_vat_cash_over(p_company, d.supplier_id, d.expense_date, d.ts, d.id, d.total, p_as_of);
      END IF;
      FOR i IN 1 .. array_length(v_rates, 1) LOOP
        r_kind := 'expense'; r_doc := d.id; r_pay := NULL; r_eff := d.expense_date; r_rate := v_rates[i]; r_assets := v_assets[i];
        r_base := v_bases[i]; r_vat := v_vats[i];
        r_lost := CASE WHEN v_over > 0 THEN round(v_vats[i]::numeric * v_over / d.total)::bigint ELSE 0 END;
        r_prorata := (app._ledger_vat_cfg(p_company, d.expense_date)).vat_prorata_bp;
        r_excluded := v_miss;
        r_flag := NULL;
        RETURN NEXT;
      END LOOP;
    END LOOP;
  END
  $$;

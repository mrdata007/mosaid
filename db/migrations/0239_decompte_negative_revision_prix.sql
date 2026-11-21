-- 0239: Fix T08-002 — negative revision_prix adjustment (sign = -1) in decomptes.save.
-- When a negative price revision makes the cumulative HT/TTC basis <= 0 (e.g. before works are
-- entered on a brouillon décompte, or when a negative revision exceeds works), app._decompte_cum
-- computed a negative retenue de garantie; app._decompte_touch then tried to cache that negative
-- amount in public.decompte_adjustments.amount_cum_ours_centimes (CHECK >= 0), crashing with
-- check_violation (HTTP 500). Retenue de garantie and late penalties are holdbacks and can never
-- be negative: floor them at 0.
-- Restates app._decompte_cum from 0132_attachements_decomptes.sql.

CREATE OR REPLACE FUNCTION app._decompte_cum(p_decompte uuid, p_side text) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.decomptes%ROWTYPE;
    k public.contracts%ROWTYPE;
    v_prev uuid;
    prev jsonb;
    cur record;
    v_buyer boolean := p_side = 'buyer';
    v_rev bigint;
    v_works bigint;
    v_rates jsonb;
    v_ht bigint;
    v_vat bigint;
    v_ttc bigint;
    v_basis bigint;
    v_ret_unc bigint;
    v_ret_cap bigint;
    v_ret bigint;
    v_pen_unc bigint;
    v_pen_cap bigint;
    v_pen bigint;
    v_typed bigint;
    v_avance bigint;
    v_rs bigint;
    v_autre bigint;
  BEGIN
    IF p_side IS NULL OR p_side NOT IN ('ours', 'buyer') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO d FROM public.decomptes x WHERE x.id = p_decompte;
    -- QA fix (HIGH 1): an invoiced décompte answers its frozen figures (a later terms or avenant
    -- change never rewrites what was invoiced and held back).
    IF d.status = 'facture' AND d.frozen_figures IS NOT NULL THEN
      RETURN d.frozen_figures -> p_side;
    END IF;
    SELECT * INTO k FROM public.contracts x WHERE x.id = d.contract_id;
    v_prev := app._decompte_previous(d.id);
    IF v_prev IS NOT NULL THEN
      prev := app._decompte_cum(v_prev, 'buyer');
    END IF;
    SELECT * INTO cur FROM app._contract_amount_now(k.id);

    -- Manual adjustments of this side (buyer falls back to ours).
    SELECT coalesce(sum(a.sign * CASE WHEN v_buyer THEN coalesce(a.amount_cum_buyer_centimes, a.amount_cum_ours_centimes)
                                      ELSE a.amount_cum_ours_centimes END) FILTER (WHERE a.code = 'revision_prix'), 0)::bigint,
           coalesce(sum(CASE WHEN v_buyer THEN coalesce(a.amount_cum_buyer_centimes, a.amount_cum_ours_centimes)
                             ELSE a.amount_cum_ours_centimes END) FILTER (WHERE a.code = 'avance_remboursement'), 0)::bigint,
           coalesce(sum(CASE WHEN v_buyer THEN coalesce(a.amount_cum_buyer_centimes, a.amount_cum_ours_centimes)
                             ELSE a.amount_cum_ours_centimes END) FILTER (WHERE a.code = 'retenue_source'), 0)::bigint,
           coalesce(sum(a.sign * CASE WHEN v_buyer THEN coalesce(a.amount_cum_buyer_centimes, a.amount_cum_ours_centimes)
                                      ELSE a.amount_cum_ours_centimes END) FILTER (WHERE a.code = 'autre'), 0)::bigint
      INTO v_rev, v_avance, v_rs, v_autre
      FROM public.decompte_adjustments a WHERE a.decompte_id = d.id;
    IF v_rev <> 0 AND k.revision_vat_rate_bp IS NULL THEN
      RAISE EXCEPTION 'terms_incomplete';
    END IF;

    -- HT per rate (works + revision), VAT on the cumulative HT of each rate.
    WITH w AS (
      SELECT pl.vat_rate_bp AS rate,
             sum(round(CASE WHEN v_buyer THEN coalesce(l.qty_cum_buyer, l.qty_cum_ours) ELSE l.qty_cum_ours END * pl.unit_price_centimes))::bigint AS ht
        FROM public.decompte_lines l
        JOIN public.contract_price_lines pl ON pl.id = l.price_line_id
       WHERE l.decompte_id = d.id
       GROUP BY pl.vat_rate_bp
    ),
    p AS (
      SELECT (e ->> 'rate_bp')::int AS rate, (e ->> 'ht')::bigint AS ht, (e ->> 'vat')::bigint AS vat
        FROM jsonb_array_elements(coalesce(prev -> 'rates', '[]'::jsonb)) e
    ),
    r AS (
      SELECT u.rate, sum(u.ht)::bigint AS ht
        FROM (SELECT w.rate, w.ht FROM w
              UNION ALL SELECT k.revision_vat_rate_bp, v_rev WHERE v_rev <> 0
              UNION ALL SELECT p.rate, 0 FROM p) u
       GROUP BY u.rate
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
                      'rate_bp', r.rate, 'ht', r.ht,
                      'vat', round(r.ht::numeric * r.rate / 10000)::bigint)
                    ORDER BY r.rate), '[]'::jsonb),
           (SELECT coalesce(sum(w.ht), 0)::bigint FROM w)
      INTO v_rates, v_works
      FROM r LEFT JOIN p ON p.rate = r.rate;
    SELECT coalesce(sum((e ->> 'ht')::bigint), 0)::bigint, coalesce(sum((e ->> 'vat')::bigint), 0)::bigint INTO v_ht, v_vat
      FROM jsonb_array_elements(v_rates) e;
    v_ttc := v_ht + v_vat;

    -- Retenue de garantie (floored at 0: a negative basis from a negative price revision never
    -- yields a negative retenue).
    IF k.retenue_replaced_by_caution THEN
      v_ret_unc := 0;
      v_ret_cap := 0;
    ELSIF k.retenue_bp IS NULL OR k.retenue_cap_bp IS NULL OR k.retenue_basis IS NULL OR k.retenue_replaced_by_caution IS NULL THEN
      RAISE EXCEPTION 'terms_incomplete';
    ELSE
      v_basis := CASE WHEN k.retenue_basis = 'ht' THEN v_ht ELSE v_ttc END;
      v_ret_unc := greatest(round(v_basis::numeric * k.retenue_bp / 10000)::bigint, 0);
      v_ret_cap := greatest(round((CASE WHEN k.retenue_basis = 'ht' THEN cur.ht_centimes ELSE cur.ttc_centimes END)::numeric * k.retenue_cap_bp / 10000)::bigint, 0);
    END IF;
    v_ret := greatest(least(v_ret_unc, v_ret_cap), 0);
    IF v_buyer THEN
      SELECT a.amount_cum_buyer_centimes INTO v_typed FROM public.decompte_adjustments a WHERE a.decompte_id = d.id AND a.code = 'retenue_garantie';
      v_ret := coalesce(v_typed, v_ret);
    END IF;

    -- Pénalités de retard (base: initial + approved avenants, TTC; floored at 0).
    IF d.penalty_days_ours > 0 AND (k.penalty_per_day_millionths IS NULL OR k.penalty_cap_bp IS NULL) THEN
      RAISE EXCEPTION 'terms_incomplete';
    END IF;
    v_pen_unc := greatest(round(cur.ttc_centimes::numeric * coalesce(k.penalty_per_day_millionths, 0) * d.penalty_days_ours / 1000000)::bigint, 0);
    v_pen_cap := greatest(round(cur.ttc_centimes::numeric * coalesce(k.penalty_cap_bp, 0) / 10000)::bigint, 0);
    v_pen := greatest(least(v_pen_unc, v_pen_cap), 0);
    IF v_buyer THEN
      v_typed := NULL;
      SELECT a.amount_cum_buyer_centimes INTO v_typed FROM public.decompte_adjustments a WHERE a.decompte_id = d.id AND a.code = 'penalite';
      v_pen := coalesce(v_typed, v_pen);
    END IF;

    RETURN jsonb_build_object(
      'rates', v_rates, 'works_ht', v_works, 'revision_ht', v_rev, 'ht', v_ht, 'vat', v_vat, 'ttc', v_ttc,
      'retenue', v_ret, 'retenue_uncapped', v_ret_unc, 'retenue_cap', v_ret_cap, 'retenue_capped', v_ret_unc > v_ret_cap,
      'penalty', v_pen, 'penalty_uncapped', v_pen_unc, 'penalty_cap', v_pen_cap, 'penalty_capped', v_pen_unc > v_pen_cap,
      'avance', v_avance, 'retenue_source', v_rs, 'autre', v_autre,
      'net', v_ttc - v_ret - v_pen - v_avance - v_rs + v_autre);
  END
  $$;

ALTER FUNCTION app._decompte_cum(uuid, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._decompte_cum(uuid, text) FROM PUBLIC;

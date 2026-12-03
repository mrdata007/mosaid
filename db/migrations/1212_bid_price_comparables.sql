-- 1212: W5-4b Tender bid price comparables (company's own past awards ONLY; no shared archive)
-- and combined read function app.bid_price_help (tenders.view; cost floor only with costs.view).
-- Spec: docs/superpowers/specs/2026-12-03-w5-architecture.md §4.1, §4.2, §4.4, §4.6.

-- Internal helper: trade codes extracted by notice_reader (0696) for a notice.
CREATE FUNCTION app._bid_price_trade_codes(p_notice_id uuid) RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(
      (SELECT array_agg(DISTINCT (e ->> 'code'))
         FROM (
           SELECT a.items
             FROM public.tender_notice_ai a
            WHERE a.notice_id = p_notice_id AND a.status IN ('lu', 'tronque')
            ORDER BY a.read_at DESC, a.id DESC
            LIMIT 1
         ) latest
         CROSS JOIN LATERAL jsonb_array_elements(latest.items) e
        WHERE e ->> 'kind' = 'trade' AND nullif(e ->> 'code', '') IS NOT NULL),
      '{}'::text[]
    )
  $$;

-- Internal helper: region / place similarity (exact normalized match or shared 4+ char token).
CREATE FUNCTION app._bid_price_place_match(p_a text, p_b text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE
      WHEN nullif(btrim(p_a), '') IS NULL OR nullif(btrim(p_b), '') IS NULL THEN false
      WHEN app._notice_key(p_a) = app._notice_key(p_b) THEN true
      ELSE EXISTS (
        SELECT 1
          FROM unnest(string_to_array(app._reco_words(p_a), ' ')) wa
          JOIN unnest(string_to_array(app._reco_words(p_b), ' ')) wb ON wa = wb
         WHERE length(wa) >= 4
      )
    END
  $$;

-- Internal helper: company-scoped comparable awards unified from:
--   1) tender_pv_revisions (0540, latest revision per portal key + lot)
--   2) tender_history_entries (0181)
--   3) company's own decided tenders (0068, stage IN ('gagne', 'perdu'))
-- Mandatory: same nature, positive estimate & winning amount, non-null award date.
-- Score (0..100): trade code (+30) + same buyer (+25) + region/place (+15)
--                 + estimate within 0.5x..2x (+15) + recency within 3 years (+15).
-- Percentiles p25 / median / p75 of winning / estimate are clipped inside the legal band.
-- Guardrails: n < 3 -> no range ('insufficient_comparables'); n 3..7 -> 'faible'; n >= 8 -> 'ok'.
CREATE FUNCTION app._bid_price_comparables_for(
  p_company uuid,
  p_nature text,
  p_estimate_centimes bigint,
  p_buyer_name text,
  p_place text,
  p_notice_id uuid,
  p_exclude_tender_id uuid,
  p_as_of date DEFAULT NULL
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_day date := coalesce(p_as_of, app.today());
    v_band public.tender_legal_bands%ROWTYPE;
    v_low_ratio numeric;
    v_high_ratio numeric;
    v_low_centimes bigint;
    v_high_centimes bigint;
    v_target_trades text[];
    v_target_buyer_key text := app._notice_key(p_buyer_name);
    v_n integer := 0;
    v_raw_p25 numeric;
    v_raw_med numeric;
    v_raw_p75 numeric;
    v_p25_ratio numeric;
    v_med_ratio numeric;
    v_p75_ratio numeric;
    v_clipped boolean := false;
    v_p25_centimes bigint;
    v_med_centimes bigint;
    v_p75_centimes bigint;
    v_confidence text := 'insufficient';
    v_has_range boolean := false;
    v_msg text := 'insufficient_comparables';
    v_lots jsonb := '[]'::jsonb;
  BEGIN
    IF p_nature IS NULL OR p_nature NOT IN ('travaux', 'fournitures', 'services') THEN
      RETURN jsonb_build_object(
        'n', 0,
        'confidence', 'insufficient',
        'hasRange', false,
        'messageCode', 'insufficient_comparables',
        'clipped', false,
        'p25Ratio', NULL,
        'medianRatio', NULL,
        'p75Ratio', NULL,
        'p25Pct', NULL,
        'medianPct', NULL,
        'p75Pct', NULL,
        'p25Centimes', NULL,
        'medianCentimes', NULL,
        'p75Centimes', NULL,
        'lots', '[]'::jsonb
      );
    END IF;

    SELECT * INTO v_band
      FROM public.tender_legal_bands b
     WHERE b.nature = p_nature AND b.valid_from <= v_day
     ORDER BY b.valid_from DESC
     LIMIT 1;
    IF NOT FOUND THEN
      SELECT * INTO v_band
        FROM public.tender_legal_bands b
       WHERE b.nature = p_nature
       ORDER BY b.valid_from ASC
       LIMIT 1;
    END IF;
    v_low_ratio := (100::numeric + v_band.low_pct) / 100::numeric;
    v_high_ratio := (100::numeric + v_band.high_pct) / 100::numeric;
    IF p_estimate_centimes IS NOT NULL AND p_estimate_centimes > 0 THEN
      v_low_centimes := ceil(p_estimate_centimes::numeric * v_low_ratio)::bigint;
      v_high_centimes := floor(p_estimate_centimes::numeric * v_high_ratio)::bigint;
    END IF;

    v_target_trades := CASE WHEN p_notice_id IS NOT NULL THEN app._bid_price_trade_codes(p_notice_id) ELSE '{}'::text[] END;

    WITH pv_latest AS (
      SELECT DISTINCT ON (p.portal_org, p.portal_ref, p.lot_no)
             p.id,
             p.portal_org,
             p.portal_ref,
             p.lot_no,
             p.notice_id,
             p.award_date,
             p.publication
        FROM public.tender_pv_revisions p
       WHERE p.company_id = p_company
       ORDER BY p.portal_org, p.portal_ref, p.lot_no, p.revision DESC
    ),
    pv_rows AS (
      SELECT p.id,
             'pv'::text AS source,
             lower(coalesce(nullif(btrim(p.publication ->> 'category'), ''), nl.nature, n.nature)) AS nature,
             CASE
               WHEN coalesce(p.publication ->> 'estimate', '') ~ '^[0-9]+(\.[0-9]+)?$'
                 THEN round((p.publication ->> 'estimate')::numeric * 100)::bigint
               ELSE coalesce(nl.estimate_centimes, n.estimate_centimes)
             END AS estimate_centimes,
             CASE
               WHEN coalesce(nullif(p.publication -> 'minutes' ->> 'awarded_amount', ''), nullif(p.publication -> 'verification' ->> 'winning_offer', '')) ~ '^[0-9]+(\.[0-9]+)?$'
                 THEN round(coalesce(nullif(p.publication -> 'minutes' ->> 'awarded_amount', ''), nullif(p.publication -> 'verification' ->> 'winning_offer', ''))::numeric * 100)::bigint
               ELSE NULL::bigint
             END AS winning_centimes,
             p.award_date,
             coalesce(nullif(btrim(n.buyer_display_name), ''), nullif(btrim(n.buyer_name), ''), p.portal_org) AS buyer_name,
             coalesce(nullif(nullif(btrim(p.publication ->> 'region'), 'UNKNOWN'), ''), n.place) AS place,
             coalesce(nullif(btrim(nl.object), ''), nullif(btrim(n.object), ''), 'Lot ' || p.lot_no::text) AS lot_label,
             coalesce(nullif(btrim(p.publication -> 'notice' ->> 'reference'), ''), n.reference, p.portal_ref) AS reference,
             nullif(btrim(p.publication -> 'minutes' ->> 'winner'), '') AS winner_name,
             p.notice_id,
             p.lot_no
        FROM pv_latest p
        LEFT JOIN public.tender_notices n ON n.id = p.notice_id
        LEFT JOIN public.tender_notice_lots nl ON nl.notice_id = p.notice_id AND nl.lot_no = p.lot_no
       WHERE coalesce((p.publication -> 'minutes' ->> 'unsuccessful')::boolean, false) = false
    ),
    history_rows AS (
      SELECT x.id,
             'history'::text AS source,
             x.nature,
             x.estimate_centimes,
             coalesce(nullif(x.winning_amount_centimes, 0), CASE WHEN x.result = 'gagne' THEN nullif(x.our_amount_centimes, 0) END) AS winning_centimes,
             x.decided_on AS award_date,
             x.buyer_name,
             x.place,
             x.object AS lot_label,
             x.reference,
             NULL::text AS winner_name,
             NULL::uuid AS notice_id,
             NULL::integer AS lot_no
        FROM public.tender_history_entries x
       WHERE x.company_id = p_company
    ),
    decided_tenders AS MATERIALIZED (
      SELECT t.id, t.nature, t.estimate_centimes, t.winning_amount_centimes, t.stage,
             app._casablanca_day(t.result_at) AS award_date,
             t.buyer_name, t.place, t.object, t.reference, t.notice_id
        FROM public.tenders t
       WHERE t.company_id = p_company
         AND t.stage IN ('gagne', 'perdu')
         AND t.id IS DISTINCT FROM p_exclude_tender_id
    ),
    tender_bids AS MATERIALIZED (
      SELECT a.tender_id, a.ttc_centimes
        FROM app.tender_bid_amounts(coalesce((SELECT array_agg(dt.id) FROM decided_tenders dt), '{}'::uuid[])) a
    ),
    tender_rows AS (
      SELECT dt.id,
             'tender'::text AS source,
             dt.nature,
             dt.estimate_centimes,
             coalesce(nullif(dt.winning_amount_centimes, 0), CASE WHEN dt.stage = 'gagne' THEN nullif(tb.ttc_centimes, 0) END) AS winning_centimes,
             dt.award_date,
             dt.buyer_name,
             dt.place,
             dt.object AS lot_label,
             dt.reference,
             NULL::text AS winner_name,
             dt.notice_id,
             NULL::integer AS lot_no
        FROM decided_tenders dt
        LEFT JOIN tender_bids tb ON tb.tender_id = dt.id
    ),
    -- Won individual lots on decided tenders where tender header estimate was absent
    won_lot_rows AS (
      SELECT l.id,
             'tender'::text AS source,
             dt.nature,
             l.estimate_centimes,
             la.lot_ttc AS winning_centimes,
             dt.award_date,
             dt.buyer_name,
             dt.place,
             'Lot ' || l.lot_no::text || ' — ' || l.object AS lot_label,
             dt.reference,
             NULL::text AS winner_name,
             dt.notice_id,
             l.lot_no
        FROM decided_tenders dt
        JOIN public.tender_lots l ON l.company_id = p_company AND l.tender_id = dt.id AND l.result = 'gagne'
        LEFT JOIN LATERAL (
          SELECT sum(a.ht_centimes + a.vat_centimes)::bigint AS lot_ttc
            FROM app.tender_amounts(dt.id) a
           WHERE a.lot_id = l.id
        ) la ON true
       WHERE coalesce(dt.estimate_centimes, 0) <= 0
         AND l.estimate_centimes > 0
         AND coalesce(la.lot_ttc, 0) > 0
    ),
    unified AS (
      SELECT * FROM pv_rows
      UNION ALL
      SELECT * FROM history_rows
      UNION ALL
      SELECT * FROM tender_rows
      UNION ALL
      SELECT * FROM won_lot_rows
    ),
    valid_unified AS (
      SELECT *
        FROM unified u
       WHERE u.nature = p_nature
         AND u.estimate_centimes > 0
         AND u.winning_centimes > 0
         AND u.award_date IS NOT NULL
    ),
    deduped AS (
      SELECT DISTINCT ON (coalesce(u.notice_id::text, u.source || ':' || u.id::text), coalesce(u.lot_no, 1))
             u.*
        FROM valid_unified u
       ORDER BY coalesce(u.notice_id::text, u.source || ':' || u.id::text),
                coalesce(u.lot_no, 1),
                CASE u.source
                  WHEN 'pv' THEN 1
                  WHEN 'tender' THEN 2
                  WHEN 'public_manual' THEN 3
                  ELSE 4
                END ASC,
                u.award_date DESC,
                u.id ASC
    ),
    scored AS (
      SELECT u.id,
             u.source,
             u.lot_label,
             u.reference,
             u.buyer_name,
             u.award_date,
             u.estimate_centimes,
             u.winning_centimes,
             u.winner_name,
             (u.winning_centimes::numeric / u.estimate_centimes::numeric) AS ratio,
             (
               CASE WHEN cardinality(v_target_trades) > 0 AND u.notice_id IS NOT NULL
                         AND app._bid_price_trade_codes(u.notice_id) && v_target_trades THEN 30 ELSE 0 END
               + CASE WHEN v_target_buyer_key IS NOT NULL AND app._notice_key(u.buyer_name) = v_target_buyer_key THEN 25 ELSE 0 END
               + CASE WHEN app._bid_price_place_match(p_place, u.place) THEN 15 ELSE 0 END
               + CASE WHEN p_estimate_centimes IS NOT NULL AND p_estimate_centimes > 0
                           AND u.estimate_centimes::numeric >= p_estimate_centimes::numeric * 0.5
                           AND u.estimate_centimes::numeric <= p_estimate_centimes::numeric * 2.0 THEN 15 ELSE 0 END
               + CASE WHEN u.award_date >= (v_day - interval '3 years')::date THEN 15 ELSE 0 END
             )::integer AS score
        FROM deduped u
    ),
    top_rows AS MATERIALIZED (
      SELECT *
        FROM scored
       ORDER BY score DESC, award_date DESC, id ASC
       LIMIT 50
    )
    SELECT count(*)::integer,
           percentile_cont(0.25) WITHIN GROUP (ORDER BY r.ratio),
           percentile_cont(0.50) WITHIN GROUP (ORDER BY r.ratio),
           percentile_cont(0.75) WITHIN GROUP (ORDER BY r.ratio),
           coalesce(
             jsonb_agg(
               jsonb_build_object(
                 'id', r.id,
                 'source', r.source,
                 'lotLabel', r.lot_label,
                 'reference', r.reference,
                 'buyerName', r.buyer_name,
                 'awardDate', to_char(r.award_date, 'YYYY-MM-DD'),
                 'estimateCentimes', r.estimate_centimes,
                 'winningCentimes', r.winning_centimes,
                 'winningPctOfEstimate', round(r.ratio * 100, 1),
                 'deltaPct', round((r.ratio - 1) * 100, 1),
                 'winnerName', r.winner_name,
                 'score', r.score
               )
               ORDER BY r.score DESC, r.award_date DESC, r.id ASC
             ),
             '[]'::jsonb
           )
      INTO v_n, v_raw_p25, v_raw_med, v_raw_p75, v_lots
      FROM top_rows r;

    IF v_n >= 3 THEN
      v_has_range := true;
      IF v_n <= 7 THEN
        v_confidence := 'faible';
        v_msg := 'weak_sample';
      ELSE
        v_confidence := 'ok';
        v_msg := 'ok';
      END IF;

      v_clipped := (
        v_raw_p25::numeric < v_low_ratio OR v_raw_p25::numeric > v_high_ratio
        OR v_raw_med::numeric < v_low_ratio OR v_raw_med::numeric > v_high_ratio
        OR v_raw_p75::numeric < v_low_ratio OR v_raw_p75::numeric > v_high_ratio
      );

      v_p25_ratio := least(v_high_ratio, greatest(v_low_ratio, round(v_raw_p25::numeric, 6)));
      v_med_ratio := least(v_high_ratio, greatest(v_low_ratio, round(v_raw_med::numeric, 6)));
      v_p75_ratio := least(v_high_ratio, greatest(v_low_ratio, round(v_raw_p75::numeric, 6)));

      IF p_estimate_centimes IS NOT NULL AND p_estimate_centimes > 0 THEN
        v_p25_centimes := least(v_high_centimes, greatest(v_low_centimes, round(p_estimate_centimes::numeric * v_p25_ratio)::bigint));
        v_med_centimes := least(v_high_centimes, greatest(v_low_centimes, round(p_estimate_centimes::numeric * v_med_ratio)::bigint));
        v_p75_centimes := least(v_high_centimes, greatest(v_low_centimes, round(p_estimate_centimes::numeric * v_p75_ratio)::bigint));
      END IF;
    END IF;

    RETURN jsonb_build_object(
      'n', v_n,
      'confidence', v_confidence,
      'hasRange', v_has_range,
      'messageCode', v_msg,
      'clipped', v_clipped,
      'p25Ratio', v_p25_ratio,
      'medianRatio', v_med_ratio,
      'p75Ratio', v_p75_ratio,
      'p25Pct', CASE WHEN v_p25_ratio IS NOT NULL THEN round((v_p25_ratio - 1) * 100, 1) END,
      'medianPct', CASE WHEN v_med_ratio IS NOT NULL THEN round((v_med_ratio - 1) * 100, 1) END,
      'p75Pct', CASE WHEN v_p75_ratio IS NOT NULL THEN round((v_p75_ratio - 1) * 100, 1) END,
      'p25Centimes', v_p25_centimes,
      'medianCentimes', v_med_centimes,
      'p75Centimes', v_p75_centimes,
      'lots', v_lots
    );
  END
  $$;

-- tenders.view. Company-scoped comparable past awards for a tender (or one of its lots).
CREATE FUNCTION app.bid_price_comparables(p_tender_id uuid, p_lot_id uuid DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_tender public.tenders%ROWTYPE;
    v_lot public.tender_lots%ROWTYPE;
    v_est bigint;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    v_company := app.current_company_id();
    IF p_tender_id IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO v_tender
      FROM public.tenders t
     WHERE t.company_id = v_company AND t.id = p_tender_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_lot_id IS NOT NULL THEN
      SELECT * INTO v_lot
        FROM public.tender_lots l
       WHERE l.company_id = v_company AND l.tender_id = p_tender_id AND l.id = p_lot_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      v_est := v_lot.estimate_centimes;
    ELSE
      v_est := v_tender.estimate_centimes;
    END IF;

    RETURN app._bid_price_comparables_for(
      v_company,
      v_tender.nature,
      v_est,
      v_tender.buyer_name,
      v_tender.place,
      v_tender.notice_id,
      v_tender.id,
      app.today()
    );
  END
  $$;

-- tenders.view. Combined bid price help read (legal band + comparables + own bid + optional cost floor).
-- Works for either a company tender (p_tender_id, optional p_lot_id) or a public notice (p_notice_id, optional p_notice_lot_no).
-- Cost floor and belowCost are returned ONLY when the caller holds costs.view.
CREATE FUNCTION app.bid_price_help(
  p_tender_id uuid DEFAULT NULL,
  p_lot_id uuid DEFAULT NULL,
  p_notice_id uuid DEFAULT NULL,
  p_notice_lot_no integer DEFAULT NULL
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_tender public.tenders%ROWTYPE;
    v_lot public.tender_lots%ROWTYPE;
    v_notice public.tender_notices%ROWTYPE;
    v_notice_lot public.tender_notice_lots%ROWTYPE;
    v_nature text;
    v_est bigint;
    v_buyer text;
    v_place text;
    v_notice_ref uuid;
    v_exclude_tender uuid;
    v_band jsonb;
    v_comp jsonb;
    v_our_bid bigint;
    v_ht bigint;
    v_ttc bigint;
    v_cost_ht bigint;
    v_cost_floor bigint;
    v_can_see_costs boolean := false;
    v_below_cost boolean := false;
    v_p25 bigint;
    v_med bigint;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    v_company := app.current_company_id();

    IF (p_tender_id IS NOT NULL) = (p_notice_id IS NOT NULL) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_lot_id IS NOT NULL AND p_tender_id IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_notice_lot_no IS NOT NULL AND p_notice_id IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    IF NOT app.bid_price_help_enabled() THEN
      RETURN jsonb_build_object(
        'enabled', false,
        'indicative', true,
        'band', NULL,
        'comparables', NULL,
        'ourBidCentimes', NULL,
        'costFloorCentimes', NULL,
        'belowCost', false,
        'canSeeCosts', false
      );
    END IF;

    IF p_tender_id IS NOT NULL THEN
      SELECT * INTO v_tender
        FROM public.tenders t
       WHERE t.company_id = v_company AND t.id = p_tender_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      v_nature := v_tender.nature;
      v_buyer := v_tender.buyer_name;
      v_place := v_tender.place;
      v_notice_ref := v_tender.notice_id;
      v_exclude_tender := v_tender.id;
      IF p_lot_id IS NOT NULL THEN
        SELECT * INTO v_lot
          FROM public.tender_lots l
         WHERE l.company_id = v_company AND l.tender_id = p_tender_id AND l.id = p_lot_id;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        v_est := v_lot.estimate_centimes;
      ELSE
        v_est := v_tender.estimate_centimes;
      END IF;

      v_can_see_costs := app.has_permission('costs.view');
      IF p_lot_id IS NOT NULL THEN
        SELECT nullif(x.ttc_centimes, 0),
               x.ht_centimes,
               x.ttc_centimes,
               CASE WHEN v_can_see_costs THEN x.cost_centimes END
          INTO v_our_bid, v_ht, v_ttc, v_cost_ht
          FROM app.tender_totals(p_tender_id) x
         WHERE NOT x.is_total AND x.lot_id = p_lot_id;
      ELSE
        -- Whole-tender bid amount: bid lots only via app.tender_bid_amounts.
        SELECT nullif(a.ttc_centimes, 0)
          INTO v_our_bid
          FROM app.tender_bid_amounts(ARRAY[p_tender_id]) a;
        IF v_can_see_costs THEN
          SELECT x.ht_centimes, x.ttc_centimes, x.cost_centimes
            INTO v_ht, v_ttc, v_cost_ht
            FROM app.tender_totals(p_tender_id) x
           WHERE x.is_total;
        END IF;
      END IF;

      -- Cost floor on TTC basis (same basis as estimate & comparables): round(cost_ht * ttc / ht),
      -- falling back to cost + VAT per line rate when lines carry cost before unit prices are set.
      IF v_can_see_costs AND coalesce(v_cost_ht, 0) > 0 THEN
        IF coalesce(v_ht, 0) > 0 AND coalesce(v_ttc, 0) > 0 THEN
          v_cost_floor := round(v_cost_ht::numeric * v_ttc::numeric / v_ht::numeric)::bigint;
        ELSE
          SELECT sum(g.cost_ht + round(g.cost_ht::numeric * g.rate / 10000)::bigint)::bigint
            INTO v_cost_floor
            FROM (
              SELECT coalesce(pl.vat_rate_bp, 0) AS rate, sum(pl.estimated_cost_centimes)::bigint AS cost_ht
                FROM public.tender_price_lines pl
               WHERE pl.company_id = v_company
                 AND pl.tender_id = p_tender_id
                 AND pl.kind = 'prix'
                 AND (p_lot_id IS NULL OR pl.lot_id = p_lot_id)
                 AND pl.estimated_cost_centimes IS NOT NULL
               GROUP BY coalesce(pl.vat_rate_bp, 0)
            ) g;
        END IF;
      END IF;
    ELSE
      SELECT * INTO v_notice
        FROM public.tender_notices n
       WHERE n.id = p_notice_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      v_nature := v_notice.nature;
      v_buyer := coalesce(v_notice.buyer_display_name, v_notice.buyer_name);
      v_place := v_notice.place;
      v_notice_ref := v_notice.id;
      v_exclude_tender := NULL;
      IF p_notice_lot_no IS NOT NULL THEN
        SELECT * INTO v_notice_lot
          FROM public.tender_notice_lots l
         WHERE l.notice_id = p_notice_id AND l.lot_no = p_notice_lot_no;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        v_nature := coalesce(v_notice_lot.nature, v_notice.nature);
        v_est := v_notice_lot.estimate_centimes;
      ELSE
        v_est := v_notice.estimate_centimes;
      END IF;
    END IF;

    v_band := app._bid_price_band_calc(v_nature, v_est, app.today());
    v_comp := app._bid_price_comparables_for(
      v_company,
      v_nature,
      v_est,
      v_buyer,
      v_place,
      v_notice_ref,
      v_exclude_tender,
      app.today()
    );

    -- Cost floor warning is computed ONLY when caller has costs.view (never leak indirectly).
    IF v_can_see_costs AND v_cost_floor IS NOT NULL AND (v_comp ->> 'hasRange')::boolean THEN
      v_p25 := (v_comp ->> 'p25Centimes')::bigint;
      v_med := (v_comp ->> 'medianCentimes')::bigint;
      IF (v_p25 IS NOT NULL AND v_p25 < v_cost_floor) OR (v_med IS NOT NULL AND v_med < v_cost_floor) THEN
        v_below_cost := true;
      END IF;
    END IF;

    RETURN jsonb_build_object(
      'enabled', true,
      'indicative', true,
      'band', v_band,
      'comparables', v_comp,
      'ourBidCentimes', v_our_bid,
      'costFloorCentimes', CASE WHEN v_can_see_costs THEN v_cost_floor ELSE NULL END,
      'belowCost', CASE WHEN v_can_see_costs THEN v_below_cost ELSE false END,
      'canSeeCosts', v_can_see_costs
    );
  END
  $$;

ALTER FUNCTION app._bid_price_trade_codes(uuid) OWNER TO app_owner;
ALTER FUNCTION app._bid_price_place_match(text, text) OWNER TO app_owner;
ALTER FUNCTION app._bid_price_comparables_for(uuid, text, bigint, text, text, uuid, uuid, date) OWNER TO app_owner;
ALTER FUNCTION app.bid_price_comparables(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.bid_price_help(uuid, uuid, uuid, integer) OWNER TO app_owner;

REVOKE ALL ON FUNCTION app._bid_price_trade_codes(uuid) FROM PUBLIC, app_user;
REVOKE ALL ON FUNCTION app._bid_price_place_match(text, text) FROM PUBLIC, app_user;
REVOKE ALL ON FUNCTION app._bid_price_comparables_for(uuid, text, bigint, text, text, uuid, uuid, date) FROM PUBLIC, app_user;
REVOKE ALL ON FUNCTION app.bid_price_comparables(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.bid_price_help(uuid, uuid, uuid, integer) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.bid_price_comparables(uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.bid_price_help(uuid, uuid, uuid, integer) TO app_user;

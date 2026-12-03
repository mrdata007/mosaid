-- 1211: W5-4a Tender bid price legal safe band calculation.
-- Exact integer-centime bounds (ceil for low, floor for high on PostgreSQL numeric so every
-- centime in [low, high] stays strictly inside the legal band) from public.tender_legal_bands (1210),
-- returning status='no_estimate' when buyer estimate is missing.
-- Spec: docs/superpowers/specs/2026-12-03-w5-architecture.md §4.1.

-- Internal helper: exact centime band for a nature + estimate at a Casablanca date.
-- Not granted to app_user (called by definer functions after permission checks).
CREATE FUNCTION app._bid_price_band_calc(p_nature text, p_estimate_centimes bigint, p_as_of date DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_day date := coalesce(p_as_of, app.today());
    v_band public.tender_legal_bands%ROWTYPE;
    v_low bigint;
    v_high bigint;
  BEGIN
    IF p_nature IS NULL OR p_nature NOT IN ('travaux', 'fournitures', 'services') THEN
      RETURN jsonb_build_object(
        'status', 'no_nature',
        'nature', NULL,
        'estimateCentimes', p_estimate_centimes,
        'lowPct', NULL,
        'highPct', NULL,
        'lowCentimes', NULL,
        'highCentimes', NULL,
        'validFrom', NULL,
        'sourceText', NULL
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
    IF NOT FOUND THEN
      RAISE EXCEPTION 'parameter_missing';
    END IF;

    IF p_estimate_centimes IS NULL OR p_estimate_centimes <= 0 THEN
      RETURN jsonb_build_object(
        'status', 'no_estimate',
        'nature', p_nature,
        'estimateCentimes', p_estimate_centimes,
        'lowPct', v_band.low_pct,
        'highPct', v_band.high_pct,
        'lowCentimes', NULL,
        'highCentimes', NULL,
        'validFrom', to_char(v_band.valid_from, 'YYYY-MM-DD'),
        'sourceText', v_band.source_text
      );
    END IF;

    -- Exact decimal arithmetic: ceil for low and floor for high so integer centimes inside [v_low, v_high]
    -- are strictly inside the legal safe band (never 0.x centime abnormally low or excessive).
    v_low := ceil(p_estimate_centimes::numeric * (100::numeric + v_band.low_pct) / 100::numeric)::bigint;
    v_high := floor(p_estimate_centimes::numeric * (100::numeric + v_band.high_pct) / 100::numeric)::bigint;

    RETURN jsonb_build_object(
      'status', 'ok',
      'nature', p_nature,
      'estimateCentimes', p_estimate_centimes,
      'lowPct', v_band.low_pct,
      'highPct', v_band.high_pct,
      'lowCentimes', v_low,
      'highCentimes', v_high,
      'validFrom', to_char(v_band.valid_from, 'YYYY-MM-DD'),
      'sourceText', v_band.source_text
    );
  END
  $$;

-- tenders.view. Legal safe band for one tender (or one specific lot of that tender).
CREATE FUNCTION app.bid_price_band(p_tender_id uuid, p_lot_id uuid DEFAULT NULL) RETURNS jsonb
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
    RETURN app._bid_price_band_calc(v_tender.nature, v_est, app.today());
  END
  $$;

ALTER FUNCTION app._bid_price_band_calc(text, bigint, date) OWNER TO app_owner;
ALTER FUNCTION app.bid_price_band(uuid, uuid) OWNER TO app_owner;

REVOKE ALL ON FUNCTION app._bid_price_band_calc(text, bigint, date) FROM PUBLIC, app_user;
REVOKE ALL ON FUNCTION app.bid_price_band(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.bid_price_band(uuid, uuid) TO app_user;

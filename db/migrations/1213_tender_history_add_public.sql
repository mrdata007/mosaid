-- 1213: W5-4c Manual public award result entry (company-scoped, tenders.manage, NO shared archive).
-- Spec: docs/superpowers/specs/2026-12-03-w5-architecture.md §4.1, §4.2, §4.3.
--
-- 1. Extends public.tender_history_entries with entry_kind ('own' | 'public_result'), lot_no, notice_id,
--    and widens result CHECK to ('gagne', 'perdu', 'public') with (entry_kind = 'public_result') = (result = 'public').
--    Existing audit_row trigger, RLS policy (company_id + tenders.view), and table-level SELECT grant remain active.
-- 2. Restates app._reco_results() from 0184_marches_reco_mp3.sql (APPLIED LAST) so public_result rows
--    never distort the company's own win/loss rates (marches_patterns / marches_price_position).
-- 3. Restates app.tender_history_save_once(...) from 0181_marches_history.sql (APPLIED LAST) adding
--    AND entry_kind = 'own' to UPDATE WHERE so attempting to edit a public_result returns not_found.
-- 4. Restates app._bid_price_comparables_for(...) from 1212_bid_price_comparables.sql to leverage
--    tender_history_entries.notice_id, lot_no, and source='public_manual'.
-- 5. Adds app.tender_history_add_public(...) (tenders.manage, idempotent via client_events).

-- ---------------------------------------------------------------------------------------------
-- 1. Columns & constraints on public.tender_history_entries
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.tender_history_entries
  ADD COLUMN entry_kind text NOT NULL DEFAULT 'own' CHECK (entry_kind IN ('own', 'public_result')),
  ADD COLUMN lot_no     integer CHECK (lot_no IS NULL OR lot_no BETWEEN 1 AND 999),
  ADD COLUMN notice_id  uuid REFERENCES public.tender_notices (id);

ALTER TABLE public.tender_history_entries DROP CONSTRAINT tender_history_entries_result_check;
ALTER TABLE public.tender_history_entries
  ADD CONSTRAINT tender_history_entries_result_check CHECK (result IN ('gagne', 'perdu', 'public')),
  ADD CONSTRAINT tender_history_entries_kind_result_check CHECK ((entry_kind = 'public_result') = (result = 'public'));

CREATE INDEX tender_history_entries_notice_idx
  ON public.tender_history_entries (company_id, notice_id)
  WHERE notice_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- 2. Restated app._reco_results() — source: 0184_marches_reco_mp3.sql (APPLIED LAST)
--    Changed: filter public.tender_history_entries to x.entry_kind = 'own' so manually recorded
--    public portal awards do not inflate the company's own win/loss counters.
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._reco_results()
  RETURNS TABLE (source text, id uuid, decided_on date, nature text, procedure text, buyer_type text, place text, object text,
                 estimate bigint, our_amount bigint, winning_amount bigint, amounts_basis text, result text, our_rank integer)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app.current_company_id();
    v_ids uuid[];
  BEGIN
    SELECT array_agg(t.id) INTO v_ids FROM public.tenders t WHERE t.company_id = c AND t.stage IN ('gagne', 'perdu');
    RETURN QUERY
      SELECT 'tender'::text, t.id, app._casablanca_day(t.result_at), t.nature, t.procedure, cu.buyer_type, t.place, t.object,
             t.estimate_centimes, nullif(a.ttc_centimes, 0), t.winning_amount_centimes, 'ttc'::text, t.stage, t.our_rank
        FROM public.tenders t
        LEFT JOIN public.customers cu ON cu.company_id = t.company_id AND cu.id = t.buyer_customer_id
        LEFT JOIN app.tender_bid_amounts(coalesce(v_ids, '{}')) a ON a.tender_id = t.id
       WHERE t.company_id = c AND t.id = ANY (coalesce(v_ids, '{}'))
      UNION ALL
      SELECT 'history'::text, x.id, x.decided_on, x.nature, x.procedure, x.buyer_type, x.place, x.object,
             x.estimate_centimes, x.our_amount_centimes, x.winning_amount_centimes, x.amounts_basis, x.result, x.our_rank
        FROM public.tender_history_entries x
       WHERE x.company_id = c AND x.entry_kind = 'own'
      UNION ALL
      SELECT 'contract'::text, k.id, coalesce(k.approval_notified_on, app._casablanca_day(k.created_at)), k.nature, NULL::text, cu.buyer_type,
             NULL::text, k.object, k.initial_ttc_centimes, k.initial_ttc_centimes, NULL::bigint, 'ttc'::text, 'gagne'::text, NULL::integer
        FROM public.contracts k
        LEFT JOIN public.customers cu ON cu.company_id = k.company_id AND cu.id = k.customer_id
       WHERE k.company_id = c AND k.tender_id IS NULL AND k.client_kind = 'public' AND k.status <> 'resilie';
  END
  $$;

ALTER FUNCTION app._reco_results() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._reco_results() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 3. Restated app.tender_history_save_once(...) — source: 0181_marches_history.sql (APPLIED LAST)
--    Changed: add AND entry_kind = 'own' to UPDATE WHERE so attempting to edit a public_result
--    row via tender_history.save returns not_found instead of raw check violation (23514).
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.tender_history_save_once(p_event uuid, p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    r public.tender_history_entries%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_id, p_fields)::text);
    v := app._event_begin(p_event, 'tender_history_save', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    r := app._history_fields(p_fields);
    IF p_id IS NULL THEN
      INSERT INTO public.tender_history_entries (company_id, decided_on, nature, procedure, reference, buyer_name, buyer_type, place, object,
                                                 estimate_centimes, our_amount_centimes, winning_amount_centimes, amounts_basis, result,
                                                 our_rank, note, created_by)
      VALUES (c, r.decided_on, r.nature, r.procedure, r.reference, r.buyer_name, r.buyer_type, r.place, r.object, r.estimate_centimes,
              r.our_amount_centimes, r.winning_amount_centimes, r.amounts_basis, r.result, r.our_rank, r.note, app.current_user_id())
      RETURNING id INTO v;
    ELSE
      UPDATE public.tender_history_entries
         SET decided_on = r.decided_on, nature = r.nature, procedure = r.procedure, reference = r.reference, buyer_name = r.buyer_name,
             buyer_type = r.buyer_type, place = r.place, object = r.object, estimate_centimes = r.estimate_centimes,
             our_amount_centimes = r.our_amount_centimes, winning_amount_centimes = r.winning_amount_centimes,
             amounts_basis = r.amounts_basis, result = r.result, our_rank = r.our_rank, note = r.note
       WHERE id = p_id AND company_id = c AND entry_kind = 'own'
       RETURNING id INTO v;
      IF v IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    RETURN app._event_end(p_event, 'tender_history_save', h, v);
  END
  $$;

ALTER FUNCTION app.tender_history_save_once(uuid, uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tender_history_save_once(uuid, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.tender_history_save_once(uuid, uuid, jsonb) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. Restated app._bid_price_comparables_for(...) — source: 1212_bid_price_comparables.sql
--    Changed: include tender_history_entries.entry_kind ('public_manual'), lot_no, and notice_id.
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._bid_price_comparables_for(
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
             CASE WHEN x.entry_kind = 'public_result' THEN 'public_manual' ELSE 'history' END AS source,
             x.nature,
             x.estimate_centimes,
             coalesce(nullif(x.winning_amount_centimes, 0), CASE WHEN x.result = 'gagne' THEN nullif(x.our_amount_centimes, 0) END) AS winning_centimes,
             x.decided_on AS award_date,
             x.buyer_name,
             x.place,
             CASE WHEN x.lot_no IS NOT NULL THEN 'Lot ' || x.lot_no::text || ' — ' || x.object ELSE x.object END AS lot_label,
             x.reference,
             NULL::text AS winner_name,
             x.notice_id,
             x.lot_no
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

ALTER FUNCTION app._bid_price_comparables_for(uuid, text, bigint, text, text, uuid, uuid, date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._bid_price_comparables_for(uuid, text, bigint, text, text, uuid, uuid, date) FROM PUBLIC, app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. Manual public award result entry (tenders.manage, company-scoped, idempotent)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.tender_history_add_public(
  p_event uuid,
  p_decided_on date,
  p_nature text,
  p_buyer_name text,
  p_object text,
  p_estimate_centimes bigint,
  p_winning_amount_centimes bigint,
  p_reference text DEFAULT NULL,
  p_place text DEFAULT NULL,
  p_lot_no integer DEFAULT NULL,
  p_notice_id uuid DEFAULT NULL,
  p_amounts_basis text DEFAULT 'ttc',
  p_note text DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_buyer text;
    v_object text;
    v_ref text;
    v_place text;
    v_note text;
    v_basis text := coalesce(nullif(btrim(p_amounts_basis), ''), 'ttc');
    v_hash text;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    v_company := app.current_company_id();

    v_buyer := btrim(p_buyer_name);
    v_object := btrim(regexp_replace(coalesce(p_object, ''), '\s+', ' ', 'g'));
    v_ref := nullif(btrim(p_reference), '');
    v_place := nullif(btrim(p_place), '');
    v_note := nullif(btrim(p_note), '');

    IF p_event IS NULL
       OR p_decided_on IS NULL OR p_decided_on < DATE '2000-01-01' OR p_decided_on > app.today()
       OR p_nature IS NULL OR p_nature NOT IN ('travaux', 'fournitures', 'services')
       OR v_buyer IS NULL OR length(v_buyer) NOT BETWEEN 1 AND 200
       OR v_object IS NULL OR length(v_object) NOT BETWEEN 1 AND 2000
       OR p_estimate_centimes IS NULL OR p_estimate_centimes NOT BETWEEN 1 AND 100000000000000
       OR p_winning_amount_centimes IS NULL OR p_winning_amount_centimes NOT BETWEEN 1 AND 100000000000000
       OR v_basis NOT IN ('ht', 'ttc')
       OR (v_ref IS NOT NULL AND length(v_ref) > 120)
       OR (v_place IS NOT NULL AND length(v_place) > 200)
       OR (p_lot_no IS NOT NULL AND p_lot_no NOT BETWEEN 1 AND 999)
       OR (v_note IS NOT NULL AND length(v_note) > 500) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    IF p_notice_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.tender_notices n WHERE n.id = p_notice_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    v_hash := md5(jsonb_build_array(
      p_decided_on, p_nature, v_buyer, v_object, p_estimate_centimes, p_winning_amount_centimes,
      v_ref, v_place, p_lot_no, p_notice_id, v_basis, v_note
    )::text);

    v_id := app._event_begin(p_event, 'tender_history_add_public', v_hash);
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;

    INSERT INTO public.tender_history_entries (
      company_id, decided_on, nature, reference, buyer_name, place, object,
      estimate_centimes, our_amount_centimes, winning_amount_centimes, amounts_basis,
      result, entry_kind, lot_no, notice_id, note, created_by
    ) VALUES (
      v_company, p_decided_on, p_nature, v_ref, v_buyer, v_place, v_object,
      p_estimate_centimes, NULL, p_winning_amount_centimes, v_basis,
      'public', 'public_result', p_lot_no, p_notice_id, v_note, app.current_user_id()
    )
    RETURNING id INTO v_id;

    RETURN app._event_end(p_event, 'tender_history_add_public', v_hash, v_id);
  END
  $$;

ALTER FUNCTION app.tender_history_add_public(uuid, date, text, text, text, bigint, bigint, text, text, integer, uuid, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tender_history_add_public(uuid, date, text, text, text, bigint, bigint, text, text, integer, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.tender_history_add_public(uuid, date, text, text, text, bigint, bigint, text, text, integer, uuid, text, text) TO app_user;

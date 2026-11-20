-- 0182: Marchés recommendations, the personal half (plan §3.5b, revision 2026-11-19 "like LinkedIn jobs";
-- this number was freed: no AI layer). REVIEW STOP: per-person rows inside a company.
--
-- 1. tender_reco_visits: one row per (company, person): the last visit to Recommandés and the one before.
--    app.reco_seen() (tenders.view) moves it: a call more than visitGapMinutes after the last visit makes
--    the last one the previous one; calls closer than that keep the previous visit. A notice is "Nouveau"
--    for the person when first read after the previous visit; with no previous visit, the last weekDays
--    Casablanca days (app._reco_previous_visit, restated from 0180). Not audited: a visit is not a
--    business fact and would flood the log; no money column.
-- 2. tender_reco_alerts: saved searches, PERSONAL (user_id): label, words (any, whole-word as the profile),
--    a region (reco-geo.ts code; its place names come from the API's constant and are stored folded),
--    natures, size range; at least one criterion; <= alertsMax (20) per person (too_many). RLS: own
--    company AND own person AND tenders.view; every function filters on both too (definer functions
--    bypass RLS). Audited. app.reco_alert_save_once (client_events kind reco_alert_save: same event ->
--    same id, other content -> invalid_event), app.reco_alert_delete, app.reco_alert_open (newCount -> 0),
--    app.reco_alerts_list. matchCount = open notices matching now; newCount = of those, first read after
--    the alert was last opened (or created).
-- 3. Restated from 0180 (same signatures): app._reco_previous_visit, app._reco_alert_filter (the
--    notices of one of the caller's alerts; not_found otherwise), app._reco_alerts_new (sum of newCount).
--
-- Error codes: forbidden_role, not_member, not_found, invalid_event, too_many.

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.tender_reco_visits (
  company_id        uuid NOT NULL REFERENCES public.companies (id),
  user_id           uuid NOT NULL,
  last_visit_at     timestamptz NOT NULL,
  previous_visit_at timestamptz,
  PRIMARY KEY (company_id, user_id),
  CHECK (previous_visit_at IS NULL OR previous_visit_at <= last_visit_at),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id)
);

CREATE TABLE public.tender_reco_alerts (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id            uuid NOT NULL REFERENCES public.companies (id),
  user_id               uuid NOT NULL,
  label                 text NOT NULL CHECK (label = btrim(label) AND length(label) BETWEEN 1 AND 80),
  words                 text[] NOT NULL DEFAULT '{}' CHECK (cardinality(words) <= 20),
  region_code           text CHECK (region_code IS NULL OR length(region_code) BETWEEN 1 AND 60),
  region_words          text[] NOT NULL DEFAULT '{}' CHECK (cardinality(region_words) <= 40),
  natures               text[] NOT NULL DEFAULT '{}' CHECK (natures <@ ARRAY['travaux', 'fournitures', 'services']::text[]),
  estimate_min_centimes bigint CHECK (estimate_min_centimes BETWEEN 0 AND 100000000000000),
  estimate_max_centimes bigint CHECK (estimate_max_centimes BETWEEN 0 AND 100000000000000),
  last_opened_at        timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  CHECK ((region_code IS NULL) = (cardinality(region_words) = 0)),
  CHECK (estimate_min_centimes IS NULL OR estimate_max_centimes IS NULL OR estimate_min_centimes <= estimate_max_centimes),
  CHECK (cardinality(words) > 0 OR region_code IS NOT NULL OR cardinality(natures) > 0
         OR estimate_min_centimes IS NOT NULL OR estimate_max_centimes IS NOT NULL),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX tender_reco_alerts_user_idx ON public.tender_reco_alerts (company_id, user_id, created_at DESC);

ALTER TABLE public.tender_reco_visits OWNER TO app_owner;
ALTER TABLE public.tender_reco_alerts OWNER TO app_owner;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.tender_reco_alerts
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

ALTER TABLE public.tender_reco_visits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tender_reco_alerts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tender_reco_visits_select ON public.tender_reco_visits FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND user_id = (SELECT app.current_user_id())
         AND (SELECT app.has_permission('tenders.view')));
CREATE POLICY tender_reco_alerts_select ON public.tender_reco_alerts FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND user_id = (SELECT app.current_user_id())
         AND (SELECT app.has_permission('tenders.view')));

REVOKE ALL ON public.tender_reco_visits, public.tender_reco_alerts FROM PUBLIC;
GRANT SELECT ON public.tender_reco_visits, public.tender_reco_alerts TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Visits
-- ---------------------------------------------------------------------------------------------

-- Restated (0180): the caller's previous visit, else the last weekDays Casablanca days, today included
-- (the semaine days).
CREATE OR REPLACE FUNCTION app._reco_previous_visit() RETURNS timestamptz
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(
             (SELECT v.previous_visit_at FROM public.tender_reco_visits v
               WHERE v.company_id = app.current_company_id() AND v.user_id = app.current_user_id()),
             ((now() AT TIME ZONE 'Africa/Casablanca')::date - ((app._reco_defaults() ->> 'weekDays')::int - 1))::timestamp
               AT TIME ZONE 'Africa/Casablanca' - interval '1 microsecond')
  $$;

-- tenders.view. The caller opens Recommandés: returns the previous visit as Casablanca text (NULL = none)
-- and moves the cursor (see the header).
CREATE FUNCTION app.reco_seen() RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    u uuid;
    v public.tender_reco_visits%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    c := app.current_company_id();
    u := app.current_user_id();
    INSERT INTO public.tender_reco_visits (company_id, user_id, last_visit_at) VALUES (c, u, now())
    ON CONFLICT (company_id, user_id) DO NOTHING;
    IF FOUND THEN
      RETURN NULL;
    END IF;
    SELECT * INTO v FROM public.tender_reco_visits x WHERE x.company_id = c AND x.user_id = u FOR UPDATE;
    IF now() - v.last_visit_at < make_interval(mins => (app._reco_defaults() ->> 'visitGapMinutes')::int) THEN
      UPDATE public.tender_reco_visits SET last_visit_at = greatest(now(), last_visit_at) WHERE company_id = c AND user_id = u;
      RETURN app.casablanca_local(v.previous_visit_at);
    END IF;
    UPDATE public.tender_reco_visits SET previous_visit_at = v.last_visit_at, last_visit_at = now() WHERE company_id = c AND user_id = u;
    RETURN app.casablanca_local(v.last_visit_at);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Alerts
-- ---------------------------------------------------------------------------------------------

-- Internal: the open notices matching one alert row (id, first read).
CREATE FUNCTION app._reco_alert_notices(a public.tender_reco_alerts)
  RETURNS TABLE (notice_id uuid, first_seen_at timestamptz)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_words text := app._reco_pattern(ARRAY(SELECT app._reco_words(w) FROM unnest(a.words) w));
    v_place text := app._reco_pattern(a.region_words);
  BEGIN
    RETURN QUERY
      SELECT x.id, x.first_seen_at
        FROM public.tender_notices x
       WHERE (x.submission_deadline IS NULL OR x.submission_deadline > now())
         AND (cardinality(a.natures) = 0 OR x.nature = ANY (a.natures))
         AND (a.estimate_min_centimes IS NULL OR x.estimate_centimes >= a.estimate_min_centimes)
         AND (a.estimate_max_centimes IS NULL OR x.estimate_centimes <= a.estimate_max_centimes)
         AND (v_words IS NULL OR (' ' || x.reco_object_words || ' ') ~ v_words)
         AND (v_place IS NULL OR (' ' || x.reco_place_words || ' ') ~ v_place);
  END
  $$;

-- Restated (0180): the notices of one of the caller's alerts; another person's / unknown -> not_found.
CREATE OR REPLACE FUNCTION app._reco_alert_filter(p_alert uuid) RETURNS uuid[]
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    a public.tender_reco_alerts%ROWTYPE;
  BEGIN
    SELECT * INTO a FROM public.tender_reco_alerts x
     WHERE x.id = p_alert AND x.company_id = app.current_company_id() AND x.user_id = app.current_user_id();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN coalesce((SELECT array_agg(m.notice_id) FROM app._reco_alert_notices(a) m), '{}');
  END
  $$;

-- Restated (0180): the caller's new matches over all their alerts.
CREATE OR REPLACE FUNCTION app._reco_alerts_new() RETURNS integer
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(sum((SELECT count(*) FROM app._reco_alert_notices(a) m
                          WHERE m.first_seen_at > coalesce(a.last_opened_at, a.created_at))), 0)::int
      FROM public.tender_reco_alerts a
     WHERE a.company_id = app.current_company_id() AND a.user_id = app.current_user_id()
  $$;

-- tenders.view. The caller's own alerts, newest first, with their counts.
CREATE FUNCTION app.reco_alerts_list() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v jsonb;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', a.id, 'label', a.label, 'words', to_jsonb(a.words), 'regionCode', a.region_code, 'natures', to_jsonb(a.natures),
             'estimateMinCentimes', a.estimate_min_centimes, 'estimateMaxCentimes', a.estimate_max_centimes,
             'matchCount', k.n, 'newCount', k.fresh, 'lastOpenedLocal', app.casablanca_local(a.last_opened_at))
             ORDER BY a.created_at DESC, a.id), '[]'::jsonb)
      INTO v
      FROM public.tender_reco_alerts a
      CROSS JOIN LATERAL (SELECT count(*)::int AS n,
                                 (count(*) FILTER (WHERE m.first_seen_at > coalesce(a.last_opened_at, a.created_at)))::int AS fresh
                            FROM app._reco_alert_notices(a) m) k
     WHERE a.company_id = app.current_company_id() AND a.user_id = app.current_user_id();
    RETURN jsonb_build_object('alerts', v,
                              'newTotal', (SELECT coalesce(sum((e ->> 'newCount')::int), 0)::int FROM jsonb_array_elements(v) e));
  END
  $$;

-- tenders.view (a personal search). Creates (p_id NULL) or replaces one of the caller's alerts. Keys:
-- label, words, region_code, natures, estimate_min_centimes, estimate_max_centimes. p_region_places: the
-- region's place names (the API's reco-geo.ts constant; NULL for an unknown region -> invalid_event).
-- Same event -> same id; other content -> invalid_event. No criterion, min > max -> invalid_event;
-- a 21st alert -> too_many; another person's / unknown p_id -> not_found.
CREATE FUNCTION app.reco_alert_save_once(p_event uuid, p_id uuid, p_fields jsonb, p_region_places text[]) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    u uuid;
    h text;
    v uuid;
    v_label text;
    v_words text[] := '{}';
    v_region text;
    v_region_words text[] := '{}';
    v_natures text[] := '{}';
    v_min bigint;
    v_max bigint;
    x jsonb;
    w text;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    c := app.current_company_id();
    u := app.current_user_id();
    PERFORM app._json_keys(p_fields, ARRAY['label', 'words', 'region_code', 'natures', 'estimate_min_centimes', 'estimate_max_centimes']);
    -- The person is in the hash: another person replaying the same event id gets invalid_event, never the id.
    h := md5(jsonb_build_array(u, p_id, p_fields, to_jsonb(p_region_places))::text);
    v := app._event_begin(p_event, 'reco_alert_save', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    -- fields
    IF jsonb_typeof(p_fields -> 'label') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_label := btrim(p_fields ->> 'label');
    IF length(v_label) NOT BETWEEN 1 AND 80 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_fields ? 'words' THEN
      IF jsonb_typeof(p_fields -> 'words') <> 'array' OR jsonb_array_length(p_fields -> 'words') > 20 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      FOR x IN SELECT y.e FROM jsonb_array_elements(p_fields -> 'words') WITH ORDINALITY y (e, i) ORDER BY y.i LOOP
        IF jsonb_typeof(x) <> 'string' THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        w := btrim(x #>> '{}');
        IF length(w) NOT BETWEEN 3 AND 60 OR app._reco_words(w) IS NULL THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        v_words := v_words || w;
      END LOOP;
    END IF;
    IF jsonb_typeof(p_fields -> 'region_code') = 'string' THEN
      v_region := p_fields ->> 'region_code';
      IF length(v_region) NOT BETWEEN 1 AND 60 OR p_region_places IS NULL OR cardinality(p_region_places) = 0 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT coalesce(array_agg(DISTINCT app._reco_words(pl)) FILTER (WHERE app._reco_words(pl) IS NOT NULL), '{}') INTO v_region_words
        FROM unnest(p_region_places) pl;
      IF cardinality(v_region_words) = 0 OR cardinality(v_region_words) > 40 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    ELSIF jsonb_typeof(coalesce(p_fields -> 'region_code', 'null'::jsonb)) <> 'null' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_fields ? 'natures' THEN
      IF jsonb_typeof(p_fields -> 'natures') <> 'array'
         OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_fields -> 'natures') y (e)
                     WHERE jsonb_typeof(y.e) <> 'string' OR y.e #>> '{}' NOT IN ('travaux', 'fournitures', 'services')) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT coalesce(array_agg(DISTINCT y.e #>> '{}'), '{}') INTO v_natures FROM jsonb_array_elements(p_fields -> 'natures') y (e);
    END IF;
    IF p_fields ? 'estimate_min_centimes' THEN v_min := app._reco_amount(p_fields, 'estimate_min_centimes'); END IF;
    IF p_fields ? 'estimate_max_centimes' THEN v_max := app._reco_amount(p_fields, 'estimate_max_centimes'); END IF;
    IF (v_min IS NOT NULL AND v_max IS NOT NULL AND v_min > v_max)
       OR (cardinality(v_words) = 0 AND v_region IS NULL AND cardinality(v_natures) = 0 AND v_min IS NULL AND v_max IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    -- One writer per person at a time (the 20 limit).
    PERFORM pg_advisory_xact_lock(hashtextextended(c::text || ':' || u::text || ':reco_alerts', 182));
    IF p_id IS NULL THEN
      IF (SELECT count(*) FROM public.tender_reco_alerts a WHERE a.company_id = c AND a.user_id = u)
         >= (app._reco_defaults() ->> 'alertsMax')::int THEN
        RAISE EXCEPTION 'too_many';
      END IF;
      INSERT INTO public.tender_reco_alerts (company_id, user_id, label, words, region_code, region_words, natures,
                                             estimate_min_centimes, estimate_max_centimes)
      VALUES (c, u, v_label, v_words, v_region, v_region_words, v_natures, v_min, v_max)
      RETURNING id INTO v;
    ELSE
      UPDATE public.tender_reco_alerts
         SET label = v_label, words = v_words, region_code = v_region, region_words = v_region_words, natures = v_natures,
             estimate_min_centimes = v_min, estimate_max_centimes = v_max, updated_at = now()
       WHERE id = p_id AND company_id = c AND user_id = u
       RETURNING id INTO v;
      IF v IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    RETURN app._event_end(p_event, 'reco_alert_save', h, v);
  END
  $$;

-- tenders.view. Deletes one of the caller's alerts (audited). Another person's / unknown -> not_found.
CREATE FUNCTION app.reco_alert_delete(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('tenders.view');
    DELETE FROM public.tender_reco_alerts a
     WHERE a.id = p_id AND a.company_id = app.current_company_id() AND a.user_id = app.current_user_id();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;

-- tenders.view. The caller opened one of their alerts: its newCount drops to 0. Unknown -> not_found.
CREATE FUNCTION app.reco_alert_open(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('tenders.view');
    UPDATE public.tender_reco_alerts a SET last_opened_at = now()
     WHERE a.id = p_id AND a.company_id = app.current_company_id() AND a.user_id = app.current_user_id();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Owners and grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._reco_previous_visit()',
    'app._reco_alert_notices(public.tender_reco_alerts)',
    'app._reco_alert_filter(uuid)',
    'app._reco_alerts_new()'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.reco_seen()',
    'app.reco_alerts_list()',
    'app.reco_alert_save_once(uuid, uuid, jsonb, text[])',
    'app.reco_alert_delete(uuid)',
    'app.reco_alert_open(uuid)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;

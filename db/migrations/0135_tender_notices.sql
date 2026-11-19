-- 0135: public tender notices imported from the official portal (slices MI1 + MI2 of
-- docs/superpowers/plans/2026-11-18-plan-new-apps.md §6.10, there numbered "0069"; renumbered to this
-- session's range). REVIEW STOP: outside fetch, untrusted text, the first SHARED business table.
--
-- 1. tender_notices: NO company column, one row per notice for every company (the only business table
--    without the company wall). Written ONLY by the importer's role; read by any member holding
--    tenders.view (a shop phone never holds it). Columns: source 'pmmp', portal key (refConsultation +
--    orgAcronyme, unique) and the official link built from it (https://www.marchespublics.gov.ma/...),
--    the public fields of the notice (procedure, nature, reference, object, buyer, place, deadline with
--    the hour, estimate, caution, qualification text, site visit, opening), when it was first seen /
--    read, parse status ok | partiel | illisible and the fields that could not be read. No person's
--    name, phone or e-mail has a column. Dedupe: unique (portal key) and unique (normalised reference,
--    normalised buyer) when both are known; a second sighting changes NOTHING of the notice (ON CONFLICT
--    DO NOTHING); a new key for the same reference + buyer is only remembered in alias_keys (not
--    granted to app_user) so app.notice_known answers it and its page is not asked every night.
--    parse status: illisible = reference, object or buyer missing; partiel = one of procedure, place,
--    deadline, estimate missing; else ok. The other fields may be missing on an ok notice (they are
--    often only in the DCE file, which is never downloaded).
-- 2. notice_import_runs: one row per night (started, ended, requests, new, already known, unreadable,
--    stopped reason). Same: no company column, importer writes, members read the status through
--    app.tender_notices_status() only (no grant on the table).
-- 3. Role app_notice_importer (NOLOGIN, NOBYPASSRLS): EXECUTE on four definer functions and nothing
--    else; no grant on any table, so the process that reads the internet cannot see or touch any
--    company's data. Its login erp_notice_importer is made by deploy/bootstrap.sql.
--      app.notice_import_begin() -> run id
--      app.notice_known(keys text[]) -> the keys 'org/ref' already in the table (each notice read once)
--      app.notice_import_publish(run, notices jsonb) -> {new, known}: every field re-checked here
--      app.notice_import_end(run, requests, known_before, unreadable, stopped_reason)
--      app.notice_import_history(n) -> the last n runs' stopped reasons (the "three nights" rule)
-- 4. tenders.notice_id (null) + unique (company, notice): a company follows a notice once.
--    app.tender_create_from_notice_once(event, notice, nature) (tenders.manage): already followed, or a
--    tender of the company with the same portal key (pasted link) -> that tender (linked, nothing
--    copied), created = false; else a new tender at stage repere from the notice's fields, same steps
--    as app.tender_create_once (fields through app._tender_apply_fields, provisoire prepared, paper
--    template applied, Drive folder made). Refusals: notice_unreadable (illisible), deadline_passed
--    (closed), invalid_event (no nature). client_events kind 'tender_from_notice' (db/README.md).
-- 5. Reads for the API: app.tender_notices_status() (tenders.view). The list / get read the table under
--    its RLS policy.
--
-- Deploy: erp_migrator has no CREATEROLE. deploy/bootstrap.sql now makes app_notice_importer on a new
-- cluster; on an EXISTING cluster run once as postgres before migrating 0135:
--   CREATE ROLE app_notice_importer NOLOGIN NOBYPASSRLS; GRANT app_notice_importer TO erp_migrator WITH ADMIN OPTION;
-- The login erp_notice_importer: deploy/notice-importer-login.sql (only when the import is switched on).
--
-- No figure of the portal's pace lives here: the importer's config (api/src/notices/config.ts).

-- ---------------------------------------------------------------------------------------------
-- 1. Role (cluster-wide; same advisory key as 0038 and the test harness)
-- ---------------------------------------------------------------------------------------------

SELECT pg_advisory_xact_lock(hashtext('erp_test_roles'));
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_notice_importer') THEN
    CREATE ROLE app_notice_importer NOLOGIN NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA app TO app_notice_importer;

-- ---------------------------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.notice_import_runs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  started_at     timestamptz NOT NULL DEFAULT now(),
  ended_at       timestamptz,
  requests       integer NOT NULL DEFAULT 0 CHECK (requests BETWEEN 0 AND 100000),
  new_notices    integer NOT NULL DEFAULT 0 CHECK (new_notices >= 0),
  known_notices  integer NOT NULL DEFAULT 0 CHECK (known_notices >= 0),
  unreadable     integer NOT NULL DEFAULT 0 CHECK (unreadable >= 0),
  stopped_reason text CHECK (stopped_reason IN ('robots_unreadable', 'robots_disallowed', 'blocked', 'off_host_redirect',
                                                'portal_changed', 'budget_reached', 'window_ended', 'halted', 'error')),
  CHECK (stopped_reason IS NULL OR ended_at IS NOT NULL)
);
CREATE INDEX notice_import_runs_started_idx ON public.notice_import_runs (started_at DESC);

-- Spacing, case, punctuation and the usual French accents do not make a second notice.
CREATE FUNCTION app._notice_key(p text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT nullif(regexp_replace(translate(lower(p), 'àâäáãçéèêëíìîïñóòôöõúùûüýÿœ', 'aaaaaceeeeiiiinooooouuuuyyo'), '[^a-z0-9]+', '', 'g'), '')
  $$;

CREATE TABLE public.tender_notices (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source              text NOT NULL DEFAULT 'pmmp' CHECK (source = 'pmmp'),
  portal_ref          text NOT NULL CHECK (portal_ref ~ '^[0-9]{1,20}$'),
  portal_org          text NOT NULL CHECK (portal_org ~ '^[A-Za-z0-9_-]{1,40}$'),
  official_url        text NOT NULL CHECK (official_url ~ '^https://www\.marchespublics\.gov\.ma/[^\s]*$' AND length(official_url) <= 500),
  procedure           text CHECK (procedure IN ('aoo', 'aor', 'concours', 'consultation', 'bon_de_commande', 'autre')),
  nature              text CHECK (nature IN ('travaux', 'fournitures', 'services')),
  reference           text CHECK (reference IS NULL OR (reference = btrim(reference) AND length(reference) BETWEEN 1 AND 100)),
  object              text CHECK (object IS NULL OR (object = btrim(object) AND length(object) BETWEEN 1 AND 2000)),
  buyer_name          text CHECK (buyer_name IS NULL OR (buyer_name = btrim(buyer_name) AND length(buyer_name) BETWEEN 1 AND 200)),
  place               text CHECK (place IS NULL OR (place = btrim(place) AND length(place) BETWEEN 1 AND 200)),
  estimate_centimes   bigint CHECK (estimate_centimes BETWEEN 0 AND 100000000000000),
  caution_centimes    bigint CHECK (caution_centimes BETWEEN 0 AND 100000000000000),
  qualification_text  text CHECK (qualification_text IS NULL OR (qualification_text = btrim(qualification_text) AND length(qualification_text) BETWEEN 1 AND 1000)),
  submission_deadline timestamptz,
  site_visit_at       timestamptz,
  opening_at          timestamptz,
  first_seen_at       timestamptz NOT NULL DEFAULT now(),
  read_at             timestamptz NOT NULL DEFAULT now(),
  run_id              uuid REFERENCES public.notice_import_runs (id),
  parse_status        text NOT NULL CHECK (parse_status IN ('ok', 'partiel', 'illisible')),
  missing_fields      text[] NOT NULL DEFAULT '{}'
                      CHECK (missing_fields <@ ARRAY['procedure', 'nature', 'reference', 'object', 'buyer', 'place', 'deadline',
                                                     'estimate', 'caution', 'qualification', 'site_visit', 'opening']::text[]),
  -- Other portal keys seen for the same notice (same reference + buyer re-posted under a new key): the
  -- notice is not changed, but those keys count as known so their page is not asked every night.
  alias_keys          text[] NOT NULL DEFAULT '{}' CHECK (cardinality(alias_keys) <= 50),
  reference_key       text GENERATED ALWAYS AS (app._notice_key(reference)) STORED,
  buyer_key           text GENERATED ALWAYS AS (app._notice_key(buyer_name)) STORED,
  UNIQUE (source, portal_org, portal_ref),
  -- The link names the same notice as the key (the importer builds it from the key).
  CHECK (official_url LIKE '%refConsultation=' || portal_ref || '%' AND official_url LIKE '%orgAcronyme=' || portal_org || '%'),
  -- The status says what the missing list says (the importer may not mark a half-read notice ok).
  CHECK (parse_status = CASE
           WHEN reference IS NULL OR object IS NULL OR buyer_name IS NULL THEN 'illisible'
           WHEN procedure IS NULL OR place IS NULL OR submission_deadline IS NULL OR estimate_centimes IS NULL THEN 'partiel'
           ELSE 'ok' END)
);
CREATE UNIQUE INDEX tender_notices_ref_buyer_uq ON public.tender_notices (reference_key, buyer_key)
  WHERE reference_key IS NOT NULL AND buyer_key IS NOT NULL;
CREATE INDEX tender_notices_deadline_idx ON public.tender_notices (submission_deadline);
CREATE INDEX tender_notices_read_idx ON public.tender_notices (read_at DESC);

ALTER TABLE public.notice_import_runs OWNER TO app_owner;
ALTER TABLE public.tender_notices OWNER TO app_owner;
ALTER FUNCTION app._notice_key(text) OWNER TO app_owner;

ALTER TABLE public.notice_import_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tender_notices ENABLE ROW LEVEL SECURITY;
-- Members holding tenders.view read the notices (a company context is required: has_permission is
-- false without one). No write policy: nobody writes through the API.
CREATE POLICY tender_notices_select ON public.tender_notices FOR SELECT TO app_user
  USING ((SELECT app.has_permission('tenders.view')));
-- No grant to app_user on the runs: this policy only keeps the RLS rule (a policy on every table).
CREATE POLICY notice_import_runs_select ON public.notice_import_runs FOR SELECT TO app_user
  USING ((SELECT app.has_permission('tenders.view')));

REVOKE ALL ON public.tender_notices, public.notice_import_runs FROM PUBLIC;
GRANT SELECT (id, source, portal_ref, portal_org, official_url, procedure, nature, reference, object, buyer_name, place,
              estimate_centimes, caution_centimes, qualification_text, submission_deadline, site_visit_at, opening_at,
              first_seen_at, read_at, parse_status, missing_fields) ON public.tender_notices TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. A company follows a notice once
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.tenders ADD COLUMN notice_id uuid REFERENCES public.tender_notices (id);
CREATE UNIQUE INDEX tenders_notice_uq ON public.tenders (company_id, notice_id) WHERE notice_id IS NOT NULL;
-- (app_user already reads every column of tenders: 0068's table grant covers notice_id.)

-- ---------------------------------------------------------------------------------------------
-- 4. The importer's functions (EXECUTE: app_notice_importer only)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.notice_import_begin() RETURNS uuid
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$ INSERT INTO public.notice_import_runs DEFAULT VALUES RETURNING id $$;

-- Which of these keys ('org/ref') are already known: those pages are never asked again.
CREATE FUNCTION app.notice_known(p_keys text[]) RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(k.key ORDER BY k.key), '{}')
      FROM unnest(coalesce(p_keys, '{}')) k (key)
     WHERE EXISTS (SELECT 1 FROM public.tender_notices n
                    WHERE n.portal_org || '/' || n.portal_ref = k.key OR k.key = ANY (n.alias_keys))
  $$;

-- Internal: one text field of an imported notice (white space runs folded to one space). Absent / null /
-- blank -> NULL; a control character or over the limit -> NULL (the field counts as missing, never a crash).
CREATE FUNCTION app._notice_text(p jsonb, p_key text, p_max integer) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v text;
  BEGIN
    IF jsonb_typeof(p -> p_key) IS DISTINCT FROM 'string' THEN
      RETURN NULL;
    END IF;
    v := btrim(regexp_replace(p ->> p_key, '\s+', ' ', 'g'));
    IF v = '' OR length(v) > p_max OR v ~ '[[:cntrl:]]' THEN
      RETURN NULL;
    END IF;
    RETURN v;
  END
  $$;

CREATE FUNCTION app._notice_amount(p jsonb, p_key text) RETURNS bigint
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF jsonb_typeof(p -> p_key) IS DISTINCT FROM 'number' THEN
      RETURN NULL;
    END IF;
    IF (p ->> p_key) !~ '^[0-9]{1,15}$' OR (p ->> p_key)::bigint > 100000000000000 THEN
      RETURN NULL;
    END IF;
    RETURN (p ->> p_key)::bigint;
  END
  $$;

CREATE FUNCTION app._notice_local(p jsonb, p_key text) RETURNS timestamptz
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RETURN app._casablanca_ts(app._notice_text(p, p_key, 16));
  EXCEPTION WHEN raise_exception THEN
    RETURN NULL;
  END
  $$;

-- Publishes one night's notices in one go: {new, known}. Each element: org, ref (the key), and the
-- optional fields procedure, nature, reference, object, buyer_name, place, estimate_centimes,
-- caution_centimes, qualification_text, submission_deadline_local, site_visit_local, opening_local
-- (Casablanca 'YYYY-MM-DDTHH:MM'). Every value is checked again here; a bad value is dropped and
-- listed as missing. The link and the status are computed here, never taken from the importer.
CREATE FUNCTION app.notice_import_publish(p_run uuid, p_notices jsonb) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    e jsonb;
    v_org text;
    v_ref text;
    r public.tender_notices%ROWTYPE;
    v_missing text[];
    v_new integer := 0;
    v_known integer := 0;
    v_n integer;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.notice_import_runs x WHERE x.id = p_run AND x.ended_at IS NULL) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF jsonb_typeof(p_notices) IS DISTINCT FROM 'array' OR jsonb_array_length(p_notices) > 1000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    FOR e IN SELECT x FROM jsonb_array_elements(p_notices) x LOOP
      IF jsonb_typeof(e) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_org := e ->> 'org';
      v_ref := e ->> 'ref';
      IF v_org IS NULL OR v_org !~ '^[A-Za-z0-9_-]{1,40}$' OR v_ref IS NULL OR v_ref !~ '^[0-9]{1,20}$' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      r := NULL;
      r.portal_org := v_org;
      r.portal_ref := v_ref;
      r.official_url := 'https://www.marchespublics.gov.ma/index.php?page=entreprise.EntrepriseDetailsConsultation&refConsultation='
                        || v_ref || '&orgAcronyme=' || v_org;
      r.procedure := app._notice_text(e, 'procedure', 20);
      IF r.procedure NOT IN ('aoo', 'aor', 'concours', 'consultation', 'bon_de_commande', 'autre') THEN r.procedure := NULL; END IF;
      r.nature := app._notice_text(e, 'nature', 20);
      IF r.nature NOT IN ('travaux', 'fournitures', 'services') THEN r.nature := NULL; END IF;
      r.reference := app._notice_text(e, 'reference', 100);
      r.object := app._notice_text(e, 'object', 2000);
      r.buyer_name := app._notice_text(e, 'buyer_name', 200);
      r.place := app._notice_text(e, 'place', 200);
      r.estimate_centimes := app._notice_amount(e, 'estimate_centimes');
      r.caution_centimes := app._notice_amount(e, 'caution_centimes');
      r.qualification_text := app._notice_text(e, 'qualification_text', 1000);
      r.submission_deadline := app._notice_local(e, 'submission_deadline_local');
      r.site_visit_at := app._notice_local(e, 'site_visit_local');
      r.opening_at := app._notice_local(e, 'opening_local');
      v_missing := array_remove(ARRAY[
        CASE WHEN r.procedure IS NULL THEN 'procedure' END,
        CASE WHEN r.nature IS NULL THEN 'nature' END,
        CASE WHEN r.reference IS NULL THEN 'reference' END,
        CASE WHEN r.object IS NULL THEN 'object' END,
        CASE WHEN r.buyer_name IS NULL THEN 'buyer' END,
        CASE WHEN r.place IS NULL THEN 'place' END,
        CASE WHEN r.submission_deadline IS NULL THEN 'deadline' END,
        CASE WHEN r.estimate_centimes IS NULL THEN 'estimate' END,
        CASE WHEN r.caution_centimes IS NULL THEN 'caution' END,
        CASE WHEN r.qualification_text IS NULL THEN 'qualification' END,
        CASE WHEN r.site_visit_at IS NULL THEN 'site_visit' END,
        CASE WHEN r.opening_at IS NULL THEN 'opening' END], NULL);
      r.parse_status := CASE
        WHEN r.reference IS NULL OR r.object IS NULL OR r.buyer_name IS NULL THEN 'illisible'
        WHEN r.procedure IS NULL OR r.place IS NULL OR r.submission_deadline IS NULL OR r.estimate_centimes IS NULL THEN 'partiel'
        ELSE 'ok' END;
      -- A second sighting (same key, or same reference + buyer under another key) changes nothing.
      INSERT INTO public.tender_notices (portal_ref, portal_org, official_url, procedure, nature, reference, object, buyer_name, place,
                                         estimate_centimes, caution_centimes, qualification_text, submission_deadline, site_visit_at,
                                         opening_at, run_id, parse_status, missing_fields)
      VALUES (r.portal_ref, r.portal_org, r.official_url, r.procedure, r.nature, r.reference, r.object, r.buyer_name, r.place,
              r.estimate_centimes, r.caution_centimes, r.qualification_text, r.submission_deadline, r.site_visit_at,
              r.opening_at, p_run, r.parse_status, v_missing)
      ON CONFLICT DO NOTHING;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n = 1 THEN
        v_new := v_new + 1;
      ELSE
        v_known := v_known + 1;
        -- Same reference + buyer under another key: remember the key only (the notice is unchanged).
        UPDATE public.tender_notices x SET alias_keys = x.alias_keys || (v_org || '/' || v_ref)
         WHERE x.reference_key = app._notice_key(r.reference) AND x.buyer_key = app._notice_key(r.buyer_name)
           AND NOT (x.portal_org = v_org AND x.portal_ref = v_ref)
           AND NOT ((v_org || '/' || v_ref) = ANY (x.alias_keys)) AND cardinality(x.alias_keys) < 50;
      END IF;
    END LOOP;
    UPDATE public.notice_import_runs SET new_notices = new_notices + v_new, known_notices = known_notices + v_known WHERE id = p_run;
    RETURN jsonb_build_object('new', v_new, 'known', v_known);
  END
  $$;

-- p_known_before: keys of the list pages already in the table (their pages were not asked).
CREATE FUNCTION app.notice_import_end(p_run uuid, p_requests integer, p_known_before integer, p_unreadable integer, p_stopped text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    UPDATE public.notice_import_runs
       SET ended_at = now(), requests = p_requests, known_notices = known_notices + greatest(coalesce(p_known_before, 0), 0),
           unreadable = p_unreadable, stopped_reason = p_stopped
     WHERE id = p_run AND ended_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;

-- The stopped reasons of the last n finished runs, newest first ('' = ran to the end).
CREATE FUNCTION app.notice_import_history(p_n integer) RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(coalesce(x.stopped_reason, '') ORDER BY x.started_at DESC), '{}')
      FROM (SELECT r.stopped_reason, r.started_at FROM public.notice_import_runs r
             WHERE r.ended_at IS NOT NULL ORDER BY r.started_at DESC LIMIT least(greatest(p_n, 0), 30)) x
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Reads and the follow (app_user)
-- ---------------------------------------------------------------------------------------------

-- tenders.view. "Mis à jour le …": last run that ran to the end; stopped = the last run stopped early;
-- halted = the last three runs were refused by the portal (or the import refused to run since).
CREATE FUNCTION app.tender_notices_status(OUT last_good_run_at timestamptz, OUT last_run_at timestamptz, OUT stopped boolean,
                                          OUT stopped_reason text, OUT halted boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    h text[];
  BEGIN
    PERFORM app.require_permission('tenders.view');
    SELECT max(r.ended_at) INTO last_good_run_at FROM public.notice_import_runs r WHERE r.ended_at IS NOT NULL AND r.stopped_reason IS NULL;
    SELECT r.ended_at, r.stopped_reason INTO last_run_at, stopped_reason
      FROM public.notice_import_runs r WHERE r.ended_at IS NOT NULL ORDER BY r.started_at DESC LIMIT 1;
    stopped := stopped_reason IS NOT NULL;
    h := app.notice_import_history(3);
    halted := stopped_reason = 'halted'
              OR (cardinality(h) = 3 AND h <@ ARRAY['blocked', 'robots_unreadable', 'off_host_redirect']::text[]);
    halted := coalesce(halted, false);
  END
  $$;

-- tenders.manage. "Suivre cet appel d'offres" (see the header, point 4).
CREATE FUNCTION app.tender_create_from_notice_once(p_event uuid, p_notice uuid, p_nature text, OUT tender_id uuid, OUT created boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    n public.tender_notices%ROWTYPE;
    h text;
    v uuid;
    f jsonb;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_notice, p_nature)::text);
    v := app._event_begin(p_event, 'tender_from_notice', h);
    IF v IS NOT NULL THEN
      tender_id := v;
      created := false;
      RETURN;
    END IF;
    SELECT * INTO n FROM public.tender_notices x WHERE x.id = p_notice;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- One follow per company and notice: two clicks at once wait here.
    PERFORM pg_advisory_xact_lock(hashtextextended(c::text || ':notice:' || p_notice::text, 135));
    SELECT t.id INTO v FROM public.tenders t
     WHERE t.company_id = c AND (t.notice_id = p_notice OR (t.portal_org = n.portal_org AND t.portal_ref = n.portal_ref))
     ORDER BY (t.notice_id = p_notice) DESC NULLS LAST, t.created_at
     LIMIT 1;
    IF v IS NOT NULL THEN
      UPDATE public.tenders SET notice_id = p_notice WHERE id = v AND notice_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM public.tenders y WHERE y.company_id = c AND y.notice_id = p_notice);
      tender_id := app._event_end(p_event, 'tender_from_notice', h, v);
      created := false;
      RETURN;
    END IF;
    IF n.parse_status = 'illisible' THEN
      RAISE EXCEPTION 'notice_unreadable';
    END IF;
    IF n.submission_deadline IS NOT NULL AND n.submission_deadline <= now() THEN
      RAISE EXCEPTION 'deadline_passed';
    END IF;
    IF coalesce(n.nature, p_nature) IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    f := jsonb_strip_nulls(jsonb_build_object(
      'reference', n.reference, 'buyer_name', n.buyer_name, 'object', n.object, 'nature', coalesce(n.nature, p_nature),
      'procedure', n.procedure, 'portal_url', n.official_url, 'estimate_centimes', n.estimate_centimes,
      'caution_centimes', n.caution_centimes, 'submission_deadline', app.casablanca_local(n.submission_deadline),
      'opening_at', app.casablanca_local(n.opening_at), 'site_visit_at', app.casablanca_local(n.site_visit_at),
      'place', n.place, 'qualification_text', n.qualification_text));
    INSERT INTO public.tenders (company_id, reference, buyer_name, object, nature, responsible_user_id, created_by, notice_id)
    VALUES (c, '-', '-', '-', 'travaux', app.current_user_id(), app.current_user_id(), p_notice)
    RETURNING id INTO v;
    PERFORM app._tender_apply_fields(v, f);
    PERFORM app._tender_sync_provisoire(v);
    PERFORM app._tender_apply_template(v);
    UPDATE public.tenders SET drive_folder_id = app._tender_make_folder(v), bid_rev = 1 WHERE id = v;
    tender_id := app._event_end(p_event, 'tender_from_notice', h, v);
    created := true;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._notice_text(jsonb, text, integer) OWNER TO app_owner;
ALTER FUNCTION app._notice_amount(jsonb, text) OWNER TO app_owner;
ALTER FUNCTION app._notice_local(jsonb, text) OWNER TO app_owner;
ALTER FUNCTION app.notice_import_begin() OWNER TO app_owner;
ALTER FUNCTION app.notice_known(text[]) OWNER TO app_owner;
ALTER FUNCTION app.notice_import_publish(uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.notice_import_end(uuid, integer, integer, integer, text) OWNER TO app_owner;
ALTER FUNCTION app.notice_import_history(integer) OWNER TO app_owner;
ALTER FUNCTION app.tender_notices_status() OWNER TO app_owner;
ALTER FUNCTION app.tender_create_from_notice_once(uuid, uuid, text) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._notice_key(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._notice_text(jsonb, text, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._notice_amount(jsonb, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._notice_local(jsonb, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.notice_import_begin() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.notice_known(text[]) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.notice_import_publish(uuid, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.notice_import_end(uuid, integer, integer, integer, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.notice_import_history(integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tender_notices_status() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tender_create_from_notice_once(uuid, uuid, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.notice_import_begin() TO app_notice_importer;
GRANT EXECUTE ON FUNCTION app.notice_known(text[]) TO app_notice_importer;
GRANT EXECUTE ON FUNCTION app.notice_import_publish(uuid, jsonb) TO app_notice_importer;
GRANT EXECUTE ON FUNCTION app.notice_import_end(uuid, integer, integer, integer, text) TO app_notice_importer;
GRANT EXECUTE ON FUNCTION app.notice_import_history(integer) TO app_notice_importer;
-- The generated key columns call app._notice_key on INSERT (as the definer, app_owner).
GRANT EXECUTE ON FUNCTION app.tender_notices_status() TO app_user;
GRANT EXECUTE ON FUNCTION app.tender_create_from_notice_once(uuid, uuid, text) TO app_user;

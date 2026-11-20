-- 0218: notice follow-ups (plan §6.10; after the MI0 probes and Ali's OKs of 2026-11-20).
--
-- 1. "Suivre" (app.tender_create_from_notice_once, restated from 0135): the notice's lots (0213) become the
--    new tender's lots, each with its estimate and caution, we_bid = true. When the lots carry the cautions,
--    the notice-level caution is not copied: the provisional guarantees are then one per lot
--    (app._tender_sync_provisoire), never the total counted again. An existing tender that gets linked to the
--    notice is not touched (the company may have changed it).
-- 2. A refresh pass, once per notice: tender_notices.detail_level (0 = read before the 0212 details / 0213
--    lots, 1 = read with them). app.notice_refresh_due(n) lists open notices still at 0, and those whose lot
--    page failed (lots_retry = 1); app.notice_import_refresh(run, items) fills what was missing (never
--    overwrites a value already read), adds the lots, the sums of 0213, and re-derives the status. Each
--    notice is refreshed once (detail_level 1), even when its page could not be read again.
-- 3. A lot page that failed is tried once more on a later night: lots_retry 0 = nothing to do, 1 = to retry,
--    2 = retried (with or without success). The new-notice import (restated from 0213) marks 1 when the
--    importer says its lot page failed.
-- Never a contact person (app._notice_plain, 0212). The importer's role still reads no table.

-- ---------------------------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.tender_notices
  ADD COLUMN detail_level smallint NOT NULL DEFAULT 0 CHECK (detail_level IN (0, 1)),
  ADD COLUMN lots_retry   smallint NOT NULL DEFAULT 0 CHECK (lots_retry IN (0, 1, 2));
-- (not exposed to app_user: bookkeeping of the importer)
-- Notices already read with the 0212 details need no refresh.
UPDATE public.tender_notices SET detail_level = 1
 WHERE published_at IS NOT NULL OR notice_type IS NOT NULL OR opening_place IS NOT NULL OR activity_domains IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- 1. The follow copies the lots
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.tender_create_from_notice_once(p_event uuid, p_notice uuid, p_nature text, OUT tender_id uuid, OUT created boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    n public.tender_notices%ROWTYPE;
    h text;
    v uuid;
    f jsonb;
    v_lot_caution boolean;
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
    -- 0218: when the lots carry the cautions, they are the provisional guarantees (one per lot); the
    -- notice-level caution is not copied, so nothing is counted twice. "Carry" = the notice's caution is
    -- their sum, or every lot has a caution above 0; otherwise the notice's own caution is kept (a stated
    -- total is never lost because one lot happens to show a figure).
    v_lot_caution := n.caution_from_lots
                     OR (EXISTS (SELECT 1 FROM public.tender_notice_lots l WHERE l.notice_id = p_notice)
                         AND NOT EXISTS (SELECT 1 FROM public.tender_notice_lots l
                                          WHERE l.notice_id = p_notice AND coalesce(l.caution_centimes, 0) = 0));
    f := jsonb_strip_nulls(jsonb_build_object(
      'reference', n.reference, 'buyer_name', n.buyer_name, 'object', n.object, 'nature', coalesce(n.nature, p_nature),
      'procedure', n.procedure, 'portal_url', n.official_url, 'estimate_centimes', n.estimate_centimes,
      'caution_centimes', CASE WHEN v_lot_caution THEN NULL ELSE n.caution_centimes END, 'submission_deadline', app.casablanca_local(n.submission_deadline),
      'opening_at', app.casablanca_local(n.opening_at), 'site_visit_at', app.casablanca_local(n.site_visit_at),
      'place', n.place, 'qualification_text', n.qualification_text));
    INSERT INTO public.tenders (company_id, reference, buyer_name, object, nature, responsible_user_id, created_by, notice_id)
    VALUES (c, '-', '-', '-', 'travaux', app.current_user_id(), app.current_user_id(), p_notice)
    RETURNING id INTO v;
    PERFORM app._tender_apply_fields(v, f);
    -- 0218: the notice's lots, with their estimate and caution (the company bids on all of them until it says not)
    INSERT INTO public.tender_lots (company_id, tender_id, lot_no, object, estimate_centimes, caution_centimes, we_bid)
    SELECT c, v, l.lot_no, coalesce(l.object, 'Lot ' || l.lot_no), l.estimate_centimes, l.caution_centimes, true
      FROM public.tender_notice_lots l
     WHERE l.notice_id = p_notice
     ORDER BY l.lot_no;
    PERFORM app._tender_sync_provisoire(v);
    PERFORM app._tender_apply_template(v);
    UPDATE public.tenders SET drive_folder_id = app._tender_make_folder(v), bid_rev = 1 WHERE id = v;
    tender_id := app._event_end(p_event, 'tender_from_notice', h, v);
    created := true;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. New notices: detail_level 1, a failed lot page marked for one retry (restated from 0213)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.notice_import_publish(p_run uuid, p_notices jsonb) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    e jsonb;
    v_org text;
    v_ref text;
    r public.tender_notices%ROWTYPE;
    v_missing text[];
    v_said text[];
    v_new integer := 0;
    v_known integer := 0;
    v_n integer;
    v_id uuid;
    v_lots jsonb;
    v_sum_est bigint;
    v_sum_cau bigint;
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
      r.qualification_text := app._notice_plain(e, 'qualification_text', 2000);
      r.submission_deadline := app._notice_local(e, 'submission_deadline_local');
      r.site_visit_at := app._notice_local(e, 'site_visit_local');
      r.opening_at := app._notice_local(e, 'opening_local');
      -- 0212: the details
      r.published_at := app._notice_local(e, 'published_local');
      r.notice_type := app._notice_plain(e, 'notice_type', 200);
      r.activity_domains := app._notice_plain(e, 'activity_domains', 2000);
      r.agrements := app._notice_plain(e, 'agrements', 1000);
      r.meeting := app._notice_plain(e, 'meeting', 500);
      r.variant := CASE jsonb_typeof(e -> 'variant') WHEN 'boolean' THEN (e ->> 'variant')::boolean END;
      r.plans_price_centimes := app._notice_amount(e, 'plans_price_centimes');
      r.withdrawal_address := app._notice_plain(e, 'withdrawal_address', 1000);
      r.submission_address := app._notice_plain(e, 'submission_address', 1000);
      r.opening_place := app._notice_plain(e, 'opening_place', 500);
      -- 0213: the lots (array of objects, at most 200, lot numbers 1-999 and distinct; anything else: no lots)
      v_lots := CASE WHEN jsonb_typeof(e -> 'lots') = 'array' AND jsonb_array_length(e -> 'lots') BETWEEN 1 AND 200
                      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(e -> 'lots') l
                                       WHERE jsonb_typeof(l) IS DISTINCT FROM 'object'
                                          OR jsonb_typeof(l -> 'lot_no') IS DISTINCT FROM 'number'
                                          OR coalesce((CASE WHEN (l ->> 'lot_no') ~ '^[0-9]{1,3}$' THEN (l ->> 'lot_no')::integer END) NOT BETWEEN 1 AND 999, true))
                      AND (SELECT count(DISTINCT CASE WHEN (l ->> 'lot_no') ~ '^[0-9]{1,3}$' THEN (l ->> 'lot_no')::integer END)
                             FROM jsonb_array_elements(e -> 'lots') l) = jsonb_array_length(e -> 'lots')
                     THEN e -> 'lots' END;
      -- A notice without its own estimate / caution: the sum of its lots, when every lot gives one.
      IF v_lots IS NOT NULL THEN
        SELECT CASE WHEN bool_and(app._notice_amount(l, 'estimate_centimes') IS NOT NULL) THEN sum(app._notice_amount(l, 'estimate_centimes')) END,
               CASE WHEN bool_and(app._notice_amount(l, 'caution_centimes') IS NOT NULL) THEN sum(app._notice_amount(l, 'caution_centimes')) END
          INTO v_sum_est, v_sum_cau
          FROM jsonb_array_elements(v_lots) l;
        IF r.estimate_centimes IS NULL AND v_sum_est <= 100000000000000 THEN
          r.estimate_centimes := v_sum_est;
          r.estimate_from_lots := true;
        END IF;
        IF r.caution_centimes IS NULL AND v_sum_cau <= 100000000000000 THEN
          r.caution_centimes := v_sum_cau;
          r.caution_from_lots := true;
        END IF;
      END IF;
      -- The importer's own list of what it could not read (strings only); used for the four optional fields.
      IF jsonb_typeof(e -> 'missing') = 'array'
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(e -> 'missing') y WHERE jsonb_typeof(y) IS DISTINCT FROM 'string') THEN
        v_said := ARRAY(SELECT jsonb_array_elements_text(e -> 'missing'));
      ELSE
        v_said := NULL;
      END IF;
      v_missing := array_remove(ARRAY[
        CASE WHEN r.procedure IS NULL THEN 'procedure' END,
        CASE WHEN r.nature IS NULL THEN 'nature' END,
        CASE WHEN r.reference IS NULL THEN 'reference' END,
        CASE WHEN r.object IS NULL THEN 'object' END,
        CASE WHEN r.buyer_name IS NULL THEN 'buyer' END,
        CASE WHEN r.place IS NULL THEN 'place' END,
        CASE WHEN r.submission_deadline IS NULL THEN 'deadline' END,
        CASE WHEN r.estimate_centimes IS NULL THEN 'estimate' END,
        -- optional: missing unless the importer says the page states none
        CASE WHEN r.caution_centimes IS NULL AND (v_said IS NULL OR 'caution' = ANY (v_said)) THEN 'caution' END,
        CASE WHEN r.qualification_text IS NULL AND (v_said IS NULL OR 'qualification' = ANY (v_said)) THEN 'qualification' END,
        CASE WHEN r.site_visit_at IS NULL AND (v_said IS NULL OR 'site_visit' = ANY (v_said)) THEN 'site_visit' END,
        CASE WHEN r.opening_at IS NULL AND (v_said IS NULL OR 'opening' = ANY (v_said)) THEN 'opening' END], NULL);
      r.parse_status := CASE
        WHEN r.reference IS NULL OR r.object IS NULL OR r.buyer_name IS NULL THEN 'illisible'
        WHEN r.procedure IS NULL OR r.place IS NULL OR r.submission_deadline IS NULL OR r.estimate_centimes IS NULL THEN 'partiel'
        ELSE 'ok' END;
      -- A second sighting (same key, or same reference + buyer under another key) changes nothing.
      INSERT INTO public.tender_notices (portal_ref, portal_org, official_url, procedure, nature, reference, object, buyer_name, place,
                                         estimate_centimes, caution_centimes, qualification_text, submission_deadline, site_visit_at,
                                         opening_at, published_at, notice_type, activity_domains, agrements, meeting, variant,
                                         plans_price_centimes, withdrawal_address, submission_address, opening_place,
                                         estimate_from_lots, caution_from_lots, detail_level, lots_retry, run_id, parse_status, missing_fields)
      VALUES (r.portal_ref, r.portal_org, r.official_url, r.procedure, r.nature, r.reference, r.object, r.buyer_name, r.place,
              r.estimate_centimes, r.caution_centimes, r.qualification_text, r.submission_deadline, r.site_visit_at,
              r.opening_at, r.published_at, r.notice_type, r.activity_domains, r.agrements, r.meeting, r.variant,
              r.plans_price_centimes, r.withdrawal_address, r.submission_address, r.opening_place,
              coalesce(r.estimate_from_lots, false), coalesce(r.caution_from_lots, false), 1,
              CASE WHEN coalesce(e -> 'lots_failed' = 'true'::jsonb, false) AND v_lots IS NULL THEN 1 ELSE 0 END, p_run, r.parse_status, v_missing)
      ON CONFLICT DO NOTHING
      RETURNING id INTO v_id;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n = 1 THEN
        v_new := v_new + 1;
        -- 0213: its lots (a known notice keeps the lots it was first read with)
        IF v_lots IS NOT NULL THEN
          INSERT INTO public.tender_notice_lots (notice_id, lot_no, object, nature, estimate_centimes, caution_centimes, qualification_text, agrements)
          SELECT v_id, (l ->> 'lot_no')::integer, app._notice_plain(l, 'object', 1000),
                 CASE WHEN app._notice_text(l, 'nature', 20) IN ('travaux', 'fournitures', 'services') THEN app._notice_text(l, 'nature', 20) END,
                 app._notice_amount(l, 'estimate_centimes'), app._notice_amount(l, 'caution_centimes'),
                 app._notice_plain(l, 'qualification_text', 2000), app._notice_plain(l, 'agrements', 2000)
            FROM jsonb_array_elements(v_lots) l;
        END IF;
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

-- ---------------------------------------------------------------------------------------------
-- 2. The refresh pass
-- ---------------------------------------------------------------------------------------------

-- The lots of an importer item when they are a valid list (as in 0213's publish), else NULL.
CREATE FUNCTION app._notice_lots_valid(p jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN jsonb_typeof(p) = 'array' AND jsonb_array_length(p) BETWEEN 1 AND 200
                 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p) l
                                  WHERE jsonb_typeof(l) IS DISTINCT FROM 'object'
                                     OR jsonb_typeof(l -> 'lot_no') IS DISTINCT FROM 'number'
                                     OR coalesce((CASE WHEN (l ->> 'lot_no') ~ '^[0-9]{1,3}$' THEN (l ->> 'lot_no')::integer END) NOT BETWEEN 1 AND 999, true))
                 AND (SELECT count(DISTINCT CASE WHEN (l ->> 'lot_no') ~ '^[0-9]{1,3}$' THEN (l ->> 'lot_no')::integer END)
                        FROM jsonb_array_elements(p) l) = jsonb_array_length(p)
                THEN p END
  $$;

-- Open notices to refresh once (not read with the details yet) or whose lot page is to be tried again,
-- soonest deadline first, at most p_limit (0 … 300). what: 'details' (the notice page, then its lot page)
-- or 'lots' (the lot page only).
CREATE FUNCTION app.notice_refresh_due(p_limit integer) RETURNS TABLE (key text, what text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT n.portal_org || '/' || n.portal_ref, CASE WHEN n.detail_level = 0 THEN 'details' ELSE 'lots' END
      FROM public.tender_notices n
     WHERE (n.detail_level = 0 OR n.lots_retry = 1)
       AND (n.submission_deadline IS NULL OR n.submission_deadline > now())
     ORDER BY n.submission_deadline NULLS LAST, n.id
     LIMIT least(greatest(coalesce(p_limit, 0), 0), 300)
  $$;

-- The refreshed items: [{org, ref, what: 'details' | 'lots', failed?: bool, <0212 fields>, lots?, lots_failed?: bool}].
-- 'details': the 0212 fields fill what is empty (never overwrite), the lots are added when the notice has
-- none, detail_level -> 1 (also when failed: once is enough); a lot page that failed -> lots_retry 1.
-- 'lots': the lots are added when the notice has none; lots_retry -> 2 whatever happened.
-- Then the sums of the lots fill an empty estimate / caution (0213's rule) and the status is re-derived.
CREATE FUNCTION app.notice_import_refresh(p_run uuid, p_items jsonb) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    e jsonb;
    r public.tender_notices%ROWTYPE;
    v_what text;
    v_failed boolean;
    v_lots jsonb;
    v_sum_est bigint;
    v_sum_cau bigint;
    v_missing text[];
    v_done integer := 0;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.notice_import_runs x WHERE x.id = p_run AND x.ended_at IS NULL) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) > 300 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    FOR e IN SELECT x FROM jsonb_array_elements(p_items) x LOOP
      -- (IS NOT TRUE: a missing org / ref / what is refused too, never a NULL that slips through)
      IF jsonb_typeof(e) IS DISTINCT FROM 'object' OR ((e ->> 'org') ~ '^[A-Za-z0-9_-]{1,40}$') IS NOT TRUE
         OR ((e ->> 'ref') ~ '^[0-9]{1,20}$') IS NOT TRUE OR ((e ->> 'what') IN ('details', 'lots')) IS NOT TRUE THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT * INTO r FROM public.tender_notices x WHERE x.portal_org = e ->> 'org' AND x.portal_ref = e ->> 'ref' FOR UPDATE;
      CONTINUE WHEN NOT FOUND;
      v_what := e ->> 'what';
      v_failed := coalesce(e -> 'failed' = 'true'::jsonb, false);
      -- only what was asked: a notice already refreshed / retried is left alone
      CONTINUE WHEN (v_what = 'details' AND r.detail_level <> 0) OR (v_what = 'lots' AND r.lots_retry <> 1);
      IF v_what = 'details' THEN
        r.detail_level := 1;
        IF NOT v_failed THEN
          r.published_at := coalesce(r.published_at, app._notice_local(e, 'published_local'));
          r.notice_type := coalesce(r.notice_type, app._notice_plain(e, 'notice_type', 200));
          r.activity_domains := coalesce(r.activity_domains, app._notice_plain(e, 'activity_domains', 2000));
          r.agrements := coalesce(r.agrements, app._notice_plain(e, 'agrements', 1000));
          r.meeting := coalesce(r.meeting, app._notice_plain(e, 'meeting', 500));
          r.variant := coalesce(r.variant, CASE jsonb_typeof(e -> 'variant') WHEN 'boolean' THEN (e ->> 'variant')::boolean END);
          r.plans_price_centimes := coalesce(r.plans_price_centimes, app._notice_amount(e, 'plans_price_centimes'));
          r.withdrawal_address := coalesce(r.withdrawal_address, app._notice_plain(e, 'withdrawal_address', 1000));
          r.submission_address := coalesce(r.submission_address, app._notice_plain(e, 'submission_address', 1000));
          r.opening_place := coalesce(r.opening_place, app._notice_plain(e, 'opening_place', 500));
          IF coalesce(e -> 'lots_failed' = 'true'::jsonb, false) AND r.lots_retry = 0 THEN
            r.lots_retry := 1;
          END IF;
        END IF;
      ELSE
        r.lots_retry := 2;
      END IF;
      -- the lots, when the notice has none yet
      v_lots := CASE WHEN NOT v_failed THEN app._notice_lots_valid(e -> 'lots') END;
      IF v_lots IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.tender_notice_lots l WHERE l.notice_id = r.id) THEN
        INSERT INTO public.tender_notice_lots (notice_id, lot_no, object, nature, estimate_centimes, caution_centimes, qualification_text, agrements)
        SELECT r.id, (l ->> 'lot_no')::integer, app._notice_plain(l, 'object', 1000),
               CASE WHEN app._notice_text(l, 'nature', 20) IN ('travaux', 'fournitures', 'services') THEN app._notice_text(l, 'nature', 20) END,
               app._notice_amount(l, 'estimate_centimes'), app._notice_amount(l, 'caution_centimes'),
               app._notice_plain(l, 'qualification_text', 2000), app._notice_plain(l, 'agrements', 2000)
          FROM jsonb_array_elements(v_lots) l;
        IF r.lots_retry = 1 AND v_what = 'details' THEN
          r.lots_retry := 0;
        END IF;
        -- the sums fill an empty estimate / caution (0213's rule: every lot gives the figure)
        SELECT CASE WHEN bool_and(l.estimate_centimes IS NOT NULL) THEN sum(l.estimate_centimes) END,
               CASE WHEN bool_and(l.caution_centimes IS NOT NULL) THEN sum(l.caution_centimes) END
          INTO v_sum_est, v_sum_cau
          FROM public.tender_notice_lots l WHERE l.notice_id = r.id;
        IF r.estimate_centimes IS NULL AND v_sum_est <= 100000000000000 THEN
          r.estimate_centimes := v_sum_est;
          r.estimate_from_lots := true;
        END IF;
        IF r.caution_centimes IS NULL AND v_sum_cau <= 100000000000000 THEN
          r.caution_centimes := v_sum_cau;
          r.caution_from_lots := true;
        END IF;
      END IF;
      -- the status follows the values (the missing list only loses what is now there)
      v_missing := ARRAY(SELECT m FROM unnest(r.missing_fields) m
                          WHERE NOT (m = 'estimate' AND r.estimate_centimes IS NOT NULL)
                            AND NOT (m = 'caution' AND r.caution_centimes IS NOT NULL));
      UPDATE public.tender_notices x
         SET published_at = r.published_at, notice_type = r.notice_type, activity_domains = r.activity_domains, agrements = r.agrements,
             meeting = r.meeting, variant = r.variant, plans_price_centimes = r.plans_price_centimes,
             withdrawal_address = r.withdrawal_address, submission_address = r.submission_address, opening_place = r.opening_place,
             estimate_centimes = r.estimate_centimes, caution_centimes = r.caution_centimes,
             estimate_from_lots = coalesce(r.estimate_from_lots, false), caution_from_lots = coalesce(r.caution_from_lots, false),
             detail_level = r.detail_level, lots_retry = r.lots_retry, missing_fields = v_missing,
             parse_status = CASE
               WHEN r.reference IS NULL OR r.object IS NULL OR r.buyer_name IS NULL THEN 'illisible'
               WHEN r.procedure IS NULL OR r.place IS NULL OR r.submission_deadline IS NULL OR r.estimate_centimes IS NULL THEN 'partiel'
               ELSE 'ok' END
       WHERE x.id = r.id;
      v_done := v_done + 1;
    END LOOP;
    RETURN jsonb_build_object('refreshed', v_done);
  END
  $$;


ALTER FUNCTION app.notice_import_publish(uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.tender_create_from_notice_once(uuid, uuid, text) OWNER TO app_owner;
ALTER FUNCTION app._notice_lots_valid(jsonb) OWNER TO app_owner;
ALTER FUNCTION app.notice_refresh_due(integer) OWNER TO app_owner;
ALTER FUNCTION app.notice_import_refresh(uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.notice_import_publish(uuid, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tender_create_from_notice_once(uuid, uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._notice_lots_valid(jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.notice_refresh_due(integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.notice_import_refresh(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.notice_import_publish(uuid, jsonb) TO app_notice_importer;
GRANT EXECUTE ON FUNCTION app.notice_refresh_due(integer) TO app_notice_importer;
GRANT EXECUTE ON FUNCTION app.notice_import_refresh(uuid, jsonb) TO app_notice_importer;
GRANT EXECUTE ON FUNCTION app.tender_create_from_notice_once(uuid, uuid, text) TO app_user;

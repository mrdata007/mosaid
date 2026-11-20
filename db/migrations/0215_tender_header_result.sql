-- 0215: real-tenders test fixes (2026-11-20), the tender header and its result.
--
-- 1. tenders + opening_place (lieu d'ouverture des plis, apart from the execution place), agrements, variant
--    (variante oui / non); qualification_text up to 2000 characters like the notice (0212): a notice with a
--    longer qualification text could not be followed (invalid_event).
-- 2. app._tender_apply_fields restated from 0068 with the three keys; after filing, opening_at and opening_place
--    may still change (a buyer postpones the opening). app.tender_create_once restated from 0068 (its key list).
-- 3. app.tender_create_from_notice_once restated from 0135: the tender takes the notice's opening place,
--    agréments and variante.
-- 4. app.tender_mark_won / app.tender_mark_lost restated from 0068: refused (invalid_date) while the opening
--    date is still in the future. Everything else unchanged.

-- ---------------------------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.tenders
  ADD COLUMN opening_place text CHECK (opening_place IS NULL OR (opening_place = btrim(opening_place) AND length(opening_place) BETWEEN 1 AND 500)),
  ADD COLUMN agrements     text CHECK (agrements IS NULL OR (agrements = btrim(agrements) AND length(agrements) BETWEEN 1 AND 1000)),
  ADD COLUMN variant       boolean;

ALTER TABLE public.tenders DROP CONSTRAINT tenders_qualification_text_check;
ALTER TABLE public.tenders ADD CONSTRAINT tenders_qualification_text_check
  CHECK (qualification_text IS NULL OR (qualification_text = btrim(qualification_text) AND length(qualification_text) BETWEEN 1 AND 2000));

-- ---------------------------------------------------------------------------------------------
-- 2. Fields
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._tender_apply_fields(p_tender uuid, p_fields jsonb) RETURNS boolean
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    t public.tenders%ROWTYPE;
    o public.tenders%ROWTYPE;
    v_n numeric;
  BEGIN
    PERFORM app._json_keys(p_fields, ARRAY['reference', 'buyer_name', 'buyer_customer_id', 'object', 'nature', 'procedure', 'portal_url',
                                           'estimate_centimes', 'caution_centimes', 'submission_deadline', 'opening_at', 'site_visit_at',
                                           'questions_deadline', 'offer_validity_days', 'place', 'qualification_text',
                                           'responsible_user_id', 'project_id', 'opening_place', 'agrements', 'variant']);
    SELECT * INTO t FROM public.tenders x WHERE x.id = p_tender;
    o := t;
    -- After filing only the people / project links move, and (0215) the opening date and place: a buyer may
    -- postpone the opening, and a result is refused before it.
    IF t.stage NOT IN ('repere', 'etude', 'preparation')
       AND EXISTS (SELECT 1 FROM jsonb_object_keys(p_fields) x
                    WHERE x NOT IN ('responsible_user_id', 'project_id', 'opening_at', 'opening_place')) THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_fields ? 'reference' THEN
      t.reference := app._j_text(p_fields, 'reference');
      IF t.reference IS NULL OR length(t.reference) > 100 THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'buyer_name' THEN
      t.buyer_name := app._j_text(p_fields, 'buyer_name');
      IF t.buyer_name IS NULL OR length(t.buyer_name) > 200 THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'buyer_customer_id' THEN
      t.buyer_customer_id := app._j_uuid(p_fields, 'buyer_customer_id');
      IF t.buyer_customer_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM public.customers x WHERE x.company_id = c AND x.id = t.buyer_customer_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    IF p_fields ? 'object' THEN
      t.object := app._j_text(p_fields, 'object');
      IF t.object IS NULL OR length(t.object) > 2000 THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'nature' THEN
      t.nature := app._j_text(p_fields, 'nature');
      IF t.nature IS NULL OR t.nature NOT IN ('travaux', 'fournitures', 'services') THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'procedure' THEN
      t.procedure := app._j_text(p_fields, 'procedure');
      IF t.procedure NOT IN ('aoo', 'aor', 'concours', 'consultation', 'bon_de_commande', 'autre') THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'portal_url' THEN
      t.portal_url := app._j_text(p_fields, 'portal_url');
      SELECT k2.ref, k2.org INTO t.portal_ref, t.portal_org FROM app._tender_portal_key(t.portal_url) k2;
    END IF;
    IF p_fields ? 'estimate_centimes' THEN
      t.estimate_centimes := app._j_bigint(p_fields, 'estimate_centimes');
      IF t.estimate_centimes < 0 OR t.estimate_centimes > 100000000000000 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    END IF;
    IF p_fields ? 'caution_centimes' THEN
      t.caution_centimes := app._j_bigint(p_fields, 'caution_centimes');
      IF t.caution_centimes < 0 OR t.caution_centimes > 100000000000000 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    END IF;
    IF p_fields ? 'submission_deadline' THEN
      t.submission_deadline := app._casablanca_ts(app._j_text(p_fields, 'submission_deadline'));
      -- Machine check (§6.5): a deadline typed now is in the future.
      IF t.submission_deadline IS DISTINCT FROM o.submission_deadline AND t.submission_deadline <= now() THEN
        RAISE EXCEPTION 'invalid_date';
      END IF;
    END IF;
    IF p_fields ? 'opening_at' THEN t.opening_at := app._casablanca_ts(app._j_text(p_fields, 'opening_at')); END IF;
    IF p_fields ? 'site_visit_at' THEN t.site_visit_at := app._casablanca_ts(app._j_text(p_fields, 'site_visit_at')); END IF;
    IF p_fields ? 'questions_deadline' THEN t.questions_deadline := app._casablanca_ts(app._j_text(p_fields, 'questions_deadline')); END IF;
    IF p_fields ? 'offer_validity_days' THEN
      v_n := app._j_int(p_fields, 'offer_validity_days');
      IF v_n IS NOT NULL AND v_n NOT BETWEEN 1 AND 3650 THEN RAISE EXCEPTION 'invalid_event'; END IF;
      t.offer_validity_days := v_n::integer;
    END IF;
    IF p_fields ? 'place' THEN
      t.place := app._j_text(p_fields, 'place');
      IF length(t.place) > 200 THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'qualification_text' THEN
      t.qualification_text := app._j_text(p_fields, 'qualification_text');
      IF length(t.qualification_text) > 2000 THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    -- 0215: the notice's opening place, agréments and variante
    IF p_fields ? 'opening_place' THEN
      t.opening_place := app._j_text(p_fields, 'opening_place');
      IF length(t.opening_place) > 500 THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'agrements' THEN
      t.agrements := app._j_text(p_fields, 'agrements');
      IF length(t.agrements) > 1000 THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'variant' THEN
      IF jsonb_typeof(p_fields -> 'variant') NOT IN ('boolean', 'null') THEN RAISE EXCEPTION 'invalid_event'; END IF;
      t.variant := (p_fields ->> 'variant')::boolean;
    END IF;
    IF p_fields ? 'responsible_user_id' THEN
      t.responsible_user_id := app._j_uuid(p_fields, 'responsible_user_id');
      IF t.responsible_user_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.company_id = c AND m.user_id = t.responsible_user_id AND m.active) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    IF p_fields ? 'project_id' THEN
      t.project_id := app._j_uuid(p_fields, 'project_id');
      IF t.project_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.projects x WHERE x.company_id = c AND x.id = t.project_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    BEGIN
      UPDATE public.tenders
         SET reference = t.reference, buyer_name = t.buyer_name, buyer_customer_id = t.buyer_customer_id, object = t.object,
             nature = t.nature, procedure = t.procedure, portal_url = t.portal_url, portal_ref = t.portal_ref, portal_org = t.portal_org,
             estimate_centimes = t.estimate_centimes, caution_centimes = t.caution_centimes,
             submission_deadline = t.submission_deadline, opening_at = t.opening_at, site_visit_at = t.site_visit_at,
             questions_deadline = t.questions_deadline, offer_validity_days = t.offer_validity_days, place = t.place,
             qualification_text = t.qualification_text, responsible_user_id = t.responsible_user_id, project_id = t.project_id,
             opening_place = t.opening_place, agrements = t.agrements, variant = t.variant,
             updated_at = now()
       WHERE id = t.id
         AND (reference, buyer_name, buyer_customer_id, object, nature, procedure, portal_url, estimate_centimes, caution_centimes,
              submission_deadline, opening_at, site_visit_at, questions_deadline, offer_validity_days, place, qualification_text,
              responsible_user_id, project_id, opening_place, agrements, variant)
             IS DISTINCT FROM
             (t.reference, t.buyer_name, t.buyer_customer_id, t.object, t.nature, t.procedure, t.portal_url, t.estimate_centimes,
              t.caution_centimes, t.submission_deadline, t.opening_at, t.site_visit_at, t.questions_deadline, t.offer_validity_days,
              t.place, t.qualification_text, t.responsible_user_id, t.project_id, t.opening_place, t.agrements, t.variant);
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'duplicate_document';
    END;
    IF t.caution_centimes IS DISTINCT FROM o.caution_centimes THEN
      PERFORM app._tender_sync_provisoire(t.id);
    END IF;
    RETURN (t.reference, t.buyer_name, t.buyer_customer_id, t.object, t.submission_deadline, t.estimate_centimes, t.caution_centimes)
           IS DISTINCT FROM
           (o.reference, o.buyer_name, o.buyer_customer_id, o.object, o.submission_deadline, o.estimate_centimes, o.caution_centimes);
  END
  $$;

CREATE OR REPLACE FUNCTION app.tender_create_once(p_event uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_fields)::text);
    v := app._event_begin(p_event, 'tender_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app._json_keys(p_fields, ARRAY['reference', 'buyer_name', 'buyer_customer_id', 'object', 'nature', 'procedure', 'portal_url',
                                           'estimate_centimes', 'caution_centimes', 'submission_deadline', 'opening_at', 'site_visit_at',
                                           'questions_deadline', 'offer_validity_days', 'place', 'qualification_text',
                                           'responsible_user_id', 'project_id', 'opening_place', 'agrements', 'variant']);
    IF app._j_text(p_fields, 'reference') IS NULL OR app._j_text(p_fields, 'buyer_name') IS NULL
       OR app._j_text(p_fields, 'object') IS NULL OR app._j_text(p_fields, 'nature') IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.tenders (company_id, reference, buyer_name, object, nature, responsible_user_id, created_by)
    VALUES (c, '-', '-', '-', 'travaux', app.current_user_id(), app.current_user_id())
    RETURNING id INTO v;
    PERFORM app._tender_apply_fields(v, p_fields);
    PERFORM app._tender_sync_provisoire(v);
    PERFORM app._tender_apply_template(v);
    UPDATE public.tenders SET drive_folder_id = app._tender_make_folder(v), bid_rev = 1 WHERE id = v;
    RETURN app._event_end(p_event, 'tender_create', h, v);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. From a notice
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
      'place', n.place, 'qualification_text', n.qualification_text,
      -- 0215: the notice details the tender can hold (0212)
      'opening_place', n.opening_place, 'agrements', n.agrements, 'variant', n.variant));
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
-- 4. No result before the opening
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.tender_mark_won(p_tender uuid, p_lots uuid[], p_amount bigint) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t public.tenders%ROWTYPE;
    v_lots uuid[];
    v_amount bigint;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    t := app._tender_locked(p_tender);
    IF t.stage <> 'depose' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    -- 0215: no result before the bids are opened (a wrong click would skew Analyse). A postponed opening is
    -- typed on the tender first (allowed after filing).
    IF t.opening_at IS NOT NULL AND t.opening_at > now() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF p_amount IS NOT NULL AND (p_amount < 0 OR p_amount > 100000000000000) THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_lots IS NULL THEN
      v_lots := ARRAY(SELECT l.id FROM public.tender_lots l WHERE l.tender_id = t.id AND l.we_bid);
    ELSE
      v_lots := ARRAY(SELECT DISTINCT x FROM unnest(p_lots) x);
      IF cardinality(v_lots) = 0 OR EXISTS (SELECT 1 FROM unnest(v_lots) x(id)
                    WHERE NOT EXISTS (SELECT 1 FROM public.tender_lots l WHERE l.tender_id = t.id AND l.id = x.id AND l.we_bid)) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    UPDATE public.tender_lots l SET result = CASE WHEN l.id = ANY (v_lots) THEN 'gagne' ELSE 'perdu' END
     WHERE l.tender_id = t.id AND l.we_bid;
    v_amount := coalesce(p_amount, (SELECT coalesce(sum(a.ht_centimes + a.vat_centimes), 0)::bigint FROM app.tender_amounts(t.id) a
                                     WHERE a.lot_id = ANY (v_lots) OR (a.lot_id IS NULL AND cardinality(v_lots) = 0)));
    UPDATE public.tenders
       SET stage = 'gagne', result_at = now(), our_rank = 1, winning_amount_centimes = v_amount, winner_name = NULL, updated_at = now()
     WHERE id = t.id;
  END
  $$;

CREATE OR REPLACE FUNCTION app.tender_mark_lost(p_tender uuid, p_winner text, p_amount bigint, p_rank integer, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t public.tenders%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    t := app._tender_locked(p_tender);
    IF t.stage <> 'depose' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    -- 0215: no result before the bids are opened (a wrong click would skew Analyse). A postponed opening is
    -- typed on the tender first (allowed after filing).
    IF t.opening_at IS NOT NULL AND t.opening_at > now() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF length(btrim(p_winner)) > 200 OR length(p_reason) > 500 OR (p_rank IS NOT NULL AND p_rank NOT BETWEEN 1 AND 1000) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_amount IS NOT NULL AND (p_amount < 0 OR p_amount > 100000000000000) THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    UPDATE public.tender_lots l SET result = 'perdu' WHERE l.tender_id = t.id AND l.we_bid;
    UPDATE public.tenders
       SET stage = 'perdu', result_at = now(), winner_name = nullif(btrim(p_winner), ''), winning_amount_centimes = p_amount,
           our_rank = p_rank, lost_reason = nullif(btrim(p_reason), ''), updated_at = now()
     WHERE id = t.id;
    PERFORM app._tender_release_provisoires(t.id);
  END
  $$;

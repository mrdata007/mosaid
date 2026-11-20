-- 0213: the lots of multi-lot public tender notices (plan §6.10; Ali, 2026-11-20: "read the lots"). The
-- importer opens a notice's lot page (commun.PopUpDetailLots, one plain page per notice, allowed by the
-- permission record's lot_pages) and sends the lots with the notice. Stored per lot: number, title,
-- category, estimate, caution, qualifications, agréments. Never a contact person (the importer reads none;
-- the database refuses a text still holding an e-mail or a phone, app._notice_plain of 0212).
--
-- 1. public.tender_notice_lots: one shared list like the notices (no company column; read policy
--    tenders.view; written only by the importer's definer function; no app_user write).
-- 2. tender_notices.estimate_from_lots / caution_from_lots: a notice without its own estimate or caution
--    gets the sum of its lots when every lot gives one, and says so (the sheet shows "somme des lots").
-- 3. app.notice_import_publish restated from 0212 with the lots and the sums (nothing else changed).
-- The follow (app.tender_create_from_notice_once) does not copy the lots yet (a later step).

-- ---------------------------------------------------------------------------------------------
-- 1. The lots (and 2. the from-lots flags on tender_notices)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.tender_notice_lots (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notice_id          uuid NOT NULL REFERENCES public.tender_notices (id) ON DELETE CASCADE,
  lot_no             integer NOT NULL CHECK (lot_no BETWEEN 1 AND 999),
  object             text CHECK (object IS NULL OR (object = btrim(object) AND length(object) BETWEEN 1 AND 1000)),
  nature             text CHECK (nature IN ('travaux', 'fournitures', 'services')),
  estimate_centimes  bigint CHECK (estimate_centimes BETWEEN 0 AND 100000000000000),
  caution_centimes   bigint CHECK (caution_centimes BETWEEN 0 AND 100000000000000),
  qualification_text text CHECK (qualification_text IS NULL OR (qualification_text = btrim(qualification_text) AND length(qualification_text) BETWEEN 1 AND 2000)),
  agrements          text CHECK (agrements IS NULL OR (agrements = btrim(agrements) AND length(agrements) BETWEEN 1 AND 2000)),
  UNIQUE (notice_id, lot_no)
);
ALTER TABLE public.tender_notice_lots OWNER TO app_owner;
ALTER TABLE public.tender_notice_lots ENABLE ROW LEVEL SECURITY;
CREATE POLICY tender_notice_lots_select ON public.tender_notice_lots FOR SELECT TO app_user
  USING ((SELECT app.has_permission('tenders.view')));
REVOKE ALL ON public.tender_notice_lots FROM PUBLIC;
GRANT SELECT ON public.tender_notice_lots TO app_user;

ALTER TABLE public.tender_notices
  ADD COLUMN estimate_from_lots boolean NOT NULL DEFAULT false,
  ADD COLUMN caution_from_lots  boolean NOT NULL DEFAULT false,
  ADD CHECK (NOT estimate_from_lots OR estimate_centimes IS NOT NULL),
  ADD CHECK (NOT caution_from_lots OR caution_centimes IS NOT NULL);
GRANT SELECT (estimate_from_lots, caution_from_lots) ON public.tender_notices TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. The import (restated from 0212)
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
                                         estimate_from_lots, caution_from_lots, run_id, parse_status, missing_fields)
      VALUES (r.portal_ref, r.portal_org, r.official_url, r.procedure, r.nature, r.reference, r.object, r.buyer_name, r.place,
              r.estimate_centimes, r.caution_centimes, r.qualification_text, r.submission_deadline, r.site_visit_at,
              r.opening_at, r.published_at, r.notice_type, r.activity_domains, r.agrements, r.meeting, r.variant,
              r.plans_price_centimes, r.withdrawal_address, r.submission_address, r.opening_place,
              coalesce(r.estimate_from_lots, false), coalesce(r.caution_from_lots, false), p_run, r.parse_status, v_missing)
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

ALTER FUNCTION app.notice_import_publish(uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.notice_import_publish(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.notice_import_publish(uuid, jsonb) TO app_notice_importer;

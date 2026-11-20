-- 0212: more of each public tender notice (plan §6.10; the parser fitted to the real portal pages, MI0 probe
-- 2026-11-20). The importer now reads, and this stores:
--   published_at (date de mise en ligne), notice_type (type d'annonce), activity_domains (domaines
--   d'activité), agrements, meeting (réunion), variant (variante oui / non), plans_price_centimes (prix
--   d'acquisition des plans), withdrawal_address (adresse de retrait des dossiers), submission_address
--   (adresse de dépôt des offres), opening_place (lieu d'ouverture des plis).
-- Never a contact person: the importer never reads the "Contact administratif" block and removes names,
-- e-mails and phones from what it keeps; the database refuses a new text that still holds an e-mail address
-- or a Moroccan phone number (app._notice_plain -> NULL).
--
-- 1. The columns (app_user reads them, like the others; nobody writes them through the API).
-- 2. qualification_text up to 2000 characters (the real pages list several qualifications; the parser keeps
--    the full list).
-- 3. app.notice_import_publish restated from 0135 with the new fields. Also: site_visit, opening,
--    caution and qualification are not "missing" when the importer says the page states none ("-", or no
--    opening date on the page): it sends them out of its `missing` list. These four never change the status.

-- ---------------------------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.tender_notices
  ADD COLUMN published_at         timestamptz,
  ADD COLUMN notice_type          text CHECK (notice_type IS NULL OR (notice_type = btrim(notice_type) AND length(notice_type) BETWEEN 1 AND 200)),
  ADD COLUMN activity_domains     text CHECK (activity_domains IS NULL OR (activity_domains = btrim(activity_domains) AND length(activity_domains) BETWEEN 1 AND 2000)),
  ADD COLUMN agrements            text CHECK (agrements IS NULL OR (agrements = btrim(agrements) AND length(agrements) BETWEEN 1 AND 1000)),
  ADD COLUMN meeting              text CHECK (meeting IS NULL OR (meeting = btrim(meeting) AND length(meeting) BETWEEN 1 AND 500)),
  ADD COLUMN variant              boolean,
  ADD COLUMN plans_price_centimes bigint CHECK (plans_price_centimes BETWEEN 0 AND 100000000000000),
  ADD COLUMN withdrawal_address   text CHECK (withdrawal_address IS NULL OR (withdrawal_address = btrim(withdrawal_address) AND length(withdrawal_address) BETWEEN 1 AND 1000)),
  ADD COLUMN submission_address   text CHECK (submission_address IS NULL OR (submission_address = btrim(submission_address) AND length(submission_address) BETWEEN 1 AND 1000)),
  ADD COLUMN opening_place        text CHECK (opening_place IS NULL OR (opening_place = btrim(opening_place) AND length(opening_place) BETWEEN 1 AND 500));

GRANT SELECT (published_at, notice_type, activity_domains, agrements, meeting, variant, plans_price_centimes,
              withdrawal_address, submission_address, opening_place) ON public.tender_notices TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Qualification up to 2000 characters
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.tender_notices DROP CONSTRAINT tender_notices_qualification_text_check;
ALTER TABLE public.tender_notices ADD CONSTRAINT tender_notices_qualification_text_check
  CHECK (qualification_text IS NULL OR (qualification_text = btrim(qualification_text) AND length(qualification_text) BETWEEN 1 AND 2000));

-- ---------------------------------------------------------------------------------------------
-- 3. The import
-- ---------------------------------------------------------------------------------------------

-- A text field as _notice_text, but NULL when it still holds an e-mail address or a Moroccan phone number
-- (a contact the importer should have removed: never stored).
CREATE FUNCTION app._notice_plain(p jsonb, p_key text, p_max integer) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v text := app._notice_text(p, p_key, p_max);
  BEGIN
    IF v ~ '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}'
       OR v ~ '(\+212|00212|(^|[^0-9])0)[[:space:]\u00a0\u202f.()-]*[5-8]([[:space:]\u00a0\u202f.-]?[0-9]){8}([^0-9]|$)' THEN
      RETURN NULL;
    END IF;
    RETURN v;
  END
  $$;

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
                                         run_id, parse_status, missing_fields)
      VALUES (r.portal_ref, r.portal_org, r.official_url, r.procedure, r.nature, r.reference, r.object, r.buyer_name, r.place,
              r.estimate_centimes, r.caution_centimes, r.qualification_text, r.submission_deadline, r.site_visit_at,
              r.opening_at, r.published_at, r.notice_type, r.activity_domains, r.agrements, r.meeting, r.variant,
              r.plans_price_centimes, r.withdrawal_address, r.submission_address, r.opening_place,
              p_run, r.parse_status, v_missing)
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

ALTER FUNCTION app._notice_plain(jsonb, text, integer) OWNER TO app_owner;
ALTER FUNCTION app.notice_import_publish(uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._notice_plain(jsonb, text, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.notice_import_publish(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.notice_import_publish(uuid, jsonb) TO app_notice_importer;

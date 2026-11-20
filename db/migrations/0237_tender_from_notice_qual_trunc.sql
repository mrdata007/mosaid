-- 0237: widen public.tenders.qualification_text and app._tender_apply_fields to 2000 characters
-- to match public.tender_notices.qualification_text (widened to 2000 in 0212_tender_notice_details.sql).
-- Previously, following a notice ("Suivre" / app.tender_create_from_notice_once) whose qualification_text
-- was 1001..2000 characters failed with 400 invalid_event.

ALTER TABLE public.tenders DROP CONSTRAINT tenders_qualification_text_check;
ALTER TABLE public.tenders ADD CONSTRAINT tenders_qualification_text_check
  CHECK (qualification_text IS NULL OR (qualification_text = btrim(qualification_text) AND length(qualification_text) BETWEEN 1 AND 2000));

-- Restated from 0068_tenders.sql with qualification_text max length widened from 1000 to 2000.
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
                                           'responsible_user_id', 'project_id']);
    SELECT * INTO t FROM public.tenders x WHERE x.id = p_tender;
    o := t;
    -- After filing only the people / project links move.
    IF t.stage NOT IN ('repere', 'etude', 'preparation')
       AND EXISTS (SELECT 1 FROM jsonb_object_keys(p_fields) x WHERE x NOT IN ('responsible_user_id', 'project_id')) THEN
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
             updated_at = now()
       WHERE id = t.id
         AND (reference, buyer_name, buyer_customer_id, object, nature, procedure, portal_url, estimate_centimes, caution_centimes,
              submission_deadline, opening_at, site_visit_at, questions_deadline, offer_validity_days, place, qualification_text,
              responsible_user_id, project_id)
             IS DISTINCT FROM
             (t.reference, t.buyer_name, t.buyer_customer_id, t.object, t.nature, t.procedure, t.portal_url, t.estimate_centimes,
              t.caution_centimes, t.submission_deadline, t.opening_at, t.site_visit_at, t.questions_deadline, t.offer_validity_days,
              t.place, t.qualification_text, t.responsible_user_id, t.project_id);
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

ALTER FUNCTION app._tender_apply_fields(uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._tender_apply_fields(uuid, jsonb) FROM PUBLIC;

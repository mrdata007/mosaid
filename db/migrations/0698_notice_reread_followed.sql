-- 0698: a FOLLOWED notice is read again on the portal before its deadline (Ali's decision 2026-11-27 in
-- specs/agent-tenders-2026-11-27.md: "Re-read followed notices: YES", at J-7 and J-2, human pace, same reader
-- and caps). Replaces "each notice read once" (0135 / 0218) for followed notices only: a moved deadline, an
-- additif (new text) or a changed lot is seen; the screens show "relu le …".
--
-- 1. tender_notices.reread_at (app_user reads it: "relu le …"), reread_stage 0 | 7 | 2 (the last checkpoint
--    done), reread_failed_at (the page could not be read at that checkpoint; the person checks the portal).
-- 2. app.notice_reread_due(n) (importer role): open notices followed by at least one company (only the notice keys
--    come out, never which company) whose Casablanca days left are <= 7 (stage 7 not done) or <= 2 (stage 2 not
--    done), soonest deadline first, at most n (0 … 300).
-- 3. app.notice_import_reread(run, items) (importer role): [{org, ref, stage: 7 | 2, failed?, <0212 fields>, lots?}].
--    Here a value read OVERWRITES the stored one (that is the point), but a value the page did not give never
--    erases one (a parse miss is not a change). Lots: a lot read again updates its own row (by lot number); lots
--    are never deleted. The status is re-derived. Only an open, followed notice due for that stage is touched (an
--    item for any other notice is skipped: Fable review S5). The AI reading of a notice whose text changed is dropped by the
--    0696 trigger and read again by the shared reader inside its caps. A failed page sets reread_failed_at.
-- The importer's role still reads no company table: the definer function answers keys only.

ALTER TABLE public.tender_notices
  ADD COLUMN reread_at        timestamptz,
  ADD COLUMN reread_stage     smallint NOT NULL DEFAULT 0 CHECK (reread_stage IN (0, 7, 2)),
  ADD COLUMN reread_failed_at timestamptz;
GRANT SELECT (reread_at) ON public.tender_notices TO app_user;

CREATE FUNCTION app.notice_reread_due(p_limit integer) RETURNS TABLE (key text, stage smallint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT z.key, z.stage
      FROM (SELECT n.portal_org || '/' || n.portal_ref AS key, n.submission_deadline,
                   CASE WHEN d.left_days <= 2 AND n.reread_stage <> 2 THEN 2::smallint
                        WHEN d.left_days <= 7 AND n.reread_stage = 0 THEN 7::smallint END AS stage, n.id
              FROM public.tender_notices n
              CROSS JOIN LATERAL (SELECT (n.submission_deadline AT TIME ZONE 'Africa/Casablanca')::date
                                         - (now() AT TIME ZONE 'Africa/Casablanca')::date AS left_days) d
             WHERE n.submission_deadline > now()
               AND EXISTS (SELECT 1 FROM public.tenders t WHERE t.notice_id = n.id)) z
     WHERE z.stage IS NOT NULL
     ORDER BY z.submission_deadline, z.id
     LIMIT least(greatest(coalesce(p_limit, 0), 0), 300)
  $$;

CREATE FUNCTION app.notice_import_reread(p_run uuid, p_items jsonb) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    e jsonb;
    l jsonb;
    r public.tender_notices%ROWTYPE;
    v_stage smallint;
    v_failed boolean;
    v_lots jsonb;
    v_missing text[];
    v_done integer := 0;
    v_changed integer := 0;
    v_before jsonb;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.notice_import_runs x WHERE x.id = p_run AND x.ended_at IS NULL) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) > 300 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    FOR e IN SELECT x FROM jsonb_array_elements(p_items) x LOOP
      IF jsonb_typeof(e) IS DISTINCT FROM 'object' OR ((e ->> 'org') ~ '^[A-Za-z0-9_-]{1,40}$') IS NOT TRUE
         OR ((e ->> 'ref') ~ '^[0-9]{1,20}$') IS NOT TRUE OR ((e ->> 'stage') IN ('7', '2')) IS NOT TRUE THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_stage := (e ->> 'stage')::smallint;
      SELECT * INTO r FROM public.tender_notices x WHERE x.portal_org = e ->> 'org' AND x.portal_ref = e ->> 'ref' FOR UPDATE;
      CONTINUE WHEN NOT FOUND;
      -- only what is due: stage 2 always wins over 7, a stage done is never re-done
      CONTINUE WHEN r.reread_stage = 2 OR (v_stage = 7 AND r.reread_stage = 7);
      -- Fable review S5: only an OPEN notice FOLLOWED by a company and DUE for that stage (as notice_reread_due says)
      CONTINUE WHEN r.submission_deadline IS NULL OR r.submission_deadline <= now()
                 OR NOT EXISTS (SELECT 1 FROM public.tenders t WHERE t.notice_id = r.id)
                 OR (r.submission_deadline AT TIME ZONE 'Africa/Casablanca')::date - (now() AT TIME ZONE 'Africa/Casablanca')::date > v_stage;
      v_failed := coalesce(e -> 'failed' = 'true'::jsonb, false);
      IF v_failed THEN
        UPDATE public.tender_notices SET reread_stage = v_stage, reread_failed_at = now() WHERE id = r.id;
        v_done := v_done + 1;
        CONTINUE;
      END IF;
      v_before := to_jsonb(r);
      r.object := coalesce(app._notice_text(e, 'object', 2000), r.object);
      r.place := coalesce(app._notice_text(e, 'place', 200), r.place);
      r.qualification_text := coalesce(app._notice_plain(e, 'qualification_text', 2000), r.qualification_text);
      r.submission_deadline := coalesce(app._notice_local(e, 'submission_deadline_local'), r.submission_deadline);
      r.site_visit_at := coalesce(app._notice_local(e, 'site_visit_local'), r.site_visit_at);
      r.opening_at := coalesce(app._notice_local(e, 'opening_local'), r.opening_at);
      r.caution_centimes := CASE WHEN app._notice_amount(e, 'caution_centimes') IS NOT NULL THEN app._notice_amount(e, 'caution_centimes') ELSE r.caution_centimes END;
      r.caution_from_lots := CASE WHEN app._notice_amount(e, 'caution_centimes') IS NOT NULL THEN false ELSE r.caution_from_lots END;
      r.estimate_centimes := CASE WHEN app._notice_amount(e, 'estimate_centimes') IS NOT NULL THEN app._notice_amount(e, 'estimate_centimes') ELSE r.estimate_centimes END;
      r.estimate_from_lots := CASE WHEN app._notice_amount(e, 'estimate_centimes') IS NOT NULL THEN false ELSE r.estimate_from_lots END;
      r.notice_type := coalesce(app._notice_plain(e, 'notice_type', 200), r.notice_type);
      r.activity_domains := coalesce(app._notice_plain(e, 'activity_domains', 2000), r.activity_domains);
      r.agrements := coalesce(app._notice_plain(e, 'agrements', 1000), r.agrements);
      r.meeting := coalesce(app._notice_plain(e, 'meeting', 500), r.meeting);
      r.variant := coalesce(CASE jsonb_typeof(e -> 'variant') WHEN 'boolean' THEN (e ->> 'variant')::boolean END, r.variant);
      r.opening_place := coalesce(app._notice_plain(e, 'opening_place', 500), r.opening_place);
      r.submission_address := coalesce(app._notice_plain(e, 'submission_address', 1000), r.submission_address);
      v_missing := ARRAY(SELECT m FROM unnest(r.missing_fields) m
                          WHERE NOT (m = 'object' AND r.object IS NOT NULL) AND NOT (m = 'place' AND r.place IS NOT NULL)
                            AND NOT (m = 'deadline' AND r.submission_deadline IS NOT NULL)
                            AND NOT (m = 'estimate' AND r.estimate_centimes IS NOT NULL)
                            AND NOT (m = 'caution' AND r.caution_centimes IS NOT NULL)
                            AND NOT (m = 'qualification' AND r.qualification_text IS NOT NULL)
                            AND NOT (m = 'site_visit' AND r.site_visit_at IS NOT NULL)
                            AND NOT (m = 'opening' AND r.opening_at IS NOT NULL));
      UPDATE public.tender_notices x
         SET object = r.object, place = r.place, qualification_text = r.qualification_text, submission_deadline = r.submission_deadline,
             site_visit_at = r.site_visit_at, opening_at = r.opening_at, caution_centimes = r.caution_centimes,
             caution_from_lots = r.caution_from_lots, estimate_centimes = r.estimate_centimes, estimate_from_lots = r.estimate_from_lots,
             notice_type = r.notice_type, activity_domains = r.activity_domains, agrements = r.agrements, meeting = r.meeting,
             variant = r.variant, opening_place = r.opening_place, submission_address = r.submission_address,
             missing_fields = v_missing, reread_at = now(), reread_stage = v_stage, reread_failed_at = NULL,
             parse_status = CASE
               WHEN r.reference IS NULL OR r.object IS NULL OR r.buyer_name IS NULL THEN 'illisible'
               WHEN r.procedure IS NULL OR r.place IS NULL OR r.submission_deadline IS NULL OR r.estimate_centimes IS NULL THEN 'partiel'
               ELSE 'ok' END
       WHERE x.id = r.id;
      -- the lots read again: each one updates its own row (never deleted, never added here)
      v_lots := app._notice_lots_valid(e -> 'lots');
      IF v_lots IS NOT NULL THEN
        FOR l IN SELECT y FROM jsonb_array_elements(v_lots) y LOOP
          UPDATE public.tender_notice_lots t
             SET object = coalesce(app._notice_plain(l, 'object', 1000), t.object),
                 qualification_text = coalesce(app._notice_plain(l, 'qualification_text', 2000), t.qualification_text),
                 agrements = coalesce(app._notice_plain(l, 'agrements', 2000), t.agrements),
                 estimate_centimes = coalesce(app._notice_amount(l, 'estimate_centimes'), t.estimate_centimes),
                 caution_centimes = coalesce(app._notice_amount(l, 'caution_centimes'), t.caution_centimes)
           WHERE t.notice_id = r.id AND t.lot_no = (l ->> 'lot_no')::integer;
        END LOOP;
      END IF;
      IF (SELECT to_jsonb(x) - 'reread_at' - 'reread_stage' - 'reread_failed_at' FROM public.tender_notices x WHERE x.id = r.id)
         IS DISTINCT FROM v_before - 'reread_at' - 'reread_stage' - 'reread_failed_at' THEN
        v_changed := v_changed + 1;
      END IF;
      v_done := v_done + 1;
    END LOOP;
    RETURN jsonb_build_object('reread', v_done, 'changed', v_changed);
  END
  $$;

ALTER FUNCTION app.notice_reread_due(integer) OWNER TO app_owner;
ALTER FUNCTION app.notice_import_reread(uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.notice_reread_due(integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.notice_import_reread(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.notice_reread_due(integer) TO app_notice_importer;
GRANT EXECUTE ON FUNCTION app.notice_import_reread(uuid, jsonb) TO app_notice_importer;

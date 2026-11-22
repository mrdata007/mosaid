-- 0507: the Marchés digests (M1 new recommended notices, M2 deadlines this week) print the readable buyer of a
-- notice (tender_notices.buyer_display_name, 0506: the part after the portal's code block) instead of the raw
-- portal text "MENESFC / DPK - …". app.mail_m1_data and app.mail_m2_data restated from 0406 (the construction_pack
-- gate of R2-T14-001 kept as it is); only the notice's buyer changes. Owner and grants are kept by CREATE OR REPLACE.
-- Tenders already hold the readable name since 0506.

CREATE OR REPLACE FUNCTION app.mail_m1_data(p_company uuid, p_user uuid, p_since timestamptz, p_limit integer) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_notices jsonb;
    v_alerts jsonb;
  BEGIN
    IF p_since IS NULL OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 25 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF NOT coalesce((SELECT c.construction_pack FROM public.companies c WHERE c.id = p_company), false)
       OR NOT app._mail_act_as_member(p_company, p_user)
       OR NOT app.has_permission('tenders.view') THEN
      PERFORM app._mail_act_end();
      RETURN jsonb_build_object('notices', '[]'::jsonb, 'alerts', '[]'::jsonb);
    END IF;
    -- The 100 most recent recommended notices (one call), those first seen after the cursor, best first.
    WITH top AS (
      SELECT n.id, n.reference, n.portal_ref, n.object, coalesce(n.buyer_display_name, n.buyer_name) AS buyer_name, n.submission_deadline, n.official_url, r.score
        FROM app.tender_recommendations('pour_vous', 'recent', NULL, false, false, NULL, 100, 0) r
        JOIN public.tender_notices n ON n.id = r.notice_id
       WHERE n.first_seen_at > p_since
       ORDER BY r.score DESC NULLS LAST, n.submission_deadline NULLS LAST, n.id
       LIMIT p_limit
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'reference', coalesce(top.reference, top.portal_ref), 'object', coalesce(top.object, ''), 'buyer', coalesce(top.buyer_name, ''),
             'deadline', to_char(app._casablanca_day(top.submission_deadline), 'YYYY-MM-DD'), 'score', top.score,
             'reasons', '[]'::jsonb, 'url', top.official_url)
             ORDER BY top.score DESC NULLS LAST, top.submission_deadline NULLS LAST, top.id), '[]'::jsonb)
      INTO v_notices
      FROM top;
    SELECT coalesce(jsonb_agg(jsonb_build_object('label', e ->> 'label', 'newCount', (e ->> 'newCount')::int)), '[]'::jsonb)
      INTO v_alerts
      FROM jsonb_array_elements(app.reco_alerts_list() -> 'alerts') e;
    PERFORM app._mail_act_end();
    RETURN jsonb_build_object('notices', v_notices, 'alerts', v_alerts);
  END
  $$;

CREATE OR REPLACE FUNCTION app.mail_m2_data(p_company uuid, p_user uuid, p_as_of date) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_from date;
    v jsonb;
  BEGIN
    IF p_as_of IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    v_from := date_trunc('week', p_as_of)::date;
    IF NOT coalesce((SELECT c.construction_pack FROM public.companies c WHERE c.id = p_company), false)
       OR NOT app._mail_act_as_member(p_company, p_user)
       OR NOT app.has_permission('tenders.view') THEN
      PERFORM app._mail_act_end();
      RETURN jsonb_build_object('items', '[]'::jsonb);
    END IF;
    WITH items AS (
      SELECT coalesce(n.reference, n.portal_ref) AS reference, coalesce(n.object, '') AS object, coalesce(n.buyer_display_name, n.buyer_name, '') AS buyer,
             app._casablanca_day(n.submission_deadline) AS deadline, n.official_url AS url
        FROM app.tender_recommendations('pour_vous', 'date_limite', NULL, false, true, NULL, 100, 0) r
        JOIN public.tender_notices n ON n.id = r.notice_id
       WHERE n.submission_deadline IS NOT NULL
         AND app._casablanca_day(n.submission_deadline) BETWEEN v_from AND v_from + 6
      UNION
      SELECT t.reference, t.object, t.buyer_name, app._casablanca_day(t.submission_deadline), coalesce(t.portal_url, '')
        FROM public.tenders t
       WHERE t.company_id = p_company AND t.stage IN ('repere', 'etude', 'preparation') AND t.submission_deadline IS NOT NULL
         AND app._casablanca_day(t.submission_deadline) BETWEEN v_from AND v_from + 6
    )
    SELECT jsonb_build_object('items', coalesce(jsonb_agg(jsonb_build_object(
             'reference', i.reference, 'object', i.object, 'buyer', i.buyer, 'deadline', to_char(i.deadline, 'YYYY-MM-DD'), 'url', i.url)
             ORDER BY i.deadline, i.reference), '[]'::jsonb))
      INTO v
      FROM items i;
    PERFORM app._mail_act_end();
    RETURN v;
  END
  $$;

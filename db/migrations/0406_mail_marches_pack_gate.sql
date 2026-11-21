-- 0406: gate Marchés e-mail digests and member preferences on companies.construction_pack (R2-T14-001).
--
-- 1. app.mail_prefs_get() (0202): hides marchesDigest and reports canMarches = false while
--    app.construction_pack_on() is false; rows in mail_member_prefs are preserved (0175).
-- 2. app.mail_prefs_set(jsonb) (0202): enabling marchesDigest while NOT app.construction_pack_on()
--    raises 'pack_off'. Disabling marchesDigest or updating ownerSummary remains allowed.
-- 3. app.mail_members(uuid) (0204): returns no rows when companies.construction_pack is false.
-- 4. app.mail_m1_data(uuid, uuid, timestamptz, integer) (0204): returns empty {notices, alerts} when
--    companies.construction_pack is false.
-- 5. app.mail_m2_data(uuid, uuid, date) (0204): returns empty {items} when companies.construction_pack
--    is false.
--
-- Error codes: forbidden_role, not_member, invalid_input, pack_off.

CREATE OR REPLACE FUNCTION app.mail_prefs_get() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    p public.mail_member_prefs%ROWTYPE;
    v_pack boolean;
  BEGIN
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    v_pack := app.construction_pack_on();
    SELECT * INTO p FROM public.mail_member_prefs WHERE company_id = c AND user_id = app.current_user_id();
    RETURN jsonb_build_object(
      'marchesDigest', coalesce(p.marches_digest, false) AND v_pack,
      'ownerSummary', coalesce(p.owner_summary, false),
      'canMarches', app.has_permission('tenders.view') AND v_pack,
      'isOwner', app.is_owner());
  END
  $$;

CREATE OR REPLACE FUNCTION app.mail_prefs_set(p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    u uuid := app.current_user_id();
    k text;
  BEGIN
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    FOR k IN SELECT jsonb_object_keys(p_fields) LOOP
      IF k NOT IN ('marchesDigest', 'ownerSummary') OR jsonb_typeof(p_fields -> k) <> 'boolean' THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
    END LOOP;
    IF coalesce((p_fields ->> 'marchesDigest')::boolean, false) THEN
      IF NOT app.construction_pack_on() THEN
        RAISE EXCEPTION 'pack_off';
      END IF;
      IF NOT app.has_permission('tenders.view') THEN
        RAISE EXCEPTION 'forbidden_role';
      END IF;
    END IF;
    IF coalesce((p_fields ->> 'ownerSummary')::boolean, false) AND NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    INSERT INTO public.mail_member_prefs (company_id, user_id) VALUES (c, u) ON CONFLICT (company_id, user_id) DO NOTHING;
    UPDATE public.mail_member_prefs p
       SET marches_digest = coalesce((p_fields ->> 'marchesDigest')::boolean, p.marches_digest),
           owner_summary = coalesce((p_fields ->> 'ownerSummary')::boolean, p.owner_summary)
     WHERE p.company_id = c AND p.user_id = u;
  END
  $$;

CREATE OR REPLACE FUNCTION app.mail_members(p_company uuid) RETURNS TABLE (user_id uuid, name text, address text, last_m1_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r record;
  BEGIN
    IF NOT coalesce((SELECT c.construction_pack FROM public.companies c WHERE c.id = p_company), false) THEN
      RETURN;
    END IF;
    FOR r IN
      SELECT p.user_id, u.display_name, cr.email, p.last_m1_at
        FROM public.mail_member_prefs p
        JOIN public.users u ON u.id = p.user_id
        JOIN auth.credentials cr ON cr.user_id = p.user_id
       WHERE p.company_id = p_company AND p.marches_digest AND cr.email IS NOT NULL AND cr.email_verified_at IS NOT NULL
       ORDER BY p.user_id
    LOOP
      IF app._mail_act_as_member(p_company, r.user_id) AND app.has_permission('tenders.view') THEN
        user_id := r.user_id;
        name := r.display_name;
        address := r.email;
        last_m1_at := r.last_m1_at;
        RETURN NEXT;
      END IF;
    END LOOP;
    PERFORM app._mail_act_end();
  END
  $$;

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
      SELECT n.id, n.reference, n.portal_ref, n.object, n.buyer_name, n.submission_deadline, n.official_url, r.score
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
      SELECT coalesce(n.reference, n.portal_ref) AS reference, coalesce(n.object, '') AS object, coalesce(n.buyer_name, '') AS buyer,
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

ALTER FUNCTION app.mail_prefs_get() OWNER TO app_owner;
ALTER FUNCTION app.mail_prefs_set(jsonb) OWNER TO app_owner;
ALTER FUNCTION app.mail_members(uuid) OWNER TO app_owner;
ALTER FUNCTION app.mail_m1_data(uuid, uuid, timestamptz, integer) OWNER TO app_owner;
ALTER FUNCTION app.mail_m2_data(uuid, uuid, date) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.mail_prefs_get(), app.mail_prefs_set(jsonb), app.mail_members(uuid),
  app.mail_m1_data(uuid, uuid, timestamptz, integer), app.mail_m2_data(uuid, uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mail_prefs_get(), app.mail_prefs_set(jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.mail_members(uuid), app.mail_m1_data(uuid, uuid, timestamptz, integer),
  app.mail_m2_data(uuid, uuid, date) TO app_mailer;

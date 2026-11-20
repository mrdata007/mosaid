-- 0204: automatic e-mails, part 4 (design docs/superpowers/specs/2026-11-20-email-notifications-design.md
-- §2 M1 / M2): the Marchés digests read by the send-notifications job, and the outbox purge.
-- REVIEW STOP: per-person reads outside a session.
--
-- The scoring is never computed again here: the digests call app.tender_recommendations (0180) and
-- app.reco_alerts_list (0182) AS THE RECIPIENT (app._mail_act_as_member sets app.user_id / app.company_id
-- for the transaction, like a session; app._mail_act_end clears them), so the person gets exactly what
-- their Recommandés screen and their own saved searches show, under their own rights.
--
-- 1. app.mail_members(company): members who turned the Marchés digest on, hold tenders.view (checked AS
--    them, by app.has_permission) and have a VERIFIED e-mail (auth.credentials, 0156).
-- 2. app.mail_m1_data(company, user, since, limit): {notices, alerts}. notices = the person's recommended
--    notices (scope pour_vous) FIRST SEEN after `since` (their own cursor), best score first, at most
--    `limit` (1 … 25); alerts = their saved searches with their new counts.
-- 3. app.mail_m2_data(company, user, as_of): {items}: recommended notices due this week, and the company's
--    followed tenders (stage repere / etude / preparation) whose deadline falls in the ISO week of as_of.
-- 4. app.mail_set_m1_cursor(company, user, at): the person's last Marchés digest time.
-- 5. app.mail_purge(dry_run): outbox rows older than 12 months (deleted unless dry run); the count.
-- 6. app.mail_queued(company, kind): rows to send again on the next days of their period: held back by
--    the daily cap, or refused by the provider with attempts left (QA 3).
-- EXECUTE: app_mailer only.

CREATE FUNCTION app._mail_act_as_member(p_company uuid, p_user uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.memberships m JOIN public.users u ON u.id = m.user_id
                    WHERE m.company_id = p_company AND m.user_id = p_user AND m.active AND u.active AND NOT u.is_shop_account) THEN
      RETURN false;
    END IF;
    PERFORM set_config('app.user_id', p_user::text, true);
    PERFORM set_config('app.company_id', p_company::text, true);
    PERFORM set_config('app.device_id', '', true);
    RETURN true;
  END
  $$;

CREATE FUNCTION app.mail_members(p_company uuid) RETURNS TABLE (user_id uuid, name text, address text, last_m1_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r record;
  BEGIN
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

CREATE FUNCTION app.mail_m1_data(p_company uuid, p_user uuid, p_since timestamptz, p_limit integer) RETURNS jsonb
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
    IF NOT app._mail_act_as_member(p_company, p_user) OR NOT app.has_permission('tenders.view') THEN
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

CREATE FUNCTION app.mail_m2_data(p_company uuid, p_user uuid, p_as_of date) RETURNS jsonb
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
    IF NOT app._mail_act_as_member(p_company, p_user) OR NOT app.has_permission('tenders.view') THEN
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

CREATE FUNCTION app.mail_set_m1_cursor(p_company uuid, p_user uuid, p_at timestamptz) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    UPDATE public.mail_member_prefs SET last_m1_at = p_at WHERE company_id = p_company AND user_id = p_user
  $$;

-- The cap catch-up: e-mails held back by the daily cap stay 'queued'; on the following days of the same
-- period the job sends them (and only them) for the weekly / monthly kinds.
CREATE FUNCTION app.mail_queued(p_company uuid, p_kind text) RETURNS TABLE (recipient_id uuid, period_key text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT x.recipient_id, x.period_key FROM public.mail_outbox x
     WHERE x.company_id = p_company AND x.kind = p_kind
       AND (x.status = 'queued' OR (x.status = 'failed' AND x.attempts < 3))
     ORDER BY x.created_at, x.id
  $$;

CREATE FUNCTION app.mail_purge(p_dry_run boolean) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    n integer;
  BEGIN
    IF p_dry_run THEN
      SELECT count(*) INTO n FROM public.mail_outbox WHERE created_at < now() - interval '12 months';
    ELSE
      DELETE FROM public.mail_outbox WHERE created_at < now() - interval '12 months';
      GET DIAGNOSTICS n = ROW_COUNT;
    END IF;
    RETURN n;
  END
  $$;

ALTER FUNCTION app._mail_act_as_member(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.mail_members(uuid) OWNER TO app_owner;
ALTER FUNCTION app.mail_m1_data(uuid, uuid, timestamptz, integer) OWNER TO app_owner;
ALTER FUNCTION app.mail_m2_data(uuid, uuid, date) OWNER TO app_owner;
ALTER FUNCTION app.mail_set_m1_cursor(uuid, uuid, timestamptz) OWNER TO app_owner;
ALTER FUNCTION app.mail_purge(boolean) OWNER TO app_owner;
ALTER FUNCTION app.mail_queued(uuid, text) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._mail_act_as_member(uuid, uuid), app.mail_members(uuid), app.mail_m1_data(uuid, uuid, timestamptz, integer),
  app.mail_m2_data(uuid, uuid, date), app.mail_set_m1_cursor(uuid, uuid, timestamptz), app.mail_purge(boolean), app.mail_queued(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mail_members(uuid), app.mail_m1_data(uuid, uuid, timestamptz, integer), app.mail_m2_data(uuid, uuid, date),
  app.mail_set_m1_cursor(uuid, uuid, timestamptz), app.mail_purge(boolean), app.mail_queued(uuid, text) TO app_mailer;

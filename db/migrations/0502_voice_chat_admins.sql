-- 0502: "Parler à Said" for the owner AND for admins. An admin is the owner, or a member whose role
-- holds users.manage (the template 'admin' holds it; same rule as the account admin ops of 0039).
-- Everyone else still gets forbidden_role. The shop account and shop / connector devices stay refused.
--
-- 1. app.set_company_voice_chat (the company switch): owner or users.manage (was owner only).
-- 2. app.voice_chat_begin: owner or users.manage (was owner only).
-- 3. app.voice_chat_status: is_owner now means "may use voice chat" (owner or users.manage); the web
--    reads it as the right to show the button and the switch. The column keeps its name.
-- 4. auth.voice_chat_alive (the 10 s re-check): the same rule, read from the user's current role, so a
--    role removed mid-conversation ends it ('forbidden_role').
-- The spend limits stay per company, unchanged. The tools run with the caller's own rights (0225).

-- The caller may use voice chat: owner, or an active role holding users.manage (false through a connector).
CREATE FUNCTION app._voice_chat_allowed() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.is_owner() OR app.has_permission('users.manage')
  $$;
ALTER FUNCTION app._voice_chat_allowed() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._voice_chat_allowed() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._voice_chat_allowed() TO app_user;

CREATE OR REPLACE FUNCTION app.set_company_voice_chat(p_on boolean, p_notice text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF NOT app._voice_chat_allowed() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_on IS NULL OR (p_on AND (p_notice IS NULL OR p_notice !~ '^[a-z0-9._-]{1,32}$')) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_on THEN
      UPDATE public.companies
         SET voice_chat = true, voice_chat_notice = p_notice, voice_chat_at = now(), voice_chat_by = app.current_user_id()
       WHERE id = v_company AND (NOT voice_chat OR voice_chat_notice IS DISTINCT FROM p_notice);
    ELSE
      UPDATE public.companies SET voice_chat = false, voice_chat_at = now(), voice_chat_by = app.current_user_id()
       WHERE id = v_company AND voice_chat;
    END IF;
  END
  $$;

CREATE OR REPLACE FUNCTION app.voice_chat_begin(p_model text, p_session_seconds integer, p_day_minutes integer, p_month_minutes integer)
  RETURNS TABLE (session_id uuid, max_seconds integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid;
    u uuid := app.current_user_id();
    d uuid := app.current_device_id();
    v_access text;
    v_month_left integer;
    v_day_left integer;
    v_max integer;
    v uuid;
  BEGIN
    PERFORM app.require_member();
    c := app.current_company_id();
    IF p_model IS NULL OR length(p_model) NOT BETWEEN 1 AND 100
       OR p_session_seconds IS NULL OR p_session_seconds NOT BETWEEN 10 AND 540
       OR p_day_minutes IS NULL OR p_day_minutes NOT BETWEEN 1 AND 1440
       OR p_month_minutes IS NULL OR p_month_minutes NOT BETWEEN 1 AND 44640 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM app._ai_live_cost_micro(p_model, 0, 0, 0, 0); -- an unpriced model -> invalid_input
    -- Owner or admin (users.manage; false through a connector), never the shop account nor a shared device.
    IF NOT app._voice_chat_allowed()
       OR EXISTS (SELECT 1 FROM public.users x WHERE x.id = u AND x.is_shop_account)
       OR EXISTS (SELECT 1 FROM public.enrolled_devices x WHERE x.id = d AND x.kind IN ('shop', 'connector')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    -- We do not spend on an unpaid account (the API's plan gate refuses it first).
    SELECT p.access INTO v_access FROM app.plan_status() p;
    IF v_access = 'read_only' THEN
      RAISE EXCEPTION 'account_read_only';
    ELSIF v_access IS DISTINCT FROM 'full' THEN
      RAISE EXCEPTION 'account_blocked';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.companies x WHERE x.id = c AND x.voice_chat) THEN
      RAISE EXCEPTION 'voice_chat_off';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('ai_budget:' || c::text, 0));
    PERFORM app._voice_chat_dead(c);
    IF EXISTS (SELECT 1 FROM public.voice_chat_sessions s WHERE s.company_id = c AND s.ended_at IS NULL) THEN
      RAISE EXCEPTION 'voice_chat_busy';
    END IF;
    v_month_left := p_month_minutes * 60 - app._voice_chat_used(c, app._ai_month_start());
    v_day_left := p_day_minutes * 60 - app._voice_chat_used(c, app._voice_chat_day_start());
    v_max := least(p_session_seconds, v_month_left, v_day_left);
    IF v_max < 10 THEN
      RAISE EXCEPTION 'voice_minutes_reached';
    END IF;
    PERFORM app._ai_budget_reserve('voice_chat', p_model);
    INSERT INTO public.voice_chat_sessions (company_id, user_id, device_id, model, max_seconds)
    VALUES (c, u, d, p_model, v_max)
    RETURNING id INTO v;
    RETURN QUERY SELECT v, v_max;
  END
  $$;

CREATE OR REPLACE FUNCTION app.voice_chat_status(p_model text, p_day_minutes integer, p_month_minutes integer)
  RETURNS TABLE (enabled boolean, is_owner boolean, month_seconds_left integer, day_seconds_left integer, busy boolean,
                 budget_blocked boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
  BEGIN
    PERFORM app.require_member();
    c := app.current_company_id();
    IF p_model IS NULL OR length(p_model) NOT BETWEEN 1 AND 100
       OR p_day_minutes IS NULL OR p_day_minutes NOT BETWEEN 1 AND 1440
       OR p_month_minutes IS NULL OR p_month_minutes NOT BETWEEN 1 AND 44640 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      SELECT x.voice_chat,
             app._voice_chat_allowed(),
             greatest(0, p_month_minutes * 60 - app._voice_chat_used(c, app._ai_month_start())),
             greatest(0, p_day_minutes * 60 - app._voice_chat_used(c, app._voice_chat_day_start())),
             EXISTS (SELECT 1 FROM public.voice_chat_sessions s
                      WHERE s.company_id = c AND s.ended_at IS NULL AND s.started_at >= now() - interval '10 minutes'),
             app._ai_committed(c) + app._ai_worst_case('voice_chat', p_model) > app._ai_limit(c)
        FROM public.companies x WHERE x.id = c;
  END
  $$;

CREATE OR REPLACE FUNCTION auth.voice_chat_alive(p_token_hash text, p_session uuid)
  RETURNS TABLE (state text, company_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c record;
    s public.voice_chat_sessions%ROWTYPE;
  BEGIN
    IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' OR p_session IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO c FROM auth.session_context(p_token_hash) x;
    IF NOT FOUND OR c.is_shop THEN
      RETURN QUERY SELECT 'session_invalid'::text, NULL::uuid;
      RETURN;
    END IF;
    SELECT * INTO s FROM public.voice_chat_sessions x
     WHERE x.id = p_session AND x.company_id = c.company_id AND x.user_id = c.user_id
       AND (x.device_id IS NULL OR x.device_id = c.device_id) AND x.ended_at IS NULL;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'ended'::text, NULL::uuid;
      RETURN;
    END IF;
    -- Owner, or an active role holding users.manage (the owner role holds every code and has no rows).
    IF NOT EXISTS (SELECT 1 FROM public.memberships m
                     JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
                    WHERE m.company_id = c.company_id AND m.user_id = c.user_id AND m.active AND r.active
                      AND (r.is_owner OR EXISTS (SELECT 1 FROM public.role_permissions rp
                                                  WHERE rp.company_id = r.company_id AND rp.role_id = r.id
                                                    AND rp.permission_code = 'users.manage')))
       OR EXISTS (SELECT 1 FROM public.enrolled_devices d WHERE d.id = c.device_id AND d.kind IN ('shop', 'connector')) THEN
      RETURN QUERY SELECT 'forbidden_role'::text, c.company_id;
      RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.companies co WHERE co.id = c.company_id AND co.voice_chat) THEN
      RETURN QUERY SELECT 'voice_chat_off'::text, c.company_id;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'ok'::text, c.company_id;
  END
  $$;

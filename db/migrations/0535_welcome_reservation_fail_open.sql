-- Keep human login available if the optional welcome reservation reaches statement_timeout.
CREATE OR REPLACE FUNCTION auth.finish_login(p_secret_hash text, p_ok boolean, p_token_hash text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    d record;
    v_id uuid;
  BEGIN
    SELECT * INTO d FROM auth._personal_device(p_secret_hash);
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    IF EXISTS (SELECT 1 FROM auth.device_secrets ds WHERE ds.device_id = d.device_id AND ds.must_setup) THEN
      RETURN NULL;
    END IF;
    IF NOT auth._finish_attempt(d.user_id, d.company_id, d.device_id, p_ok) THEN
      RETURN NULL;
    END IF;
    IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at, pin_verified_at)
      VALUES (p_token_hash, d.user_id, d.company_id, d.device_id, now() + interval '12 hours', now())
      RETURNING id INTO v_id;
    UPDATE auth.device_secrets ds SET confirm_until = NULL WHERE ds.device_id = d.device_id AND ds.confirm_until IS NOT NULL;
    IF FOUND THEN
      PERFORM auth._notify_admins(d.company_id, d.user_id, 'new_browser', NULL);
      INSERT INTO auth.account_notices (company_id, user_id, kind, subject_user_id) VALUES (d.company_id, d.user_id, 'new_browser', d.user_id);
    END IF;
    BEGIN
      PERFORM auth._reserve_welcome(d.user_id, v_id);
    EXCEPTION WHEN OTHERS OR query_canceled THEN
      -- PostgreSQL excludes query_canceled from OTHERS. Keep the issued session and its history.
      NULL;
    END;
    RETURN v_id;
  END
  $$;

CREATE OR REPLACE FUNCTION auth.finish_face_login(p_secret_hash text, p_user uuid, p_ok boolean, p_token_hash text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    d record;
    v_id uuid;
  BEGIN
    SELECT * INTO d FROM auth._shared_device(p_secret_hash);
    IF NOT FOUND OR p_user IS NULL OR auth._shared_person(d.company_id, p_user) IS NULL THEN
      RETURN NULL;
    END IF;
    IF NOT auth._finish_attempt(p_user, d.company_id, d.device_id, p_ok) THEN
      RETURN NULL;
    END IF;
    IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- One person at a time on a shared device.
    UPDATE auth.sessions s SET revoked_at = now()
     WHERE s.device_id = d.device_id AND s.shared AND s.revoked_at IS NULL;
    INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at, pin_verified_at, shared)
      VALUES (p_token_hash, p_user, d.company_id, d.device_id, now() + interval '30 minutes', now(), true)
      RETURNING id INTO v_id;
    BEGIN
      PERFORM auth._reserve_welcome(p_user, v_id);
    EXCEPTION WHEN OTHERS OR query_canceled THEN
      -- PostgreSQL excludes query_canceled from OTHERS. Keep the issued session and its history.
      NULL;
    END;
    RETURN v_id;
  END
  $$;

-- Resolve browser state and the device-bound session in one pass (0193's state rules).
CREATE FUNCTION auth._web_session_context(p_secret_hash text, p_token_hash text)
  RETURNS TABLE (state text, display_name text, shared boolean, user_id uuid, company_id uuid, is_shop boolean)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, pg_temp
  AS $$
    WITH browser AS (
      SELECT d.device_id, u.display_name, ds.must_setup,
             ds.may_set_pin AND ds.may_set_pin_until > now() AS needs_pin, false AS is_shared
        FROM auth._personal_device(p_secret_hash) d
        JOIN auth.device_secrets ds ON ds.device_id = d.device_id
        JOIN public.users u ON u.id = d.user_id
      UNION ALL
      SELECT d.device_id, u.display_name, false, false, true
        FROM auth._shared_device(p_secret_hash) d
        JOIN public.users u ON u.id = d.shop_user_id
    ),
    live_session AS MATERIALIZED (
      SELECT s.user_id, s.company_id, s.device_id, s.is_shop
        FROM auth.session_context(p_token_hash) s
       WHERE p_token_hash IS NOT NULL
    )
    SELECT CASE
             WHEN b.must_setup THEN 'needs_setup'
             WHEN b.needs_pin THEN 'needs_pin'
             WHEN s.user_id IS NOT NULL THEN 'signed_in'
             WHEN b.is_shared THEN 'shared'
             ELSE 'signed_out'
           END,
           coalesce(person.display_name, b.display_name),
           b.is_shared AND s.user_id IS NOT NULL,
           s.user_id, s.company_id, s.is_shop
      FROM browser b
      LEFT JOIN live_session s ON s.device_id = b.device_id
                              AND NOT b.must_setup AND b.needs_pin IS NOT TRUE
                              AND (NOT b.is_shared OR NOT s.is_shop)
      LEFT JOIN public.users person ON b.is_shared AND person.id = s.user_id
  $$;
ALTER FUNCTION auth._web_session_context(text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth._web_session_context(text, text) FROM PUBLIC;

-- Keep the two-column interface used by older API versions.
CREATE OR REPLACE FUNCTION auth.web_state(p_secret_hash text, p_token_hash text)
  RETURNS TABLE (state text, display_name text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT b.state, b.display_name FROM auth._web_session_context(p_secret_hash, p_token_hash) b
  $$;

-- Check the verified session's reservation before reading any role metadata.
CREATE FUNCTION auth._pending_welcome_role_for_session(p_user_id uuid, p_company_id uuid, p_token_hash text)
  RETURNS text
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
  SET lock_timeout = '1ms'
  AS $$
  DECLARE
    first_session uuid;
  BEGIN
    LOCK TABLE auth.welcome_reservations IN ACCESS SHARE MODE NOWAIT;
    SELECT r.first_session_id INTO first_session
      FROM auth.welcome_reservations r
     WHERE r.user_id = p_user_id AND r.welcomed_at IS NULL;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.id = first_session AND s.token_hash = p_token_hash) THEN
      RETURN NULL;
    END IF;

    RETURN (
      SELECT CASE
               WHEN cr.is_owner THEN 'owner'
               WHEN cr.template_key IN ('worker', 'production') THEN 'workshop'
               ELSE 'other'
             END
        FROM public.memberships m
        JOIN public.company_roles cr ON cr.id = m.role_id AND cr.company_id = m.company_id
       WHERE m.user_id = p_user_id AND m.company_id = p_company_id
    );
  END
  $$;
ALTER FUNCTION auth._pending_welcome_role_for_session(uuid, uuid, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth._pending_welcome_role_for_session(uuid, uuid, text) FROM PUBLIC;

CREATE FUNCTION auth.web_session(p_secret_hash text, p_token_hash text)
  RETURNS TABLE (state text, display_name text, shared boolean, company_id uuid, welcome_role text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  DECLARE
    ctx record;
  BEGIN
    SELECT * INTO ctx
      FROM auth._web_session_context(p_secret_hash, p_token_hash) b;
    IF NOT FOUND THEN
      RETURN;
    END IF;

    state := ctx.state;
    display_name := ctx.display_name;
    shared := ctx.shared;
    company_id := ctx.company_id;
    IF state = 'signed_in' AND NOT ctx.is_shop THEN
      BEGIN
        welcome_role := auth._pending_welcome_role_for_session(ctx.user_id, company_id, p_token_hash);
      EXCEPTION WHEN OTHERS OR query_canceled THEN
        -- Also covers mixed schemas where the optional helper is absent.
        NULL;
      END;
    END IF;
    RETURN NEXT;
  END
  $$;
ALTER FUNCTION auth.web_session(text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.web_session(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.web_session(text, text) TO app_auth;

-- Keep the native hint entry point for older APIs; both paths classify the same reservation.
CREATE OR REPLACE FUNCTION auth.pending_welcome_role(p_token_hash text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  SET lock_timeout = '1ms'
  AS $$
  BEGIN
    RETURN (
      SELECT auth._pending_welcome_role_for_session(c.user_id, c.company_id, p_token_hash)
        FROM auth.session_context(p_token_hash) c
       WHERE NOT c.is_shop
    );
  EXCEPTION WHEN OTHERS OR query_canceled THEN
    RETURN NULL;
  END
  $$;

-- Invite the native client to claim in the same call that issues its session. If the
-- optional hint fails, the exception subtransaction leaves the issued session intact.
CREATE FUNCTION auth.finish_login_with_welcome(p_secret_hash text, p_ok boolean, p_token_hash text)
  RETURNS TABLE (id uuid, welcome_pending boolean)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
  AS $$
  BEGIN
    id := auth.finish_login(p_secret_hash, p_ok, p_token_hash);
    welcome_pending := false;
    IF id IS NOT NULL THEN
      BEGIN
        welcome_pending := auth.pending_welcome_role(p_token_hash) IS NOT NULL;
      EXCEPTION WHEN OTHERS OR query_canceled THEN
        NULL;
      END;
    END IF;
    RETURN NEXT;
  END
  $$;
ALTER FUNCTION auth.finish_login_with_welcome(text, boolean, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.finish_login_with_welcome(text, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.finish_login_with_welcome(text, boolean, text) TO app_auth;

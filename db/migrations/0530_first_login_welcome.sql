-- First-login welcome. Backfill and install the two human issuers atomically.
-- An issuer already holding the session write lock completes before the backfill.
LOCK TABLE auth.sessions IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE auth.welcome_reservations (
  user_id uuid PRIMARY KEY,
  first_session_id uuid,
  welcomed_at timestamptz,
  CHECK (first_session_id IS NOT NULL OR welcomed_at IS NOT NULL)
);
ALTER TABLE auth.welcome_reservations OWNER TO app_owner;

-- Deliberately retain markers independently of session and membership lifetime.
-- Personal PIN logins and named shared logins both belong to a human user.
INSERT INTO auth.welcome_reservations (user_id, welcomed_at)
SELECT DISTINCT s.user_id, now()
  FROM auth.sessions s
  JOIN public.users u ON u.id = s.user_id
 WHERE NOT u.is_shop_account;

CREATE FUNCTION auth._reserve_welcome(p_user uuid, p_session uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, pg_temp
  AS $$
  BEGIN
    -- Both human issuers already hold this user's credential lock. The sessions_user_idx
    -- bounds the history check across companies. Expired and revoked sessions still count.
    -- Before adding session pruning, preserve this evidence for any first session whose
    -- optional reservation failed, or otherwise suppress eligibility with uncertain history.
    IF EXISTS (SELECT 1 FROM auth.sessions s WHERE s.user_id = p_user AND s.id <> p_session) THEN
      RETURN;
    END IF;
    LOCK TABLE auth.welcome_reservations IN ROW EXCLUSIVE MODE NOWAIT;
    IF NOT EXISTS (SELECT 1 FROM auth.welcome_reservations r WHERE r.user_id = p_user) THEN
      INSERT INTO auth.welcome_reservations (user_id, first_session_id) VALUES (p_user, p_session)
        ON CONFLICT (user_id) DO NOTHING;
    END IF;
  END
  $$;
ALTER FUNCTION auth._reserve_welcome(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth._reserve_welcome(uuid, uuid) FROM PUBLIC;

CREATE FUNCTION auth.pending_welcome_role(p_token_hash text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
  BEGIN
    LOCK TABLE auth.welcome_reservations IN ACCESS SHARE MODE NOWAIT;
    RETURN (
      SELECT CASE
               WHEN cr.is_owner THEN 'owner'
               WHEN cr.template_key IN ('worker', 'production') THEN 'workshop'
               ELSE 'other'
             END
        FROM auth.session_context(p_token_hash) c
        JOIN auth.sessions s ON s.token_hash = p_token_hash AND s.user_id = c.user_id
        JOIN auth.welcome_reservations r ON r.user_id = c.user_id AND r.first_session_id = s.id
        JOIN public.memberships m ON m.user_id = c.user_id AND m.company_id = c.company_id
        JOIN public.company_roles cr ON cr.id = m.role_id AND cr.company_id = m.company_id
       WHERE NOT c.is_shop AND r.welcomed_at IS NULL
    );
  EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
  END
  $$;
ALTER FUNCTION auth.pending_welcome_role(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.pending_welcome_role(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.pending_welcome_role(text) TO app_auth;

-- The executor supplies the hash from the authenticated customer-session resolver.
-- The database resolves the live session again and binds it to the caller context.
CREATE FUNCTION app.claim_welcome(p_token_hash text) RETURNS boolean
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    WITH claimed AS (
      UPDATE auth.welcome_reservations r SET welcomed_at = now()
        FROM auth.session_context(p_token_hash) c
        JOIN auth.sessions s ON s.token_hash = p_token_hash AND s.user_id = c.user_id
       WHERE c.user_id = app.current_user_id()
         AND c.company_id = app.current_company_id()
         AND c.device_id = app.current_device_id()
         AND NOT c.is_shop
         AND r.user_id = c.user_id AND r.first_session_id = s.id AND r.welcomed_at IS NULL
      RETURNING 1
    )
    SELECT EXISTS (SELECT 1 FROM claimed)
  $$;
ALTER FUNCTION app.claim_welcome(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.claim_welcome(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.claim_welcome(text) TO app_user;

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
    EXCEPTION WHEN OTHERS THEN
      -- Keep the issued session. Its retained row prevents a later welcome reservation.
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
    EXCEPTION WHEN OTHERS THEN
      -- Keep the issued session. Its retained row prevents a later welcome reservation.
      NULL;
    END;
    RETURN v_id;
  END
  $$;

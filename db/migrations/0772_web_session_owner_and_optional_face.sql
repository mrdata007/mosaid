-- 0772 (Block B4 + B7):
--   B4: auth.web_device_is_owner(text) reports whether the remembered personal web device belongs to
--       an active company owner, so the PIN screen shows the owner recovery link only to owners and
--       "Code oublié ? Demandez au propriétaire." to staff.
--   B7: Make face photo optional on app.create_member (restated from 0421_plan_login_limit.sql:5-52)
--       and let members without a face photo appear on shared device tiles (with NULL face_file_id ->
--       initials) and sign in on a shared device (restated from 0155_face_login.sql:108-187, finish_face_login from 0535, admin exclusion from 0156).

-- ---------------------------------------------------------------------------------------------
-- 1. B4: owner flag for the remembered personal device on GET /v1/web/session
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION auth.web_device_is_owner(p_secret_hash text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT coalesce((
      SELECT r.is_owner AND r.active
        FROM auth.device_secrets ds
        JOIN public.enrolled_devices d ON d.id = ds.device_id
        JOIN public.users u ON u.id = d.user_id
        JOIN public.memberships m ON m.company_id = d.company_id AND m.user_id = d.user_id
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
       WHERE ds.secret_hash = p_secret_hash
         AND NOT ds.is_shop
         AND d.revoked_at IS NULL
         AND d.user_id IS NOT NULL
         AND u.active AND NOT u.is_shop_account
         AND m.active
       LIMIT 1
    ), false)
  $$;

ALTER FUNCTION auth.web_device_is_owner(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.web_device_is_owner(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.web_device_is_owner(text) TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- 2. B7: optional face photo in app.create_member
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.create_member(
  p_display_name text,
  p_phone_e164 text,
  p_role_id uuid,
  p_face_photo_path text DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
    v_name text := btrim(p_display_name);
    v_face text := nullif(btrim(p_face_photo_path), '');
    v_max_logins integer;
    v_id uuid;
  BEGIN
    IF v_name IS NULL OR v_name = '' OR length(v_name) > 80
       OR p_phone_e164 IS NULL OR p_phone_e164 !~ '^\+[1-9][0-9]{7,14}$'
       OR (v_face IS NOT NULL AND length(v_face) > 300) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.company_roles r WHERE r.company_id = v_company AND r.id = p_role_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT app._covers_role(v_company, p_role_id) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    -- Serialize login creation against the company's plan cap.
    SELECT t.max_logins INTO v_max_logins
      FROM public.companies c
      JOIN public.plan_tiers t ON t.code = c.plan_tier
     WHERE c.id = v_company
       FOR UPDATE OF c;
    IF app._plan_active_logins(v_company) >= v_max_logins THEN
      RAISE EXCEPTION 'login_limit_reached';
    END IF;
    IF EXISTS (SELECT 1 FROM auth.credentials c WHERE c.phone_e164 = p_phone_e164) THEN
      RAISE EXCEPTION 'phone_taken';
    END IF;
    INSERT INTO public.users (display_name, face_photo_path)
      VALUES (v_name, CASE WHEN v_face IS NULL THEN NULL ELSE app._photo_ref(v_face, true) END)
      RETURNING id INTO v_id;
    INSERT INTO public.memberships (company_id, user_id, role_id) VALUES (v_company, v_id, p_role_id);
    BEGIN
      INSERT INTO auth.credentials (user_id, phone_e164) VALUES (v_id, p_phone_e164);
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'phone_taken';
    END;
    PERFORM auth._event_by(v_company, v_id, NULL, 'member_created', p_role_id);
    RETURN v_id;
  END
  $$;

ALTER FUNCTION app.create_member(text, text, uuid, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.create_member(text, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_member(text, text, uuid, text) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. B7: shared device tiles & login allow members without a face photo (shown as initials)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION auth._shared_person_eligible(p_company uuid, p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1
        FROM public.users u
        JOIN public.memberships m ON m.user_id = u.id AND m.company_id = p_company
        JOIN auth.credentials c ON c.user_id = u.id
       WHERE u.id = p_user
         AND u.active AND NOT u.is_shop_account
         AND m.active
         AND c.pin_hash IS NOT NULL
         -- 0156: owners and admins never sign in on a shared device (their own phone or browser only).
         AND NOT auth._is_admin_anywhere(u.id)
    )
  $$;

ALTER FUNCTION auth._shared_person_eligible(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth._shared_person_eligible(uuid, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION auth.face_tiles(p_secret_hash text)
  RETURNS TABLE (user_id uuid, display_name text, face_file_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT u.id, u.display_name, auth._face_file_of(u.id, d.company_id)
      FROM auth._shared_device(p_secret_hash) d
      JOIN public.memberships m ON m.company_id = d.company_id AND m.active
      JOIN public.users u ON u.id = m.user_id
     WHERE auth._shared_person_eligible(d.company_id, u.id)
     ORDER BY lower(u.display_name), u.id
     LIMIT 300
  $$;

CREATE OR REPLACE FUNCTION auth.begin_face_login(p_secret_hash text, p_user uuid)
  RETURNS TABLE (user_id uuid, pin_hash text, pin_salt text, locked boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    d record;
    c auth.credentials;
  BEGIN
    SELECT * INTO d FROM auth._shared_device(p_secret_hash);
    IF NOT FOUND OR p_user IS NULL OR NOT auth._shared_person_eligible(d.company_id, p_user) THEN
      RETURN;
    END IF;
    c := auth._count_attempt(p_user, d.company_id, d.device_id);
    IF c.user_id IS NULL THEN
      RETURN;
    END IF;
    RETURN QUERY SELECT c.user_id, c.pin_hash, c.pin_salt, c.locked_at IS NOT NULL;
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
    IF NOT FOUND OR p_user IS NULL OR NOT auth._shared_person_eligible(d.company_id, p_user) THEN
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
    -- 0535: keep the first-login welcome reservation (fail-open).
    BEGIN
      PERFORM auth._reserve_welcome(p_user, v_id);
    EXCEPTION WHEN OTHERS OR query_canceled THEN
      -- PostgreSQL excludes query_canceled from OTHERS. Keep the issued session and its history.
      NULL;
    END;
    RETURN v_id;
  END
  $$;

ALTER FUNCTION auth.face_tiles(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.face_tiles(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.face_tiles(text) TO app_auth;

ALTER FUNCTION auth.begin_face_login(text, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.begin_face_login(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.begin_face_login(text, uuid) TO app_auth;

ALTER FUNCTION auth.finish_face_login(text, uuid, boolean, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.finish_face_login(text, uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.finish_face_login(text, uuid, boolean, text) TO app_auth;

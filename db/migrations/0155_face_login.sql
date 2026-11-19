-- 0155: face-tile login on a shared shop / site device (REVIEW STOP: login, personal data, faces).
--
-- A shared device is a shop device (auth.device_secrets.is_shop, enrolled for the company's shop
-- account, 0038). Until now it could only open a session for the shop account itself. Now it shows the
-- faces of the people it may sign in, the person taps his face and types his OWN PIN (the one of his
-- phone / browser: auth.credentials, 0038). This is a picture to pick from, not face recognition.
--
-- Who is on the tiles (auth._shared_person): an active, non-shop person with an active membership in
-- the device's company, a PIN already chosen, and a face: users.face_photo_path or his active
-- employee record's face_photo_path naming 'file:<id>' of a file of kind 'face' (0106) of that company.
-- A person without a face or without a PIN is not on the device (no tile, and a login for him is the
-- same 401 as a wrong PIN). The API also keeps only faces app._face_file_visible (0113) lets the shop
-- account read, so the face rule stays the one rule of 0113.
--
-- 1. auth.shared_device(device_secret_hash) -> (shop_user_id, company_id, device_id) and
--    auth.face_tiles(device_secret_hash) -> (user_id, display_name, face_file_id). The device's secret
--    alone (no session): an unknown, revoked or personal device gets no row, so nothing leaks to a
--    device that was not enrolled as the company's shop device.
-- 2. auth.begin_face_login / auth.finish_face_login: exactly auth.begin_login / auth.finish_login
--    (0038) for (shared device, chosen person): the attempt is COUNTED first (auth._count_attempt,
--    row lock), the API compares, then reports. Same lock-out: more than 5 counted attempts without a
--    success -> locked, whatever device they came from. A person not on the device: no row, nothing
--    counted. The session: shared = true, 30 minutes, PIN verified now; any other live shared session
--    on this device ends (one person at a time on a shared device).
-- 3. auth.session_context: a shared session is a PERSON's session on a shop device (is_shop answered
--    false, so the person works with his own rights and his own step-up). Everything else unchanged.
-- 4. auth.web_state: a shop browser answers 'shared' (display_name = the device's shop account), or
--    'signed_in' while a shared session of this browser is live (display_name = that person).
-- 5. auth.redeem_web_enrolment: a browser may now redeem a SHOP code (it becomes the shared device;
--    kind 'shop' set by 0098's trigger). Personal codes as before (kind 'web').
-- 6. auth.revoke_web_device: a browser re-enrolled from a shop device revokes that device too.

-- ---------------------------------------------------------------------------------------------
-- 1. Sessions opened by a face login
-- ---------------------------------------------------------------------------------------------

ALTER TABLE auth.sessions ADD COLUMN shared boolean NOT NULL DEFAULT false;

-- ---------------------------------------------------------------------------------------------
-- 2. Helpers (owner only)
-- ---------------------------------------------------------------------------------------------

-- The active shared (shop) device behind a secret: not revoked, its shop account and membership active.
CREATE FUNCTION auth._shared_device(p_secret_hash text) RETURNS TABLE (shop_user_id uuid, company_id uuid, device_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT d.user_id, d.company_id, d.id
      FROM auth.device_secrets ds
      JOIN public.enrolled_devices d ON d.id = ds.device_id
      JOIN public.users u ON u.id = d.user_id
      JOIN public.memberships m ON m.company_id = d.company_id AND m.user_id = d.user_id
     WHERE ds.secret_hash = p_secret_hash
       AND ds.is_shop
       AND d.kind = 'shop'
       AND d.revoked_at IS NULL
       AND u.active AND u.is_shop_account
       AND m.active
  $$;

-- What the API needs to read the faces AS the device's shop account (EXECUTE: app_auth).
CREATE FUNCTION auth.shared_device(p_secret_hash text) RETURNS TABLE (shop_user_id uuid, company_id uuid, device_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT d.shop_user_id, d.company_id, d.device_id FROM auth._shared_device(p_secret_hash) d
  $$;

-- The face file of a person in a company: his own face, else his active employee record's; only a
-- file of kind 'face' of that company. NULL = no face.
CREATE FUNCTION auth._face_file_of(p_user uuid, p_company uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT f.id
      FROM (SELECT u.face_photo_path AS p, 1 AS rank FROM public.users u WHERE u.id = p_user
            UNION ALL
            SELECT e.face_photo_path, 2 FROM public.employees e
             WHERE e.company_id = p_company AND e.user_id = p_user AND e.active) c
      JOIN public.files f ON f.company_id = p_company AND f.kind = 'face'
                         AND c.p ~ '^file:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                         AND f.id = substr(c.p, 6)::uuid
     ORDER BY c.rank
     LIMIT 1
  $$;

-- A person this shared device may sign in: active, not a shop account, active member of the device's
-- company, a PIN chosen, a face. Returns his face file, or no row.
CREATE FUNCTION auth._shared_person(p_company uuid, p_user uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT auth._face_file_of(u.id, p_company)
      FROM public.users u
      JOIN public.memberships m ON m.user_id = u.id AND m.company_id = p_company
      JOIN auth.credentials c ON c.user_id = u.id
     WHERE u.id = p_user
       AND u.active AND NOT u.is_shop_account
       AND m.active
       AND c.pin_hash IS NOT NULL
       AND auth._face_file_of(u.id, p_company) IS NOT NULL
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. The tiles, the login (EXECUTE: app_auth only)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION auth.face_tiles(p_secret_hash text)
  RETURNS TABLE (user_id uuid, display_name text, face_file_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT u.id, u.display_name, auth._shared_person(d.company_id, u.id)
      FROM auth._shared_device(p_secret_hash) d
      JOIN public.memberships m ON m.company_id = d.company_id AND m.active
      JOIN public.users u ON u.id = m.user_id
     WHERE auth._shared_person(d.company_id, u.id) IS NOT NULL
     ORDER BY lower(u.display_name), u.id
     LIMIT 300
  $$;

-- One photo: true when this face file is the face of a person on this device's tiles (the photo route
-- asks for one file, so it does not rebuild the whole list).
CREATE FUNCTION auth.face_on_device(p_secret_hash text, p_file uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1
        FROM auth._shared_device(p_secret_hash) d
        JOIN (SELECT u.id AS user_id FROM public.users u WHERE u.face_photo_path = 'file:' || p_file::text
              UNION
              SELECT e.user_id FROM public.employees e WHERE e.face_photo_path = 'file:' || p_file::text AND e.user_id IS NOT NULL) c ON true
       WHERE auth._shared_person(d.company_id, c.user_id) = p_file)
  $$;

-- Step 1: count the attempt for (device, person), then hand the stored hash to the API.
CREATE FUNCTION auth.begin_face_login(p_secret_hash text, p_user uuid)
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
    IF NOT FOUND OR p_user IS NULL OR auth._shared_person(d.company_id, p_user) IS NULL THEN
      RETURN;
    END IF;
    c := auth._count_attempt(p_user, d.company_id, d.device_id);
    IF c.user_id IS NULL THEN
      RETURN;
    END IF;
    RETURN QUERY SELECT c.user_id, c.pin_hash, c.pin_salt, c.locked_at IS NOT NULL;
  END
  $$;

-- Step 2: the API's comparison. ok -> a 30-minute shared session for the person on this device (id).
CREATE FUNCTION auth.finish_face_login(p_secret_hash text, p_user uuid, p_ok boolean, p_token_hash text) RETURNS uuid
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
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. auth.session_context (0038 body + the shared branch)
-- ---------------------------------------------------------------------------------------------
-- 0038: u.is_shop_account = ds.is_shop AND (ds.is_shop OR <credential not locked>).
-- Now: either that (shared = false), or a shared session: a person (not a shop account) on a shop
-- device, credential not locked. is_shop is answered true only for the shop account's own session.

CREATE OR REPLACE FUNCTION auth.session_context(p_token_hash text)
  RETURNS TABLE (user_id uuid, company_id uuid, device_id uuid, pin_verified_at timestamptz, is_shop boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT s.user_id, s.company_id, s.device_id, s.pin_verified_at, ds.is_shop AND NOT s.shared
      FROM auth.sessions s
      JOIN public.enrolled_devices d ON d.id = s.device_id AND d.company_id = s.company_id
      JOIN auth.device_secrets ds ON ds.device_id = d.id
      JOIN public.users u ON u.id = s.user_id
      JOIN public.memberships m ON m.company_id = s.company_id AND m.user_id = s.user_id
      LEFT JOIN auth.credentials c ON c.user_id = s.user_id
     WHERE s.token_hash = p_token_hash
       AND s.revoked_at IS NULL
       AND s.expires_at > now()
       AND d.revoked_at IS NULL
       AND u.active AND m.active
       AND ((NOT s.shared AND u.is_shop_account = ds.is_shop
             AND (ds.is_shop OR (c.user_id IS NOT NULL AND c.locked_at IS NULL)))
            OR (s.shared AND ds.is_shop AND NOT u.is_shop_account
                AND c.user_id IS NOT NULL AND c.locked_at IS NULL))
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. auth.web_state (0043 body + the shared device)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION auth.web_state(p_secret_hash text, p_token_hash text)
  RETURNS TABLE (state text, display_name text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT CASE
             WHEN ds.may_set_pin AND ds.may_set_pin_until > now() THEN 'needs_pin'
             WHEN EXISTS (SELECT 1 FROM auth.session_context(p_token_hash) s WHERE s.device_id = d.device_id) THEN 'signed_in'
             ELSE 'signed_out'
           END,
           u.display_name
      FROM auth._personal_device(p_secret_hash) d
      JOIN auth.device_secrets ds ON ds.device_id = d.device_id
      JOIN public.users u ON u.id = d.user_id
    UNION ALL
    SELECT CASE WHEN p.user_id IS NOT NULL THEN 'signed_in' ELSE 'shared' END,
           coalesce(pu.display_name, su.display_name)
      FROM auth._shared_device(p_secret_hash) d
      JOIN public.users su ON su.id = d.shop_user_id
      LEFT JOIN LATERAL (SELECT s.user_id FROM auth.session_context(p_token_hash) s
                          WHERE s.device_id = d.device_id AND NOT s.is_shop) p ON true
      LEFT JOIN public.users pu ON pu.id = p.user_id
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. A browser may become the shared device (0112 body, the shop refusal lifted)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION auth.redeem_web_enrolment(p_code_hash text, p_secret_hash text)
  RETURNS TABLE (device_id uuid, needs_pin boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    r record;
  BEGIN
    -- A shop code: the device_secrets trigger of 0098 marks the device kind 'shop'.
    FOR r IN SELECT x.device_id, x.needs_pin FROM auth.redeem_enrolment(p_code_hash, p_secret_hash) x LOOP
      UPDATE public.enrolled_devices d SET kind = 'web' WHERE d.id = r.device_id AND d.kind = 'phone';
      device_id := r.device_id;
      needs_pin := r.needs_pin;
      RETURN NEXT;
    END LOOP;
  END
  $$;

-- 0044 + a shared device: the browser's old device (personal or shop) is revoked with its sessions.
CREATE OR REPLACE FUNCTION auth.revoke_web_device(p_secret_hash text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    d record;
  BEGIN
    SELECT p.user_id, p.company_id, p.device_id INTO d FROM auth._personal_device(p_secret_hash) p;
    IF NOT FOUND THEN
      SELECT s.shop_user_id AS user_id, s.company_id, s.device_id INTO d FROM auth._shared_device(p_secret_hash) s;
      IF NOT FOUND THEN
        RETURN false;
      END IF;
    END IF;
    UPDATE public.enrolled_devices SET revoked_at = now() WHERE id = d.device_id AND revoked_at IS NULL;
    UPDATE auth.sessions SET revoked_at = now() WHERE device_id = d.device_id AND revoked_at IS NULL;
    PERFORM auth._event(d.company_id, d.user_id, d.device_id, 'device_revoked', d.user_id);
    RETURN true;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- Ownership and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION auth._shared_device(text) OWNER TO app_owner;
ALTER FUNCTION auth.shared_device(text) OWNER TO app_owner;
ALTER FUNCTION auth._face_file_of(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION auth._shared_person(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION auth.face_tiles(text) OWNER TO app_owner;
ALTER FUNCTION auth.face_on_device(text, uuid) OWNER TO app_owner;
ALTER FUNCTION auth.begin_face_login(text, uuid) OWNER TO app_owner;
ALTER FUNCTION auth.finish_face_login(text, uuid, boolean, text) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION auth._shared_device(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.shared_device(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._face_file_of(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._shared_person(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.face_tiles(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.face_on_device(text, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.begin_face_login(text, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.finish_face_login(text, uuid, boolean, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION auth.shared_device(text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.face_tiles(text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.face_on_device(text, uuid) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.begin_face_login(text, uuid) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.finish_face_login(text, uuid, boolean, text) TO app_auth;

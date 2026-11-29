-- 0791: optional 12-digit typed enrolment code alongside the QR code (when companies.install_app is on).
--
-- 1. auth.enrolments.short_code_hash (nullable SHA-256 hex) + non-unique partial index.
-- 2. app.create_enrolment restated from 0041_auth_hardening.sql with a 5th argument p_short_code_hash;
--    the 4-argument form stays and forwards NULL. Short code hash is stored only when install_app is on.
-- 3. auth.redeem_web_enrolment_short: locks live matches, requires exactly one live match and the
--    company's install_app switch on, then delegates to auth.redeem_web_enrolment (latest 0155, unchanged).
--    auth.redeem_enrolment (0041) is unchanged.

ALTER TABLE auth.enrolments
  ADD COLUMN short_code_hash text CHECK (short_code_hash IS NULL OR short_code_hash ~ '^[0-9a-f]{64}$');

-- Non-unique on purpose so two live matches can be detected and refused cleanly.
CREATE INDEX enrolments_short_code_idx ON auth.enrolments (short_code_hash)
  WHERE short_code_hash IS NOT NULL;

-- 0041's create_enrolment body, adding optional p_short_code_hash (stored only when companies.install_app is true).
CREATE FUNCTION app.create_enrolment(
  p_for_user_id uuid,
  p_is_shop boolean,
  p_label text,
  p_code_hash text,
  p_short_code_hash text
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
    v_shop boolean;
    v_role uuid;
    v_id uuid;
    v_short text;
  BEGIN
    IF p_is_shop IS NULL OR p_label IS NULL OR btrim(p_label) = '' OR length(p_label) > 60
       OR p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$'
       OR (p_short_code_hash IS NOT NULL AND p_short_code_hash !~ '^[0-9a-f]{64}$') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT u.is_shop_account, m.role_id INTO v_shop, v_role
      FROM public.memberships m JOIN public.users u ON u.id = m.user_id
     WHERE m.company_id = v_company AND m.user_id = p_for_user_id AND m.active AND u.active;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT app._covers_role(v_company, v_role) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    PERFORM app._refuse_other_company(v_company, p_for_user_id);
    IF v_shop IS DISTINCT FROM p_is_shop THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT CASE WHEN c.install_app THEN p_short_code_hash ELSE NULL END INTO v_short
      FROM public.companies c WHERE c.id = v_company;
    INSERT INTO auth.enrolments (company_id, code_hash, short_code_hash, for_user_id, is_shop, device_label, created_by, expires_at)
      VALUES (v_company, p_code_hash, v_short, p_for_user_id, p_is_shop, btrim(p_label), app.current_user_id(), now() + interval '10 minutes')
      RETURNING id INTO v_id;
    PERFORM auth._event(v_company, p_for_user_id, NULL, 'enrolment_created', app.current_user_id());
    RETURN v_id;
  END
  $$;

-- Existing 4-argument signature preserved for older callers.
CREATE OR REPLACE FUNCTION app.create_enrolment(
  p_for_user_id uuid,
  p_is_shop boolean,
  p_label text,
  p_code_hash text
) RETURNS uuid
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.create_enrolment(p_for_user_id, p_is_shop, p_label, p_code_hash, NULL::text)
  $$;

-- Redeem a 12-digit typed code for a browser/PWA. Requires exactly one live match and companies.install_app = true.
CREATE FUNCTION auth.redeem_web_enrolment_short(p_short_code_hash text, p_secret_hash text)
  RETURNS TABLE (device_id uuid, needs_pin boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    r record;
    v_count integer := 0;
    v_code_hash text;
    v_company_id uuid;
    v_on boolean;
  BEGIN
    IF p_short_code_hash IS NULL OR p_short_code_hash !~ '^[0-9a-f]{64}$' THEN
      RETURN;
    END IF;
    FOR r IN
      SELECT en.code_hash, en.company_id
        FROM auth.enrolments en
       WHERE en.short_code_hash = p_short_code_hash
         AND en.used_at IS NULL
         AND en.cancelled_at IS NULL
         AND en.expires_at > now()
       ORDER BY en.id
       FOR UPDATE
    LOOP
      v_count := v_count + 1;
      v_code_hash := r.code_hash;
      v_company_id := r.company_id;
    END LOOP;
    IF v_count <> 1 THEN
      RETURN;
    END IF;
    SELECT c.install_app INTO v_on FROM public.companies c WHERE c.id = v_company_id;
    IF v_on IS NOT TRUE THEN
      RETURN;
    END IF;
    RETURN QUERY SELECT x.device_id, x.needs_pin FROM auth.redeem_web_enrolment(v_code_hash, p_secret_hash) x;
  END
  $$;

ALTER FUNCTION app.create_enrolment(uuid, boolean, text, text, text) OWNER TO app_owner;
ALTER FUNCTION app.create_enrolment(uuid, boolean, text, text) OWNER TO app_owner;
ALTER FUNCTION auth.redeem_web_enrolment_short(text, text) OWNER TO app_owner;

REVOKE ALL ON FUNCTION app.create_enrolment(uuid, boolean, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.create_enrolment(uuid, boolean, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth.redeem_web_enrolment_short(text, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.create_enrolment(uuid, boolean, text, text, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.create_enrolment(uuid, boolean, text, text) TO app_user;
GRANT EXECUTE ON FUNCTION auth.redeem_web_enrolment_short(text, text) TO app_auth;

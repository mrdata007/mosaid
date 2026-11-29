-- 0772 (Block B4 + B7):
--   B4: auth.web_device_is_owner(text) reports whether the remembered personal web device belongs to
--       an active company owner, so the PIN screen shows the owner recovery link only to owners and
--       "Code oublié ? Demandez au propriétaire." to staff.
--   B7: Make face photo optional on app.create_member (restated from 0421_plan_login_limit.sql:5-52).
--       Only SQL NULL means "no photo" (empty/blank strings still raise invalid_event).
--       People without a face photo sign in on their own phone or browser and do not appear on
--       shared-device face tiles (auth.face_tiles / begin_face_login / finish_face_login unchanged).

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
-- 2. B7: optional face photo in app.create_member (copied from 0421_plan_login_limit.sql:5-52)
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
    v_max_logins integer;
    v_id uuid;
  BEGIN
    IF v_name IS NULL OR v_name = '' OR length(v_name) > 80
       OR p_phone_e164 IS NULL OR p_phone_e164 !~ '^\+[1-9][0-9]{7,14}$'
       OR (p_face_photo_path IS NOT NULL AND (btrim(p_face_photo_path) = '' OR length(p_face_photo_path) > 300)) THEN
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
      VALUES (v_name, CASE WHEN p_face_photo_path IS NULL THEN NULL ELSE app._photo_ref(p_face_photo_path, true) END)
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

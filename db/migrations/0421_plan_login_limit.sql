-- Enforce per-plan personal login limits (5 / 12 / 25) on member creation and reactivation.
-- Restates app.create_member (0041) and app.set_member_active (0039); existing logins above a downgraded cap
-- keep working, while creating or reactivating a login beyond max_logins raises 'login_limit_reached'.

CREATE OR REPLACE FUNCTION app.create_member(p_display_name text, p_phone_e164 text, p_role_id uuid, p_face_photo_path text) RETURNS uuid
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
       OR p_face_photo_path IS NULL OR btrim(p_face_photo_path) = '' OR length(p_face_photo_path) > 300 THEN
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
    INSERT INTO public.users (display_name, face_photo_path) VALUES (v_name, app._photo_ref(p_face_photo_path, true)) RETURNING id INTO v_id;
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

CREATE OR REPLACE FUNCTION app.set_member_active(p_user_id uuid, p_active boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
    v_was_active boolean;
    v_is_shop boolean;
    v_max_logins integer;
  BEGIN
    IF p_active IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._guard_person(v_company, p_user_id);
    IF p_active THEN
      SELECT m.active, u.is_shop_account
        INTO v_was_active, v_is_shop
        FROM public.memberships m
        JOIN public.users u ON u.id = m.user_id
       WHERE m.company_id = v_company AND m.user_id = p_user_id;
      IF FOUND AND NOT v_was_active AND NOT v_is_shop THEN
        SELECT t.max_logins INTO v_max_logins
          FROM public.companies c
          JOIN public.plan_tiers t ON t.code = c.plan_tier
         WHERE c.id = v_company
           FOR UPDATE OF c;
        IF app._plan_active_logins(v_company) >= v_max_logins THEN
          RAISE EXCEPTION 'login_limit_reached';
        END IF;
      END IF;
    END IF;
    UPDATE public.memberships m SET active = p_active
     WHERE m.company_id = v_company AND m.user_id = p_user_id AND m.active IS DISTINCT FROM p_active;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    IF NOT p_active THEN
      UPDATE auth.sessions s SET revoked_at = now()
       WHERE s.company_id = v_company AND s.user_id = p_user_id AND s.revoked_at IS NULL;
    END IF;
    PERFORM auth._event_by(v_company, p_user_id, NULL, CASE WHEN p_active THEN 'member_reactivated' ELSE 'member_deactivated' END, NULL);
  END
  $$;

ALTER FUNCTION app.set_member_active(uuid, boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.set_member_active(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_member_active(uuid, boolean) TO app_user;

-- 0930: no op assigns the owner role. app._covers_role (0039) returns true for ANY role when the caller is
-- an owner, so an owner calling people.create (app.create_member), the shop-phone creation or
-- people.set_role could give a second member the owner role. The UI hides it; the database now refuses:
-- a role with is_owner = true is refused with owner_role_not_assignable, whoever the caller is.
-- There is no owner-transfer op today; the owner seat is created with the company (0194) and only
-- demoting an owner (set_member_role to a non-owner role, last_owner guard) stays possible.
--
-- Restated (check added right after the forbidden_role check (a caller who is not allowed still gets forbidden_role as before); everything else unchanged):
--   app.create_member(text, text, uuid, text)   from 0772_web_session_owner_and_optional_face.sql
--   app.create_shop_account(text, uuid)         from 0039_people_and_setup.sql
--   app.set_member_role(uuid, uuid)             from 0039_people_and_setup.sql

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
    v_is_owner boolean;
    v_id uuid;
  BEGIN
    IF v_name IS NULL OR v_name = '' OR length(v_name) > 80
       OR p_phone_e164 IS NULL OR p_phone_e164 !~ '^\+[1-9][0-9]{7,14}$'
       OR (p_face_photo_path IS NOT NULL AND (btrim(p_face_photo_path) = '' OR length(p_face_photo_path) > 300)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT r.is_owner INTO v_is_owner FROM public.company_roles r WHERE r.company_id = v_company AND r.id = p_role_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT app._covers_role(v_company, p_role_id) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF v_is_owner THEN
      RAISE EXCEPTION 'owner_role_not_assignable';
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

CREATE OR REPLACE FUNCTION app.create_shop_account(p_label text, p_role_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
    v_label text := btrim(p_label);
    v_draft boolean;
    v_is_owner boolean;
    v_id uuid;
  BEGIN
    IF v_label IS NULL OR v_label = '' OR length(v_label) > 60 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT r.draft_only, r.is_owner INTO v_draft, v_is_owner
      FROM public.company_roles r WHERE r.company_id = v_company AND r.id = p_role_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT app._covers_role(v_company, p_role_id) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF v_is_owner THEN
      RAISE EXCEPTION 'owner_role_not_assignable';
    END IF;
    IF NOT v_draft THEN
      RAISE EXCEPTION 'draft_only_role';
    END IF;
    INSERT INTO public.users (display_name, is_shop_account) VALUES (v_label, true) RETURNING id INTO v_id;
    INSERT INTO public.memberships (company_id, user_id, role_id) VALUES (v_company, v_id, p_role_id);
    PERFORM auth._event_by(v_company, v_id, NULL, 'shop_account_created', p_role_id);
    RETURN v_id;
  END
  $$;

ALTER FUNCTION app.create_shop_account(text, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.create_shop_account(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_shop_account(text, uuid) TO app_user;

CREATE OR REPLACE FUNCTION app.set_member_role(p_user_id uuid, p_role_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
    v_is_owner boolean;
  BEGIN
    SELECT r.is_owner INTO v_is_owner FROM public.company_roles r WHERE r.company_id = v_company AND r.id = p_role_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._guard_person(v_company, p_user_id);
    IF NOT app._covers_role(v_company, p_role_id) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF v_is_owner THEN
      RAISE EXCEPTION 'owner_role_not_assignable';
    END IF;
    UPDATE public.memberships SET role_id = p_role_id
     WHERE company_id = v_company AND user_id = p_user_id AND role_id IS DISTINCT FROM p_role_id;
    IF FOUND THEN
      PERFORM auth._event_by(v_company, p_user_id, NULL, 'role_assigned', p_role_id);
    END IF;
  END
  $$;

ALTER FUNCTION app.set_member_role(uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_member_role(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_member_role(uuid, uuid) TO app_user;

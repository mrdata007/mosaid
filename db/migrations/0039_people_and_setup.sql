-- 0039: people and setup functions (Plan 4 Task 4) + delegated account admin (users.manage).
--
-- 1. users.manage [DECISIONS 2026-11-17, "like Google Admin"]: a grantable code. In the admin
--    template (new companies); the owner holds it implicitly (is_owner = everything). Existing
--    companies' admin roles are NOT changed: the CEO ticks it if he wants (no right is widened by
--    a migration).
--    A holder who is not an owner may: add people (create_member, create_shop_account), deactivate /
--    reactivate them (set_member_active), reset a PIN (reset_pin), unlock (unlock_member), make
--    phone codes and revoke phones (create_enrolment, revoke_device, list_devices), give an existing
--    role (set_member_role), and read list_members / list_assignable_roles.
--    Limits (checked here, for every one of those functions):
--      a. never on a person whose role is the owner role, never giving the owner role;
--      b. never giving a role that holds a code he does not hold himself;
--      c. never acting on a person whose role holds a code he does not hold (a PIN reset or a phone
--         code for a stronger account would be an account take-over) — Claude's call, same rule as b;
--      d. role editing (create_role, rename_role, set_role_permissions, set_role_active,
--         list_roles) stays owner-only (0014, unchanged).
--    Every action writes auth.events (kind, user, by_user_id, role_id for role changes).
-- 2. auth.events: new kinds and a role_id column.
-- 3. People functions (above). app.create_enrolment, app.revoke_device, app.list_devices and
--    app.set_member_role are restated: owner OR users.manage within the limits (same codes as before
--    for everything else). Error: phone_taken (the phone number of another person, any company).
-- 4. Setup writes as functions (the registry holds function calls only for writes): save_unit,
--    save_item, save_location, save_product, save_product_steps (catalog.edit), save_employee
--    (employees.edit; never the wage: app.set_employee_hourly_cost). jsonb with fixed keys; an
--    unknown key -> invalid_event; id absent or null = create; a key present = set it. Error:
--    code_taken (unit / item code already used in the company).
-- 5. Reads that need a permission (so a shop phone gets forbidden_role, not an empty list):
--    list_employees (employees.view), usages_to_confirm (production.confirm). open_runs: any member
--    (the shop phone shows it).
-- The direct table grants of 0005 / 0007 stay as they are (Plan 4 Task 4 decision).

-- ---------------------------------------------------------------------------------------------
-- 1. users.manage
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe) VALUES ('users.manage', '{}', false);
INSERT INTO public.template_role_permissions (template_key, permission_code) VALUES ('admin', 'users.manage');

-- ---------------------------------------------------------------------------------------------
-- 2. auth.events
-- ---------------------------------------------------------------------------------------------

ALTER TABLE auth.events DROP CONSTRAINT events_kind_check;
ALTER TABLE auth.events ADD CONSTRAINT events_kind_check CHECK (kind IN (
  'enrolment_created', 'device_enrolled', 'pin_set', 'locked', 'unlocked', 'device_revoked',
  'member_created', 'shop_account_created', 'member_deactivated', 'member_reactivated', 'pin_reset', 'role_assigned'));
ALTER TABLE auth.events ADD COLUMN role_id uuid;

CREATE FUNCTION auth._event_by(p_company uuid, p_user uuid, p_device uuid, p_kind text, p_role uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    INSERT INTO auth.events (company_id, user_id, device_id, kind, by_user_id, role_id)
      VALUES (p_company, p_user, p_device, p_kind, app.current_user_id(), p_role)
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Guards (internal: no EXECUTE for app_user; called by the functions below as their owner)
-- ---------------------------------------------------------------------------------------------

-- The caller may manage people: owner or users.manage. Returns the company.
CREATE FUNCTION app._require_user_admin() RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF NOT (app.is_owner() OR app.has_permission('users.manage')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN v_company;
  END
  $$;

-- Limits a and b: the owner covers every role; anyone else covers a role of the company that is
-- not the owner role and holds no code the caller lacks.
CREATE FUNCTION app._covers_role(p_company uuid, p_role_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.is_owner() OR EXISTS (
      SELECT 1 FROM public.company_roles r
       WHERE r.company_id = p_company AND r.id = p_role_id AND NOT r.is_owner
         AND NOT EXISTS (
           SELECT 1 FROM public.role_permissions rp
            WHERE rp.company_id = r.company_id AND rp.role_id = r.id
              AND NOT (rp.permission_code = ANY (app.my_permissions()))))
  $$;

-- Limits a and c for a person of the company (locks the membership row). not_found when not a
-- member of the company, forbidden_role when not covered. Returns the person's role.
CREATE FUNCTION app._guard_person(p_company uuid, p_user_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_role uuid;
  BEGIN
    SELECT m.role_id INTO v_role FROM public.memberships m
     WHERE m.company_id = p_company AND m.user_id = p_user_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT app._covers_role(p_company, v_role) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN v_role;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. People
-- ---------------------------------------------------------------------------------------------

-- A new person: user (name, face photo) + membership on an existing role + credential with the
-- phone number and no PIN (the PIN is chosen on the phone after an enrolment).
CREATE FUNCTION app.create_member(p_display_name text, p_phone_e164 text, p_role_id uuid, p_face_photo_path text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
    v_name text := btrim(p_display_name);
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
    IF EXISTS (SELECT 1 FROM auth.credentials c WHERE c.phone_e164 = p_phone_e164) THEN
      RAISE EXCEPTION 'phone_taken';
    END IF;
    INSERT INTO public.users (display_name, face_photo_path) VALUES (v_name, btrim(p_face_photo_path)) RETURNING id INTO v_id;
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

-- The shared shop phone's account: a shop user on a draft-only role (0014 rules).
CREATE FUNCTION app.create_shop_account(p_label text, p_role_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
    v_label text := btrim(p_label);
    v_draft boolean;
    v_id uuid;
  BEGIN
    IF v_label IS NULL OR v_label = '' OR length(v_label) > 60 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT r.draft_only INTO v_draft FROM public.company_roles r WHERE r.company_id = v_company AND r.id = p_role_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT app._covers_role(v_company, p_role_id) THEN
      RAISE EXCEPTION 'forbidden_role';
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

-- Membership on / off (in this company only; the user row is global and is not touched). Off ends
-- the person's sessions in this company at once. The last active owner stays (0013 trigger).
CREATE FUNCTION app.set_member_active(p_user_id uuid, p_active boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
  BEGIN
    IF p_active IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._guard_person(v_company, p_user_id);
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

-- Forget the PIN: the person's sessions end, login stops, and each of his active phones of this
-- company may choose a new PIN (POST /v1/auth/pin). Returns how many phones may do so (0 = he
-- needs a new phone code). A person who is also a member of another company is refused: one PIN
-- serves every company, so one company may not reset it for the others.
CREATE FUNCTION app.reset_pin(p_user_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
    n integer;
  BEGIN
    PERFORM app._guard_person(v_company, p_user_id);
    IF EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user_id AND u.is_shop_account) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = p_user_id AND m.company_id <> v_company) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    INSERT INTO auth.credentials (user_id) VALUES (p_user_id) ON CONFLICT (user_id) DO NOTHING;
    UPDATE auth.credentials c SET pin_hash = NULL, pin_salt = NULL, pin_set_at = NULL WHERE c.user_id = p_user_id;
    UPDATE auth.device_secrets ds SET may_set_pin = true
      FROM public.enrolled_devices d
     WHERE d.id = ds.device_id AND d.company_id = v_company AND d.user_id = p_user_id
       AND d.revoked_at IS NULL AND NOT ds.is_shop;
    GET DIAGNOSTICS n = ROW_COUNT;
    UPDATE auth.sessions s SET revoked_at = now() WHERE s.user_id = p_user_id AND s.revoked_at IS NULL;
    PERFORM auth._event_by(v_company, p_user_id, NULL, 'pin_reset', NULL);
    RETURN n;
  END
  $$;

-- Unlock after too many wrong PINs. The old PIN is forgotten too (Ali, 2026-11-17): whoever
-- caused the lock gets no more guesses; the person chooses a new PIN on his own phone, exactly
-- as after reset_pin (same limits: refused for someone who is also in another company).
-- true = was locked.
CREATE FUNCTION app.unlock_member(p_user_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
  BEGIN
    PERFORM app._guard_person(v_company, p_user_id);
    UPDATE auth.credentials c SET locked_at = NULL, failed_count = 0
     WHERE c.user_id = p_user_id AND c.locked_at IS NOT NULL;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    PERFORM auth._event_by(v_company, p_user_id, NULL, 'unlocked', NULL);
    PERFORM app.reset_pin(p_user_id);
    RETURN true;
  END
  $$;

-- 0014's set_member_role, now also for users.manage within the limits. Same codes otherwise
-- (not_found, last_owner, role_inactive, draft_only_role from the triggers).
CREATE OR REPLACE FUNCTION app.set_member_role(p_user_id uuid, p_role_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.company_roles r WHERE r.company_id = v_company AND r.id = p_role_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._guard_person(v_company, p_user_id);
    IF NOT app._covers_role(v_company, p_role_id) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    UPDATE public.memberships SET role_id = p_role_id
     WHERE company_id = v_company AND user_id = p_user_id AND role_id IS DISTINCT FROM p_role_id;
    IF FOUND THEN
      PERFORM auth._event_by(v_company, p_user_id, NULL, 'role_assigned', p_role_id);
    END IF;
  END
  $$;

-- 0038's create_enrolment, now also for users.manage within the limits.
CREATE OR REPLACE FUNCTION app.create_enrolment(p_for_user_id uuid, p_is_shop boolean, p_label text, p_code_hash text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
    v_shop boolean;
    v_role uuid;
    v_id uuid;
  BEGIN
    IF p_is_shop IS NULL OR p_label IS NULL OR btrim(p_label) = '' OR length(p_label) > 60
       OR p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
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
    IF v_shop IS DISTINCT FROM p_is_shop THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO auth.enrolments (company_id, code_hash, for_user_id, is_shop, device_label, created_by, expires_at)
      VALUES (v_company, p_code_hash, p_for_user_id, p_is_shop, btrim(p_label), app.current_user_id(), now() + interval '10 minutes')
      RETURNING id INTO v_id;
    PERFORM auth._event(v_company, p_for_user_id, NULL, 'enrolment_created', app.current_user_id());
    RETURN v_id;
  END
  $$;

-- 0038's revoke_device, now also for users.manage: a phone of a person he covers (or a phone
-- without a person).
CREATE OR REPLACE FUNCTION app.revoke_device(p_device_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
    v_user uuid;
  BEGIN
    SELECT d.user_id INTO v_user FROM public.enrolled_devices d WHERE d.company_id = v_company AND d.id = p_device_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_user IS NOT NULL THEN
      PERFORM app._guard_person(v_company, v_user);
    END IF;
    UPDATE public.enrolled_devices d SET revoked_at = now()
     WHERE d.company_id = v_company AND d.id = p_device_id AND d.revoked_at IS NULL;
    IF FOUND THEN
      UPDATE auth.sessions s SET revoked_at = now() WHERE s.device_id = p_device_id AND s.revoked_at IS NULL;
      PERFORM auth._event(v_company, v_user, p_device_id, 'device_revoked', app.current_user_id());
    END IF;
  END
  $$;

-- 0038's list_devices, now also for users.manage (reading only).
CREATE OR REPLACE FUNCTION app.list_devices()
  RETURNS TABLE (id uuid, label text, user_id uuid, display_name text, is_shop boolean,
                 enrolled_at timestamptz, revoked_at timestamptz, last_session_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app._require_user_admin();
  BEGIN
    RETURN QUERY
      SELECT d.id, d.label, d.user_id, u.display_name, coalesce(ds.is_shop, u.is_shop_account),
             d.enrolled_at, d.revoked_at,
             (SELECT max(s.created_at) FROM auth.sessions s WHERE s.device_id = d.id)
        FROM public.enrolled_devices d
        LEFT JOIN public.users u ON u.id = d.user_id
        LEFT JOIN auth.device_secrets ds ON ds.device_id = d.id
       WHERE d.company_id = v_company
       ORDER BY d.enrolled_at DESC, d.id;
  END
  $$;

-- People of the company with their role and login state. manageable = the caller may act on them.
-- Only the last 4 digits of the phone are shown.
CREATE FUNCTION app.list_members()
  RETURNS TABLE (user_id uuid, display_name text, face_photo_path text, is_shop_account boolean, role_id uuid,
                 role_name text, is_owner boolean, active boolean, has_pin boolean, locked boolean, phone_tail text,
                 manageable boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app._require_user_admin();
  BEGIN
    RETURN QUERY
      SELECT u.id, u.display_name, u.face_photo_path, u.is_shop_account, r.id, r.name, r.is_owner,
             m.active AND u.active, c.pin_hash IS NOT NULL, c.locked_at IS NOT NULL, right(c.phone_e164, 4),
             app._covers_role(v_company, r.id)
        FROM public.memberships m
        JOIN public.users u ON u.id = m.user_id
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        LEFT JOIN auth.credentials c ON c.user_id = u.id
       WHERE m.company_id = v_company
       ORDER BY r.is_owner DESC, u.display_name, u.id;
  END
  $$;

-- Active roles the caller may give (owner: every active role).
CREATE FUNCTION app.list_assignable_roles()
  RETURNS TABLE (id uuid, name text, template_key text, is_owner boolean, draft_only boolean, permissions text[])
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app._require_user_admin();
  BEGIN
    RETURN QUERY
      SELECT r.id, r.name, r.template_key, r.is_owner, r.draft_only,
             CASE WHEN r.is_owner THEN
               (SELECT coalesce(array_agg(p.code ORDER BY p.code COLLATE "C"), '{}') FROM public.permissions p)
             ELSE
               (SELECT coalesce(array_agg(rp.permission_code ORDER BY rp.permission_code COLLATE "C"), '{}')
                  FROM public.role_permissions rp WHERE rp.company_id = r.company_id AND rp.role_id = r.id)
             END
        FROM public.company_roles r
       WHERE r.company_id = v_company AND r.active AND app._covers_role(v_company, r.id)
       ORDER BY r.is_owner DESC, r.created_at, r.name;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Setup writes (catalog.edit / employees.edit)
-- ---------------------------------------------------------------------------------------------

-- Text value of a key that must not be null when present (or when creating).
CREATE FUNCTION app._j_required_text(p jsonb, k text, p_max integer) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v text := app._j_text(p, k);
  BEGIN
    IF v IS NULL OR length(v) > p_max THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN v;
  END
  $$;

CREATE FUNCTION app.save_unit(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('catalog.edit');
    v_company := app.current_company_id();
    PERFORM app._json_keys(p, ARRAY['id', 'code', 'icon']);
    v_id := app._j_uuid(p, 'id');
    BEGIN
      IF v_id IS NULL THEN
        INSERT INTO public.units (company_id, code, icon)
          VALUES (v_company, app._j_required_text(p, 'code', 40), app._j_text(p, 'icon'))
          RETURNING id INTO v_id;
      ELSE
        PERFORM 1 FROM public.units u WHERE u.company_id = v_company AND u.id = v_id FOR UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        UPDATE public.units u SET
          code = CASE WHEN p ? 'code' THEN app._j_required_text(p, 'code', 40) ELSE u.code END,
          icon = CASE WHEN p ? 'icon' THEN app._j_text(p, 'icon') ELSE u.icon END
         WHERE u.company_id = v_company AND u.id = v_id;
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'code_taken';
    END;
    RETURN v_id;
  END
  $$;

-- Items need a photo (the worker's button and the AI's reference). No code -> the next IT-nnnn;
-- no name -> the code. The base unit cannot change once the item has stock movements (every
-- quantity is stored in it).
CREATE FUNCTION app.save_item(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    v_code text;
    v_unit uuid;
    v_min numeric;
    v_old_unit uuid;
  BEGIN
    PERFORM app.require_permission('catalog.edit');
    v_company := app.current_company_id();
    PERFORM app._json_keys(p, ARRAY['id', 'code', 'name', 'photo_path', 'base_unit_id', 'min_qty_base', 'tracks_batches', 'active']);
    v_id := app._j_uuid(p, 'id');
    v_unit := app._j_uuid(p, 'base_unit_id');
    v_min := app._j_num(p, 'min_qty_base');
    IF v_min IS NOT NULL AND v_min < 0 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    IF p ? 'base_unit_id' AND v_unit IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_unit IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.units u WHERE u.company_id = v_company AND u.id = v_unit) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    BEGIN
      IF v_id IS NULL THEN
        IF v_unit IS NULL THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        v_code := app._j_text(p, 'code');
        IF v_code IS NULL THEN
          -- Serialised per company so two new items never get the same number.
          PERFORM pg_advisory_xact_lock(hashtext('item_code'), hashtext(v_company::text));
          SELECT 'IT-' || lpad((coalesce(max(substring(i.code FROM '^IT-([0-9]{1,9})$')::integer), 0) + 1)::text, 4, '0')
            INTO v_code FROM public.items i WHERE i.company_id = v_company;
        ELSIF length(v_code) > 40 THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        INSERT INTO public.items (company_id, code, name, photo_path, base_unit_id, min_qty_base, tracks_batches, active)
          VALUES (v_company, v_code, coalesce(app._j_text(p, 'name'), v_code), app._j_required_text(p, 'photo_path', 300), v_unit,
                  v_min, coalesce(app._j_bool(p, 'tracks_batches'), false), coalesce(app._j_bool(p, 'active'), true))
          RETURNING id INTO v_id;
      ELSE
        SELECT i.base_unit_id INTO v_old_unit FROM public.items i WHERE i.company_id = v_company AND i.id = v_id FOR UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        IF v_unit IS NOT NULL AND v_unit <> v_old_unit
           AND EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = v_company AND m.item_id = v_id) THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        IF (p ? 'tracks_batches' AND app._j_bool(p, 'tracks_batches') IS NULL)
           OR (p ? 'active' AND app._j_bool(p, 'active') IS NULL) THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        UPDATE public.items i SET
          code           = CASE WHEN p ? 'code' THEN app._j_required_text(p, 'code', 40) ELSE i.code END,
          name           = CASE WHEN p ? 'name' THEN app._j_required_text(p, 'name', 120) ELSE i.name END,
          photo_path     = CASE WHEN p ? 'photo_path' THEN app._j_required_text(p, 'photo_path', 300) ELSE i.photo_path END,
          base_unit_id   = coalesce(v_unit, i.base_unit_id),
          min_qty_base   = CASE WHEN p ? 'min_qty_base' THEN v_min ELSE i.min_qty_base END,
          tracks_batches = CASE WHEN p ? 'tracks_batches' THEN app._j_bool(p, 'tracks_batches') ELSE i.tracks_batches END,
          active         = CASE WHEN p ? 'active' THEN app._j_bool(p, 'active') ELSE i.active END
         WHERE i.company_id = v_company AND i.id = v_id;
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'code_taken';
    END;
    RETURN v_id;
  END
  $$;

-- One default warehouse and one damaged location per company (0005 indexes): a second -> invalid_event.
CREATE FUNCTION app.save_location(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    v_kind app.location_kind;
  BEGIN
    PERFORM app.require_permission('catalog.edit');
    v_company := app.current_company_id();
    PERFORM app._json_keys(p, ARRAY['id', 'kind', 'name', 'photo_path', 'is_default', 'active']);
    v_id := app._j_uuid(p, 'id');
    IF p ? 'kind' OR v_id IS NULL THEN
      IF app._j_text(p, 'kind') IS NULL OR app._j_text(p, 'kind') NOT IN ('warehouse', 'vehicle', 'damaged') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_kind := app._j_text(p, 'kind')::app.location_kind;
    END IF;
    IF (p ? 'is_default' AND app._j_bool(p, 'is_default') IS NULL) OR (p ? 'active' AND app._j_bool(p, 'active') IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      IF v_id IS NULL THEN
        INSERT INTO public.locations (company_id, kind, name, photo_path, is_default, active)
          VALUES (v_company, v_kind, app._j_required_text(p, 'name', 80), app._j_text(p, 'photo_path'),
                  coalesce(app._j_bool(p, 'is_default'), false), coalesce(app._j_bool(p, 'active'), true))
          RETURNING id INTO v_id;
      ELSE
        PERFORM 1 FROM public.locations l WHERE l.company_id = v_company AND l.id = v_id FOR UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        UPDATE public.locations l SET
          kind       = coalesce(v_kind, l.kind),
          name       = CASE WHEN p ? 'name' THEN app._j_required_text(p, 'name', 80) ELSE l.name END,
          photo_path = CASE WHEN p ? 'photo_path' THEN app._j_text(p, 'photo_path') ELSE l.photo_path END,
          is_default = CASE WHEN p ? 'is_default' THEN app._j_bool(p, 'is_default') ELSE l.is_default END,
          active     = CASE WHEN p ? 'active' THEN app._j_bool(p, 'active') ELSE l.active END
         WHERE l.company_id = v_company AND l.id = v_id;
      END IF;
    EXCEPTION WHEN unique_violation OR check_violation THEN
      RAISE EXCEPTION 'invalid_event';
    END;
    RETURN v_id;
  END
  $$;

-- Products need a name and a photo. stock_item_id: the item a run of this product puts into stock
-- (0021), one product per item.
CREATE FUNCTION app.save_product(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    v_item uuid;
  BEGIN
    PERFORM app.require_permission('catalog.edit');
    v_company := app.current_company_id();
    PERFORM app._json_keys(p, ARRAY['id', 'name', 'photo_path', 'active', 'stock_item_id']);
    v_id := app._j_uuid(p, 'id');
    v_item := app._j_uuid(p, 'stock_item_id');
    IF v_item IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = v_item) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p ? 'active' AND app._j_bool(p, 'active') IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      IF v_id IS NULL THEN
        INSERT INTO public.products (company_id, name, photo_path, active, stock_item_id)
          VALUES (v_company, app._j_required_text(p, 'name', 120), app._j_required_text(p, 'photo_path', 300),
                  coalesce(app._j_bool(p, 'active'), true), v_item)
          RETURNING id INTO v_id;
      ELSE
        PERFORM 1 FROM public.products x WHERE x.company_id = v_company AND x.id = v_id FOR UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        UPDATE public.products x SET
          name          = CASE WHEN p ? 'name' THEN app._j_required_text(p, 'name', 120) ELSE x.name END,
          photo_path    = CASE WHEN p ? 'photo_path' THEN app._j_required_text(p, 'photo_path', 300) ELSE x.photo_path END,
          active        = CASE WHEN p ? 'active' THEN app._j_bool(p, 'active') ELSE x.active END,
          stock_item_id = CASE WHEN p ? 'stock_item_id' THEN v_item ELSE x.stock_item_id END
         WHERE x.company_id = v_company AND x.id = v_id;
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'invalid_event';
    END;
    RETURN v_id;
  END
  $$;

-- The product's steps, in order: [{ id | null, name, photo_path }]. Listed steps become active at
-- positions 1..n (id null = new step: name and photo required; an existing step keeps what is not
-- given). Steps not listed are deactivated and moved after the list; a step is never deleted (its
-- events stay). Returns the ids in order.
CREATE FUNCTION app.save_product_steps(p_product_id uuid, p_steps jsonb) RETURNS uuid[]
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    e jsonb;
    i integer := 0;
    v_step uuid;
    v_ids uuid[] := '{}';
  BEGIN
    PERFORM app.require_permission('catalog.edit');
    v_company := app.current_company_id();
    PERFORM 1 FROM public.products x WHERE x.company_id = v_company AND x.id = p_product_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_steps IS NULL OR jsonb_typeof(p_steps) <> 'array' OR jsonb_array_length(p_steps) > 50 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- Out of the way first (UNIQUE (product_id, position)).
    UPDATE public.product_steps s SET position = s.position + 100000
     WHERE s.company_id = v_company AND s.product_id = p_product_id;
    FOR e IN SELECT x FROM jsonb_array_elements(p_steps) AS x LOOP
      i := i + 1;
      PERFORM app._json_keys(e, ARRAY['id', 'name', 'photo_path']);
      v_step := app._j_uuid(e, 'id');
      IF v_step IS NULL THEN
        INSERT INTO public.product_steps (company_id, product_id, position, name, photo_path)
          VALUES (v_company, p_product_id, i, app._j_required_text(e, 'name', 80), app._j_required_text(e, 'photo_path', 300))
          RETURNING id INTO v_step;
      ELSE
        IF v_step = ANY (v_ids) THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        UPDATE public.product_steps s SET
          position   = i,
          active     = true,
          name       = CASE WHEN e ? 'name' THEN app._j_required_text(e, 'name', 80) ELSE s.name END,
          photo_path = CASE WHEN e ? 'photo_path' THEN app._j_required_text(e, 'photo_path', 300) ELSE s.photo_path END
         WHERE s.company_id = v_company AND s.product_id = p_product_id AND s.id = v_step;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
      END IF;
      v_ids := v_ids || v_step;
    END LOOP;
    UPDATE public.product_steps s SET active = false, position = i + o.n
      FROM (SELECT x.id, row_number() OVER (ORDER BY x.position, x.id)::integer AS n
              FROM public.product_steps x
             WHERE x.company_id = v_company AND x.product_id = p_product_id AND NOT (x.id = ANY (v_ids))) o
     WHERE s.id = o.id;
    RETURN v_ids;
  END
  $$;

-- Workshop people (faces for the shop phone). Never the wage (app.set_employee_hourly_cost,
-- wages.edit); a new employee starts at 0.
CREATE FUNCTION app.save_employee(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    v_user uuid;
  BEGIN
    PERFORM app.require_permission('employees.edit');
    v_company := app.current_company_id();
    PERFORM app._json_keys(p, ARRAY['id', 'display_name', 'face_photo_path', 'user_id', 'active']);
    v_id := app._j_uuid(p, 'id');
    v_user := app._j_uuid(p, 'user_id');
    IF v_user IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.company_id = v_company AND m.user_id = v_user) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p ? 'active' AND app._j_bool(p, 'active') IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_id IS NULL THEN
      INSERT INTO public.employees (company_id, display_name, face_photo_path, user_id, active)
        VALUES (v_company, app._j_required_text(p, 'display_name', 80), app._j_required_text(p, 'face_photo_path', 300), v_user,
                coalesce(app._j_bool(p, 'active'), true))
        RETURNING id INTO v_id;
    ELSE
      PERFORM 1 FROM public.employees x WHERE x.company_id = v_company AND x.id = v_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      UPDATE public.employees x SET
        display_name    = CASE WHEN p ? 'display_name' THEN app._j_required_text(p, 'display_name', 80) ELSE x.display_name END,
        face_photo_path = CASE WHEN p ? 'face_photo_path' THEN app._j_required_text(p, 'face_photo_path', 300) ELSE x.face_photo_path END,
        user_id         = CASE WHEN p ? 'user_id' THEN v_user ELSE x.user_id END,
        active          = CASE WHEN p ? 'active' THEN app._j_bool(p, 'active') ELSE x.active END
       WHERE x.company_id = v_company AND x.id = v_id;
    END IF;
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Reads
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.list_employees()
  RETURNS TABLE (id uuid, display_name text, face_photo_path text, user_id uuid, active boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  BEGIN
    PERFORM app.require_permission('employees.view');
    RETURN QUERY
      SELECT e.id, e.display_name, e.face_photo_path, e.user_id, e.active
        FROM public.employees e
       WHERE e.company_id = app.current_company_id()
       ORDER BY e.active DESC, e.display_name, e.id;
  END
  $$;

-- Open runs with their product's active steps in order; running = employees whose last event on
-- that step (in sequence, 0011 rules) is a start.
CREATE FUNCTION app.open_runs()
  RETURNS TABLE (run_id uuid, number integer, year integer, product_id uuid, quantity numeric, project_id uuid,
                 created_at timestamptz, steps jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_member();
    v_company := app.current_company_id();
    RETURN QUERY
      SELECT r.id, r.number, r.year, r.product_id, r.quantity, r.project_id, r.created_at,
             coalesce((
               SELECT jsonb_agg(jsonb_build_object(
                        'step_id', s.id, 'position', s.position,
                        'running', coalesce((
                          SELECT jsonb_agg(l.employee_id ORDER BY l.employee_id)
                            FROM (SELECT DISTINCT ON (e.employee_id) e.employee_id, e.kind
                                    FROM public.step_events e
                                   WHERE e.company_id = v_company AND e.run_id = r.id AND e.step_id = s.id
                                     AND app._step_in_sequence(e.check_reason, e.decision)
                                   ORDER BY e.employee_id, e.device_at DESC, e.server_at DESC, e.id DESC) l
                           WHERE l.kind = 'start'), '[]'::jsonb))
                      ORDER BY s.position)
                 FROM public.product_steps s
                WHERE s.company_id = v_company AND s.product_id = r.product_id AND s.active), '[]'::jsonb)
        FROM public.production_runs r
       WHERE r.company_id = v_company AND r.status = 'open'
       ORDER BY r.created_at, r.id;
  END
  $$;

-- Material lines waiting for the office: proposed or needs_check.
CREATE FUNCTION app.usages_to_confirm()
  RETURNS TABLE (id uuid, run_id uuid, item_id uuid, location_id uuid, direction text, proposed_qty_base numeric,
                 source text, status text, check_reason text, photo_path text, employee_id uuid, created_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  BEGIN
    PERFORM app.require_permission('production.confirm');
    RETURN QUERY
      SELECT u.id, u.run_id, u.item_id, u.location_id, u.direction::text, u.proposed_qty_base, u.source::text,
             u.status::text, u.check_reason, u.photo_path, u.employee_id, u.created_at
        FROM public.material_usages u
       WHERE u.company_id = app.current_company_id() AND u.status IN ('proposed', 'needs_check')
       ORDER BY u.created_at, u.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Ownership and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION auth._event_by(uuid, uuid, uuid, text, uuid) OWNER TO app_owner;
ALTER FUNCTION app._require_user_admin() OWNER TO app_owner;
ALTER FUNCTION app._covers_role(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._guard_person(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._j_required_text(jsonb, text, integer) OWNER TO app_owner;
ALTER FUNCTION app.create_member(text, text, uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.create_shop_account(text, uuid) OWNER TO app_owner;
ALTER FUNCTION app.set_member_active(uuid, boolean) OWNER TO app_owner;
ALTER FUNCTION app.reset_pin(uuid) OWNER TO app_owner;
ALTER FUNCTION app.unlock_member(uuid) OWNER TO app_owner;
ALTER FUNCTION app.list_members() OWNER TO app_owner;
ALTER FUNCTION app.list_assignable_roles() OWNER TO app_owner;
ALTER FUNCTION app.save_unit(jsonb) OWNER TO app_owner;
ALTER FUNCTION app.save_item(jsonb) OWNER TO app_owner;
ALTER FUNCTION app.save_location(jsonb) OWNER TO app_owner;
ALTER FUNCTION app.save_product(jsonb) OWNER TO app_owner;
ALTER FUNCTION app.save_product_steps(uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.save_employee(jsonb) OWNER TO app_owner;
ALTER FUNCTION app.list_employees() OWNER TO app_owner;
ALTER FUNCTION app.open_runs() OWNER TO app_owner;
ALTER FUNCTION app.usages_to_confirm() OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION auth._event_by(uuid, uuid, uuid, text, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._require_user_admin() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._covers_role(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._guard_person(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._j_required_text(jsonb, text, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.create_member(text, text, uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.create_shop_account(text, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_member_active(uuid, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.reset_pin(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.unlock_member(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.list_members() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.list_assignable_roles() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.save_unit(jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.save_item(jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.save_location(jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.save_product(jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.save_product_steps(uuid, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.save_employee(jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.list_employees() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.open_runs() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.usages_to_confirm() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.create_member(text, text, uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.create_shop_account(text, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.set_member_active(uuid, boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app.reset_pin(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.unlock_member(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.list_members() TO app_user;
GRANT EXECUTE ON FUNCTION app.list_assignable_roles() TO app_user;
GRANT EXECUTE ON FUNCTION app.save_unit(jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.save_item(jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.save_location(jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.save_product(jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.save_product_steps(uuid, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.save_employee(jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.list_employees() TO app_user;
GRANT EXECUTE ON FUNCTION app.open_runs() TO app_user;
GRANT EXECUTE ON FUNCTION app.usages_to_confirm() TO app_user;

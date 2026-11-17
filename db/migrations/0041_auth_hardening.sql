-- 0041: security review fixes on login, people admin and files (Plan 4 Block A review).
-- Behaviour choices approved by Ali (DECISIONS 2026-11-17, "Security review answers (Block A)").
--
-- 1. "May choose a new PIN" (auth.device_secrets.may_set_pin) now expires: may_set_pin_until, 24 h
--    after the enrolment or the reset. auth.pin_context and auth.set_pin accept a phone only while
--    the flag is on AND not expired. auth.set_pin clears the flag on EVERY phone of the person (a
--    second phone's stale right can no longer replace the PIN chosen on the first), and locks the
--    credential row before re-reading the flag (two phones racing: only the first wins).
-- 2. app.reset_pin(user, device) and app.unlock_member(user, device): the admin chooses the ONE
--    phone that may choose the new PIN (the person stands in front of him). It must be an active,
--    non-shop phone of that person in this company (else not_found). Every other phone of the
--    person loses the right, so a thief holding the person's phone (the one that caused the lock)
--    cannot set the PIN after an unlock. Unlock still forgets the old PIN. Old one-argument
--    signatures are dropped. reset_pin returns nothing now.
-- 3. QR only (API change: typed 8-digit codes refused); nothing here.
-- 4. devices.manage is removed: phones are managed only through the users.manage functions
--    (create_enrolment / revoke_device / list_devices). The direct INSERT / UPDATE grants and
--    policies on enrolled_devices for app_user are dropped (from 0002 / 0013), the code is removed
--    from roles, templates and the catalogue.
-- 5. create_enrolment refuses a person who is also a member of another company (like reset_pin):
--    a phone code would let one company take over a login that serves another. New error code
--    other_company (also used by reset_pin / unlock_member instead of forbidden_role).
-- 6. API change (shop sessions run only ops flagged shop); nothing here.
-- 7. app.register_file: per-company cap over the last 24 hours, 500 files or 1 GiB, and per
--    person, 100 files or 200 MiB (quota_exceeded). A retry of an already registered file is never refused by the cap.
-- 8. .gitignore; nothing here.
-- 9. Photo columns written by the people / set-up functions of 0039 (create_member, save_item,
--    save_location, save_product, save_product_steps, save_employee) take only `file:<uuid>`
--    (the value POST /v1/files gives); anything else -> invalid_event. Existing rows are untouched.
--    Older write paths (projects, partners, usage lines) are checked by the API contract only.

-- ---------------------------------------------------------------------------------------------
-- 1. may_set_pin expires after 24 h
-- ---------------------------------------------------------------------------------------------

ALTER TABLE auth.device_secrets ADD COLUMN may_set_pin_until timestamptz;
-- Rights already open: 24 h from the phone's enrolment (a reset made earlier has no time of its
-- own; the admin can redo it).
UPDATE auth.device_secrets SET may_set_pin_until = created_at + interval '24 hours' WHERE may_set_pin;
ALTER TABLE auth.device_secrets
  ADD CONSTRAINT device_secrets_pin_until_check CHECK (NOT may_set_pin OR may_set_pin_until IS NOT NULL);

-- 0038's redeem_enrolment, the personal phone's right now carries its 24 h limit.
CREATE OR REPLACE FUNCTION auth.redeem_enrolment(p_code_hash text, p_secret_hash text)
  RETURNS TABLE (device_id uuid, user_id uuid, company_id uuid, needs_pin boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    e auth.enrolments;
    v_dev uuid;
  BEGIN
    SELECT * INTO e FROM auth.enrolments en WHERE en.code_hash = p_code_hash FOR UPDATE;
    IF NOT FOUND OR e.used_at IS NOT NULL OR e.expires_at <= now() THEN
      RETURN;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.memberships m JOIN public.users u ON u.id = m.user_id
       WHERE m.company_id = e.company_id AND m.user_id = e.for_user_id
         AND m.active AND u.active AND u.is_shop_account = e.is_shop
    ) THEN
      RETURN;
    END IF;
    IF p_secret_hash IS NULL OR p_secret_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    INSERT INTO public.enrolled_devices (company_id, label, user_id, enrolled_by)
      VALUES (e.company_id, e.device_label, e.for_user_id, e.created_by)
      RETURNING id INTO v_dev;
    UPDATE auth.enrolments en SET used_at = now(), device_id = v_dev WHERE en.id = e.id;
    INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop, may_set_pin, may_set_pin_until)
      VALUES (v_dev, p_secret_hash, e.is_shop, NOT e.is_shop,
              CASE WHEN e.is_shop THEN NULL ELSE now() + interval '24 hours' END);
    IF NOT e.is_shop THEN
      INSERT INTO auth.credentials (user_id) VALUES (e.for_user_id) ON CONFLICT (user_id) DO NOTHING;
    END IF;
    PERFORM auth._event(e.company_id, e.for_user_id, v_dev, 'device_enrolled', e.created_by);
    RETURN QUERY SELECT v_dev, e.for_user_id, e.company_id, NOT e.is_shop;
  END
  $$;

CREATE OR REPLACE FUNCTION auth.pin_context(p_secret_hash text) RETURNS TABLE (user_id uuid, phone_e164 text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT d.user_id, c.phone_e164
      FROM auth.device_secrets ds
      JOIN auth._personal_device(p_secret_hash) d ON d.device_id = ds.device_id
      LEFT JOIN auth.credentials c ON c.user_id = d.user_id
     WHERE ds.secret_hash = p_secret_hash AND ds.may_set_pin AND ds.may_set_pin_until > now()
  $$;

-- Sets the PIN from a phone whose right is open and not expired. The credential row is locked
-- first, then the right is read again (a second phone of the same person waiting here sees the
-- first one's commit, which closed every right). Clears the counter and any lock, ends the
-- person's sessions, and closes the right on ALL his phones.
CREATE OR REPLACE FUNCTION auth.set_pin(p_device_secret_hash text, p_pin_hash text, p_pin_salt text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    v_user uuid;
    v_company uuid;
    v_device uuid;
    v_was_locked boolean;
  BEGIN
    SELECT d.user_id, d.company_id, d.device_id INTO v_user, v_company, v_device
      FROM auth._personal_device(p_device_secret_hash) d
      JOIN auth.device_secrets ds ON ds.device_id = d.device_id
     WHERE ds.may_set_pin AND ds.may_set_pin_until > now();
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    IF p_pin_hash IS NULL OR p_pin_salt IS NULL OR btrim(p_pin_hash) = '' OR btrim(p_pin_salt) = ''
       OR length(p_pin_hash) > 512 OR length(p_pin_salt) > 512 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    INSERT INTO auth.credentials (user_id) VALUES (v_user) ON CONFLICT (user_id) DO NOTHING;
    SELECT c.locked_at IS NOT NULL INTO v_was_locked FROM auth.credentials c WHERE c.user_id = v_user FOR UPDATE;
    -- Read again under the lock (a new statement sees what committed meanwhile).
    PERFORM 1 FROM auth.device_secrets ds
      WHERE ds.device_id = v_device AND ds.may_set_pin AND ds.may_set_pin_until > now()
      FOR UPDATE;
    IF NOT FOUND THEN
      RETURN false;
    END IF;

    UPDATE auth.credentials c
       SET pin_hash = p_pin_hash, pin_salt = p_pin_salt, pin_set_at = now(), failed_count = 0, locked_at = NULL
     WHERE c.user_id = v_user;
    UPDATE auth.device_secrets ds SET may_set_pin = false, may_set_pin_until = NULL
      FROM public.enrolled_devices d
     WHERE d.id = ds.device_id AND d.user_id = v_user AND ds.may_set_pin;
    UPDATE auth.sessions s SET revoked_at = now() WHERE s.user_id = v_user AND s.revoked_at IS NULL;
    PERFORM auth._event(v_company, v_user, v_device, 'pin_set', NULL);
    IF v_was_locked THEN
      PERFORM auth._event(v_company, v_user, v_device, 'unlocked', NULL);
    END IF;
    RETURN true;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2 + 5. reset_pin / unlock_member on one chosen phone; other_company
-- ---------------------------------------------------------------------------------------------

DROP FUNCTION app.reset_pin(uuid);
DROP FUNCTION app.unlock_member(uuid);

-- One login (one PIN, its phones) serves every company the person belongs to: one company may
-- not reset it or hand out a phone for it.
CREATE FUNCTION app._refuse_other_company(p_company uuid, p_user_id uuid) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = p_user_id AND m.company_id <> p_company) THEN
      RAISE EXCEPTION 'other_company';
    END IF;
  END
  $$;

-- Forget the PIN of a person already guarded (_guard_person) and open the right to choose a new
-- one on p_device_id only: an active personal phone of that person in this company (not_found
-- otherwise). Every other phone of the person loses the right; his sessions end.
CREATE FUNCTION app._forget_pin(p_company uuid, p_user_id uuid, p_device_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user_id AND u.is_shop_account) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._refuse_other_company(p_company, p_user_id);
    -- Lock order as in auth.set_pin: the credential first, then the phone row (no deadlock).
    INSERT INTO auth.credentials (user_id) VALUES (p_user_id) ON CONFLICT (user_id) DO NOTHING;
    PERFORM 1 FROM auth.credentials c WHERE c.user_id = p_user_id FOR UPDATE;
    PERFORM 1
       FROM public.enrolled_devices d
       JOIN auth.device_secrets ds ON ds.device_id = d.id
      WHERE d.id = p_device_id AND d.company_id = p_company AND d.user_id = p_user_id
        AND d.revoked_at IS NULL AND NOT ds.is_shop
      FOR UPDATE OF ds;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE auth.credentials c SET pin_hash = NULL, pin_salt = NULL, pin_set_at = NULL WHERE c.user_id = p_user_id;
    UPDATE auth.device_secrets ds SET may_set_pin = false, may_set_pin_until = NULL
      FROM public.enrolled_devices d
     WHERE d.id = ds.device_id AND d.user_id = p_user_id AND ds.may_set_pin AND d.id <> p_device_id;
    UPDATE auth.device_secrets ds SET may_set_pin = true, may_set_pin_until = now() + interval '24 hours'
     WHERE ds.device_id = p_device_id;
    UPDATE auth.sessions s SET revoked_at = now() WHERE s.user_id = p_user_id AND s.revoked_at IS NULL;
    PERFORM auth._event_by(p_company, p_user_id, p_device_id, 'pin_reset', NULL);
  END
  $$;

-- Forget the PIN; the phone p_device_id (chosen by the admin, the person in front of him) may
-- choose a new one within 24 h (POST /v1/auth/pin). Lost phone: revoke it and make a new code.
CREATE FUNCTION app.reset_pin(p_user_id uuid, p_device_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
  BEGIN
    PERFORM app._guard_person(v_company, p_user_id);
    PERFORM app._forget_pin(v_company, p_user_id, p_device_id);
  END
  $$;

-- Unlock after too many wrong PINs: the old PIN is forgotten too and only p_device_id may choose
-- the new one (whoever caused the lock, maybe with the person's other phone, gets nothing).
-- true = was locked; false = not locked, nothing changed.
CREATE FUNCTION app.unlock_member(p_user_id uuid, p_device_id uuid) RETURNS boolean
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
    PERFORM auth._event_by(v_company, p_user_id, p_device_id, 'unlocked', NULL);
    PERFORM app._forget_pin(v_company, p_user_id, p_device_id);
    RETURN true;
  END
  $$;

-- 0039's create_enrolment, now refusing a person who is also in another company (other_company).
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
    PERFORM app._refuse_other_company(v_company, p_for_user_id);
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

ALTER FUNCTION app._refuse_other_company(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._forget_pin(uuid, uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.reset_pin(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.unlock_member(uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._refuse_other_company(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._forget_pin(uuid, uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.reset_pin(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.unlock_member(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reset_pin(uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.unlock_member(uuid, uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. devices.manage removed
-- ---------------------------------------------------------------------------------------------

DROP POLICY enrolled_devices_insert ON public.enrolled_devices;
DROP POLICY enrolled_devices_update ON public.enrolled_devices;
REVOKE INSERT (company_id, label, user_id) ON public.enrolled_devices FROM app_user;
REVOKE UPDATE (label, user_id, revoked_at) ON public.enrolled_devices FROM app_user;
REVOKE INSERT, UPDATE, DELETE ON public.enrolled_devices FROM app_user;

DELETE FROM public.role_permissions WHERE permission_code = 'devices.manage';
DELETE FROM public.template_role_permissions WHERE permission_code = 'devices.manage';
DELETE FROM public.permissions WHERE code = 'devices.manage';

-- ---------------------------------------------------------------------------------------------
-- 7. Daily upload cap per company
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.register_file(p_id uuid, p_kind text, p_mime text, p_bytes integer, p_sha256 text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    f public.files%ROWTYPE;
    v_n integer;
    v_total bigint;
    v_un integer;
    v_utotal bigint;
  BEGIN
    PERFORM app.require_member();
    v_company := app.current_company_id();
    IF p_id IS NULL
       OR p_kind IS NULL OR p_kind NOT IN ('catalog', 'material', 'document')
       OR p_mime IS NULL OR p_mime NOT IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')
       OR (p_mime = 'application/pdf' AND p_kind <> 'document')
       OR p_bytes IS NULL OR p_bytes < 1 OR p_bytes > 5242880
       OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO f FROM public.files x WHERE x.id = p_id;
    IF NOT FOUND THEN
      -- A new file: within the company's cap over the last 24 hours (serialised per company, so
      -- parallel uploads cannot all pass the same count).
      PERFORM pg_advisory_xact_lock(hashtext('files_quota'), hashtext(v_company::text));
      SELECT count(*)::integer, coalesce(sum(x.bytes), 0)::bigint INTO v_n, v_total
        FROM public.files x
       WHERE x.company_id = v_company AND x.created_at > now() - interval '24 hours';
      IF v_n >= 500 OR v_total + p_bytes > 1073741824 THEN
        RAISE EXCEPTION 'quota_exceeded';
      END IF;
      -- And per person (one member or a stolen shop phone cannot use up the company's window).
      SELECT count(*)::integer, coalesce(sum(x.bytes), 0)::bigint INTO v_un, v_utotal
        FROM public.files x
       WHERE x.company_id = v_company AND x.created_by = app.current_user_id()
         AND x.created_at > now() - interval '24 hours';
      IF v_un >= 100 OR v_utotal + p_bytes > 209715200 THEN
        RAISE EXCEPTION 'quota_exceeded';
      END IF;
      INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, created_by)
        VALUES (p_id, v_company, p_kind, p_mime, p_bytes, p_sha256, app.current_user_id())
        ON CONFLICT (id) DO NOTHING;
      IF FOUND THEN
        RETURN p_id;
      END IF;
      SELECT * INTO f FROM public.files x WHERE x.id = p_id;
    END IF;
    -- Already there (a retry, or a clash): the very same file of the same company, or refused.
    IF f.company_id <> v_company OR f.kind <> p_kind OR f.mime <> p_mime OR f.bytes <> p_bytes OR f.sha256 <> p_sha256 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN p_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Photo references: `file:<uuid>` only
-- ---------------------------------------------------------------------------------------------

-- The value of a photo column for an uploaded file. NULL / blank: invalid_event when required,
-- else NULL. Anything but `file:<uuid>` -> invalid_event. Returned lower-case.
CREATE FUNCTION app._photo_ref(p_value text, p_required boolean) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v text := nullif(btrim(p_value), '');
  BEGIN
    IF v IS NULL THEN
      IF p_required THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      RETURN NULL;
    END IF;
    IF v !~* '^file:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN lower(v);
  END
  $$;

CREATE FUNCTION app._j_photo(p jsonb, k text, p_required boolean) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app._photo_ref(app._j_text(p, k), p_required)
  $$;

ALTER FUNCTION app._photo_ref(text, boolean) OWNER TO app_owner;
ALTER FUNCTION app._j_photo(jsonb, text, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._photo_ref(text, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._j_photo(jsonb, text, boolean) FROM PUBLIC;

-- 0039's people / set-up functions, restated with the photo check (bodies otherwise unchanged;
-- CREATE OR REPLACE keeps their owner and grants).

-- A new person: user (name, face photo) + membership on an existing role + credential with the
-- phone number and no PIN (the PIN is chosen on the phone after an enrolment).
CREATE OR REPLACE FUNCTION app.create_member(p_display_name text, p_phone_e164 text, p_role_id uuid, p_face_photo_path text) RETURNS uuid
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

-- Items need a photo (the worker's button and the AI's reference). No code -> the next IT-nnnn;
-- no name -> the code. The base unit cannot change once the item has stock movements (every
-- quantity is stored in it).
CREATE OR REPLACE FUNCTION app.save_item(p jsonb) RETURNS uuid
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
          VALUES (v_company, v_code, coalesce(app._j_text(p, 'name'), v_code), app._j_photo(p, 'photo_path', true), v_unit,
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
          photo_path     = CASE WHEN p ? 'photo_path' THEN app._j_photo(p, 'photo_path', true) ELSE i.photo_path END,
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
CREATE OR REPLACE FUNCTION app.save_location(p jsonb) RETURNS uuid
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
          VALUES (v_company, v_kind, app._j_required_text(p, 'name', 80), app._j_photo(p, 'photo_path', false),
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
          photo_path = CASE WHEN p ? 'photo_path' THEN app._j_photo(p, 'photo_path', false) ELSE l.photo_path END,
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
CREATE OR REPLACE FUNCTION app.save_product(p jsonb) RETURNS uuid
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
          VALUES (v_company, app._j_required_text(p, 'name', 120), app._j_photo(p, 'photo_path', true),
                  coalesce(app._j_bool(p, 'active'), true), v_item)
          RETURNING id INTO v_id;
      ELSE
        PERFORM 1 FROM public.products x WHERE x.company_id = v_company AND x.id = v_id FOR UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        UPDATE public.products x SET
          name          = CASE WHEN p ? 'name' THEN app._j_required_text(p, 'name', 120) ELSE x.name END,
          photo_path    = CASE WHEN p ? 'photo_path' THEN app._j_photo(p, 'photo_path', true) ELSE x.photo_path END,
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
CREATE OR REPLACE FUNCTION app.save_product_steps(p_product_id uuid, p_steps jsonb) RETURNS uuid[]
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
          VALUES (v_company, p_product_id, i, app._j_required_text(e, 'name', 80), app._j_photo(e, 'photo_path', true))
          RETURNING id INTO v_step;
      ELSE
        IF v_step = ANY (v_ids) THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        UPDATE public.product_steps s SET
          position   = i,
          active     = true,
          name       = CASE WHEN e ? 'name' THEN app._j_required_text(e, 'name', 80) ELSE s.name END,
          photo_path = CASE WHEN e ? 'photo_path' THEN app._j_photo(e, 'photo_path', true) ELSE s.photo_path END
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
CREATE OR REPLACE FUNCTION app.save_employee(p jsonb) RETURNS uuid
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
        VALUES (v_company, app._j_required_text(p, 'display_name', 80), app._j_photo(p, 'face_photo_path', true), v_user,
                coalesce(app._j_bool(p, 'active'), true))
        RETURNING id INTO v_id;
    ELSE
      PERFORM 1 FROM public.employees x WHERE x.company_id = v_company AND x.id = v_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      UPDATE public.employees x SET
        display_name    = CASE WHEN p ? 'display_name' THEN app._j_required_text(p, 'display_name', 80) ELSE x.display_name END,
        face_photo_path = CASE WHEN p ? 'face_photo_path' THEN app._j_photo(p, 'face_photo_path', true) ELSE x.face_photo_path END,
        user_id         = CASE WHEN p ? 'user_id' THEN v_user ELSE x.user_id END,
        active          = CASE WHEN p ? 'active' THEN app._j_bool(p, 'active') ELSE x.active END
       WHERE x.company_id = v_company AND x.id = v_id;
    END IF;
    RETURN v_id;
  END
  $$;


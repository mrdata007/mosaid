-- 0112: the AI connector rules on EXISTING functions (MCP plan M1; moved out of 0098 at the rebase on
-- feature/plan-4b-web, because 0101 restates app.drive_level after 0098 and would have dropped the
-- connector guard on a fresh database). REVIEW STOP (security), same content as reviewed in 0098:
--   app.has_permission / app.my_permissions: through a connector device only connector-safe codes,
--     owner included (connector test inlined, once per call in my_permissions);
--   app.is_owner: false through a connector;
--   app.drive_level: restated from the 0101 body (RH root needs employees.edit, marches root
--     tenders.view), plus: the owner's "write everywhere" shortcut is skipped through a connector;
--   app.list_devices: + kind (phone / web / shop / connector);
--   auth.redeem_web_enrolment: marks a browser enrolment kind 'web'.
-- Every other session gets the same answers as before. A later migration that restates one of these
-- must keep the connector rule (db/test/ai-connectors-rights.test.ts fails otherwise).

-- 0012's body, plus: through a connector only connector-safe codes (owner included).
CREATE OR REPLACE FUNCTION app.has_permission(p_code text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1
        FROM public.memberships m
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        JOIN public.permissions p ON p.code = p_code
       WHERE m.company_id = app.current_company_id()
         AND m.user_id = app.current_user_id()
         AND r.active
         AND (r.is_owner OR EXISTS (
               SELECT 1 FROM public.role_permissions rp
                WHERE rp.company_id = r.company_id AND rp.role_id = r.id AND rp.permission_code = p.code))
         -- Inlined (not app.is_connector()): no nested definer call on the hot path; evaluated only
         -- for a code that is not connector-safe (measured, review M1).
         AND (p.connector_safe OR NOT EXISTS (SELECT 1 FROM public.enrolled_devices d
                               WHERE d.id = nullif(current_setting('app.device_id', true), '')::uuid AND d.kind = 'connector'))
    )
  $$;

-- 0012's body, plus: false through a connector (owner-only functions refuse an AI assistant).
CREATE OR REPLACE FUNCTION app.is_owner() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1
        FROM public.memberships m
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
       WHERE m.company_id = app.current_company_id()
         AND m.user_id = app.current_user_id()
         AND r.active
         AND r.is_owner
         AND NOT EXISTS (SELECT 1 FROM public.enrolled_devices d
                               WHERE d.id = nullif(current_setting('app.device_id', true), '')::uuid AND d.kind = 'connector')
    )
  $$;

-- 0012's body, plus the connector filter (the tiles an assistant may talk about).
CREATE OR REPLACE FUNCTION app.my_permissions() RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    -- The connector test once per call (a one-row CTE), not once per catalogue code.
    WITH dev AS (
      SELECT EXISTS (SELECT 1 FROM public.enrolled_devices d WHERE d.id = nullif(current_setting('app.device_id', true), '')::uuid AND d.kind = 'connector') AS connector
    )
    SELECT coalesce(array_agg(p.code ORDER BY p.code COLLATE "C"), '{}')
      FROM public.permissions p, dev
     WHERE (p.connector_safe OR NOT dev.connector)
       AND EXISTS (
       SELECT 1
         FROM public.memberships m
         JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        WHERE m.company_id = app.current_company_id()
          AND m.user_id = app.current_user_id()
          AND r.active
          AND (r.is_owner OR EXISTS (
                SELECT 1 FROM public.role_permissions rp
                 WHERE rp.company_id = r.company_id AND rp.role_id = r.id AND rp.permission_code = p.code))
     )
  $$;

-- 0101's drive_level: the owner's "write everywhere" shortcut is skipped through a connector, so an
-- owner's assistant takes the normal path (folder rules of the owner role, drive.view / drive.upload).
CREATE OR REPLACE FUNCTION app.drive_level(p_folder uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_role uuid;
    v_owner boolean;
    v_rule_folder uuid;
    v_level text;
    v_root_key text;
  BEGIN
    IF c IS NULL OR p_folder IS NULL THEN
      RETURN 'none';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder) THEN
      RETURN 'none';
    END IF;
    SELECT r.id, r.is_owner INTO v_role, v_owner
      FROM public.memberships m
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
     WHERE m.company_id = c AND m.user_id = app.current_user_id() AND r.active;
    IF v_role IS NULL THEN
      RETURN 'none';
    END IF;
    IF v_owner AND NOT app.is_connector() THEN
      RETURN 'write';
    END IF;
    IF NOT app.has_permission('drive.view') THEN
      RETURN 'none';
    END IF;
    -- The nearest folder with a rule: the folder itself, then its parents (depth bound: moves refuse cycles).
    WITH RECURSIVE up (id, parent_id, depth) AS (
      SELECT f.id, f.parent_id, 0 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder
      UNION ALL
      SELECT f.id, f.parent_id, u.depth + 1
        FROM public.drive_folders f JOIN up u ON f.company_id = c AND f.id = u.parent_id
       WHERE u.depth < 64
    )
    SELECT u.id INTO v_rule_folder
      FROM up u
     WHERE EXISTS (SELECT 1 FROM public.drive_folder_access a WHERE a.company_id = c AND a.folder_id = u.id)
     ORDER BY u.depth
     LIMIT 1;
    IF v_rule_folder IS NULL THEN
      v_level := 'write';
      -- Verdict D1 F2 + Ali decision 16 (0101): the RH system root without any rule is closed to whoever
      -- lacks employees.edit (owner, admin, rh; the Checker and finance are out);
      -- 0068: the marches root likewise to whoever lacks tenders.view.
      WITH RECURSIVE up2 (id, parent_id, system_key, depth) AS (
        SELECT f.id, f.parent_id, f.system_key, 0 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder
        UNION ALL
        SELECT f.id, f.parent_id, f.system_key, u.depth + 1
          FROM public.drive_folders f JOIN up2 u ON f.company_id = c AND f.id = u.parent_id
         WHERE u.depth < 64
      )
      SELECT up2.system_key INTO v_root_key FROM up2 WHERE up2.parent_id IS NULL;
      IF (v_root_key = 'rh' AND NOT app.has_permission('employees.edit'))
         OR (v_root_key = 'marches' AND NOT app.has_permission('tenders.view')) THEN
        RETURN 'none';
      END IF;
    ELSE
      SELECT a.level INTO v_level FROM public.drive_folder_access a
       WHERE a.company_id = c AND a.folder_id = v_rule_folder AND a.role_id = v_role;
      v_level := coalesce(v_level, 'none');
    END IF;
    IF v_level = 'write' AND NOT app.has_permission('drive.upload') THEN
      v_level := 'read';
    END IF;
    RETURN v_level;
  END
  $$;

-- 0039's list_devices, plus the device kind; a connection's "last seen" is its last call.
DROP FUNCTION app.list_devices();
CREATE FUNCTION app.list_devices()
  RETURNS TABLE (id uuid, label text, user_id uuid, display_name text, is_shop boolean, kind text,
                 enrolled_at timestamptz, revoked_at timestamptz, last_session_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app._require_user_admin();
  BEGIN
    RETURN QUERY
      SELECT d.id, d.label, d.user_id, u.display_name, coalesce(ds.is_shop, u.is_shop_account) AND d.kind <> 'connector', d.kind,
             d.enrolled_at, d.revoked_at,
             CASE WHEN d.kind = 'connector' THEN (SELECT cn.last_used_at FROM auth.connectors cn WHERE cn.device_id = d.id)
                  ELSE (SELECT max(s.created_at) FROM auth.sessions s WHERE s.device_id = d.id) END
        FROM public.enrolled_devices d
        LEFT JOIN public.users u ON u.id = d.user_id
        LEFT JOIN auth.device_secrets ds ON ds.device_id = d.id
       WHERE d.company_id = v_company
       ORDER BY d.enrolled_at DESC, d.id;
  END
  $$;

-- 0043's redeem_web_enrolment, now marking the new device as a browser.
CREATE OR REPLACE FUNCTION auth.redeem_web_enrolment(p_code_hash text, p_secret_hash text)
  RETURNS TABLE (device_id uuid, needs_pin boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    r record;
  BEGIN
    -- is_shop never changes on an enrolment row, so checking first is race-free.
    IF EXISTS (SELECT 1 FROM auth.enrolments en WHERE en.code_hash = p_code_hash AND en.is_shop) THEN
      RETURN;
    END IF;
    FOR r IN SELECT x.device_id, x.needs_pin FROM auth.redeem_enrolment(p_code_hash, p_secret_hash) x LOOP
      UPDATE public.enrolled_devices d SET kind = 'web' WHERE d.id = r.device_id AND d.kind = 'phone';
      device_id := r.device_id;
      needs_pin := r.needs_pin;
      RETURN NEXT;
    END LOOP;
  END
  $$;

ALTER FUNCTION auth.redeem_web_enrolment(text, text) OWNER TO app_owner;
ALTER FUNCTION app.list_devices() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.redeem_web_enrolment(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.list_devices() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.redeem_web_enrolment(text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION app.list_devices() TO app_user;

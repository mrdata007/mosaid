-- 0802: Guard Drive folder-management writes against non-owner privilege escalation (Issue #111).
--
-- Keeps app.drive_level, drive_folders_select, and drive_folder_access_select unchanged (preserving
-- Ali decision 16: Owner-set explicit rules on RH still decide, and drive.manage still sees the
-- folder tree / rule metadata).
--
-- Hardens the four folder-management functions restated verbatim from 0064_drive.sql:
--   1. app.drive_set_folder_access: Owner-only on RH / Marchés (and their descendants); on all
--      other folders, non-owner drive.manage must hold effective folder-rule 'write' access (not
--      'none' and not 'read'-only; not capped by drive.upload).
--   2. app.drive_move_folder: Owner-only on moves involving RH / Marchés (source, current parent,
--      or destination); non-owner drive.manage must hold folder-rule 'write' access on the folder,
--      its current parent (if any), and its target parent (if any).
--   3. app.drive_save_folder_once: non-owner drive.manage must hold folder-rule 'write' access on
--      p_parent (create) or p_id (update), and employees.edit under RH / tenders.view under Marchés.
--   4. app.drive_archive_folder: non-owner drive.manage must hold folder-rule 'write' access on
--      p_id and its current parent (if any), and employees.edit under RH / tenders.view under Marchés.

CREATE FUNCTION app._drive_require_folder_manage(p_folder uuid, p_owner_only_sensitive boolean) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_role uuid;
    v_sensitive_key text;
    v_rule_folder uuid;
    v_level text;
  BEGIN
    IF app.is_owner() THEN
      RETURN;
    END IF;
    IF c IS NULL OR p_folder IS NULL THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT r.id INTO v_role
      FROM public.memberships m
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
     WHERE m.company_id = c AND m.user_id = app.current_user_id() AND r.active;
    IF v_role IS NULL THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    WITH RECURSIVE up (id, parent_id, system_key, depth) AS (
      SELECT f.id, f.parent_id, f.system_key, 0 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder
      UNION ALL
      SELECT f.id, f.parent_id, f.system_key, u.depth + 1
        FROM public.drive_folders f JOIN up u ON f.company_id = c AND f.id = u.parent_id
       WHERE u.depth < 64
    )
    SELECT
      (SELECT u.system_key FROM up u WHERE u.system_key IN ('rh', 'marches') ORDER BY u.depth LIMIT 1),
      (SELECT u.id FROM up u
        WHERE EXISTS (SELECT 1 FROM public.drive_folder_access a WHERE a.company_id = c AND a.folder_id = u.id)
        ORDER BY u.depth LIMIT 1)
    INTO v_sensitive_key, v_rule_folder;
    IF v_sensitive_key IS NOT NULL THEN
      IF p_owner_only_sensitive
         OR (v_sensitive_key = 'rh' AND NOT app.has_permission('employees.edit'))
         OR (v_sensitive_key = 'marches' AND NOT app.has_permission('tenders.view')) THEN
        RAISE EXCEPTION 'forbidden_role';
      END IF;
    END IF;
    IF v_rule_folder IS NULL THEN
      v_level := 'write';
    ELSE
      SELECT a.level INTO v_level FROM public.drive_folder_access a
       WHERE a.company_id = c AND a.folder_id = v_rule_folder AND a.role_id = v_role;
      v_level := coalesce(v_level, 'none');
    END IF;
    IF v_level <> 'write' THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
  END
  $$;

ALTER FUNCTION app._drive_require_folder_manage(uuid, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._drive_require_folder_manage(uuid, boolean) FROM PUBLIC;

-- Restated verbatim from 0064_drive.sql:1262-1309 + _drive_require_folder_manage guard.
CREATE OR REPLACE FUNCTION app.drive_save_folder_once(p_event uuid, p_id uuid, p_parent uuid, p_name text, p_description text, p_position integer)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v uuid;
    h text;
    o public.drive_folders%ROWTYPE;
    v_name text;
    v_desc text := btrim(coalesce(p_description, ''));
  BEGIN
    PERFORM app.require_permission('drive.manage');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_id, p_parent, p_name, p_description, p_position)::text);
    v := app._event_begin(p_event, 'drive_folder', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v_name := app._drive_clean_name(p_name, 120);
    IF length(v_desc) > 2000 OR (p_position IS NOT NULL AND (p_position < 0 OR p_position > 100000)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      IF p_id IS NULL THEN
        IF p_parent IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_parent AND NOT f.archived) THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        IF p_parent IS NOT NULL THEN
          PERFORM app._drive_require_folder_manage(p_parent, false);
        END IF;
        INSERT INTO public.drive_folders (company_id, parent_id, name, description, position, created_by)
        VALUES (c, p_parent, v_name, v_desc, coalesce(p_position, 0), app.current_user_id())
        RETURNING id INTO v;
        PERFORM app._drive_log('folder_create', NULL, v, NULL, jsonb_build_object('name', v_name, 'parent', p_parent));
      ELSE
        SELECT * INTO o FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_id FOR UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        PERFORM app._drive_require_folder_manage(o.id, false);
        UPDATE public.drive_folders SET name = v_name, description = v_desc, position = coalesce(p_position, o.position) WHERE id = o.id;
        v := o.id;
        PERFORM app._drive_log('folder_update', NULL, v, NULL, jsonb_build_object('from', o.name, 'to', v_name));
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'code_taken';
    END;
    RETURN app._event_end(p_event, 'drive_folder', h, v);
  END
  $$;

-- Restated verbatim from 0064_drive.sql:1313-1357 + _drive_require_folder_manage guards.
CREATE OR REPLACE FUNCTION app.drive_move_folder(p_id uuid, p_parent uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    o public.drive_folders%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('drive.manage');
    c := app.current_company_id();
    SELECT * INTO o FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._drive_require_folder_manage(o.id, true);
    IF o.parent_id IS NOT NULL THEN
      PERFORM app._drive_require_folder_manage(o.parent_id, true);
    END IF;
    IF o.system_key IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF p_parent IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_parent AND NOT f.archived) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      PERFORM app._drive_require_folder_manage(p_parent, true);
      -- p_parent must not be p_id or below it.
      IF EXISTS (
        WITH RECURSIVE up (id, parent_id, depth) AS (
          SELECT f.id, f.parent_id, 0 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_parent
          UNION ALL
          SELECT f.id, f.parent_id, u.depth + 1 FROM public.drive_folders f JOIN up u ON f.company_id = c AND f.id = u.parent_id
           WHERE u.depth < 64
        )
        SELECT 1 FROM up WHERE up.id = p_id
      ) THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    END IF;
    IF o.parent_id IS NOT DISTINCT FROM p_parent THEN
      RETURN;
    END IF;
    BEGIN
      UPDATE public.drive_folders SET parent_id = p_parent WHERE id = o.id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'code_taken';
    END;
    PERFORM app._drive_log('folder_move', NULL, o.id, NULL, jsonb_build_object('from', o.parent_id, 'to', p_parent));
  END
  $$;

-- Restated verbatim from 0064_drive.sql:1359-1387 + _drive_require_folder_manage guards.
CREATE OR REPLACE FUNCTION app.drive_archive_folder(p_id uuid, p_archived boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    o public.drive_folders%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('drive.manage');
    SELECT * INTO o FROM public.drive_folders f WHERE f.company_id = app.current_company_id() AND f.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._drive_require_folder_manage(o.id, false);
    IF o.parent_id IS NOT NULL THEN
      PERFORM app._drive_require_folder_manage(o.parent_id, false);
    END IF;
    IF p_archived IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF o.system_key IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF o.archived = p_archived THEN
      RETURN;
    END IF;
    BEGIN
      UPDATE public.drive_folders SET archived = p_archived WHERE id = o.id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'code_taken';
    END;
    PERFORM app._drive_log(CASE WHEN p_archived THEN 'folder_archive' ELSE 'folder_unarchive' END, NULL, o.id, NULL, NULL);
  END
  $$;

-- Restated verbatim from 0064_drive.sql:1392-1433 + _drive_require_folder_manage guard.
CREATE OR REPLACE FUNCTION app.drive_set_folder_access(p_folder uuid, p_rules jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    r jsonb;
    v_role uuid;
    v_level text;
    v_seen uuid[] := '{}';
  BEGIN
    PERFORM app.require_permission('drive.manage');
    c := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_rules IS NULL OR jsonb_typeof(p_rules) <> 'array' OR jsonb_array_length(p_rules) > 100 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM 1 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder FOR UPDATE;
    PERFORM app._drive_require_folder_manage(p_folder, true);
    DELETE FROM public.drive_folder_access a WHERE a.company_id = c AND a.folder_id = p_folder;
    FOR r IN SELECT x FROM jsonb_array_elements(p_rules) x LOOP
      IF jsonb_typeof(r) <> 'object' OR jsonb_typeof(r -> 'role_id') <> 'string' OR jsonb_typeof(r -> 'level') <> 'string' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_role := (r ->> 'role_id')::uuid;
      v_level := r ->> 'level';
      IF v_level NOT IN ('read', 'write') OR v_role = ANY (v_seen) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.company_roles x WHERE x.company_id = c AND x.id = v_role) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF EXISTS (SELECT 1 FROM public.company_roles x WHERE x.company_id = c AND x.id = v_role AND x.is_owner) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_seen := v_seen || v_role;
      INSERT INTO public.drive_folder_access (company_id, folder_id, role_id, level) VALUES (c, p_folder, v_role, v_level);
    END LOOP;
    PERFORM app._drive_log('rights', NULL, p_folder, NULL, jsonb_build_object('rules', p_rules));
  END
  $$;

ALTER FUNCTION app.drive_save_folder_once(uuid, uuid, uuid, text, text, integer) OWNER TO app_owner;
ALTER FUNCTION app.drive_move_folder(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.drive_archive_folder(uuid, boolean) OWNER TO app_owner;
ALTER FUNCTION app.drive_set_folder_access(uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_save_folder_once(uuid, uuid, uuid, text, text, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_move_folder(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_archive_folder(uuid, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_set_folder_access(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_save_folder_once(uuid, uuid, uuid, text, text, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_move_folder(uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_archive_folder(uuid, boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_set_folder_access(uuid, jsonb) TO app_user;

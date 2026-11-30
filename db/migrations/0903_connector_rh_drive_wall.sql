-- 0903 (Issue #156): an AI connector never sees the RH Drive tree, even when the Owner has set an
-- explicit folder rule on RH (or on a folder under it).
--
-- Root cause: app.drive_level (0112) checked the RH root (employees.edit) only when NO folder rule
-- applied. Through a connector employees.edit is never held (not connector_safe, 0098 / 0161: "every
-- employees code stays refused through a connector"), so the RH tree was closed to the assistant
-- without a rule; but as soon as an Owner set a rule on RH, the rule branch answered the role's level
-- (read with drive.view, which IS connector_safe) and MCP lister / consulter / rechercher / search /
-- fetch (drive_documents.list / drive_documents.get, read through the drive_documents RLS policy ->
-- app.drive_doc_visible -> app.drive_level) returned worker CIN / RH document metadata.
--
-- Fix: app.drive_level restated from db/migrations/0112_connector_rules.sql (highest migration defining
-- it; helpers app.has_permission 0112, app.is_connector 0098, app.current_company_id unchanged since).
-- One change: the system root of the folder is found once, before the rule lookup, and through a
-- connector (app.is_connector()) the RH root answers 'none' whatever the folder rules say. The web /
-- phone path is unchanged (Ali decision 16: an Owner's explicit rule on RH still decides there).
-- Every RH read through a connector goes through this one function (drive_documents_select,
-- drive_folders_select, drive_can_read, drive_doc_visible), so no other function changes.
-- Owner / grants restated as 0064 (OWNER app_owner, no PUBLIC, app_user may execute).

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
    -- The system root of the folder (depth bound: moves refuse cycles).
    WITH RECURSIVE up2 (id, parent_id, system_key, depth) AS (
      SELECT f.id, f.parent_id, f.system_key, 0 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder
      UNION ALL
      SELECT f.id, f.parent_id, f.system_key, u.depth + 1
        FROM public.drive_folders f JOIN up2 u ON f.company_id = c AND f.id = u.parent_id
       WHERE u.depth < 64
    )
    SELECT up2.system_key INTO v_root_key FROM up2 WHERE up2.parent_id IS NULL;
    -- 0903 (#156): an AI connector never reads the RH tree, folder rule or not (employees codes are
    -- never connector-safe; an explicit Owner rule on RH opens it to people, not to their assistant).
    IF v_root_key = 'rh' AND app.is_connector() THEN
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

ALTER FUNCTION app.drive_level(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_level(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_level(uuid) TO app_user;

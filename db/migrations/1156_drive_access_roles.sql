-- 1156: Active non-owner company roles for Drive folder access rules (Issue #115).
--
-- Documents > Configuration > Espaces de travail > Droits d'accès previously called
-- roles.assignable (app.list_assignable_roles), which requires users.manage and filters out
-- roles with permissions the caller lacks. A drive.manage holder without users.manage failed
-- with 403 forbidden_role.
--
-- app.drive_access_roles() requires only drive.manage (owners pass via app.has_permission),
-- returns only id and name of active non-owner roles in the caller's company (no permission
-- codes, no owner role — drive_set_folder_access refuses the owner role anyway), and keeps
-- public.company_roles RLS owner-only and app.list_assignable_roles() users.manage-only.

CREATE FUNCTION app.drive_access_roles()
  RETURNS TABLE (id uuid, name text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('drive.manage');
    v_company := app.current_company_id();
    RETURN QUERY
      SELECT r.id, r.name
        FROM public.company_roles r
       WHERE r.company_id = v_company AND r.active AND NOT r.is_owner
       ORDER BY r.created_at, lower(r.name), r.id;
  END
  $$;

ALTER FUNCTION app.drive_access_roles() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_access_roles() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_access_roles() TO app_user;

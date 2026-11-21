-- 0251: project minutes follow the details rule; the unused name helper of 0250 goes (independent
-- check of 0250, lead decisions 2026-11-21).
--
-- 1. app.project_spent_minutes(uuid[]) (0066, definer) summed the minutes of ANY project id of the
--    company it was given: a caller could read the labour minutes of a project it may only see by
--    name (0250) or not at all. It now keeps only the ids of app.visible_projects(false) (the details
--    rule). Callers today: the API's projects.list and projects.get only (no SQL function calls it),
--    both as app_user -> EXECUTE revoked from PUBLIC, granted to app_user only (as 0066 did; restated
--    so the grant set is explicit here).
-- 2. app.can_see_project_name(uuid) (0250) is used by nothing (the projects row rule calls
--    app.visible_projects(true) directly): dropped. app.can_see_project and app._project_visible stay.

CREATE OR REPLACE FUNCTION app.project_spent_minutes(p_project_ids uuid[]) RETURNS TABLE (project_id uuid, minutes bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT l.project_id, sum(l.minutes)::bigint
      FROM public.timesheet_lines l
     WHERE l.company_id = app.current_company_id()
       AND l.project_id = ANY (p_project_ids)
       AND l.project_id IN (SELECT app.visible_projects(false))
     GROUP BY l.project_id
  $$;
ALTER FUNCTION app.project_spent_minutes(uuid[]) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.project_spent_minutes(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.project_spent_minutes(uuid[]) TO app_user;

DROP FUNCTION app.can_see_project_name(uuid);

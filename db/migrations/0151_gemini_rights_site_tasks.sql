-- 0151: Gemini rights review (feature/plan-4b-web, 2026-11-18), M1 read side: the site row rule on
-- tasks and timesheets. Triage: docs/reviews/feature-plan-4b-web-2026-11-18-gemini-rights-triage.md.
-- Test: db/test/gemini-rights-mediums.test.ts.
--
-- project_tasks, project_task_assignees and timesheet_lines were readable company-wide (0066), so the
-- chief of site A read the tasks (titles, deadlines, assignees) and a production user the hours of
-- site B. Now a row of a chantier project is read only by who may see that site (app.can_see_site:
-- owner, sites.view_all, or a member). Workshop projects (no chantiers row) are unchanged.
--
-- app._hidden_site_projects(): the caller's company's chantier projects the caller may NOT see
-- (definer: reads chantiers / chantier_members whatever the caller may read; never NULL). Called once
-- per query as a sub-select (an init plan), then an "= ANY" test per row; the same shape as the
-- stock fix's app._hidden_site_locations (0141, money-stock branch).
-- The other parts of each policy are the live ones (0066), unchanged.
--
-- Not here (see the triage): the write side (task_create_once, timesheet_log_once and their friends go
-- through app._require_open_project, which sales, invoices and expenses share; walling it would stop
-- Ventes invoicing a site), project_journal, chatter on project / project_task, and the project tag on
-- draft bills / expenses.

CREATE FUNCTION app._hidden_site_projects() RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(c.project_id), '{}'::uuid[])
      FROM public.chantiers c
     WHERE c.company_id = app.current_company_id()
       AND NOT app.can_see_site(c.project_id)
  $$;
ALTER FUNCTION app._hidden_site_projects() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._hidden_site_projects() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._hidden_site_projects() TO app_user;

ALTER POLICY project_tasks_select ON public.project_tasks
  USING (company_id = (SELECT app.current_company_id())
         AND NOT (project_id = ANY ((SELECT app._hidden_site_projects())::uuid[])));

-- An assignee row follows its task (the task's own policy applies inside the sub-select).
ALTER POLICY project_task_assignees_select ON public.project_task_assignees
  USING (company_id = (SELECT app.current_company_id())
         AND EXISTS (SELECT 1 FROM public.project_tasks x WHERE x.id = task_id));

ALTER POLICY timesheet_lines_select ON public.timesheet_lines
  USING (company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_permission('timesheets.log'))
         AND ((SELECT app.has_permission('timesheets.approve'))
              OR (SELECT app.has_permission('tasks.manage'))
              OR employee_id IN (SELECT unnest(app._my_employee_ids())))
         AND NOT (project_id = ANY ((SELECT app._hidden_site_projects())::uuid[])));

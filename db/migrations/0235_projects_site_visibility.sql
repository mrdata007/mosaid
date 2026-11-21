-- 0235: Enforce chantier site-membership isolation and role access on projects and project tasks (X1-001).
--
-- Previously, public.projects (0009) and public.project_tasks / stages / links (0066) had RLS
-- policies checking only company_id = app.current_company_id(). As a result:
--   1. chef_chantier (without sites.view_all) could bypass app.can_see_site() and read hidden
--      chantiers through projects.list / projects.get / projects.aggregate / tasks.*.
--   2. Unprivileged roles (worker, driver, magasin) lacking project/office permissions could
--      enumerate all company projects, chantiers, and tasks.
--
-- Fix: app.can_see_project(uuid) (SECURITY DEFINER so it can inspect public.chantiers without
-- RLS recursion) enforces:
--   - Chantiers (rows with a matching public.chantiers row): visible ONLY when app.can_see_site()
--     holds (owner, sites.view_all, or chantier_members).
--   - Non-chantier projects: visible to owner, roles with a project/task/timesheet/office-domain
--     permission, the project manager, or an employee assigned to a task on the project.

CREATE FUNCTION app.can_see_project(p_project uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.current_company_id() IS NOT NULL
       AND p_project IS NOT NULL
       AND EXISTS (
             SELECT 1
               FROM public.projects p
              WHERE p.company_id = app.current_company_id()
                AND p.id = p_project
                AND CASE
                      WHEN EXISTS (
                        SELECT 1
                          FROM public.chantiers c
                         WHERE c.company_id = p.company_id
                           AND c.project_id = p.id
                      ) THEN app.can_see_site(p.id)
                      ELSE (
                        app.is_owner()
                        OR app.has_permission('projects.manage')
                        OR app.has_permission('projects.assign_run')
                        OR app.has_permission('projects.close')
                        OR app.has_permission('tasks.manage')
                        OR app.has_permission('timesheets.log')
                        OR app.has_permission('production.manage')
                        OR app.has_permission('sales.view')
                        OR app.has_permission('purchases.view')
                        OR app.has_permission('costs.view')
                        OR app.has_permission('sites.view_all')
                        OR app.has_permission('partners.view')
                        OR app.has_permission('tenders.view')
                        OR app.has_permission('contracts.view')
                        OR p.manager_user_id = app.current_user_id()
                        OR EXISTS (
                             SELECT 1
                               FROM public.project_tasks t
                               JOIN public.project_task_assignees a
                                 ON a.company_id = t.company_id
                                AND a.task_id = t.id
                              WHERE t.company_id = p.company_id
                                AND t.project_id = p.id
                                AND a.employee_id = ANY (app._my_employee_ids())
                           )
                      )
                    END
           )
  $$;
ALTER FUNCTION app.can_see_project(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.can_see_project(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.can_see_project(uuid) TO app_user;

DROP POLICY projects_select ON public.projects;
CREATE POLICY projects_select ON public.projects FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND app.can_see_project(id));

DROP POLICY project_tag_links_select ON public.project_tag_links;
CREATE POLICY project_tag_links_select ON public.project_tag_links FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND app.can_see_project(project_id));

DROP POLICY project_task_stages_select ON public.project_task_stages;
CREATE POLICY project_task_stages_select ON public.project_task_stages FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND app.can_see_project(project_id));

DROP POLICY project_tasks_select ON public.project_tasks;
CREATE POLICY project_tasks_select ON public.project_tasks FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND app.can_see_project(project_id));

DROP POLICY project_task_assignees_select ON public.project_task_assignees;
CREATE POLICY project_task_assignees_select ON public.project_task_assignees FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND EXISTS (
               SELECT 1
                 FROM public.project_tasks t
                WHERE t.company_id = project_task_assignees.company_id
                  AND t.id = project_task_assignees.task_id
             ));

DROP POLICY project_task_tag_links_select ON public.project_task_tag_links;
CREATE POLICY project_task_tag_links_select ON public.project_task_tag_links FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND EXISTS (
               SELECT 1
                 FROM public.project_tasks t
                WHERE t.company_id = project_task_tag_links.company_id
                  AND t.id = project_task_tag_links.task_id
             ));

CREATE OR REPLACE VIEW public.project_sale_prices WITH (security_barrier = true) AS
  SELECT p.id, p.sale_price_centimes, p.sale_vat_centimes
    FROM public.projects p
   WHERE p.company_id = (SELECT app.current_company_id())
     AND (SELECT app.has_permission('sale_prices.view'))
     AND app.can_see_project(p.id);
ALTER VIEW public.project_sale_prices OWNER TO app_owner;
GRANT SELECT ON public.project_sale_prices TO app_user;

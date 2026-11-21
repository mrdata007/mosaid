-- 0250: project NAMES stay readable by the people who read the documents linked to a project
-- (X1-001 follow-up, lead decision 2026-11-21); faster project row rules.
--
-- 0235 tightened public.projects to app.can_see_project. That hid the project's name from roles that
-- read a quote, an order, an invoice, a bill or a stock move linked to it (rep, magasin; finance and
-- ventes for chantiers). Decision: whoever may see a linked document still sees the project's NAME;
-- only the project's DETAILS (tasks, stages, tags, assignees, sale price, costs) stay restricted.
--
-- 1. app.project_access() -> text[]: the caller's project rights in one call:
--      'sites_all'  owner or sites.view_all (every chantier, 0079 rule)
--      'details'    owner or one of the 0235 project / office codes (unchanged list)
--      'names'      a reader of documents linked to projects - sales.own (own quotes / orders),
--                   sales.view (quotes, orders, invoices), purchases.view (orders, bills),
--                   stock.view_movements (stock moves) - AND not site-scoped (app.stock_site_scoped,
--                   0170). A site-scoped caller (chef de chantier, site phone) keeps exactly the
--                   0235 view: its own chantiers only, as for site stock (0170).
-- 2. The 0235 rule with those rights. Chantier: 'sites_all', or a member, or (names AND 'names').
--    Other project: 'details', or (names AND 'names'), or its manager, or assigned to one of its tasks.
--      app._project_visible(project, access, my employee ids, names): one project (internal, not
--        granted to app_user: callers cannot pass rights they do not hold);
--      app.visible_projects(names) -> SETOF uuid: the same rule as ONE set-based query.
-- 3. app.can_see_project(p) (details, same answers as 0235) and app.can_see_project_name(p) (name).
-- 4. Row rules: projects -> NAME rule; project_tag_links, project_task_stages, project_tasks and the
--    project_sale_prices view -> DETAILS rule (assignees / task tags follow project_tasks, unchanged).
--    Each is "id IN (SELECT app.visible_projects(...))": an uncorrelated hashed subplan, so the rights
--    are read ONCE per statement (the 0170 hidden_stock_locations idea). 0235 called
--    app.can_see_project per row (~16 permission lookups each): 1.2-4.3 s to list 2,000 projects in
--    PGlite; now 9-45 ms (measured, db/test/projects-site-visibility.test.ts keeps a bound).
--    The API's projects.list / projects.get blank the labour figures (allocated / spent minutes) of a
--    project seen by name only (api/src/registry/projects.ts).

CREATE FUNCTION app.project_access() RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN app.current_company_id() IS NULL THEN '{}'::text[] ELSE array_remove(ARRAY[
      CASE WHEN app.is_owner() OR app.has_permission('sites.view_all') THEN 'sites_all' END,
      CASE WHEN app.is_owner()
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
                OR app.has_permission('contracts.view') THEN 'details' END,
      CASE WHEN (app.has_permission('sales.own')
                 OR app.has_permission('sales.view')
                 OR app.has_permission('purchases.view')
                 OR app.has_permission('stock.view_movements'))
                AND NOT app.stock_site_scoped() THEN 'names' END
    ]::text[], NULL) END
  $$;
ALTER FUNCTION app.project_access() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.project_access() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.project_access() TO app_user;

CREATE FUNCTION app._project_visible(p_project uuid, p_access text[], p_emps uuid[], p_names boolean) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (
             SELECT 1
               FROM public.projects p
              WHERE p.company_id = app.current_company_id()
                AND p.id = p_project
                AND CASE
                      WHEN EXISTS (SELECT 1 FROM public.chantiers c WHERE c.company_id = p.company_id AND c.project_id = p.id) THEN
                        'sites_all' = ANY (p_access)
                        OR (p_names AND 'names' = ANY (p_access))
                        OR EXISTS (SELECT 1 FROM public.chantier_members m
                                    WHERE m.company_id = p.company_id AND m.project_id = p.id AND m.user_id = app.current_user_id())
                      ELSE
                        'details' = ANY (p_access)
                        OR (p_names AND 'names' = ANY (p_access))
                        OR p.manager_user_id = app.current_user_id()
                        OR (cardinality(p_emps) > 0
                            AND EXISTS (SELECT 1
                                          FROM public.project_tasks t
                                          JOIN public.project_task_assignees a ON a.company_id = t.company_id AND a.task_id = t.id
                                         WHERE t.company_id = p.company_id AND t.project_id = p.id AND a.employee_id = ANY (p_emps)))
                    END
           )
  $$;
ALTER FUNCTION app._project_visible(uuid, text[], uuid[], boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._project_visible(uuid, text[], uuid[], boolean) FROM PUBLIC;

-- The set form of the same rule, for the row rules: ONE set-based query per statement (an
-- uncorrelated "id IN (SELECT ...)" -> hashed subplan), not one definer call per row.
CREATE FUNCTION app.visible_projects(p_names boolean) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH a AS MATERIALIZED (SELECT app.current_company_id() AS cid, app.current_user_id() AS me,
                      app.project_access() AS acc, app._my_employee_ids() AS emps)
    SELECT p.id
      FROM a
      JOIN public.projects p ON p.company_id = a.cid
      LEFT JOIN public.chantiers c ON c.company_id = p.company_id AND c.project_id = p.id
     WHERE CASE
             WHEN c.project_id IS NOT NULL THEN
               'sites_all' = ANY (a.acc)
               OR (p_names AND 'names' = ANY (a.acc))
               OR EXISTS (SELECT 1 FROM public.chantier_members m
                           WHERE m.company_id = p.company_id AND m.project_id = p.id AND m.user_id = a.me)
             ELSE
               'details' = ANY (a.acc)
               OR (p_names AND 'names' = ANY (a.acc))
               OR p.manager_user_id = a.me
               OR (cardinality(a.emps) > 0
                   AND EXISTS (SELECT 1
                                 FROM public.project_tasks t
                                 JOIN public.project_task_assignees x ON x.company_id = t.company_id AND x.task_id = t.id
                                WHERE t.company_id = p.company_id AND t.project_id = p.id AND x.employee_id = ANY (a.emps)))
           END
  $$;
ALTER FUNCTION app.visible_projects(boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.visible_projects(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.visible_projects(boolean) TO app_user;

-- Same answers as 0235 (the details rule).
CREATE OR REPLACE FUNCTION app.can_see_project(p_project uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT p_project IS NOT NULL AND app._project_visible(p_project, app.project_access(), app._my_employee_ids(), false)
  $$;

CREATE FUNCTION app.can_see_project_name(p_project uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT p_project IS NOT NULL AND app._project_visible(p_project, app.project_access(), app._my_employee_ids(), true)
  $$;
ALTER FUNCTION app.can_see_project_name(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.can_see_project_name(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.can_see_project_name(uuid) TO app_user;

ALTER POLICY projects_select ON public.projects
  USING (company_id = (SELECT app.current_company_id())
         AND id IN (SELECT app.visible_projects(true)));

ALTER POLICY project_tag_links_select ON public.project_tag_links
  USING (company_id = (SELECT app.current_company_id())
         AND project_id IN (SELECT app.visible_projects(false)));

ALTER POLICY project_task_stages_select ON public.project_task_stages
  USING (company_id = (SELECT app.current_company_id())
         AND project_id IN (SELECT app.visible_projects(false)));

ALTER POLICY project_tasks_select ON public.project_tasks
  USING (company_id = (SELECT app.current_company_id())
         AND project_id IN (SELECT app.visible_projects(false)));

CREATE OR REPLACE VIEW public.project_sale_prices WITH (security_barrier = true) AS
  SELECT p.id, p.sale_price_centimes, p.sale_vat_centimes
    FROM public.projects p
   WHERE p.company_id = (SELECT app.current_company_id())
     AND (SELECT app.has_permission('sale_prices.view'))
     AND p.id IN (SELECT app.visible_projects(false));

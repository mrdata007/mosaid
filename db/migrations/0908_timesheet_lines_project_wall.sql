-- #112: timesheet_lines_select (0066, the latest definition) was missed by the site-visibility migrations
-- (0235 / 0250 / 0402): it never applied the project wall, so a user who cannot see a chantier still read its
-- timesheet lines (employee, minutes, dates, notes). Restate it and add project_id IN (app.visible_projects(false)),
-- the same wall the other project-scoped tables use. Owner / sites.view_all users are unchanged (they see every project).
DROP POLICY timesheet_lines_select ON public.timesheet_lines;
CREATE POLICY timesheet_lines_select ON public.timesheet_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_permission('timesheets.log'))
         AND (employee_id IN (SELECT unnest(app._my_employee_ids()))
              OR (((SELECT app.has_permission('timesheets.approve'))
                   OR (SELECT app.has_permission('tasks.manage')))
                  AND project_id IN (SELECT app.visible_projects(false)))));
-- Lead: a person always sees their OWN lines (even on a project no longer visible to them);
-- approvers / task managers see other people's lines only on projects they may see.

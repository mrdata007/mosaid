-- 0050: work minutes for every member (Fable ruling 2026-11-18, "time is not money").
--
-- app.run_step_times(run) -> step, employee, minutes. Same figures as app.run_step_minutes (both
-- read app._run_minutes: frozen run_step_totals for a closed run, live intervals otherwise), but no
-- labour and no hourly cost, so it needs no costs.view: any member of the company (app.require_member,
-- the member-level guard 0013 gave app.list_employee_faces). Every member can already read the raw
-- start / stop events (step_events), so the minutes hide nothing. Labour stays behind costs.view in
-- app.run_step_minutes. Another company's run -> no rows (the company comes from the session).
-- Guard list (0013's every-function list cannot be edited): run_step_times = app.require_member().

CREATE FUNCTION app.run_step_times(p_run_id uuid)
  RETURNS TABLE (step_id uuid, employee_id uuid, minutes numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    RETURN QUERY
      SELECT m.step_id, m.employee_id, m.minutes
        FROM app._run_minutes(app.current_company_id()) m
       WHERE m.run_id = p_run_id
       ORDER BY m.step_id, m.employee_id;
  END
  $$;

ALTER FUNCTION app.run_step_times(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.run_step_times(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.run_step_times(uuid) TO app_user;

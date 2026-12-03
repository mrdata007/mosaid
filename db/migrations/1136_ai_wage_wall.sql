-- 1136 (Issue #268): no wage or per-employee labour cost reaches any AI model, enforced in the database.
-- An AI channel is app._payroll_ai_channel() (0950): app.ai_channel = '1' (set by the executor for every
-- model-backed transaction: MCP connector, voice assistant, text chat) OR a connector device.
--
-- Before this file the per-employee labour of a production run (minutes x the hourly cost copied on the start
-- event, so an hourly wage) left the database on the AI channel through runs.get and was dropped only by the MCP
-- tool host (api/src/mcp/tools-read.ts). Now:
--   1. app.run_step_minutes (the only callable source of per-employee labour) refuses on an AI channel
--      ('forbidden_role'); runs.get no longer calls it there (its SQL treats costs.view as absent on an AI
--      channel: labour, output value and the per-employee work lines come back blank).
--   2. The wage views employee_costs (hourly cost) and employee_day_rates (day rate) show no row on an AI channel,
--      even to an Owner holding wages.view on their own session.
-- The web / phone session is unchanged (no marker, no connector device).
--
-- Function source: app.run_step_minutes restated from db/migrations/0021_run_close.sql (its highest definition;
-- helpers app._run_minutes 0021, app.require_permission and app._payroll_ai_channel 0950 unchanged since), one
-- check added. Owner / grants restated as 0007 (OWNER app_owner, no PUBLIC, app_user may execute).
-- Views restated from 0013 (employee_costs) and 0080 (employee_day_rates), their only definitions, same columns,
-- one condition added; owner and grants restated as their sources.

CREATE OR REPLACE FUNCTION app.run_step_minutes(p_run_id uuid)
  RETURNS TABLE (step_id uuid, employee_id uuid, minutes numeric, labour_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('costs.view');
    -- 1136 (#268): per-employee labour is a wage; never on an AI channel, owner included.
    IF app._payroll_ai_channel() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN QUERY
      SELECT m.step_id, m.employee_id, m.minutes, m.labour_centimes
        FROM app._run_minutes(app.current_company_id()) m
       WHERE m.run_id = p_run_id
       ORDER BY m.step_id, m.employee_id;
  END
  $$;

ALTER FUNCTION app.run_step_minutes(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.run_step_minutes(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.run_step_minutes(uuid) TO app_user;

CREATE OR REPLACE VIEW public.employee_costs WITH (security_barrier = true) AS
  SELECT e.company_id, e.id, e.hourly_cost_centimes
    FROM public.employees e
   WHERE e.company_id = (SELECT app.current_company_id())
     AND (SELECT app.has_permission('wages.view'))
     AND NOT (SELECT app._payroll_ai_channel());

CREATE OR REPLACE VIEW public.employee_day_rates WITH (security_barrier = true) AS
  SELECT e.company_id, e.id, e.pay_basis, e.day_rate_centimes
    FROM public.employees e
   WHERE e.company_id = (SELECT app.current_company_id())
     AND (SELECT app.has_permission('wages.view'))
     AND NOT (SELECT app._payroll_ai_channel());
ALTER VIEW public.employee_costs OWNER TO app_owner;
ALTER VIEW public.employee_day_rates OWNER TO app_owner;
GRANT SELECT ON public.employee_costs TO app_user;
GRANT SELECT ON public.employee_day_rates TO app_user;

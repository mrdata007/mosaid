-- 0015: the wage rate gets its own door (Plan 2b Task 4).
--
-- Until now one check (employees insert / update) covered both the face and the wage. With
-- employees.edit and wages.edit separate, the column hourly_cost_centimes is no longer writable by
-- app_user at all: it is written only by app.set_employee_hourly_cost, behind wages.edit, and the
-- change is audited by the existing employees trigger (old and new value, who, device).
-- A new employee starts at 0 until someone with wages.edit sets the rate.

ALTER TABLE public.employees ALTER COLUMN hourly_cost_centimes SET DEFAULT 0;

REVOKE INSERT (hourly_cost_centimes), UPDATE (hourly_cost_centimes) ON public.employees FROM app_user;

-- invalid_amount: NULL or below 0. not_found: no such employee in the current company.
CREATE FUNCTION app.set_employee_hourly_cost(p_employee_id uuid, p_centimes bigint) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('wages.edit');
    v_company := app.current_company_id();
    IF p_centimes IS NULL OR p_centimes < 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    UPDATE public.employees e
       SET hourly_cost_centimes = p_centimes
     WHERE e.company_id = v_company AND e.id = p_employee_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;

ALTER FUNCTION app.set_employee_hourly_cost(uuid, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_employee_hourly_cost(uuid, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_employee_hourly_cost(uuid, bigint) TO app_user;

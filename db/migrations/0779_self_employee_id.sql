-- 0779: Block C2 — resolve the signed-in user's active employee row (employees.user_id, unique 0565:22)
-- so employees.faces can mark which employee is the current user without requiring employees.view.

CREATE FUNCTION app.my_employee_id() RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT e.id
      FROM public.employees e
     WHERE e.company_id = app.current_company_id()
       AND e.user_id = app.current_user_id()
       AND e.active
     LIMIT 1
  $$;

ALTER FUNCTION app.my_employee_id() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.my_employee_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_employee_id() TO app_user;

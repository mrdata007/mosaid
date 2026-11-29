-- 0801 (Issue #94): Enforce site privacy wall (app.can_see_site) and CIN/CNSS PII gate (employees.view)
-- across pointage monthly reporting: app._attendance_counted, app.attendance_month, app.workers_without_cnss,
-- and app.attendance_export_csv (which delegates to app.attendance_month).
--
-- Verbatim from db/migrations/0080_site_attendance.sql (highest migration defining all three functions):
--   1. app._attendance_counted: add AND app.can_see_site(d.project_id) so hidden sites (both when p_project
--      IS NULL and when a hidden p_project is passed) are excluded for callers without sites.view_all.
--   2. app.attendance_month: gate e.id_number and e.cnss_number on app.has_permission('employees.view')
--      (returns NULL without employees.view, matching api/src/registry/attendance.ts and app.worker_proposals_list).
--   3. app.workers_without_cnss: converted to plpgsql to enforce attendance.approve and year/month
--      validation unconditionally before joining public.employees (preventing planner nested-loop
--      short-circuit when 0 employees lack CNSS), and checks e.cnss_number IS NULL directly on
--      public.employees rather than on the masked m.cnss_number so callers without employees.view still
--      see only truly unregistered workers on visible sites while m.id_number remains NULL.
-- Owner and grants explicitly restated to match 0080 (app._attendance_counted stays revoked from app_user).

-- Internal: the counted rows of validated sheets in [p_from, p_to] on visible sites (a reversal counts minus one).
CREATE OR REPLACE FUNCTION app._attendance_counted(p_from date, p_to date, p_project uuid)
  RETURNS TABLE (employee_id uuid, project_id uuid, sign integer, state text, minutes integer, overtime_minutes integer)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT d.employee_id, d.project_id, CASE WHEN d.entry = 'reversal' THEN -1 ELSE 1 END, d.state, d.minutes, d.overtime_minutes
      FROM public.attendance_days d
      JOIN public.attendance_sheets s ON s.company_id = d.company_id AND s.id = d.sheet_id
     WHERE d.company_id = app.current_company_id() AND app.can_see_site(d.project_id) AND s.status = 'valide' AND d.employee_id IS NOT NULL
       AND d.work_date BETWEEN p_from AND p_to AND (p_project IS NULL OR d.project_id = p_project)
  $$;

-- attendance.approve. The month list (header 5). Bad month -> invalid_event.
-- Site-scoped via app._attendance_counted (app.can_see_site); CIN/CNSS only with employees.view; wages only with wages.view.
CREATE OR REPLACE FUNCTION app.attendance_month(p_year integer, p_month integer, p_project uuid DEFAULT NULL)
  RETURNS TABLE (employee_id uuid, display_name text, worker_kind text, trade text, id_number text, cnss_number text,
                 identity_status text, full_days integer, half_days integer, overtime_minutes integer, worked_minutes integer,
                 sites jsonb, pay_basis text, gross_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_from date;
    v_wages boolean;
    v_ids boolean;
  BEGIN
    PERFORM app.require_permission('attendance.approve');
    IF p_year IS NULL OR p_month IS NULL OR p_year < 2000 OR p_year > 2100 OR p_month < 1 OR p_month > 12 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_from := make_date(p_year, p_month, 1);
    v_wages := app.has_permission('wages.view');
    v_ids := app.has_permission('employees.view');
    RETURN QUERY
      WITH k AS (SELECT * FROM app._attendance_counted(v_from, (v_from + interval '1 month' - interval '1 day')::date, p_project)),
      per_site AS (
        SELECT k.employee_id, k.project_id,
               sum(k.sign) FILTER (WHERE k.state = 'present')::integer AS f,
               sum(k.sign) FILTER (WHERE k.state = 'demi')::integer AS hf
          FROM k GROUP BY k.employee_id, k.project_id
      ),
      per_worker AS (
        SELECT k.employee_id,
               coalesce(sum(k.sign) FILTER (WHERE k.state = 'present'), 0)::integer AS f,
               coalesce(sum(k.sign) FILTER (WHERE k.state = 'demi'), 0)::integer AS hf,
               coalesce(sum(k.sign * k.overtime_minutes), 0)::integer AS ot,
               coalesce(sum(k.sign * k.minutes), 0)::integer AS wm
          FROM k GROUP BY k.employee_id
      )
      SELECT e.id, e.display_name, e.worker_kind, e.trade,
             CASE WHEN v_ids THEN e.id_number END,
             CASE WHEN v_ids THEN e.cnss_number END,
             coalesce((SELECT t.status::text FROM public.text_checks t
                        WHERE t.company_id = e.company_id AND t.subject_type = 'worker_identity' AND t.subject_id = e.id
                        ORDER BY t.subject_rev DESC LIMIT 1), 'none'),
             w.f, w.hf, w.ot, w.wm,
             coalesce((SELECT jsonb_agg(jsonb_build_object('projectId', ps.project_id, 'name', p.name,
                                                           'fullDays', coalesce(ps.f, 0), 'halfDays', coalesce(ps.hf, 0))
                                        ORDER BY p.name, ps.project_id)
                         FROM per_site ps JOIN public.projects p ON p.company_id = e.company_id AND p.id = ps.project_id
                        WHERE ps.employee_id = e.id AND (coalesce(ps.f, 0) <> 0 OR coalesce(ps.hf, 0) <> 0)), '[]'::jsonb),
             CASE WHEN v_wages THEN e.pay_basis END,
             CASE WHEN v_wages AND e.pay_basis = 'jour' AND e.day_rate_centimes IS NOT NULL
                  THEN round(e.day_rate_centimes * (w.f + w.hf / 2.0))::bigint END
        FROM per_worker w
        JOIN public.employees e ON e.company_id = app.current_company_id() AND e.id = w.employee_id
       WHERE w.f <> 0 OR w.hf <> 0 OR w.ot <> 0
       ORDER BY lower(e.display_name), e.id;
  END
  $$;

-- attendance.approve. Workers with counted days in the month on visible sites and no CNSS number (the red list).
CREATE OR REPLACE FUNCTION app.workers_without_cnss(p_year integer, p_month integer)
  RETURNS TABLE (employee_id uuid, display_name text, worker_kind text, id_number text, full_days integer, half_days integer, sites jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('attendance.approve');
    IF p_year IS NULL OR p_month IS NULL OR p_year < 2000 OR p_year > 2100 OR p_month < 1 OR p_month > 12 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN QUERY
      SELECT m.employee_id, m.display_name, m.worker_kind, m.id_number, m.full_days, m.half_days, m.sites
        FROM app.attendance_month(p_year, p_month, NULL) m
        JOIN public.employees e ON e.company_id = app.current_company_id() AND e.id = m.employee_id
       WHERE e.cnss_number IS NULL AND (m.full_days <> 0 OR m.half_days <> 0);
  END
  $$;

ALTER FUNCTION app._attendance_counted(date, date, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._attendance_counted(date, date, uuid) FROM PUBLIC;

ALTER FUNCTION app.attendance_month(integer, integer, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.attendance_month(integer, integer, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.attendance_month(integer, integer, uuid) TO app_user;

ALTER FUNCTION app.workers_without_cnss(integer, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.workers_without_cnss(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.workers_without_cnss(integer, integer) TO app_user;

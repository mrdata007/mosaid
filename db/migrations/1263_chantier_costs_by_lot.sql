-- Restated from 0079_chantiers.sql:829; only support for timesheet_line is new.
CREATE OR REPLACE FUNCTION app.assign_cost_lot(p_project uuid, p_source_type text, p_source_id uuid, p_lot uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_ok boolean;
  BEGIN
    PERFORM app.require_permission('sites.manage');
    PERFORM app._require_site(p_project);
    c := app.current_company_id();
    IF p_source_type IS NULL OR p_source_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_ok := CASE p_source_type
      WHEN 'stock_movement' THEN EXISTS (
        SELECT 1 FROM public.stock_movements m WHERE m.company_id = c AND m.id = p_source_id AND m.project_id = p_project)
      WHEN 'supplier_invoice_line' THEN EXISTS (
        SELECT 1 FROM public.supplier_invoice_lines l WHERE l.company_id = c AND l.id = p_source_id AND l.project_id = p_project)
      WHEN 'expense' THEN EXISTS (
        SELECT 1 FROM public.expenses e WHERE e.company_id = c AND e.id = p_source_id AND e.project_id = p_project)
      WHEN 'timesheet_line' THEN EXISTS (
        SELECT 1 FROM public.timesheet_lines l WHERE l.company_id = c AND l.id = p_source_id AND l.project_id = p_project)
      ELSE false END;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_lot IS NULL THEN
      DELETE FROM public.project_cost_lots x WHERE x.company_id = c AND x.source_type = p_source_type AND x.source_id = p_source_id;
      RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.project_lots l WHERE l.company_id = c AND l.project_id = p_project AND l.id = p_lot) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    INSERT INTO public.project_cost_lots (company_id, source_type, source_id, project_id, lot_id, assigned_by)
    VALUES (c, p_source_type, p_source_id, p_project, p_lot, app.current_user_id())
    ON CONFLICT (company_id, source_type, source_id)
    DO UPDATE SET project_id = EXCLUDED.project_id, lot_id = EXCLUDED.lot_id, assigned_by = EXCLUDED.assigned_by, assigned_at = now();
  END
  $$;
ALTER FUNCTION app.assign_cost_lot(uuid, text, uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.assign_cost_lot(uuid, text, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.assign_cost_lot(uuid, text, uuid, uuid) TO app_user;

-- A chantier's tagged actuals and the exact remainder of its authoritative project cost.
CREATE FUNCTION app.chantier_costs_by_lot(p_project uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_total bigint;
    v_attendance_replaced uuid[] := '{}'::uuid[];
    v_result jsonb;
  BEGIN
    PERFORM app.require_permission('costs.view');
    IF app._payroll_ai_channel() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    PERFORM app._require_site(p_project);
    PERFORM app.require_permission('sites.view');
    SELECT a.total_cost_centimes INTO v_total FROM app.project_actuals(p_project) a;

    -- 1262 applies an attendance replacement to the whole workday. Older installations use
    -- every validated timesheet. PL/pgSQL resolves this statement only if 1262 is installed.
    IF to_regprocedure('app._project_attendance_days(uuid,uuid)') IS NOT NULL THEN
      SELECT coalesce(array_agg(l.id), '{}'::uuid[]) INTO v_attendance_replaced
        FROM app._project_attendance_days(c, p_project) a
        JOIN public.timesheet_lines l ON l.company_id = c AND l.project_id = p_project
                                    AND l.employee_id = a.employee_id AND l.work_date = a.work_date
        JOIN public.project_cost_lots t ON t.company_id = c AND t.project_id = p_project
                                       AND t.source_type = 'timesheet_line' AND t.source_id = l.id
       WHERE l.status = 'validated';
    END IF;

    WITH amounts AS (
      SELECT 'stock_movement'::text AS source, m.id, -m.value_centimes AS cents
        FROM public.stock_movements m WHERE m.company_id = c AND m.project_id = p_project
      UNION ALL
      SELECT l.source, l.id, l.amount_centimes
        FROM app.project_cost_lines(p_project) l
       WHERE l.source IN ('supplier_invoice_line', 'expense')
      UNION ALL
      SELECT 'timesheet_line'::text, l.id, round(l.minutes::numeric * l.hourly_cost_centimes / 60)::bigint
        FROM public.timesheet_lines l
       WHERE l.company_id = c AND l.project_id = p_project AND l.status = 'validated'
         AND l.id <> ALL(v_attendance_replaced)
    ), assigned AS (
      SELECT t.lot_id, sum(a.cents) AS cents
        FROM public.project_cost_lots t
        JOIN amounts a ON a.source = t.source_type AND a.id = t.source_id
       WHERE t.company_id = c AND t.project_id = p_project
       GROUP BY t.lot_id
    )
    SELECT jsonb_build_object(
             'lots', coalesce(jsonb_agg(jsonb_build_object(
               'lotId', l.id, 'name', l.name, 'plannedAmountCentimes', l.planned_amount_centimes,
               'actualCentimes', coalesce(a.cents, 0)) ORDER BY l.position, l.no), '[]'::jsonb),
             'unassignedCentimes', v_total - coalesce(sum(a.cents), 0),
             'totalCentimes', v_total)
      INTO v_result
      FROM public.project_lots l LEFT JOIN assigned a ON a.lot_id = l.id
     WHERE l.company_id = c AND l.project_id = p_project;
    RETURN v_result;
  END
  $$;

ALTER FUNCTION app.chantier_costs_by_lot(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.chantier_costs_by_lot(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.chantier_costs_by_lot(uuid) TO app_user;

-- Restated from 0079_chantiers.sql:829; only timesheet_line support and stock reversal normalization are new.
CREATE OR REPLACE FUNCTION app.assign_cost_lot(p_project uuid, p_source_type text, p_source_id uuid, p_lot uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_ok boolean;
    v_source_id uuid := p_source_id;
  BEGIN
    PERFORM app.require_permission('sites.manage');
    PERFORM app._require_site(p_project);
    c := app.current_company_id();
    IF p_source_type IS NULL OR p_source_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_source_type = 'stock_movement' THEN
      SELECT o.id INTO v_source_id
        FROM public.stock_movements m
        JOIN public.stock_movements o ON o.company_id = m.company_id AND o.project_id = m.project_id
                                     AND o.id = coalesce(m.reverses_id, m.id)
       WHERE m.company_id = c AND m.id = p_source_id AND m.project_id = p_project;
    END IF;
    v_ok := CASE p_source_type
      WHEN 'stock_movement' THEN v_source_id IS NOT NULL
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
      DELETE FROM public.project_cost_lots x WHERE x.company_id = c AND x.source_type = p_source_type AND x.source_id = v_source_id;
      RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.project_lots l WHERE l.company_id = c AND l.project_id = p_project AND l.id = p_lot) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    INSERT INTO public.project_cost_lots (company_id, source_type, source_id, project_id, lot_id, assigned_by)
    VALUES (c, p_source_type, v_source_id, p_project, p_lot, app.current_user_id())
    ON CONFLICT (company_id, source_type, source_id)
    DO UPDATE SET project_id = EXCLUDED.project_id, lot_id = EXCLUDED.lot_id, assigned_by = EXCLUDED.assigned_by, assigned_at = now();
  END
  $$;
ALTER FUNCTION app.assign_cost_lot(uuid, text, uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.assign_cost_lot(uuid, text, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.assign_cost_lot(uuid, text, uuid, uuid) TO app_user;

-- A chantier's tagged actuals and the exact remainder of its authoritative project cost.
CREATE FUNCTION app.chantier_costs_by_lot(p_project uuid, p_include_assignable boolean DEFAULT false) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_total bigint;
    v_result jsonb;
  BEGIN
    PERFORM app.require_permission('costs.view');
    IF app._payroll_ai_channel() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    PERFORM app._require_site(p_project);
    PERFORM app.require_permission('sites.view');
    IF p_include_assignable THEN
      PERFORM app.require_permission('sites.manage');
    END IF;
    SELECT a.total_cost_centimes INTO v_total FROM app.project_actuals(p_project) a;

    WITH attendance AS MATERIALIZED (
      SELECT a.employee_id, a.work_date FROM app._project_attendance_days(c, p_project) a
    ), stock AS MATERIALIZED (
      -- A reversal follows the original stock row and its tag, whether assigned or not.
      SELECT coalesce(m.reverses_id, m.id) AS id, -sum(m.value_centimes) AS cents
        FROM public.stock_movements m WHERE m.company_id = c AND m.project_id = p_project
       GROUP BY coalesce(m.reverses_id, m.id)
    ), documents AS MATERIALIZED (
      SELECT l.source, l.id, l.label, l.doc_date, l.amount_centimes
        FROM app.project_cost_lines(p_project) l
       WHERE l.source IN ('supplier_invoice_line', 'expense')
    ), timesheets AS MATERIALIZED (
      SELECT l.id, l.employee_id, l.project_id, l.task_id, l.work_date,
             round(l.minutes::numeric * l.hourly_cost_centimes / 60)::bigint AS cents
        FROM public.timesheet_lines l
       WHERE l.company_id = c AND l.project_id = p_project AND l.status = 'validated'
         AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.employee_id = l.employee_id AND a.work_date = l.work_date)
    ), amounts AS (
      SELECT 'stock_movement'::text AS source, s.id, s.cents FROM stock s
      UNION ALL
      SELECT d.source, d.id, d.amount_centimes FROM documents d
      UNION ALL
      SELECT 'timesheet_line'::text, l.id, l.cents FROM timesheets l
    ), tags AS MATERIALIZED (
      SELECT t.source_type, t.source_id, t.lot_id FROM public.project_cost_lots t
       WHERE t.company_id = c AND t.project_id = p_project
    ), assigned AS (
      SELECT t.lot_id, sum(a.cents) AS cents
        FROM tags t JOIN amounts a ON a.source = t.source_type AND a.id = t.source_id
       GROUP BY t.lot_id
    ), summary AS (
      SELECT jsonb_build_object(
               'lots', coalesce(jsonb_agg(jsonb_build_object(
                 'lotId', l.id, 'name', l.name, 'plannedAmountCentimes', l.planned_amount_centimes,
                 'actualCentimes', coalesce(a.cents, 0)) ORDER BY l.position, l.no), '[]'::jsonb),
               'unassignedCentimes', v_total - coalesce(sum(a.cents), 0),
               'totalCentimes', v_total) AS result
        FROM public.project_lots l LEFT JOIN assigned a ON a.lot_id = l.id
       WHERE l.company_id = c AND l.project_id = p_project
    ), assignable AS (
      SELECT 'stock_movement'::text AS source, s.id, i.name AS label,
             (m.occurred_at AT TIME ZONE 'Africa/Casablanca')::date AS occurred_on, s.cents
        FROM stock s JOIN public.stock_movements m ON m.company_id = c AND m.project_id = p_project AND m.id = s.id
        JOIN public.items i ON i.company_id = c AND i.id = m.item_id
       WHERE p_include_assignable AND s.cents <> 0
      UNION ALL
      SELECT d.source, d.id, d.label, d.doc_date, d.amount_centimes FROM documents d
       WHERE p_include_assignable AND d.amount_centimes <> 0
      UNION ALL
      -- Match timesheet_lines_select (0908) while omitting per-person amounts, names, rates and notes.
      SELECT 'timesheet_line'::text, l.id, t.title, l.work_date, NULL::bigint
        FROM timesheets l LEFT JOIN public.project_tasks t
          ON t.company_id = c AND t.project_id = l.project_id AND t.id = l.task_id
       WHERE p_include_assignable AND l.cents <> 0 AND (SELECT app.has_permission('timesheets.log'))
         AND (l.employee_id IN (SELECT unnest(app._my_employee_ids()))
              OR (((SELECT app.has_permission('timesheets.approve')) OR (SELECT app.has_permission('tasks.manage')))
                  AND l.project_id IN (SELECT app.visible_projects(false))))
    )
    SELECT s.result || CASE WHEN p_include_assignable THEN jsonb_build_object('assignableCosts', (
             SELECT coalesce(jsonb_agg(jsonb_build_object(
                      'source', a.source, 'sourceId', a.id, 'label', a.label, 'occurredOn', a.occurred_on,
                      'actualCentimes', a.cents, 'lotId', t.lot_id)
                      ORDER BY a.occurred_on DESC NULLS LAST, a.source, a.id), '[]'::jsonb)
               FROM assignable a LEFT JOIN tags t ON t.source_type = a.source AND t.source_id = a.id
           )) ELSE '{}'::jsonb END
      INTO v_result FROM summary s;
    RETURN v_result;
  END
  $$;

ALTER FUNCTION app.chantier_costs_by_lot(uuid, boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.chantier_costs_by_lot(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.chantier_costs_by_lot(uuid, boolean) TO app_user;

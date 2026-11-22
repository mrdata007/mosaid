-- 0404: R2-T12-001 — enforce app.can_see_project() in SECURITY DEFINER project, task, and timesheet RPCs.
--
-- Previously, the SECURITY DEFINER project, task, and timesheet functions from 0066_project_tasks_and_timesheets.sql
-- checked only company_id = app.current_company_id() + the generic permission, bypassing 0235 / 0250 / 0251
-- chantier site-membership isolation (app.can_see_project).
--
-- Fix: restate each affected function (and internal write helpers _task_for_write, _timesheet_target_ok,
-- _timesheet_for_write) to enforce app.can_see_project() -> RAISE EXCEPTION 'not_found' (or filter by
-- app.visible_projects(false) / app.can_see_project() for read helpers task_spent_minutes and timesheet_line_cost).
-- Note: app.project_spent_minutes(uuid[]) was already guarded in 0251_project_minutes_guard.sql.

-- ---------------------------------------------------------------------------------------------
-- 1. Read helpers: task_spent_minutes, timesheet_line_cost
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.task_spent_minutes(p_task_ids uuid[]) RETURNS TABLE (task_id uuid, minutes bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT l.task_id, sum(l.minutes)::bigint
      FROM public.timesheet_lines l
     WHERE l.company_id = app.current_company_id()
       AND l.task_id = ANY (p_task_ids)
       AND l.project_id IN (SELECT app.visible_projects(false))
     GROUP BY l.task_id
  $$;

CREATE OR REPLACE FUNCTION app.timesheet_line_cost(p_line_id uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT round(l.minutes::numeric * l.hourly_cost_centimes / 60)::bigint
      FROM public.timesheet_lines l
     WHERE l.company_id = app.current_company_id()
       AND l.id = p_line_id
       AND app.has_permission('costs.view')
       AND app.can_see_project(l.project_id)
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Internal write helpers: _task_for_write, _timesheet_target_ok, _timesheet_for_write
-- ---------------------------------------------------------------------------------------------

-- A task that writes may be changed: of the company and visible (not_found), project open (project_closed).
-- Returns the row, locked (after the project's stages, see the lock order).
-- Covers task_update, task_set_stage, task_set_state, task_assign, and task_archive.
CREATE OR REPLACE FUNCTION app._task_for_write(p_task_id uuid) RETURNS public.project_tasks
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_project uuid;
    t public.project_tasks%ROWTYPE;
  BEGIN
    SELECT x.project_id INTO v_project FROM public.project_tasks x WHERE x.company_id = c AND x.id = p_task_id;
    IF v_project IS NULL OR NOT app.can_see_project(v_project) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._lock_project_stages(c, v_project);
    SELECT * INTO t FROM public.project_tasks x WHERE x.company_id = c AND x.id = p_task_id FOR UPDATE;
    PERFORM app._require_open_project(t.project_id);
    RETURN t;
  END
  $$;

-- Internal: project visible and open, task (when given) of that project, day not in the future (Casablanca).
-- Covers timesheet_log_once and target changes in timesheet_update.
CREATE OR REPLACE FUNCTION app._timesheet_target_ok(p_project_id uuid, p_task_id uuid, p_date date, p_minutes integer) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_minutes IS NULL OR p_minutes < 1 OR p_minutes > 1440 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    IF p_date IS NULL OR p_date > (now() AT TIME ZONE 'Africa/Casablanca')::date OR p_date < date '2000-01-01' THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF p_project_id IS NULL OR NOT app.can_see_project(p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._require_open_project(p_project_id);
    IF p_task_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.project_tasks t
                        WHERE t.company_id = app.current_company_id() AND t.id = p_task_id AND t.project_id = p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;

-- Internal: the draft line, locked, that the caller may change (else not_found / forbidden_role /
-- immutable_row for a validated one). Covers timesheet_update and timesheet_delete_draft.
CREATE OR REPLACE FUNCTION app._timesheet_for_write(p_line_id uuid) RETURNS public.timesheet_lines
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    l public.timesheet_lines%ROWTYPE;
  BEGIN
    SELECT * INTO l FROM public.timesheet_lines x WHERE x.company_id = app.current_company_id() AND x.id = p_line_id FOR UPDATE;
    IF NOT FOUND OR NOT app.can_see_project(l.project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._timesheet_employee_ok(l.employee_id);
    IF l.status = 'validated' THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN l;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Project write RPCs: project_update, project_set_health, close_project
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.project_update(p_project_id uuid, p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('projects.manage');
    IF NOT app.can_see_project(p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._project_apply_fields(p_project_id, p_fields);
  END
  $$;

CREATE OR REPLACE FUNCTION app.project_set_health(p_project_id uuid, p_health text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('projects.manage');
    IF p_health IS NOT NULL AND p_health NOT IN ('on_track', 'at_risk', 'off_track', 'on_hold', 'done') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NOT app.can_see_project(p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.projects SET health = p_health
     WHERE company_id = app.current_company_id() AND id = p_project_id AND health IS DISTINCT FROM p_health;
    IF NOT FOUND AND NOT EXISTS (SELECT 1 FROM public.projects x WHERE x.company_id = app.current_company_id() AND x.id = p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;

CREATE OR REPLACE FUNCTION app.close_project(p_project_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_status app.project_status;
  BEGIN
    PERFORM app.require_permission('projects.close');
    v_company := app.current_company_id();
    IF NOT app.can_see_project(p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT p.status INTO v_status FROM public.projects p
     WHERE p.company_id = v_company AND p.id = p_project_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status IN ('closed', 'cancelled') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF v_status <> 'accepted'
       OR EXISTS (SELECT 1 FROM public.production_runs r
                   WHERE r.company_id = v_company AND r.project_id = p_project_id AND r.status = 'open')
       OR EXISTS (SELECT 1 FROM public.timesheet_lines l
                   WHERE l.company_id = v_company AND l.project_id = p_project_id AND l.status = 'draft') THEN
      RAISE EXCEPTION 'project_not_closable';
    END IF;
    UPDATE public.projects
       SET status = 'closed', closed_at = now()
     WHERE company_id = v_company AND id = p_project_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Stage & task write RPCs: task_stage_save, task_stages_reorder, task_create_once
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.task_stage_save(p_project_id uuid, p_id uuid, p_name text, p_folded boolean, p_is_closed boolean) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v uuid;
  BEGIN
    PERFORM app.require_permission('tasks.manage');
    c := app.current_company_id();
    IF p_name IS NULL OR btrim(p_name) = '' OR length(btrim(p_name)) > 60 OR p_folded IS NULL OR p_is_closed IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.projects x WHERE x.company_id = c AND x.id = p_project_id)
       OR NOT app.can_see_project(p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._lock_project_stages(c, p_project_id);
    PERFORM app._require_open_project(p_project_id);
    IF p_id IS NULL THEN
      IF (SELECT count(*) FROM public.project_task_stages s WHERE s.company_id = c AND s.project_id = p_project_id) >= 30 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      INSERT INTO public.project_task_stages (company_id, project_id, name, position, folded, is_closed)
      VALUES (c, p_project_id, btrim(p_name),
              coalesce((SELECT max(s.position) FROM public.project_task_stages s WHERE s.company_id = c AND s.project_id = p_project_id), 0) + 1,
              p_folded, p_is_closed)
      RETURNING id INTO v;
    ELSE
      UPDATE public.project_task_stages SET name = btrim(p_name), folded = p_folded, is_closed = p_is_closed
       WHERE company_id = c AND project_id = p_project_id AND id = p_id
      RETURNING id INTO v;
      IF v IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    RETURN v;
  END
  $$;

CREATE OR REPLACE FUNCTION app.task_stages_reorder(p_project_id uuid, p_stage_ids uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
  BEGIN
    PERFORM app.require_permission('tasks.manage');
    c := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.projects x WHERE x.company_id = c AND x.id = p_project_id)
       OR NOT app.can_see_project(p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._lock_project_stages(c, p_project_id);
    PERFORM app._require_open_project(p_project_id);
    IF p_stage_ids IS NULL OR cardinality(p_stage_ids) <> (SELECT count(DISTINCT x) FROM unnest(p_stage_ids) x)
       OR (SELECT array_agg(x ORDER BY x) FROM unnest(p_stage_ids) x)
          IS DISTINCT FROM (SELECT array_agg(s.id ORDER BY s.id) FROM public.project_task_stages s WHERE s.company_id = c AND s.project_id = p_project_id) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.project_task_stages s SET position = o.n
      FROM unnest(p_stage_ids) WITH ORDINALITY AS o (id, n)
     WHERE s.company_id = c AND s.id = o.id AND s.position <> o.n;
  END
  $$;

CREATE OR REPLACE FUNCTION app.task_create_once(p_event uuid, p_project_id uuid, p_title text, p_stage_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v uuid;
    h text;
    v_stage uuid := p_stage_id;
    v_closed boolean;
  BEGIN
    PERFORM app.require_permission('tasks.manage');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_project_id, p_title, p_stage_id, p_fields)::text);
    v := app._event_begin(p_event, 'task_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_title IS NULL OR btrim(p_title) = '' OR length(btrim(p_title)) > 200 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.projects x WHERE x.company_id = c AND x.id = p_project_id)
       OR NOT app.can_see_project(p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._lock_project_stages(c, p_project_id);
    PERFORM app._require_open_project(p_project_id);
    IF v_stage IS NULL THEN
      SELECT s.id INTO v_stage FROM public.project_task_stages s
       WHERE s.company_id = c AND s.project_id = p_project_id ORDER BY s.position, s.id LIMIT 1;
    END IF;
    SELECT s.is_closed INTO v_closed FROM public.project_task_stages s
     WHERE s.company_id = c AND s.project_id = p_project_id AND s.id = v_stage;
    IF v_closed IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    INSERT INTO public.project_tasks (company_id, project_id, title, stage_id, position, state, closed_at, created_by)
    VALUES (c, p_project_id, btrim(p_title), v_stage,
            coalesce((SELECT max(t.position) FROM public.project_tasks t WHERE t.company_id = c AND t.stage_id = v_stage), 0) + 1,
            CASE WHEN v_closed THEN 'done' ELSE 'in_progress' END, CASE WHEN v_closed THEN now() END,
            app.current_user_id())
    RETURNING id INTO v;
    PERFORM app._task_apply_fields(v, coalesce(p_fields, '{}'::jsonb));
    RETURN app._event_end(p_event, 'task_create', h, v);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Timesheet & cost write RPCs: timesheet_validate, set_project_cost_kind
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.timesheet_validate(p_line_ids uuid[]) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_ids uuid[];
    v_p uuid;
    n integer;
  BEGIN
    PERFORM app.require_permission('timesheets.approve');
    c := app.current_company_id();
    v_ids := ARRAY(SELECT DISTINCT x FROM unnest(coalesce(p_line_ids, '{}')) x WHERE x IS NOT NULL);
    IF cardinality(v_ids) = 0 OR cardinality(v_ids) > 200 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF (SELECT count(*) FROM public.timesheet_lines l
         WHERE l.company_id = c AND l.id = ANY (v_ids) AND app.can_see_project(l.project_id)) <> cardinality(v_ids) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    FOR v_p IN SELECT DISTINCT l.project_id FROM public.timesheet_lines l
                WHERE l.company_id = c AND l.id = ANY (v_ids) AND l.status = 'draft' ORDER BY l.project_id LOOP
      PERFORM app._require_open_project(v_p);
    END LOOP;
    UPDATE public.timesheet_lines
       SET status = 'validated', validated_by = app.current_user_id(), validated_at = now()
     WHERE company_id = c AND id = ANY (v_ids) AND status = 'draft';
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
  END
  $$;

CREATE OR REPLACE FUNCTION app.set_project_cost_kind(p_source text, p_id uuid, p_kind text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_project uuid;
    v_item uuid;
  BEGIN
    PERFORM app.require_permission('projects.assign_run');
    c := app.current_company_id();
    IF p_kind IS NOT NULL AND p_kind NOT IN ('subcontracting', 'equipment', 'transport', 'bank_fees', 'penalties', 'other') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_source IS NOT DISTINCT FROM 'supplier_invoice_line' THEN
      SELECT l.project_id, l.item_id INTO v_project, v_item FROM public.supplier_invoice_lines l
       WHERE l.company_id = c AND l.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_item IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF NOT app.can_see_project(v_project) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      PERFORM app._require_open_project(v_project);
      UPDATE public.supplier_invoice_lines SET cost_kind = p_kind WHERE id = p_id AND cost_kind IS DISTINCT FROM p_kind;
    ELSIF p_source IS NOT DISTINCT FROM 'expense' THEN
      SELECT e.project_id INTO v_project FROM public.expenses e WHERE e.company_id = c AND e.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF NOT app.can_see_project(v_project) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      PERFORM app._require_open_project(v_project);
      UPDATE public.expenses SET cost_kind = p_kind WHERE id = p_id AND cost_kind IS DISTINCT FROM p_kind;
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Project read RPCs: project_actuals, project_cost_lines, project_other_by_kind,
--    project_sheet, project_journal
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.project_actuals(p_project_id uuid) RETURNS app.project_actuals
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    res app.project_actuals;
    v_company uuid;
    v_found boolean;
    v_base bigint;
    v_ht boolean;
    ts record;
  BEGIN
    PERFORM app.require_permission('costs.view');
    v_company := app.current_company_id();
    SELECT true, p.sale_price_centimes, p.sale_vat_centimes
      INTO v_found, res.sale_price_centimes, res.sale_vat_centimes
      FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id;
    IF v_found IS NULL OR NOT app.can_see_project(p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT c.cost_basis = 'ht' INTO v_ht FROM public.companies c WHERE c.id = v_company;

    SELECT coalesce(-sum(m.value_centimes), 0)::bigint INTO res.materials_centimes
      FROM public.stock_movements m
     WHERE m.company_id = v_company AND m.project_id = p_project_id;

    SELECT coalesce(round(sum(i.minutes), 3), 0),
           coalesce(sum(i.labour_centimes), 0)::bigint
      INTO res.labour_minutes, res.labour_centimes
      FROM app._run_minutes(v_company) i
      JOIN public.production_runs r ON r.company_id = v_company AND r.id = i.run_id
     WHERE r.project_id = p_project_id;

    SELECT * INTO ts FROM app._timesheet_labour(v_company, p_project_id);
    IF ts.minutes > 0 THEN
      res.labour_minutes := res.labour_minutes + ts.minutes;
      res.labour_centimes := res.labour_centimes + ts.centimes;
    END IF;

    SELECT coalesce(sum(x.amount), 0)::bigint INTO res.other_centimes
      FROM (
        SELECT CASE s.kind WHEN 'credit_note' THEN -1 ELSE 1 END
               * (coalesce(l.line_total_centimes, 0) - CASE WHEN v_ht THEN coalesce(l.vat_centimes, 0) ELSE 0 END) AS amount
          FROM public.supplier_invoice_lines l
          JOIN public.supplier_invoices s ON s.id = l.supplier_invoice_id
         WHERE l.company_id = v_company AND l.project_id = p_project_id AND l.item_id IS NULL
           AND s.status = 'confirmed' AND s.kind IN ('invoice', 'credit_note')
        UNION ALL
        SELECT e.total_centimes - CASE WHEN v_ht THEN e.vat_centimes ELSE 0 END
          FROM public.expenses e
         WHERE e.company_id = v_company AND e.project_id = p_project_id AND e.status = 'confirmed'
      ) x;

    res.total_cost_centimes := res.materials_centimes + res.labour_centimes + res.other_centimes;
    v_base := res.sale_price_centimes - res.sale_vat_centimes;   -- NULL when no sale price
    res.gross_margin_centimes := v_base - res.total_cost_centimes;
    IF v_base > 0 THEN
      res.gross_margin_bp := round(res.gross_margin_centimes::numeric * 10000 / v_base)::integer;
    END IF;
    RETURN res;
  END
  $$;

CREATE OR REPLACE FUNCTION app.project_cost_lines(p_project_id uuid)
  RETURNS TABLE (source text, id uuid, doc_id uuid, doc_date date, label text, kind text, kind_set boolean, amount_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_ht boolean;
  BEGIN
    PERFORM app.require_permission('costs.view');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id)
       OR NOT app.can_see_project(p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT c.cost_basis = 'ht' INTO v_ht FROM public.companies c WHERE c.id = v_company;
    RETURN QUERY
      SELECT x.source, x.id, x.doc_id, x.doc_date, x.label, x.kind, x.kind_set, x.amount
        FROM (
          SELECT 'supplier_invoice_line'::text AS source, l.id, s.id AS doc_id, s.invoice_date AS doc_date,
                 coalesce(nullif(btrim(l.description), ''), su.name, s.supplier_ref) AS label,
                 coalesce(l.cost_kind, 'other') AS kind, l.cost_kind IS NOT NULL AS kind_set,
                 (CASE s.kind WHEN 'credit_note' THEN -1 ELSE 1 END
                  * (coalesce(l.line_total_centimes, 0) - CASE WHEN v_ht THEN coalesce(l.vat_centimes, 0) ELSE 0 END))::bigint AS amount
            FROM public.supplier_invoice_lines l
            JOIN public.supplier_invoices s ON s.id = l.supplier_invoice_id
            LEFT JOIN public.suppliers su ON su.company_id = s.company_id AND su.id = s.supplier_id
           WHERE l.company_id = v_company AND l.project_id = p_project_id AND l.item_id IS NULL
             AND s.status = 'confirmed' AND s.kind IN ('invoice', 'credit_note')
          UNION ALL
          SELECT 'expense', e.id, e.id, e.expense_date, coalesce(cat.name, su.name),
                 coalesce(e.cost_kind, cat.cost_kind, 'other'), e.cost_kind IS NOT NULL,
                 (e.total_centimes - CASE WHEN v_ht THEN e.vat_centimes ELSE 0 END)::bigint
            FROM public.expenses e
            LEFT JOIN public.expense_categories cat ON cat.company_id = e.company_id AND cat.id = e.category_id
            LEFT JOIN public.suppliers su ON su.company_id = e.company_id AND su.id = e.supplier_id
           WHERE e.company_id = v_company AND e.project_id = p_project_id AND e.status = 'confirmed'
        ) x
       ORDER BY x.doc_date NULLS LAST, x.source, x.id;
  END
  $$;

CREATE OR REPLACE FUNCTION app.project_other_by_kind(p_project_id uuid) RETURNS TABLE (kind text, amount_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('costs.view');
    IF NOT app.can_see_project(p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY
      WITH lines AS MATERIALIZED (SELECT * FROM app.project_cost_lines(p_project_id))
      SELECT k.kind, coalesce((SELECT sum(l.amount_centimes) FROM lines l WHERE l.kind = k.kind), 0)::bigint
        FROM unnest(ARRAY['subcontracting', 'equipment', 'transport', 'bank_fees', 'penalties', 'other']) WITH ORDINALITY AS k (kind, n)
       ORDER BY k.n;
  END
  $$;

CREATE OR REPLACE FUNCTION app.project_sheet(p_project_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    a app.project_actuals;
    ts record;
    b public.project_budgets%ROWTYPE;
    v_planned jsonb;
  BEGIN
    PERFORM app.require_permission('costs.view');
    c := app.current_company_id();
    IF NOT app.can_see_project(p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    a := app.project_actuals(p_project_id);   -- not_found for another company's project
    SELECT * INTO ts FROM app._timesheet_labour(c, p_project_id);
    SELECT * INTO b FROM public.project_budgets x WHERE x.company_id = c AND x.project_id = p_project_id;
    SELECT jsonb_object_agg(t.kind::text, t.planned_centimes) INTO v_planned FROM app.project_budget_totals(p_project_id) t;
    RETURN jsonb_build_object(
      'planned', jsonb_build_object(
        'materialCentimes', (v_planned ->> 'material')::bigint,
        'labourCentimes', (v_planned ->> 'labour')::bigint,
        'overheadCentimes', (v_planned ->> 'overhead')::bigint,
        'otherCentimes', (v_planned ->> 'other')::bigint,
        'totalCentimes', (SELECT sum(v.value::bigint) FROM jsonb_each_text(v_planned) v),
        'salePriceCentimes', b.planned_sale_price_centimes,
        'saleVatCentimes', CASE WHEN b.project_id IS NULL THEN NULL ELSE b.planned_sale_vat_centimes END,
        'frozen', CASE WHEN b.project_id IS NULL THEN NULL ELSE b.frozen_at IS NOT NULL END),
      'actual', jsonb_build_object(
        'materialsCentimes', a.materials_centimes,
        'labourMinutes', a.labour_minutes::text,
        'labourCentimes', a.labour_centimes,
        'stepLabourCentimes', a.labour_centimes - ts.centimes,
        'timesheetMinutes', ts.minutes,
        'timesheetLabourCentimes', ts.centimes,
        'otherCentimes', a.other_centimes,
        'otherByKind', (SELECT jsonb_object_agg(k.kind, k.amount_centimes) FROM app.project_other_by_kind(p_project_id) k),
        'totalCostCentimes', a.total_cost_centimes,
        'salePriceCentimes', a.sale_price_centimes,
        'saleVatCentimes', CASE WHEN a.sale_price_centimes IS NULL THEN NULL ELSE a.sale_vat_centimes END,
        'grossMarginCentimes', a.gross_margin_centimes,
        'grossMarginBp', a.gross_margin_bp));
  END
  $$;

CREATE OR REPLACE FUNCTION app.project_journal(p_project_id uuid, p_before_at timestamptz, p_before_id text, p_limit integer)
  RETURNS TABLE (item_id text, at timestamptz, kind text, record_type text, record_id uuid, label text,
                 amount_centimes bigint, author_name text, body text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_sales boolean;
    v_purch boolean;
    v_exp boolean;
    v_tasks boolean;
    v_drive boolean;
  BEGIN
    PERFORM app.require_permission('projects.manage');
    c := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.company_id = c AND p.id = p_project_id)
       OR NOT app.can_see_project(p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 101 OR ((p_before_at IS NULL) <> (p_before_id IS NULL)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_sales := app.has_permission('sales.view');
    v_purch := app.has_permission('purchases.view');
    v_exp := app.has_permission('expenses.view');
    v_tasks := app.has_permission('tasks.manage');
    v_drive := app.has_permission('drive.view');
    RETURN QUERY
      WITH ev AS (
        SELECT 'project:' || p.id || ':created' AS item_id, p.created_at AS at, 'project_created'::text AS kind,
               'project'::text AS record_type, p.id AS record_id, p.name AS label, NULL::bigint AS amount,
               p.created_by AS author, NULL::text AS body
          FROM public.projects p WHERE p.company_id = c AND p.id = p_project_id
        UNION ALL
        SELECT 'project:' || p.id || ':accepted', p.accepted_at, 'project_accepted', 'project', p.id, p.name, NULL, NULL, NULL
          FROM public.projects p WHERE p.company_id = c AND p.id = p_project_id AND p.accepted_at IS NOT NULL
        UNION ALL
        SELECT 'project:' || p.id || ':closed', p.closed_at, 'project_closed', 'project', p.id, p.name, NULL, NULL, NULL
          FROM public.projects p WHERE p.company_id = c AND p.id = p_project_id AND p.closed_at IS NOT NULL
        UNION ALL
        SELECT 'note:' || n.id, n.created_at, 'note', 'project', n.record_id, NULL, NULL, n.author_user_id, n.body
          FROM public.record_notes n
         WHERE n.company_id = c AND n.record_type = 'project' AND n.record_id = p_project_id AND n.deleted_at IS NULL
        UNION ALL
        SELECT 'note:' || n.id, n.created_at, 'note', 'project_task', n.record_id, t.title, NULL, n.author_user_id, n.body
          FROM public.record_notes n
          JOIN public.project_tasks t ON t.company_id = c AND t.id = n.record_id AND t.project_id = p_project_id
         WHERE v_tasks AND n.company_id = c AND n.record_type = 'project_task' AND n.deleted_at IS NULL
        UNION ALL
        SELECT 'task:' || t.id || ':created', t.created_at, 'task_created', 'project_task', t.id, t.title, NULL, t.created_by, NULL
          FROM public.project_tasks t WHERE t.company_id = c AND t.project_id = p_project_id
        UNION ALL
        SELECT 'task:' || t.id || ':closed', t.closed_at, 'task_' || t.state, 'project_task', t.id, t.title, NULL, NULL, NULL
          FROM public.project_tasks t WHERE t.company_id = c AND t.project_id = p_project_id AND t.closed_at IS NOT NULL
        UNION ALL
        SELECT 'quote:' || q.id, q.created_at, 'quote', 'quote', q.id, app._doc_display_number('quote', q.year, q.number),
               q.ttc_centimes, q.created_by, NULL
          FROM public.quotes q WHERE v_sales AND q.company_id = c AND q.project_id = p_project_id
        UNION ALL
        SELECT 'order:' || o.id, o.created_at, 'sales_order', 'sales_order', o.id, app._doc_display_number('sales_order', o.year, o.number),
               o.ttc_centimes, o.created_by, NULL
          FROM public.sales_orders o WHERE v_sales AND o.company_id = c AND o.project_id = p_project_id
        UNION ALL
        SELECT 'delivery:' || d.id, d.posted_at, 'delivery_posted', 'delivery_note', d.id,
               app._doc_display_number('delivery_note', d.year, d.number), NULL, d.posted_by, NULL
          FROM public.delivery_notes d
         WHERE v_sales AND d.company_id = c AND d.project_id = p_project_id AND d.status = 'posted' AND d.posted_at IS NOT NULL
        UNION ALL
        SELECT 'invoice:' || i.id, i.posted_at, CASE i.kind::text WHEN 'credit_note' THEN 'credit_note_posted' ELSE 'invoice_posted' END,
               'invoice', i.id, i.display_number, i.ttc_centimes, i.posted_by, NULL
          FROM public.invoices i
         WHERE v_sales AND i.company_id = c AND i.project_id = p_project_id AND i.status = 'posted' AND i.posted_at IS NOT NULL
        UNION ALL
        SELECT 'bill:' || s.id, s.decided_at, CASE s.kind::text WHEN 'credit_note' THEN 'supplier_credit_note' ELSE 'supplier_invoice' END,
               'supplier_invoice', s.id, coalesce(su.name, s.supplier_ref),
               (SELECT sum(coalesce(l.line_total_centimes, 0)) FROM public.supplier_invoice_lines l
                 WHERE l.supplier_invoice_id = s.id AND l.project_id = p_project_id)::bigint,
               s.decided_by, NULL
          FROM public.supplier_invoices s
          LEFT JOIN public.suppliers su ON su.company_id = s.company_id AND su.id = s.supplier_id
         WHERE v_purch AND s.company_id = c AND s.status = 'confirmed' AND s.decided_at IS NOT NULL
           AND EXISTS (SELECT 1 FROM public.supplier_invoice_lines l WHERE l.supplier_invoice_id = s.id AND l.project_id = p_project_id)
        UNION ALL
        SELECT 'expense:' || e.id, e.decided_at, 'expense', 'expense', e.id, cat.name, e.total_centimes, e.decided_by, NULL
          FROM public.expenses e
          LEFT JOIN public.expense_categories cat ON cat.company_id = e.company_id AND cat.id = e.category_id
         WHERE v_exp AND e.company_id = c AND e.project_id = p_project_id AND e.status = 'confirmed' AND e.decided_at IS NOT NULL
        UNION ALL
        SELECT 'run:' || r.id || ':created', r.created_at, 'run_created', 'production_run', r.id, r.year || '-' || r.number, NULL, r.created_by, NULL
          FROM public.production_runs r WHERE r.company_id = c AND r.project_id = p_project_id
        UNION ALL
        SELECT 'run:' || r.id || ':closed', r.closed_at, 'run_closed', 'production_run', r.id, r.year || '-' || r.number, NULL, r.closed_by, NULL
          FROM public.production_runs r WHERE r.company_id = c AND r.project_id = p_project_id AND r.closed_at IS NOT NULL
        UNION ALL
        SELECT 'document:' || d.id, d.created_at, 'document', 'drive_document', d.id, d.name, NULL, d.owner_id, NULL
          FROM public.drive_documents d
         WHERE v_drive AND d.company_id = c AND d.trashed_at IS NULL
           AND ((d.linked_type = 'project' AND d.linked_id = p_project_id)
                OR (d.linked_type = 'project_task'
                    AND EXISTS (SELECT 1 FROM public.project_tasks t WHERE t.company_id = c AND t.id = d.linked_id AND t.project_id = p_project_id)))
           AND app.drive_doc_visible(d.folder_id, d.linked_type, d.linked_id)
      )
      SELECT ev.item_id, ev.at_ms, ev.kind, ev.record_type, ev.record_id, ev.label, ev.amount, u.display_name, ev.body
        FROM (SELECT e.*, date_trunc('milliseconds', e.at) AS at_ms FROM ev e WHERE e.at IS NOT NULL) ev
        LEFT JOIN public.users u ON u.id = ev.author
       WHERE p_before_at IS NULL OR (ev.at_ms, ev.item_id) < (date_trunc('milliseconds', p_before_at), p_before_id)
       ORDER BY ev.at_ms DESC, ev.item_id DESC
       LIMIT p_limit;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Contract dossier: guard project_actuals / project_other_by_kind with app.can_see_project
--    (restated from 0245_dossier_hide_caution_events.sql)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.contract_dossier(p_contract uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    k public.contracts%ROWTYPE;
    v_customer text;
    am record;
    dl record;
    v_today date := app.today();
    v_avenants bigint;
    v_billing jsonb;
    v_billed_ttc bigint;
    v_billed_ht bigint;
    v_retenue bigint;
    v_cautions jsonb;
    v_caution_total bigint;
    v_has_tenders boolean;
    v_costs jsonb := NULL;
    a app.project_actuals;
    v_sub bigint;
    v_planned bigint;
    v_events jsonb;
    v_att_count integer;
    v_work_ht bigint;
    v_rev_ht bigint;
    ld public.decomptes%ROWTYPE;
    v_base text;
    v_base_ht bigint;
  BEGIN
    PERFORM app.require_permission('contracts.view');
    c := app.current_company_id();
    v_has_tenders := app.has_permission('tenders.view');
    SELECT * INTO k FROM public.contracts x WHERE x.company_id = c AND x.id = p_contract;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT cu.name INTO v_customer FROM public.customers cu WHERE cu.company_id = c AND cu.id = k.customer_id;
    SELECT * INTO am FROM app._contract_amount_now(k.id);
    SELECT * INTO dl FROM app._contract_deadline(k.id, NULL);
    SELECT coalesce(sum(x.amount_change_ttc_centimes), 0)::bigint INTO v_avenants
      FROM public.contract_amendments x WHERE x.contract_id = k.id AND x.status = 'approuve';

    -- billing: one row per décompte invoice (not cancelled)
    WITH inv AS MATERIALIZED (
      SELECT i.id, i.status::text AS status, i.ht_centimes AS ht, i.ttc_centimes AS ttc
        FROM public.decomptes d
        JOIN public.invoices i ON i.company_id = d.company_id AND i.id = d.invoice_id
       WHERE d.company_id = c AND d.contract_id = k.id AND i.status <> 'cancelled'
    ),
    per AS (
      SELECT inv.*,
             coalesce((SELECT sum(cn.ht_centimes) FROM public.invoices cn
                        WHERE cn.company_id = c AND cn.corrects_invoice_id = inv.id AND cn.kind = 'credit_note' AND cn.status = 'posted'), 0)::bigint AS cn_ht,
             coalesce((SELECT sum(cn.ttc_centimes) FROM public.invoices cn
                        WHERE cn.company_id = c AND cn.corrects_invoice_id = inv.id AND cn.kind = 'credit_note' AND cn.status = 'posted'), 0)::bigint AS cn_ttc,
             coalesce((SELECT sum(al.amount_centimes) FROM public.payment_allocations al
                         JOIN public.payments p ON p.id = al.payment_id
                        WHERE al.invoice_id = inv.id AND al.released_at IS NULL AND p.status NOT IN ('bounced', 'cancelled')), 0)::bigint AS paid,
             coalesce((SELECT sum(h.amount_centimes) FROM public.invoice_holdbacks h WHERE h.invoice_id = inv.id), 0)::bigint AS held
        FROM inv
    )
    SELECT coalesce(sum(per.ht - per.cn_ht) FILTER (WHERE per.status = 'posted'), 0)::bigint,
           coalesce(sum(per.ttc - per.cn_ttc) FILTER (WHERE per.status = 'posted'), 0)::bigint,
           jsonb_build_object(
             'draftTtcCentimes', coalesce(sum(per.ttc) FILTER (WHERE per.status = 'draft'), 0)::bigint,
             'paidCentimes', coalesce(sum(per.paid) FILTER (WHERE per.status = 'posted'), 0)::bigint,
             'outstandingCentimes', coalesce(sum(greatest(per.ttc - per.held - per.cn_ttc - per.paid, 0)) FILTER (WHERE per.status = 'posted'), 0)::bigint,
             'invoiceCount', (count(*) FILTER (WHERE per.status = 'posted'))::int)
      INTO v_billed_ht, v_billed_ttc, v_billing
      FROM per;

    -- work done: every attachement of the contract (any status), per prix line the cumulative quantity
    -- x the contract price, rounded per line as a décompte rounds it (0132 _decompte_cum)
    SELECT count(*)::int INTO v_att_count FROM public.attachements x WHERE x.company_id = c AND x.contract_id = k.id;
    IF v_att_count > 0 THEN
      SELECT coalesce(sum(round(q.qty * pl.unit_price_centimes)), 0)::bigint INTO v_work_ht
        FROM (SELECT l.price_line_id, sum(l.qty_period) AS qty
                FROM public.attachement_lines l
               WHERE l.company_id = c AND l.contract_id = k.id
               GROUP BY l.price_line_id) q
        JOIN public.contract_price_lines pl ON pl.company_id = c AND pl.contract_id = k.id AND pl.id = q.price_line_id;
      SELECT * INTO ld FROM public.decomptes x WHERE x.company_id = c AND x.contract_id = k.id ORDER BY x.number DESC LIMIT 1;
      IF FOUND THEN
        IF ld.status = 'facture' AND ld.frozen_figures IS NOT NULL THEN
          v_rev_ht := coalesce((ld.frozen_figures -> 'buyer' ->> 'revision_ht')::bigint, 0);
        ELSE
          SELECT coalesce(sum(adj.sign * coalesce(adj.amount_cum_buyer_centimes, adj.amount_cum_ours_centimes)), 0)::bigint INTO v_rev_ht
            FROM public.decompte_adjustments adj
           WHERE adj.company_id = c AND adj.decompte_id = ld.id AND adj.code = 'revision_prix';
        END IF;
      END IF;
      v_rev_ht := coalesce(v_rev_ht, 0);
      v_work_ht := v_work_ht + v_rev_ht;
    END IF;
    v_billing := v_billing || jsonb_build_object(
      'attachementCount', v_att_count,
      'workDoneHtCentimes', v_work_ht,
      'workDoneRevisionHtCentimes', v_rev_ht,
      'workNotBilledHtCentimes', CASE WHEN v_work_ht IS NOT NULL THEN greatest(v_work_ht - v_billed_ht, 0) END,
      'billedAheadHtCentimes', CASE WHEN v_work_ht IS NOT NULL THEN greatest(v_billed_ht - v_work_ht, 0) END);

    SELECT coalesce(sum(h.amount_centimes), 0)::bigint INTO v_retenue
      FROM public.invoice_holdbacks h
      JOIN public.invoices i ON i.company_id = h.company_id AND i.id = h.invoice_id
     WHERE h.company_id = c AND h.contract_id = k.id AND h.kind = 'retenue_garantie' AND h.released_on IS NULL AND i.status = 'posted';

    SELECT coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'kind', g.kind, 'form', g.form, 'bank', g.bank, 'reference', g.reference,
                                                 'status', g.status, 'amountCentimes', g.amount_centimes,
                                                 'expectedReleaseOn', g.expected_release_on)
                              ORDER BY g.expected_release_on NULLS LAST, g.kind, g.id), '[]'::jsonb),
           coalesce(sum(g.amount_centimes), 0)::bigint
      INTO v_cautions, v_caution_total
      FROM public.guarantees g
     WHERE g.company_id = c AND g.status IN ('active', 'a_liberer', 'mainlevee_demandee')
       AND (g.contract_id = k.id OR (g.contract_id IS NULL AND k.tender_id IS NOT NULL AND g.tender_id = k.tender_id));

    -- the guarantees themselves are a tenders.view read (0068): without it, the total only
    IF NOT v_has_tenders THEN
      v_cautions := '[]'::jsonb;
    END IF;

    IF app.has_permission('costs.view') AND app.can_see_project(k.project_id) THEN
      a := app.project_actuals(k.project_id);
      SELECT coalesce(sum(o.amount_centimes) FILTER (WHERE o.kind = 'subcontracting'), 0)::bigint INTO v_sub
        FROM app.project_other_by_kind(k.project_id) o;
      SELECT CASE WHEN count(*) = 0 THEN NULL ELSE sum(l.planned_centimes) END::bigint INTO v_planned
        FROM public.project_budget_lines l WHERE l.company_id = c AND l.project_id = k.project_id;
      v_base := CASE WHEN v_work_ht IS NOT NULL THEN 'work_done' ELSE 'billed' END;
      v_base_ht := coalesce(v_work_ht, v_billed_ht);
      v_costs := jsonb_build_object(
        'costBasis', (SELECT co.cost_basis FROM public.companies co WHERE co.id = c),
        'labourCentimes', a.labour_centimes,
        'materialsCentimes', a.materials_centimes,
        'subcontractingCentimes', v_sub,
        'supplierBillsCentimes', a.other_centimes - v_sub,
        'totalCentimes', a.total_cost_centimes,
        'marginBase', v_base,
        'marginBaseHtCentimes', v_base_ht,
        'marginTodayCentimes', v_base_ht - a.total_cost_centimes,
        'marginTodayBp', CASE WHEN v_base_ht > 0 THEN round((v_base_ht - a.total_cost_centimes)::numeric * 10000 / v_base_ht)::int END,
        'contractHtCentimes', am.ht_centimes,
        'plannedCostCentimes', v_planned,
        'expectedMarginCentimes', am.ht_centimes - v_planned,
        'expectedMarginBp', CASE WHEN am.ht_centimes > 0 AND v_planned IS NOT NULL
                                 THEN round((am.ht_centimes - v_planned)::numeric * 10000 / am.ht_centimes)::int END);
    END IF;

    WITH ev AS (
      SELECT 'works_end'::text AS kind, dl.planned_end AS on_date, NULL::uuid AS ref_id, NULL::integer AS decompte_number, NULL::bigint AS amount
       WHERE dl.planned_end IS NOT NULL AND k.status IN ('notifie', 'en_cours', 'ajourne')
      UNION ALL
      SELECT 'payment_due', coalesce(pd.due_on, i.due_date), d.id, d.number, r.left_centimes
        FROM public.decomptes d
        JOIN public.invoices i ON i.company_id = d.company_id AND i.id = d.invoice_id AND i.status = 'posted'
        CROSS JOIN LATERAL (
          SELECT greatest(i.ttc_centimes
                          - coalesce((SELECT sum(h.amount_centimes) FROM public.invoice_holdbacks h WHERE h.invoice_id = i.id), 0)
                          - coalesce((SELECT sum(cn.ttc_centimes) FROM public.invoices cn
                                       WHERE cn.company_id = c AND cn.corrects_invoice_id = i.id AND cn.kind = 'credit_note' AND cn.status = 'posted'), 0)
                          - coalesce((SELECT sum(al.amount_centimes) FROM public.payment_allocations al
                                        JOIN public.payments p ON p.id = al.payment_id
                                       WHERE al.invoice_id = i.id AND al.released_at IS NULL AND p.status NOT IN ('bounced', 'cancelled')), 0),
                          0)::bigint AS left_centimes) r
        LEFT JOIN LATERAL app._payment_delay(d.id) pd ON k.client_kind = 'public'
       WHERE d.company_id = c AND d.contract_id = k.id AND r.left_centimes > 0
         AND coalesce(pd.due_on, i.due_date) IS NOT NULL
      UNION ALL
      SELECT 'retenue_release', h.expected_release_on, h.decompte_id, d.number, h.amount_centimes
        FROM public.invoice_holdbacks h
        JOIN public.invoices i ON i.company_id = h.company_id AND i.id = h.invoice_id AND i.status = 'posted'
        JOIN public.decomptes d ON d.id = h.decompte_id
       WHERE h.company_id = c AND h.contract_id = k.id AND h.kind = 'retenue_garantie' AND h.released_on IS NULL
         AND h.expected_release_on IS NOT NULL
      UNION ALL
      SELECT CASE WHEN g.status = 'a_constituer' THEN 'caution_setup' ELSE 'caution_release' END,
             CASE WHEN g.status = 'a_constituer' THEN g.expected_setup_on ELSE g.expected_release_on END,
             g.id, NULL, g.amount_centimes
        FROM public.guarantees g
       WHERE v_has_tenders
         AND g.company_id = c AND g.status IN ('a_constituer', 'active', 'a_liberer', 'mainlevee_demandee')
         AND (g.contract_id = k.id OR (g.contract_id IS NULL AND k.tender_id IS NOT NULL AND g.tender_id = k.tender_id))
         AND CASE WHEN g.status = 'a_constituer' THEN g.expected_setup_on ELSE g.expected_release_on END IS NOT NULL
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('kind', e.kind, 'on', e.on_date, 'late', e.on_date < v_today, 'refId', e.ref_id,
                                                 'decompteNumber', e.decompte_number, 'amountCentimes', e.amount)
                              ORDER BY e.on_date, e.kind, e.ref_id), '[]'::jsonb)
      INTO v_events
      FROM (SELECT * FROM ev ORDER BY on_date, kind, ref_id LIMIT 20) e;

    RETURN jsonb_build_object(
      'contract', jsonb_build_object('id', k.id, 'number', k.number, 'object', k.object, 'clientKind', k.client_kind, 'status', k.status,
                                     'customerId', k.customer_id, 'customerName', coalesce(v_customer, ''), 'projectId', k.project_id,
                                     'tenderId', k.tender_id, 'plannedEndOn', dl.planned_end, 'daysLate', coalesce(dl.days_late, 0)),
      'amount', jsonb_build_object('initialHtCentimes', k.initial_ht_centimes, 'initialVatCentimes', k.initial_vat_centimes,
                                   'initialTtcCentimes', k.initial_ttc_centimes, 'avenantsTtcCentimes', v_avenants,
                                   'currentHtCentimes', am.ht_centimes, 'currentVatCentimes', am.vat_centimes, 'currentTtcCentimes', am.ttc_centimes),
      'billing', v_billing || jsonb_build_object(
                   'billedHtCentimes', v_billed_ht, 'billedTtcCentimes', v_billed_ttc,
                   'billedBp', CASE WHEN am.ttc_centimes > 0 THEN round(v_billed_ttc::numeric * 10000 / am.ttc_centimes)::int END),
      'blocked', jsonb_build_object('retenueHeldCentimes', v_retenue, 'cautionsCentimes', v_caution_total,
                                    'totalCentimes', v_retenue + v_caution_total, 'cautions', v_cautions),
      'costs', v_costs,
      'events', v_events);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Ownership and EXECUTE grants (restated explicitly)
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  -- Internal (no grant to app_user).
  FOREACH f IN ARRAY ARRAY[
    'app._task_for_write(uuid)',
    'app._timesheet_target_ok(uuid, uuid, date, integer)',
    'app._timesheet_for_write(uuid)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;

  -- Called by app_user.
  FOREACH f IN ARRAY ARRAY[
    'app.task_spent_minutes(uuid[])',
    'app.timesheet_line_cost(uuid)',
    'app.project_update(uuid, jsonb)',
    'app.project_set_health(uuid, text)',
    'app.close_project(uuid)',
    'app.task_stage_save(uuid, uuid, text, boolean, boolean)',
    'app.task_stages_reorder(uuid, uuid[])',
    'app.task_create_once(uuid, uuid, text, uuid, jsonb)',
    'app.timesheet_validate(uuid[])',
    'app.set_project_cost_kind(text, uuid, text)',
    'app.project_actuals(uuid)',
    'app.project_cost_lines(uuid)',
    'app.project_other_by_kind(uuid)',
    'app.project_sheet(uuid)',
    'app.project_journal(uuid, timestamptz, text, integer)',
    'app.contract_dossier(uuid)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;

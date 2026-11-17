-- 0021: closing a run — frozen minutes and labour, finished products into stock (Plan 3 Task 3,
-- design D2).
--
-- 1. production.manage requires stock.post: closing a run now posts finished goods (same reasoning
--    as 0017 for production.confirm). Existing roles are closed again under `requires`.
-- 2. run_step_totals: minutes and labour per run / step / employee, written ONCE when the run is
--    closed (backfilled here for runs already closed), never updated or deleted (immutable_row, for
--    every role). Before this, a closed run's figures were recomputed from the events on every read,
--    so a late overlapping tap on another run re-split them. A closed run is now never rewritten:
--    the later interval still splits the OTHER run's time, so one worker-hour can count up to 1.5
--    times across the two runs (rare: late taps already wait for approval; visible in this table).
--    Not audited: written once at close, and the close itself is an audited production_runs row.
-- 3. app._run_minutes(company): frozen rows for closed runs, live figures for the others. Read by
--    app.run_step_minutes, the estimate input (app._estimate_matrix) and app.project_actuals instead
--    of app._interval_minutes. Labour per row = sum over intervals of round(minutes x cost / 60),
--    exactly what those readers computed before, so every Plan 2 number is unchanged.
-- 4. products.stock_item_id (optional, unique per company): the stock item a product becomes.
-- 5. app.close_production_run(run, output qty, location, batch): same checks as before, then the
--    freeze, then, when the product has a stock item, one production_output movement:
--      quantity  coalesce(p_output_qty, run quantity) (<= 0 -> invalid_quantity)
--      where     p_output_location_id, else the default warehouse
--      batch     required when the item tracks batches (batch_required)
--      value     net confirmed materials of the run + frozen labour (no overhead: overhead stays an
--                estimate uplift)
--      project   NULL, always: the run's materials and labour already reach its project; carrying
--                the output there would cancel them (D2). source_type 'production_run'.
--    Abnormal runs still put their goods in stock. The old 1-argument function is dropped; a
--    1-argument call resolves to the new one through the defaults.

-- ---------------------------------------------------------------------------------------------
-- 1. production.manage -> stock.post
-- ---------------------------------------------------------------------------------------------

UPDATE public.permissions SET requires = '{stock.post}' WHERE code = 'production.manage';

-- Close every non-owner role under `requires` (transitively), as in 0017.
DO $$
DECLARE
  n integer;
BEGIN
  LOOP
    INSERT INTO public.role_permissions (company_id, role_id, permission_code)
      SELECT DISTINCT rp.company_id, rp.role_id, req
        FROM public.role_permissions rp
        JOIN public.permissions p ON p.code = rp.permission_code,
             unnest(p.requires) AS req
       WHERE NOT EXISTS (
         SELECT 1 FROM public.role_permissions x WHERE x.role_id = rp.role_id AND x.permission_code = req)
      ON CONFLICT (role_id, permission_code) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT;
    EXIT WHEN n = 0;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. Product stock item, run output
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.products
  ADD COLUMN stock_item_id uuid,
  ADD CONSTRAINT products_stock_item_fk FOREIGN KEY (company_id, stock_item_id) REFERENCES public.items (company_id, id),
  ADD CONSTRAINT products_stock_item_uq UNIQUE (company_id, stock_item_id);
-- INSERT is granted table-wide (0007); UPDATE is a column list. Both under the catalog.edit policies.
GRANT UPDATE (stock_item_id) ON public.products TO app_user;

ALTER TABLE public.production_runs
  ADD COLUMN output_qty numeric(14,3) CHECK (output_qty > 0),
  ADD COLUMN output_movement_id uuid REFERENCES public.stock_movements (id);

-- ---------------------------------------------------------------------------------------------
-- 3. Frozen totals
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.run_step_totals (
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  run_id          uuid NOT NULL,
  step_id         uuid NOT NULL,
  employee_id     uuid NOT NULL,
  minutes         numeric NOT NULL CHECK (minutes >= 0),
  labour_centimes bigint NOT NULL CHECK (labour_centimes >= 0),
  PRIMARY KEY (run_id, step_id, employee_id),
  FOREIGN KEY (company_id, run_id) REFERENCES public.production_runs (company_id, id),
  FOREIGN KEY (company_id, step_id) REFERENCES public.product_steps (company_id, id),
  FOREIGN KEY (company_id, employee_id) REFERENCES public.employees (company_id, id)
);
CREATE INDEX run_step_totals_company_idx ON public.run_step_totals (company_id, run_id);
ALTER TABLE public.run_step_totals OWNER TO app_owner;

-- Written once: no UPDATE, DELETE or TRUNCATE for any role (app_owner and superuser included).
CREATE FUNCTION app.tg_written_once() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RAISE EXCEPTION 'immutable_row';
  END
  $$;
ALTER FUNCTION app.tg_written_once() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_written_once() FROM PUBLIC;

CREATE TRIGGER run_step_totals_immutable
  BEFORE UPDATE OR DELETE ON public.run_step_totals
  FOR EACH ROW EXECUTE FUNCTION app.tg_written_once();
CREATE TRIGGER run_step_totals_no_truncate
  BEFORE TRUNCATE ON public.run_step_totals
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_written_once();

-- Labour is cost data: costs.view (same as app.run_step_minutes). No write grant.
ALTER TABLE public.run_step_totals ENABLE ROW LEVEL SECURITY;
CREATE POLICY run_step_totals_select ON public.run_step_totals FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('costs.view')));
GRANT SELECT ON public.run_step_totals TO app_user;

-- Backfill: runs already closed get today's live figures, frozen from now on.
INSERT INTO public.run_step_totals (company_id, run_id, step_id, employee_id, minutes, labour_centimes)
SELECT c.id, m.run_id, m.step_id, m.employee_id,
       sum(m.minutes), sum(round(m.minutes * m.hourly_cost_centimes / 60))::bigint
  FROM public.companies c
 CROSS JOIN LATERAL app._interval_minutes(c.id) m
  JOIN public.production_runs r ON r.company_id = c.id AND r.id = m.run_id
 WHERE r.status = 'closed'
 GROUP BY c.id, m.run_id, m.step_id, m.employee_id;

-- ---------------------------------------------------------------------------------------------
-- 4. app._run_minutes and its readers
-- ---------------------------------------------------------------------------------------------

-- Internal (not granted). One row per run / step / employee.
CREATE FUNCTION app._run_minutes(p_company_id uuid)
  RETURNS TABLE (run_id uuid, step_id uuid, employee_id uuid, minutes numeric, labour_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT t.run_id, t.step_id, t.employee_id, t.minutes, t.labour_centimes
      FROM public.run_step_totals t
      JOIN public.production_runs r ON r.company_id = t.company_id AND r.id = t.run_id
     WHERE t.company_id = p_company_id AND r.status = 'closed'
    UNION ALL
    SELECT m.run_id, m.step_id, m.employee_id,
           sum(m.minutes), sum(round(m.minutes * m.hourly_cost_centimes / 60))::bigint
      FROM app._interval_minutes(p_company_id) m
      JOIN public.production_runs r ON r.company_id = p_company_id AND r.id = m.run_id
     WHERE r.status <> 'closed'
     GROUP BY m.run_id, m.step_id, m.employee_id
  $$;
ALTER FUNCTION app._run_minutes(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._run_minutes(uuid) FROM PUBLIC;

-- costs.view (guard from 0013). Same columns and order; figures from app._run_minutes.
CREATE OR REPLACE FUNCTION app.run_step_minutes(p_run_id uuid)
  RETURNS TABLE (step_id uuid, employee_id uuid, minutes numeric, labour_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('costs.view');
    RETURN QUERY
      SELECT m.step_id, m.employee_id, m.minutes, m.labour_centimes
        FROM app._run_minutes(app.current_company_id()) m
       WHERE m.run_id = p_run_id
       ORDER BY m.step_id, m.employee_id;
  END
  $$;

-- Estimate input (0008): same body, the step minutes read from app._run_minutes (closed runs only,
-- so the frozen figures).
CREATE OR REPLACE FUNCTION app._estimate_matrix(p_company_id uuid, p_product_id uuid)
  RETURNS TABLE (run_id uuid, kind text, ref_id uuid, per_unit numeric, price numeric)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH runs AS (
      SELECT r.id, r.quantity
        FROM public.production_runs r
       WHERE r.company_id = p_company_id AND r.product_id = p_product_id
         AND r.status = 'closed' AND NOT r.is_abnormal
    ),
    mat AS (
      SELECT u.run_id, u.item_id AS ref_id,
             sum(CASE u.direction WHEN 'used' THEN u.qty_base ELSE -u.qty_base END) AS qty
        FROM public.material_usages u
        JOIN runs ON runs.id = u.run_id
       WHERE u.company_id = p_company_id AND u.status = 'confirmed'
       GROUP BY u.run_id, u.item_id
    ),
    iv AS (
      SELECT m.run_id, m.step_id, m.employee_id, m.minutes
        FROM app._run_minutes(p_company_id) m
        JOIN runs ON runs.id = m.run_id
        JOIN public.product_steps s ON s.company_id = p_company_id AND s.id = m.step_id AND s.active
    ),
    stp AS (
      SELECT iv.run_id, iv.step_id AS ref_id, sum(iv.minutes) AS qty
        FROM iv GROUP BY iv.run_id, iv.step_id
    ),
    refs AS (
      SELECT DISTINCT 'material'::text AS kind, mat.ref_id,
             app._last_purchase_price(p_company_id, mat.ref_id) AS price
        FROM mat
      UNION ALL
      SELECT 'step'::text, x.step_id,
             (SELECT avg(e.hourly_cost_centimes)
                FROM public.employees e
               WHERE e.company_id = p_company_id
                 AND e.id IN (SELECT iv.employee_id FROM iv WHERE iv.step_id = x.step_id))
        FROM (SELECT DISTINCT iv.step_id FROM iv) x
    )
    SELECT runs.id, refs.kind, refs.ref_id,
           coalesce(CASE refs.kind WHEN 'material' THEN m.qty ELSE s.qty END, 0) / runs.quantity,
           refs.price
      FROM runs
     CROSS JOIN refs
      LEFT JOIN mat m ON refs.kind = 'material' AND m.run_id = runs.id AND m.ref_id = refs.ref_id
      LEFT JOIN stp s ON refs.kind = 'step' AND s.run_id = runs.id AND s.ref_id = refs.ref_id
  $$;

-- costs.view. Same body as 0016, labour from app._run_minutes.
CREATE OR REPLACE FUNCTION app.project_actuals(p_project_id uuid) RETURNS app.project_actuals
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    res app.project_actuals;
    v_company uuid;
    v_found boolean;
    v_base bigint;
  BEGIN
    PERFORM app.require_permission('costs.view');
    v_company := app.current_company_id();
    SELECT true, p.sale_price_centimes, p.sale_vat_centimes
      INTO v_found, res.sale_price_centimes, res.sale_vat_centimes
      FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id;
    IF v_found IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    SELECT coalesce(-sum(m.value_centimes), 0)::bigint INTO res.materials_centimes
      FROM public.stock_movements m
     WHERE m.company_id = v_company AND m.project_id = p_project_id;

    SELECT coalesce(round(sum(i.minutes), 3), 0),
           coalesce(sum(i.labour_centimes), 0)::bigint
      INTO res.labour_minutes, res.labour_centimes
      FROM app._run_minutes(v_company) i
      JOIN public.production_runs r ON r.company_id = v_company AND r.id = i.run_id
     WHERE r.project_id = p_project_id;

    res.other_centimes := 0;
    res.total_cost_centimes := res.materials_centimes + res.labour_centimes + res.other_centimes;
    v_base := res.sale_price_centimes - res.sale_vat_centimes;   -- NULL when no sale price
    res.gross_margin_centimes := v_base - res.total_cost_centimes;
    IF v_base > 0 THEN
      res.gross_margin_bp := round(res.gross_margin_centimes::numeric * 10000 / v_base)::integer;
    END IF;
    RETURN res;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. app.close_production_run
-- ---------------------------------------------------------------------------------------------

DROP FUNCTION app.close_production_run(uuid);

-- production.manage. Lock order: run row -> (company share) -> item_costs -> stock_levels.
CREATE FUNCTION app.close_production_run(
  p_run_id uuid,
  p_output_qty numeric DEFAULT NULL,
  p_output_location_id uuid DEFAULT NULL,
  p_output_batch_id uuid DEFAULT NULL
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    r public.production_runs%ROWTYPE;
    v_item uuid;
    v_tracks boolean;
    v_qty numeric(14,3);
    v_location uuid;
    v_materials bigint;
    v_labour bigint;
    v_move uuid;
  BEGIN
    PERFORM app.require_permission('production.manage');
    v_company := app.current_company_id();
    SELECT * INTO r FROM public.production_runs pr
     WHERE pr.company_id = v_company AND pr.id = p_run_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'open'
       OR EXISTS (SELECT 1 FROM app._step_intervals(v_company) i WHERE i.run_id = p_run_id AND i.ended_at IS NULL)
       OR EXISTS (SELECT 1 FROM public.step_events e
                   WHERE e.company_id = v_company AND e.run_id = p_run_id AND e.needs_check
                     AND e.check_reason IN ('past_event', 'long_interval'))
       OR EXISTS (SELECT 1 FROM public.material_usages u
                   WHERE u.company_id = v_company AND u.run_id = p_run_id AND u.status IN ('proposed', 'needs_check')) THEN
      RAISE EXCEPTION 'run_not_closable';
    END IF;
    IF p_output_qty IS NOT NULL AND p_output_qty::numeric(14,3) <= 0 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;

    -- Freeze (the run is still open here, so these are the live figures).
    INSERT INTO public.run_step_totals (company_id, run_id, step_id, employee_id, minutes, labour_centimes)
    SELECT v_company, m.run_id, m.step_id, m.employee_id,
           sum(m.minutes), sum(round(m.minutes * m.hourly_cost_centimes / 60))::bigint
      FROM app._interval_minutes(v_company) m
     WHERE m.run_id = p_run_id
     GROUP BY m.run_id, m.step_id, m.employee_id;

    SELECT p.stock_item_id INTO v_item FROM public.products p WHERE p.company_id = v_company AND p.id = r.product_id;
    IF v_item IS NOT NULL THEN
      v_qty := coalesce(p_output_qty, r.quantity)::numeric(14,3);
      SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = v_item;
      IF v_tracks AND p_output_batch_id IS NULL THEN
        RAISE EXCEPTION 'batch_required';
      END IF;
      v_location := p_output_location_id;
      IF v_location IS NULL THEN
        SELECT l.id INTO v_location FROM public.locations l WHERE l.company_id = v_company AND l.is_default;
        IF v_location IS NULL THEN
          RAISE EXCEPTION 'invalid_movement';
        END IF;
      END IF;

      -- Net confirmed materials: the run's usage movements (issues negative, returns positive) and
      -- any reversal of them, sign flipped.
      WITH usage_moves AS (
        SELECT m.id, m.value_centimes
          FROM public.stock_movements m
         WHERE m.company_id = v_company
           AND m.source_type = 'material_usage'
           AND m.source_id IN (SELECT u.id FROM public.material_usages u WHERE u.company_id = v_company AND u.run_id = p_run_id)
      )
      SELECT coalesce(-sum(x.value_centimes), 0)::bigint INTO v_materials
        FROM (
          SELECT um.id, um.value_centimes FROM usage_moves um
          UNION
          SELECT rv.id, rv.value_centimes
            FROM public.stock_movements rv
           WHERE rv.company_id = v_company AND rv.reverses_id IN (SELECT um.id FROM usage_moves um)
        ) x;
      SELECT coalesce(sum(t.labour_centimes), 0)::bigint INTO v_labour
        FROM public.run_step_totals t WHERE t.company_id = v_company AND t.run_id = p_run_id;

      -- A negative total (returns valued above the issues) is refused by the posting
      -- (invalid_movement): the office corrects the usage first.
      v_move := app._post_stock_movement(
        v_item, v_location, p_output_batch_id, 'production_output', v_qty, v_materials + v_labour,
        'production_run', p_run_id, NULL, now(), 0);
    END IF;

    UPDATE public.production_runs
       SET status = 'closed', closed_by = app.current_user_id(), closed_at = now(),
           output_qty = CASE WHEN v_item IS NOT NULL THEN v_qty END,
           output_movement_id = v_move
     WHERE company_id = v_company AND id = p_run_id;
  END
  $$;

ALTER FUNCTION app.close_production_run(uuid, numeric, uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.close_production_run(uuid, numeric, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.close_production_run(uuid, numeric, uuid, uuid) TO app_user;

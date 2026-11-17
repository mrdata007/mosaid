-- 0027: review fixes on Plan 3 Block 1 (0020-0023). Not a plan task: from here on every later plan
-- task file is one number higher than the plan says (Task 9 -> 0028, ..., Task 13 -> 0032).
--
-- 1. app.assign_run_to_project also checks the run's CURRENT project (app._require_open_project):
--    a run on a closed or cancelled project cannot be moved off it (project_closed), so that
--    project's costs stay frozen. Lock order: run row (update) -> current project (share) -> target
--    project (share), the same run -> project order as confirm_material_usage / _post_stock_movement.
-- 2. app.reverse_stock_movement (manual, stock.correct) refuses a movement whose project is closed
--    or cancelled (project_closed), checked before the stock locks. The internal
--    app._reverse_stock_movement is unchanged: document cancel functions keep their own rules.
-- 3. Expired batches are never drawn automatically [decision 2026-11-17, from the review]:
--    app.suggest_batches skips batches with expiry_date < app.today() (a batch expiring today is
--    still usable; no expiry = never expired). app.confirm_material_usage: when the good stock is
--    short of the quantity but good + expired stock would cover it -> needs_check / expired_only
--    (nothing posted); short even with the expired stock -> needs_check / insufficient_stock, as
--    before. A batch set by hand on the draft is used as given (no FEFO, no expiry check).
-- 4. The public app.post_stock_movement accepts only a source_type matching ^[a-z0-9_]{1,40}$
--    (case-sensitive, nothing trimmed) that is not in app._system_source_types(); anything else,
--    NULL included -> invalid_movement. Tabs, newlines, NBSP, zero-width or full-width look-alikes
--    of a system type can no longer slip past the 0022 check.
-- 5. app.close_production_run refuses a 'damaged' location for the finished goods (invalid_movement),
--    whether passed or not (the default warehouse is never 'damaged').

-- ---------------------------------------------------------------------------------------------
-- 1. Moving a run: the current project must be open too
-- ---------------------------------------------------------------------------------------------

-- Same as 0023, plus the run row lock and the block on the run's current project.
CREATE OR REPLACE FUNCTION app.assign_run_to_project(p_run_id uuid, p_project_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_current uuid;
  BEGIN
    PERFORM app.require_permission('projects.assign_run');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT r.project_id INTO v_current FROM public.production_runs r
     WHERE r.company_id = v_company AND r.id = p_run_id
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._require_open_project(v_current);
    PERFORM app._require_open_project(p_project_id);
    UPDATE public.production_runs r
       SET project_id = p_project_id
     WHERE r.company_id = v_company AND r.id = p_run_id;
    UPDATE public.stock_movements m
       SET project_id = p_project_id
     WHERE m.company_id = v_company
       AND m.source_type = 'material_usage'
       AND m.source_id IN (SELECT u.id FROM public.material_usages u WHERE u.company_id = v_company AND u.run_id = p_run_id)
       AND m.project_id IS DISTINCT FROM p_project_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Manual reversal: not on a closed or cancelled project
-- ---------------------------------------------------------------------------------------------

-- Same as 0022, plus the project block (share lock on the project row, held to the end, so a
-- concurrent close / cancel waits).
CREATE OR REPLACE FUNCTION app.reverse_stock_movement(p_movement_id uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_source text;
    v_project uuid;
  BEGIN
    PERFORM app.require_permission('stock.correct');
    SELECT m.source_type, m.project_id INTO v_source, v_project
      FROM public.stock_movements m
     WHERE m.company_id = app.current_company_id() AND m.id = p_movement_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF lower(btrim(v_source)) = ANY (app._system_source_types()) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    PERFORM app._require_open_project(v_project);
    RETURN app._reverse_stock_movement(p_movement_id, p_reason, 'stock_correction', NULL);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. FEFO without expired batches
-- ---------------------------------------------------------------------------------------------

-- Same as 0006, plus: batches with expiry_date < app.today() are left out.
CREATE OR REPLACE FUNCTION app.suggest_batches(p_item_id uuid, p_location_id uuid, p_qty_base numeric)
  RETURNS TABLE (batch_id uuid, qty_base numeric)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH avail AS (
      SELECT l.batch_id AS b_id,
             l.qty_base AS b_qty,
             sum(l.qty_base) OVER (
               ORDER BY b.expiry_date ASC NULLS LAST, b.batch_number, l.batch_id
               ROWS UNBOUNDED PRECEDING
             ) AS running
        FROM public.stock_levels l
        JOIN public.batches b ON b.company_id = l.company_id AND b.id = l.batch_id
       WHERE l.company_id = app.current_company_id()
         AND l.item_id = p_item_id
         AND l.location_id = p_location_id
         AND l.qty_base > 0
         AND (b.expiry_date IS NULL OR b.expiry_date >= app.today())
    )
    SELECT a.b_id, least(a.b_qty, p_qty_base - (a.running - a.b_qty))::numeric(14,3)
      FROM avail a
     WHERE a.running - a.b_qty < p_qty_base
     ORDER BY a.running
  $$;

-- Same as 0022, plus expired_only when the good stock is short but the expired stock would cover it.
CREATE OR REPLACE FUNCTION app.confirm_material_usage(p_usage_id uuid, p_qty_base numeric DEFAULT NULL) RETURNS app.usage_status
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_run uuid;
    u public.material_usages%ROWTYPE;
    r public.production_runs%ROWTYPE;
    v_qty numeric(14,3);
    v_type app.movement_type;
    v_tracks boolean;
    v_move uuid;
    v_first uuid;
    v_posted numeric(14,3);
    v_expired numeric(14,3);
    b record;
  BEGIN
    PERFORM app.require_permission('production.confirm');
    v_company := app.current_company_id();

    SELECT mu.run_id INTO v_run FROM public.material_usages mu WHERE mu.company_id = v_company AND mu.id = p_usage_id;
    IF v_run IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- Lock order: run (share), then the usage line, then stock (inside _post_stock_movement).
    SELECT * INTO r FROM public.production_runs pr WHERE pr.company_id = v_company AND pr.id = v_run FOR SHARE;
    SELECT * INTO u FROM public.material_usages mu WHERE mu.company_id = v_company AND mu.id = p_usage_id FOR UPDATE;

    IF u.status IN ('confirmed', 'rejected') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF r.status <> 'open' THEN
      UPDATE public.material_usages SET status = 'needs_check', check_reason = 'run_closed' WHERE id = u.id;
      RETURN 'needs_check';
    END IF;

    IF p_qty_base IS NOT NULL AND (p_qty_base <= 0 OR p_qty_base >= 100000000000) THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    v_qty := coalesce(p_qty_base, u.proposed_qty_base)::numeric(14,3);
    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    v_type := CASE u.direction WHEN 'used' THEN 'issue_production' ELSE 'return_production' END::app.movement_type;
    SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = u.item_id;

    BEGIN
      IF v_tracks AND u.batch_id IS NULL AND u.direction = 'used' THEN
        -- One read of the FEFO plan (expired batches left out); each batch posted from it. A batch
        -- that drops meanwhile makes its posting raise insufficient_stock; a plan short of the
        -- quantity raises expired_only or insufficient_stock below (the postings are rolled back).
        v_posted := 0;
        FOR b IN SELECT s.batch_id, s.qty_base FROM app.suggest_batches(u.item_id, u.location_id, v_qty) s LOOP
          v_move := app._post_stock_movement(
            u.item_id, u.location_id, b.batch_id, v_type, b.qty_base, NULL,
            'material_usage', u.id, r.project_id, now(), 0);
          v_first := coalesce(v_first, v_move);
          v_posted := v_posted + b.qty_base;
        END LOOP;
        IF v_posted < v_qty THEN
          SELECT coalesce(sum(l.qty_base), 0) INTO v_expired
            FROM public.stock_levels l
            JOIN public.batches bt ON bt.company_id = l.company_id AND bt.id = l.batch_id
           WHERE l.company_id = v_company
             AND l.item_id = u.item_id
             AND l.location_id = u.location_id
             AND l.qty_base > 0
             AND bt.expiry_date < app.today();
          IF v_posted + v_expired >= v_qty THEN
            RAISE EXCEPTION 'expired_only';
          END IF;
          RAISE EXCEPTION 'insufficient_stock';
        END IF;
      ELSE
        v_first := app._post_stock_movement(
          u.item_id, u.location_id, u.batch_id, v_type, v_qty, NULL,
          'material_usage', u.id, r.project_id, now(), 0);
      END IF;
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT IN ('insufficient_stock', 'expired_only') THEN
        RAISE;
      END IF;
      UPDATE public.material_usages SET status = 'needs_check', check_reason = SQLERRM WHERE id = u.id;
      RETURN 'needs_check';
    END;

    UPDATE public.material_usages
       SET status = 'confirmed', check_reason = NULL, qty_base = v_qty, stock_movement_id = v_first,
           decided_by = app.current_user_id(), decided_at = now()
     WHERE id = u.id;
    IF u.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = u.ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN 'confirmed';
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Public posting: plain source types only
-- ---------------------------------------------------------------------------------------------

-- Same as 0022; the source type must be plain lower-case ASCII (letters, digits, '_', 1-40 chars)
-- and not a system type. Checked raw: no trim, no case folding, so no look-alike passes.
CREATE OR REPLACE FUNCTION app.post_stock_movement(
  p_item_id uuid,
  p_location_id uuid,
  p_batch_id uuid,
  p_type app.movement_type,
  p_qty_base numeric,
  p_total_value_centimes bigint,
  p_source_type text,
  p_source_id uuid,
  p_project_id uuid DEFAULT NULL,
  p_occurred_at timestamptz DEFAULT now(),
  p_vat_centimes bigint DEFAULT 0
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('stock.post');
    IF p_type IS NULL OR p_type NOT IN ('opening', 'receipt', 'issue_production', 'return_production', 'adjustment') THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF p_source_type IS NULL
       OR p_source_type !~ '^[a-z0-9_]{1,40}$'
       OR p_source_type = ANY (app._system_source_types()) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    RETURN app._post_stock_movement(
      p_item_id, p_location_id, p_batch_id, p_type, p_qty_base, p_total_value_centimes,
      p_source_type, p_source_id, p_project_id, p_occurred_at, p_vat_centimes);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Run close: finished goods never into the damaged location
-- ---------------------------------------------------------------------------------------------

-- Same as 0021, plus the location kind check (an unknown or foreign location still ends in
-- invalid_movement from the posting).
CREATE OR REPLACE FUNCTION app.close_production_run(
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
      IF EXISTS (SELECT 1 FROM public.locations l
                  WHERE l.company_id = v_company AND l.id = v_location AND l.kind = 'damaged') THEN
        RAISE EXCEPTION 'invalid_movement';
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

-- 0681: Fabrication (trade swarm W2-E) — lot-tracked material lines.
--
-- FAB-01. A shop-floor line "Retourné au stock" of a lot-tracked material could never be confirmed:
--   app.confirm_material_usage (0027) picked lots by FEFO only for 'used' lines; a 'returned' line
--   without a lot was posted with batch NULL and _check_item_batch raised invalid_movement (the web
--   then showed the run-close sentence). Now:
--     * app.confirm_material_usage_lot(usage, qty, batch): the office may name the lot (any lot of
--       the line's item; a lot for an item without lots -> invalid_event, another item's lot ->
--       not_found). A lot named here is used as given (no FEFO, no expiry check), like a lot set on
--       the draft.
--     * a 'returned' line of a lot-tracked item with no lot named goes back into the lot this run
--       took the material from: the run's net issue per lot (its confirmed material_usage
--       movements of that item, reversals included, any place). Exactly one lot still out with at
--       least the returned quantity -> that lot. Otherwise (no lot out, several lots out, or less
--       out than returned) -> needs_check / batch_required, nothing posted: the office picks the lot.
--     * the lot posted is kept on the line (material_usages.batch_id) when one lot was used.
--   app.confirm_material_usage(usage, qty) stays (same answers) and calls the new one without a lot.
--   app.run_usage_lots(run, item): the lots of an item for the office's picker, the ones this run
--   still has out first (net issued qty), then FEFO. production.confirm.
--
-- FAB-07.2. The office enters a material line on the run itself (no worker phone needed):
--   app.add_material_usage(event, run, item, unit, qty, direction, employee, location, batch)
--   production.confirm. Writes the line (source tap_count, the employee who used it) and confirms
--   it at once through app.confirm_material_usage_lot: the answer is 'confirmed' or 'needs_check'
--   (short stock, expired only, lot to pick: the line then waits on Consommations à valider).
--   Replay-safe on the client event id (the same id -> the same line and its status now).
--   location NULL -> the run's store (0680) when set, else the default warehouse. A run that is not
--   open -> run_closed; quantity <= 0 or too large -> invalid_quantity.

-- ---------------------------------------------------------------------------------------------
-- 1. The lot a run's return goes back into
-- ---------------------------------------------------------------------------------------------

-- The run's net issue per lot of one item: issues (negative) and returns (positive) of the run's
-- confirmed lines, reversals included (they carry the same source). Only lots still out (> 0).
CREATE FUNCTION app._run_lots_out(p_company uuid, p_run_id uuid, p_item_id uuid)
  RETURNS TABLE (batch_id uuid, out_qty numeric)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT m.batch_id, (-sum(m.qty_base))::numeric(14,3)
      FROM public.stock_movements m
     WHERE m.company_id = p_company
       AND m.item_id = p_item_id
       AND m.batch_id IS NOT NULL
       AND m.source_type = 'material_usage'
       AND m.source_id IN (SELECT u.id FROM public.material_usages u WHERE u.company_id = p_company AND u.run_id = p_run_id)
     GROUP BY m.batch_id
    HAVING -sum(m.qty_base) > 0
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Confirm a line, optionally into / out of a named lot
-- ---------------------------------------------------------------------------------------------

-- Same as 0027 confirm_material_usage, plus p_batch_id and the return-lot rule above.
CREATE FUNCTION app.confirm_material_usage_lot(p_usage_id uuid, p_qty_base numeric, p_batch_id uuid) RETURNS app.usage_status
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
    v_batch uuid;
    v_move uuid;
    v_first uuid;
    v_posted numeric(14,3);
    v_expired numeric(14,3);
    v_n integer;
    v_out numeric(14,3);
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

    IF p_batch_id IS NOT NULL THEN
      IF NOT v_tracks THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.batches bt
                      WHERE bt.company_id = v_company AND bt.id = p_batch_id AND bt.item_id = u.item_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    v_batch := coalesce(p_batch_id, u.batch_id);

    -- A return without a lot: back into the one lot this run still has out (enough of it).
    IF v_tracks AND v_batch IS NULL AND u.direction = 'returned' THEN
      SELECT count(*), max(o.out_qty) INTO v_n, v_out FROM app._run_lots_out(v_company, r.id, u.item_id) o;
      IF v_n = 1 AND v_out >= v_qty THEN
        SELECT o.batch_id INTO v_batch FROM app._run_lots_out(v_company, r.id, u.item_id) o;
      ELSE
        UPDATE public.material_usages SET status = 'needs_check', check_reason = 'batch_required' WHERE id = u.id;
        RETURN 'needs_check';
      END IF;
    END IF;

    BEGIN
      IF v_tracks AND v_batch IS NULL AND u.direction = 'used' THEN
        -- One read of the FEFO plan (expired batches left out); each batch posted from it.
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
          u.item_id, u.location_id, v_batch, v_type, v_qty, NULL,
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
           batch_id = coalesce(v_batch, batch_id),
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

-- Same answers as before for every caller (the AI path, usages.confirm without a lot).
CREATE OR REPLACE FUNCTION app.confirm_material_usage(p_usage_id uuid, p_qty_base numeric DEFAULT NULL) RETURNS app.usage_status
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('production.confirm');
    RETURN app.confirm_material_usage_lot(p_usage_id, p_qty_base, NULL);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. The lots of an item for the office's picker
-- ---------------------------------------------------------------------------------------------

-- Every lot of the item: those this run still has out first (most out first), then FEFO (expiry
-- first, no expiry last, then number). out_qty = 0 for a lot the run never took. At most 100.
CREATE FUNCTION app.run_usage_lots(p_run_id uuid, p_item_id uuid)
  RETURNS TABLE (batch_id uuid, batch_number text, expiry_date date, out_qty numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('production.confirm');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.production_runs r WHERE r.company_id = v_company AND r.id = p_run_id)
       OR NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = p_item_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY
      SELECT bt.id, bt.batch_number, bt.expiry_date, coalesce(o.out_qty, 0)::numeric(14,3)
        FROM public.batches bt
        LEFT JOIN app._run_lots_out(v_company, p_run_id, p_item_id) o ON o.batch_id = bt.id
       WHERE bt.company_id = v_company AND bt.item_id = p_item_id
       ORDER BY coalesce(o.out_qty, 0) DESC, bt.expiry_date ASC NULLS LAST, bt.batch_number, bt.id
       LIMIT 100;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. The office enters a material line on the run
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.add_material_usage(
  p_client_event_id uuid,
  p_run_id uuid,
  p_item_id uuid,
  p_unit_id uuid,
  p_qty numeric,
  p_direction app.usage_direction,
  p_employee_id uuid,
  p_location_id uuid DEFAULT NULL,
  p_batch_id uuid DEFAULT NULL
) RETURNS TABLE (usage_id uuid, usage_status app.usage_status)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid;
    v_id uuid;
    v_status app.run_status;
    v_run_location uuid;
    v_location uuid;
    v_tracks boolean;
    v_qty numeric(14,3);
    v_result app.usage_status;
  BEGIN
    PERFORM app.require_permission('production.confirm');
    v_company := app.current_company_id();
    IF p_client_event_id IS NULL OR p_direction IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    -- Replay: the same event id -> the same line, as it stands now.
    SELECT u.id INTO v_id FROM public.material_usages u
     WHERE u.company_id = v_company AND u.client_event_id = p_client_event_id;
    IF v_id IS NOT NULL THEN
      RETURN QUERY SELECT u.id, u.status FROM public.material_usages u WHERE u.id = v_id;
      RETURN;
    END IF;

    SELECT r.status, r.location_id INTO v_status, v_run_location FROM public.production_runs r
     WHERE r.company_id = v_company AND r.id = p_run_id FOR SHARE;
    SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = p_item_id;
    IF v_status IS NULL OR v_tracks IS NULL
       OR NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.company_id = v_company AND e.id = p_employee_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'open' THEN
      RAISE EXCEPTION 'run_closed';
    END IF;
    IF p_batch_id IS NOT NULL THEN
      IF NOT v_tracks THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.batches bt
                      WHERE bt.company_id = v_company AND bt.id = p_batch_id AND bt.item_id = p_item_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;

    v_location := coalesce(p_location_id, v_run_location);
    IF v_location IS NULL THEN
      SELECT l.id INTO v_location FROM public.locations l WHERE l.company_id = v_company AND l.is_default;
    ELSE
      SELECT l.id INTO v_location FROM public.locations l WHERE l.company_id = v_company AND l.id = v_location;
    END IF;
    IF v_location IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    BEGIN
      v_qty := app.to_base_qty(p_item_id, p_unit_id, p_qty);
    EXCEPTION WHEN numeric_value_out_of_range THEN
      RAISE EXCEPTION 'invalid_quantity';
    END;
    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;

    INSERT INTO public.material_usages (
      company_id, client_event_id, run_id, item_id, location_id, batch_id, direction, proposed_qty_base, sent_qty, sent_unit_id,
      source, employee_id, device_id, status, created_by
    ) VALUES (
      v_company, p_client_event_id, p_run_id, p_item_id, v_location, p_batch_id, p_direction, v_qty, p_qty, p_unit_id,
      'tap_count', p_employee_id, app.current_device_id(), 'proposed', app.current_user_id()
    )
    RETURNING id INTO v_id;

    v_result := app.confirm_material_usage_lot(v_id, NULL, NULL);
    RETURN QUERY SELECT v_id, v_result;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Ownership and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._run_lots_out(uuid, uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._run_lots_out(uuid, uuid, uuid) FROM PUBLIC;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.confirm_material_usage_lot(uuid,numeric,uuid)',
    'app.run_usage_lots(uuid,uuid)',
    'app.add_material_usage(uuid,uuid,uuid,uuid,numeric,app.usage_direction,uuid,uuid,uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;

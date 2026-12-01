-- 0931: G11 (live functional test, rehearsal company) — a run no longer puts its finished goods into stock at
-- 0,00 DH when nothing was recorded against it.
--
-- Bug: Fabrication > Ordres closed a run of a product with a stock item, with no confirmed material line and
-- no worked minutes; app.close_production_run (0027) posted the production_output at materials 0 + labour 0 =
-- 0 DH, without a word. The item's CMUP, the stock value and (ledger on: the movement is skipped as 'zero')
-- the books were then wrong. Mosaid has no bill of materials (no recipe table): a run's cost is ONLY what was
-- recorded against it — confirmed material lines (net value of their movements) + frozen labour.
--
-- Rule (production.manage, the close of a run whose product puts something into stock):
--   * cost basis = at least one CONFIRMED material line on the run (a reversed line is 'rejected', so it does
--     not count) OR at least one frozen labour row with minutes > 0. No basis and no typed cost ->
--     run_no_cost (409): nothing closes, nothing is frozen, no lot is made (the whole call rolls back).
--     Way out: record the materials (Saisir une consommation / the shop phone) or the time, or type the cost.
--   * p_declared_cost_centimes ("valuer au coût saisi"): the TOTAL value of the output, in centimes, typed by
--     the person who closes. Only when the recorded costs add up to 0 (no basis, or a basis worth 0: lines of
--     items at CMUP 0, workers at 0 DH/h); else invalid_event (recorded costs always win, they are never
--     overwritten by hand). <= 0, or a product that puts nothing into stock -> invalid_event. The movement is
--     posted at that value (ledger on: Dr stock / Cr variation at that value, the usual production_output
--     rule, unchanged). Audit: production_runs.cost_declared = true on the closed run (audited row, with
--     closed_by / closed_at) + the production_output movement (audited row) carries the amount. The amount
--     is NOT copied onto production_runs: every member reads that table, the value stays behind
--     stock_movement_values (costs.view + stock_value.view), as for computed values.
--   * A basis worth 0 without a typed cost still closes at 0 (lead rule: warn, not block); the web warns
--     before the close when the caller can see the values.
--   * Products without a stock item: unchanged (nothing goes into stock, nothing to value).
--   * Runs already closed: untouched (no history rewrite).
--
-- Functions (signature + 1 argument, so DROP + CREATE; every older call with 1 to 4 / 1 to 6 arguments
-- resolves to the new one through the defaults):
--   app.close_production_run      copied from 0027 (highest definition), + p_declared_cost_centimes
--   app.close_production_run_lot  copied from 0682 (only definition),    + p_declared_cost_centimes, passed on
-- Helpers called unchanged: app._step_intervals, app._interval_minutes, app._post_stock_movement.
-- New error code: run_no_cost (409).

ALTER TABLE public.production_runs
  ADD COLUMN cost_declared boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT production_runs_cost_declared_check CHECK (NOT cost_declared OR output_movement_id IS NOT NULL);

DROP FUNCTION app.close_production_run_lot(uuid, numeric, uuid, uuid, text, date);
DROP FUNCTION app.close_production_run(uuid, numeric, uuid, uuid);

-- Same as 0027, plus the cost basis rule and the typed cost.
CREATE FUNCTION app.close_production_run(
  p_run_id uuid,
  p_output_qty numeric DEFAULT NULL,
  p_output_location_id uuid DEFAULT NULL,
  p_output_batch_id uuid DEFAULT NULL,
  p_declared_cost_centimes bigint DEFAULT NULL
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
    v_basis boolean;
    v_value bigint;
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
    IF p_declared_cost_centimes IS NOT NULL AND p_declared_cost_centimes <= 0 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    -- Freeze (the run is still open here, so these are the live figures).
    INSERT INTO public.run_step_totals (company_id, run_id, step_id, employee_id, minutes, labour_centimes)
    SELECT v_company, m.run_id, m.step_id, m.employee_id,
           sum(m.minutes), sum(round(m.minutes * m.hourly_cost_centimes / 60))::bigint
      FROM app._interval_minutes(v_company) m
     WHERE m.run_id = p_run_id
     GROUP BY m.run_id, m.step_id, m.employee_id;

    SELECT p.stock_item_id INTO v_item FROM public.products p WHERE p.company_id = v_company AND p.id = r.product_id;
    IF v_item IS NULL AND p_declared_cost_centimes IS NOT NULL THEN
      -- nothing goes into stock: there is nothing to value
      RAISE EXCEPTION 'invalid_event';
    END IF;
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

      -- G11: something recorded against the run (a confirmed material line, or worked minutes)?
      v_basis := EXISTS (SELECT 1 FROM public.material_usages u
                          WHERE u.company_id = v_company AND u.run_id = p_run_id AND u.status = 'confirmed')
              OR EXISTS (SELECT 1 FROM public.run_step_totals t
                          WHERE t.company_id = v_company AND t.run_id = p_run_id AND t.minutes > 0);
      IF p_declared_cost_centimes IS NULL THEN
        IF NOT v_basis THEN
          RAISE EXCEPTION 'run_no_cost';
        END IF;
        v_value := v_materials + v_labour;
      ELSE
        -- a typed cost only where the recorded costs say 0: never over a real figure
        IF v_materials + v_labour <> 0 THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        v_value := p_declared_cost_centimes;
      END IF;

      -- A negative total (returns valued above the issues) is refused by the posting
      -- (invalid_movement): the office corrects the usage first.
      v_move := app._post_stock_movement(
        v_item, v_location, p_output_batch_id, 'production_output', v_qty, v_value,
        'production_run', p_run_id, NULL, now(), 0);
    END IF;

    UPDATE public.production_runs
       SET status = 'closed', closed_by = app.current_user_id(), closed_at = now(),
           output_qty = CASE WHEN v_item IS NOT NULL THEN v_qty END,
           output_movement_id = v_move,
           cost_declared = (p_declared_cost_centimes IS NOT NULL)
     WHERE company_id = v_company AND id = p_run_id;
  END
  $$;

ALTER FUNCTION app.close_production_run(uuid, numeric, uuid, uuid, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.close_production_run(uuid, numeric, uuid, uuid, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.close_production_run(uuid, numeric, uuid, uuid, bigint) TO app_user;

-- Same as 0682, plus the typed cost passed on to app.close_production_run.
CREATE FUNCTION app.close_production_run_lot(
  p_run_id uuid,
  p_output_qty numeric DEFAULT NULL,
  p_output_location_id uuid DEFAULT NULL,
  p_output_batch_id uuid DEFAULT NULL,
  p_batch_number text DEFAULT NULL,
  p_expiry_date date DEFAULT NULL,
  p_declared_cost_centimes bigint DEFAULT NULL
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_item uuid;
    v_tracks boolean;
    v_number text;
    v_batch uuid;
    v_expiry date;
    v_location uuid;
    r public.production_runs%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('production.manage');
    v_company := app.current_company_id();
    v_number := nullif(btrim(coalesce(p_batch_number, '')), '');
    IF v_number IS NULL AND p_expiry_date IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_number IS NOT NULL AND (p_output_batch_id IS NOT NULL OR char_length(v_number) > 60) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    -- The run row first (the same lock close_production_run takes next, re-entrant in this transaction).
    SELECT * INTO r FROM public.production_runs pr
     WHERE pr.company_id = v_company AND pr.id = p_run_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    v_batch := p_output_batch_id;
    IF v_number IS NOT NULL THEN
      SELECT p.stock_item_id, i.tracks_batches INTO v_item, v_tracks
        FROM public.products p
        LEFT JOIN public.items i ON i.company_id = p.company_id AND i.id = p.stock_item_id
       WHERE p.company_id = v_company AND p.id = r.product_id;
      IF v_item IS NULL OR NOT coalesce(v_tracks, false) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT b.id, b.expiry_date INTO v_batch, v_expiry FROM public.batches b
       WHERE b.company_id = v_company AND b.item_id = v_item AND b.batch_number = v_number;
      IF v_batch IS NULL THEN
        -- Same as receipts / counts: a lot made meanwhile by another write is read back, not a raw
        -- unique violation (PR #65 review); its expiry is then checked like any existing lot.
        INSERT INTO public.batches (company_id, item_id, batch_number, expiry_date)
        VALUES (v_company, v_item, v_number, p_expiry_date)
        ON CONFLICT (company_id, item_id, batch_number) DO NOTHING
        RETURNING id INTO v_batch;
        IF v_batch IS NULL THEN
          SELECT b.id, b.expiry_date INTO v_batch, v_expiry FROM public.batches b
           WHERE b.company_id = v_company AND b.item_id = v_item AND b.batch_number = v_number;
          IF p_expiry_date IS NOT NULL AND p_expiry_date IS DISTINCT FROM v_expiry THEN
            RAISE EXCEPTION 'batch_expiry_conflict';
          END IF;
        END IF;
      ELSIF p_expiry_date IS NOT NULL AND p_expiry_date IS DISTINCT FROM v_expiry THEN
        RAISE EXCEPTION 'batch_expiry_conflict';
      END IF;
    END IF;

    v_location := p_output_location_id;
    IF v_location IS NULL AND r.location_id IS NOT NULL AND EXISTS (
         SELECT 1 FROM public.locations l
          WHERE l.company_id = v_company AND l.id = r.location_id AND l.active AND l.kind NOT IN ('damaged', 'site')) THEN
      v_location := r.location_id;
    END IF;

    PERFORM app.close_production_run(p_run_id, p_output_qty, v_location, v_batch, p_declared_cost_centimes);
  END
  $$;

ALTER FUNCTION app.close_production_run_lot(uuid, numeric, uuid, uuid, text, date, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.close_production_run_lot(uuid, numeric, uuid, uuid, text, date, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.close_production_run_lot(uuid, numeric, uuid, uuid, text, date, bigint) TO app_user;

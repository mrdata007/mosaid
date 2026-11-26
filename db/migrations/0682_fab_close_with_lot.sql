-- 0682: Fabrication (trade swarm W2-E) — closing a run whose finished item tracks lots.
--
-- FAB-02. app.close_production_run (0027) needs a lot id for a lot-tracked finished item
-- (batch_required) but nothing let the office make that lot: the close dialog had no lot field and
-- no op creates a lot. app.close_production_run_lot(run, qty, location, batch_id, batch_number,
-- expiry) production.manage:
--   * batch_number given (trimmed, 1-60 characters): the lot of the product's stock item with that
--     number, made now with the expiry given (or none) when it does not exist yet. An existing lot
--     keeps its expiry: a different expiry given -> batch_expiry_conflict (nothing changes).
--     Not both a batch id and a number -> invalid_event. A number for a product with no stock
--     item, or whose item tracks no lots -> invalid_event.
--   * location NULL -> the run's store (0680) when set and usable (active, not damaged, not a site
--     store), else the default warehouse (as
--     before, inside app.close_production_run).
--   * then exactly app.close_production_run (same checks, same valuation: net confirmed materials +
--     frozen labour, in centimes). Any refusal rolls the new lot back with it.

CREATE FUNCTION app.close_production_run_lot(
  p_run_id uuid,
  p_output_qty numeric DEFAULT NULL,
  p_output_location_id uuid DEFAULT NULL,
  p_output_batch_id uuid DEFAULT NULL,
  p_batch_number text DEFAULT NULL,
  p_expiry_date date DEFAULT NULL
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

    PERFORM app.close_production_run(p_run_id, p_output_qty, v_location, v_batch);
  END
  $$;

ALTER FUNCTION app.close_production_run_lot(uuid, numeric, uuid, uuid, text, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.close_production_run_lot(uuid, numeric, uuid, uuid, text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.close_production_run_lot(uuid, numeric, uuid, uuid, text, date) TO app_user;

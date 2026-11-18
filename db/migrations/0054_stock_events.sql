-- 0054: idempotent Inventaire writes for the app (Plan 4b, REVIEW STOP: stock moves). Same pattern as
-- 0047 / 0052, no rule changed: the original function's permission first, then app._event_begin (the
-- same event with the same content -> the first result; another kind or other content ->
-- invalid_event), then the original function, then app._event_end.
--   app.transfer_stock_once          app.transfer_stock (stock.post): one batch per call, FEFO is the
--                                    caller's choice (app.suggest_batches), the function checks the batch
--   app.scrap_stock_once             into the company's damaged location (at most one per company, 0005;
--                                    none -> not_found): to_damaged on both legs, the REQUIRED reason
--                                    (part of the replay content) written on both ledger rows
--   app.revalue_item_once            app.revalue_item (stock.correct), only if the item's total value is
--                                    still the one the user saw (expected value; else value_changed)
-- app._transfer_stock(..., reason): app.transfer_stock's body (0006, guard of 0013) with an optional
-- reason on both rows; internal (not granted). app.transfer_stock = guard + it with no reason, so its
-- behaviour is unchanged.
--   app.reverse_stock_movement_once  app.reverse_stock_movement (stock.correct; document rows refused there)
-- Quantities are hashed at 3 decimals (the precision the ledger keeps), so 1 and 1.000 are the same content.

ALTER TABLE public.client_events DROP CONSTRAINT client_events_kind_check;
ALTER TABLE public.client_events ADD CONSTRAINT client_events_kind_check CHECK (kind IN (
  'customer_payment', 'supplier_payment', 'credit_note', 'bill_confirm',
  'po_create', 'po_update', 'po_send', 'po_cancel', 'receipt_update', 'receipt_post', 'receipt_cancel',
  'stock_transfer', 'stock_scrap', 'stock_revalue', 'stock_reverse'));

CREATE FUNCTION app._transfer_stock(p_item_id uuid, p_from_location_id uuid, p_to_location_id uuid, p_batch_id uuid,
                                    p_qty_base numeric, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_qty numeric(14,3);
    v_total_qty numeric;
    v_total_value bigint;
    v_from_level numeric;
    v_to_kind app.location_kind;
    v_value bigint;
    v_transfer uuid := gen_random_uuid();
    v_out app.movement_type := 'transfer_out';
    v_in app.movement_type := 'transfer_in';
    v_reason text := nullif(btrim(p_reason), '');
  BEGIN
    v_company := app.current_company_id();

    v_qty := p_qty_base::numeric(14,3);
    IF v_qty IS NULL OR v_qty <= 0 OR p_from_location_id IS NULL OR p_to_location_id IS NULL
       OR p_from_location_id = p_to_location_id THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    PERFORM app._check_item_batch(v_company, p_item_id, p_batch_id);
    SELECT l.kind INTO v_to_kind FROM public.locations l WHERE l.company_id = v_company AND l.id = p_to_location_id;
    IF v_to_kind IS NULL THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF v_to_kind = 'damaged' THEN
      v_out := 'to_damaged';
      v_in := 'to_damaged';
    END IF;

    SELECT o_qty, o_value INTO v_total_qty, v_total_value FROM app._lock_item_costs(v_company, p_item_id);
    v_from_level := app._lock_level(v_company, p_item_id, p_from_location_id, p_batch_id);
    IF v_from_level < v_qty THEN
      RAISE EXCEPTION 'insufficient_stock';
    END IF;
    PERFORM app._lock_level(v_company, p_item_id, p_to_location_id, p_batch_id);

    v_value := app._outbound_value(v_qty, v_total_qty, v_total_value);

    UPDATE public.stock_levels SET qty_base = qty_base - v_qty
     WHERE company_id = v_company AND item_id = p_item_id AND location_id = p_from_location_id
       AND batch_id IS NOT DISTINCT FROM p_batch_id;
    UPDATE public.stock_levels SET qty_base = qty_base + v_qty
     WHERE company_id = v_company AND item_id = p_item_id AND location_id = p_to_location_id
       AND batch_id IS NOT DISTINCT FROM p_batch_id;

    INSERT INTO public.stock_movements (
      company_id, item_id, location_id, batch_id, movement_type, qty_base, value_centimes,
      source_type, source_id, transfer_id, reason, created_by
    ) VALUES
      (v_company, p_item_id, p_from_location_id, p_batch_id, v_out, -v_qty, -v_value,
       'transfer', v_transfer, v_transfer, v_reason, app.current_user_id()),
      (v_company, p_item_id, p_to_location_id, p_batch_id, v_in, v_qty, v_value,
       'transfer', v_transfer, v_transfer, v_reason, app.current_user_id());
    RETURN v_transfer;
  END
  $$;
ALTER FUNCTION app._transfer_stock(uuid, uuid, uuid, uuid, numeric, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._transfer_stock(uuid, uuid, uuid, uuid, numeric, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.transfer_stock(p_item_id uuid, p_from_location_id uuid, p_to_location_id uuid, p_batch_id uuid,
                                              p_qty_base numeric) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('stock.post');
    RETURN app._transfer_stock(p_item_id, p_from_location_id, p_to_location_id, p_batch_id, p_qty_base, NULL);
  END
  $$;

CREATE FUNCTION app.transfer_stock_once(p_event uuid, p_item_id uuid, p_from_location_id uuid, p_to_location_id uuid,
                                        p_batch_id uuid, p_qty_base numeric) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('stock.post');
    h := md5(jsonb_build_array(p_item_id, p_from_location_id, p_to_location_id, p_batch_id, p_qty_base::numeric(14,3))::text);
    v := app._event_begin(p_event, 'stock_transfer', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.transfer_stock(p_item_id, p_from_location_id, p_to_location_id, p_batch_id, p_qty_base);
    RETURN app._event_end(p_event, 'stock_transfer', h, v);
  END
  $$;

CREATE FUNCTION app.scrap_stock_once(p_event uuid, p_item_id uuid, p_from_location_id uuid, p_batch_id uuid, p_qty_base numeric,
                                     p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    v_damaged uuid;
  BEGIN
    PERFORM app.require_permission('stock.post');
    h := md5(jsonb_build_array(p_item_id, p_from_location_id, p_batch_id, p_qty_base::numeric(14,3), p_reason)::text);
    v := app._event_begin(p_event, 'stock_scrap', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT l.id INTO v_damaged FROM public.locations l WHERE l.company_id = app.current_company_id() AND l.kind = 'damaged';
    IF v_damaged IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_reason IS NULL OR btrim(p_reason) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v := app._transfer_stock(p_item_id, p_from_location_id, v_damaged, p_batch_id, p_qty_base, p_reason);
    RETURN app._event_end(p_event, 'stock_scrap', h, v);
  END
  $$;

CREATE FUNCTION app.revalue_item_once(p_event uuid, p_item_id uuid, p_expected_total_value_centimes bigint,
                                      p_new_total_value_centimes bigint, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    cur bigint;
  BEGIN
    PERFORM app.require_permission('stock.correct');
    h := md5(jsonb_build_array(p_item_id, p_expected_total_value_centimes, p_new_total_value_centimes, p_reason)::text);
    v := app._event_begin(p_event, 'stock_revalue', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = app.current_company_id() AND i.id = p_item_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- The lock app.revalue_item takes next (item_costs row first): nothing can post in between.
    SELECT o_value INTO cur FROM app._lock_item_costs(app.current_company_id(), p_item_id);
    IF p_expected_total_value_centimes IS NULL OR cur <> p_expected_total_value_centimes THEN
      RAISE EXCEPTION 'value_changed';
    END IF;
    v := app.revalue_item(p_item_id, p_new_total_value_centimes, p_reason);
    RETURN app._event_end(p_event, 'stock_revalue', h, v);
  END
  $$;

CREATE FUNCTION app.reverse_stock_movement_once(p_event uuid, p_movement_id uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('stock.correct');
    h := md5(jsonb_build_array(p_movement_id, p_reason)::text);
    v := app._event_begin(p_event, 'stock_reverse', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.reverse_stock_movement(p_movement_id, p_reason);
    RETURN app._event_end(p_event, 'stock_reverse', h, v);
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.transfer_stock_once(uuid,uuid,uuid,uuid,uuid,numeric)',
    'app.scrap_stock_once(uuid,uuid,uuid,uuid,numeric,text)',
    'app.revalue_item_once(uuid,uuid,bigint,bigint,text)',
    'app.reverse_stock_movement_once(uuid,uuid,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;

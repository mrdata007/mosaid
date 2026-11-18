-- 0054: idempotent Inventaire writes for the app (Plan 4b, REVIEW STOP: stock moves). Same pattern as
-- 0047 / 0052, no rule changed: the original function's permission first, then app._event_begin (the
-- same event with the same content -> the first result; another kind or other content ->
-- invalid_event), then the original function, then app._event_end.
--   app.transfer_stock_once          app.transfer_stock (stock.post): one batch per call, FEFO is the
--                                    caller's choice (app.suggest_batches), the function checks the batch
--   app.scrap_stock_once             app.transfer_stock into the company's damaged location (at most one
--                                    per company, 0005; none -> not_found): to_damaged on both legs
--   app.revalue_item_once            app.revalue_item (stock.correct)
--   app.reverse_stock_movement_once  app.reverse_stock_movement (stock.correct; document rows refused there)
-- Quantities are hashed at 3 decimals (the precision the ledger keeps), so 1 and 1.000 are the same content.

ALTER TABLE public.client_events DROP CONSTRAINT client_events_kind_check;
ALTER TABLE public.client_events ADD CONSTRAINT client_events_kind_check CHECK (kind IN (
  'customer_payment', 'supplier_payment', 'credit_note', 'bill_confirm',
  'po_create', 'po_update', 'po_send', 'po_cancel', 'receipt_update', 'receipt_post', 'receipt_cancel',
  'stock_transfer', 'stock_scrap', 'stock_revalue', 'stock_reverse'));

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

CREATE FUNCTION app.scrap_stock_once(p_event uuid, p_item_id uuid, p_from_location_id uuid, p_batch_id uuid, p_qty_base numeric) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    v_damaged uuid;
  BEGIN
    PERFORM app.require_permission('stock.post');
    h := md5(jsonb_build_array(p_item_id, p_from_location_id, p_batch_id, p_qty_base::numeric(14,3))::text);
    v := app._event_begin(p_event, 'stock_scrap', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT l.id INTO v_damaged FROM public.locations l WHERE l.company_id = app.current_company_id() AND l.kind = 'damaged';
    IF v_damaged IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v := app.transfer_stock(p_item_id, p_from_location_id, v_damaged, p_batch_id, p_qty_base);
    RETURN app._event_end(p_event, 'stock_scrap', h, v);
  END
  $$;

CREATE FUNCTION app.revalue_item_once(p_event uuid, p_item_id uuid, p_new_total_value_centimes bigint, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('stock.correct');
    h := md5(jsonb_build_array(p_item_id, p_new_total_value_centimes, p_reason)::text);
    v := app._event_begin(p_event, 'stock_revalue', h);
    IF v IS NOT NULL THEN
      RETURN v;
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
    'app.scrap_stock_once(uuid,uuid,uuid,uuid,numeric)',
    'app.revalue_item_once(uuid,uuid,bigint,text)',
    'app.reverse_stock_movement_once(uuid,uuid,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;

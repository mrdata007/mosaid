-- 1158 (Issue #98 [S3]): Enforce app.can_see_stock_location(l.id) in app.scrap_stock_once
-- before calling app._fefo_pick or app._transfer_stock, closing the hidden site-store
-- stock-quantity oracle (insufficient_stock vs not_found).
--
-- Source: verbatim from db/migrations/0755_fefo_fallback_transfer_scrap.sql:137-180
-- (last-applied definition of app.scrap_stock_once(uuid,uuid,uuid,uuid,numeric,text) on origin/main),
-- with the active + app.can_see_stock_location(l.id) guard checked unconditionally before the
-- FEFO / _transfer_stock dispatch (matching app.transfer_stock_once in 0755 and the 10-arg
-- destruction overload in 0323). Owner and grants restated from 0236.

CREATE OR REPLACE FUNCTION app.scrap_stock_once(p_event uuid, p_item_id uuid, p_from_location_id uuid, p_batch_id uuid, p_qty_base numeric,
                                                p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    v_first uuid;
    h text;
    v_damaged uuid;
    p record;
  BEGIN
    PERFORM app.require_permission('stock.post');
    h := md5(jsonb_build_array(p_item_id, p_from_location_id, p_batch_id, p_qty_base::numeric(14,3), p_reason)::text);
    v := app._event_begin(p_event, 'stock_scrap', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT l.id INTO v_damaged FROM public.locations l
     WHERE l.company_id = app.current_company_id() AND l.kind = 'damaged' AND l.active;
    IF v_damaged IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_reason IS NULL OR btrim(p_reason) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- Source store first (inactive or hidden -> invalid_movement), before any lot or level is read.
    IF p_from_location_id IS NULL OR NOT EXISTS (
         SELECT 1 FROM public.locations l
          WHERE l.company_id = app.current_company_id() AND l.id = p_from_location_id AND l.active
            AND app.can_see_stock_location(l.id)) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF p_batch_id IS NULL AND EXISTS (
         SELECT 1 FROM public.items i WHERE i.company_id = app.current_company_id() AND i.id = p_item_id AND i.tracks_batches) THEN
      FOR p IN SELECT x.batch_id, x.qty_base FROM app._fefo_pick(p_item_id, p_from_location_id, p_qty_base, true) x LOOP
        v := app._transfer_stock(p_item_id, p_from_location_id, v_damaged, p.batch_id, p.qty_base, p_reason);
        v_first := coalesce(v_first, v);
      END LOOP;
      v := v_first;
    ELSE
      v := app._transfer_stock(p_item_id, p_from_location_id, v_damaged, p_batch_id, p_qty_base, p_reason);
    END IF;
    RETURN app._event_end(p_event, 'stock_scrap', h, v);
  END
  $$;

ALTER FUNCTION app.scrap_stock_once(uuid, uuid, uuid, uuid, numeric, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.scrap_stock_once(uuid, uuid, uuid, uuid, numeric, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.scrap_stock_once(uuid, uuid, uuid, uuid, numeric, text) TO app_user;

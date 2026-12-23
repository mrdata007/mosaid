-- 1594: PIN step-up for stock write-offs above 5 000 DH (Ali 2026-12-21).
--
-- A manual stock adjustment that REDUCES stock (stock.post, type 'adjustment', negative quantity) now asks the PIN
-- like a stock count does: the 'stock_adjust' family of 1320 (5 000 DH of value at cost, strictly above), the same
-- daily PIN-free total (shared with stock.count / site_stock.count / stock_counts.post: one person, one day, one
-- ceiling for every stock correction), and the AI channel / connectors refused at any amount. Replaces Ali's
-- 2026-11-21 "no PIN" for this one direction only: a positive adjustment, an opening or a receipt never asks.
--
-- Value at cost: app._pin_stock_value(item, qty) (1320), the stock count gate's own function: for a negative quantity
-- app._outbound_value(|qty|, item_costs.total_qty_base, item_costs.total_value_centimes), i.e. the CMUP outbound value
-- that app._post_stock_movement books for that movement. The quantity is rounded to 3 decimals first, as the
-- movement is. The item's cost row is read under the lock the movement then takes (company FOR SHARE, then
-- item_costs FOR UPDATE: the order of app._post_stock_movement), so the value gated is the value booked.
--
-- Placement: in app.post_stock_movement_once, the wrapper the stock.post op runs (api/src/registry/stock.ts), after
-- the permission and the replay check (a replayed clientEventId never asks nor counts twice), before the first write;
-- the no-event path (p_event NULL) is gated too. NOT in the body app.post_stock_movement: app.count_stock_once and
-- app.site_stock_count_once (1320) already gate their adjustment with 'stock_adjust' and then call that body; a
-- second gate there would count the same write-off twice in the daily total.
--
-- Restated from 0402_worker_read_rights_and_stock_post_once.sql:57 (the latest definition, never restated since);
-- only the lines marked "1594" are new. Same signature, owner, grants (definer, app_owner, fixed search_path).

CREATE OR REPLACE FUNCTION app.post_stock_movement_once(
  p_event uuid,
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
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('stock.post');
    IF p_event IS NULL THEN
      PERFORM app._pin_stock_writeoff(p_item_id, p_type, p_qty_base);   -- 1594
      RETURN app.post_stock_movement(
        p_item_id, p_location_id, p_batch_id, p_type, p_qty_base, p_total_value_centimes,
        p_source_type, p_source_id, p_project_id, p_occurred_at, p_vat_centimes);
    END IF;
    h := md5(jsonb_build_array(
      p_item_id, p_location_id, p_batch_id, p_type::text, p_qty_base::numeric(14,3),
      p_total_value_centimes, p_source_type, p_source_id, p_project_id, coalesce(p_vat_centimes, 0)
    )::text);
    v := app._event_begin(p_event, 'stock_post', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app._pin_stock_writeoff(p_item_id, p_type, p_qty_base);   -- 1594
    v := app.post_stock_movement(
      p_item_id, p_location_id, p_batch_id, p_type, p_qty_base, p_total_value_centimes,
      p_source_type, p_source_id, p_project_id, p_occurred_at, p_vat_centimes);
    RETURN app._event_end(p_event, 'stock_post', h, v);
  END
  $$;
ALTER FUNCTION app.post_stock_movement_once(uuid, uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, uuid, timestamptz, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.post_stock_movement_once(uuid, uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, uuid, timestamptz, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_stock_movement_once(uuid, uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, uuid, timestamptz, bigint) TO app_user;

-- 1594: the gate itself. Only a negative adjustment (after the movement's own rounding) reaches app.pin_gate_amount;
-- anything else returns at once (a zero, a null or a bad type is refused later by app.post_stock_movement, as before).
-- Invoker, called only from the definer wrapper above (as app_owner): nobody else may execute it.
CREATE OR REPLACE FUNCTION app._pin_stock_writeoff(p_item_id uuid, p_type app.movement_type, p_qty_base numeric) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    q numeric(14,3) := p_qty_base::numeric(14,3);
  BEGIN
    IF p_type IS DISTINCT FROM 'adjustment' OR q IS NULL OR q >= 0 THEN
      RETURN;
    END IF;
    -- The locks app._post_stock_movement takes next, in its order: the value read is the value it books.
    PERFORM 1 FROM public.companies x WHERE x.id = c FOR SHARE;
    PERFORM 1 FROM public.item_costs k WHERE k.company_id = c AND k.item_id = p_item_id FOR UPDATE;
    PERFORM app.pin_gate_amount('stock_adjust', app._pin_stock_value(p_item_id, q));
  END
  $$;
ALTER FUNCTION app._pin_stock_writeoff(uuid, app.movement_type, numeric) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._pin_stock_writeoff(uuid, app.movement_type, numeric) FROM PUBLIC, app_user;

-- 1594: the wrapper must stay a definer function of app_owner with a fixed search_path (fails the migration otherwise).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
     WHERE p.oid = 'app.post_stock_movement_once(uuid, uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, uuid, timestamptz, bigint)'::regprocedure
       AND p.prosecdef AND pg_get_userbyid(p.proowner) = 'app_owner'
       AND EXISTS (SELECT 1 FROM unnest(p.proconfig) x WHERE x LIKE 'search_path=%')) THEN
    RAISE EXCEPTION '1594: app.post_stock_movement_once lost its definer / owner / search_path';
  END IF;
END $$;

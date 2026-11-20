-- 0236: Reject stock movements, transfers, scrap, and inventory counts on inactive locations (T05-002).
--
-- Archived/inactive locations (locations.active = false) must not accept new stock movements,
-- transfers (as source or destination), scrap (as source or inactive damaged target), or counts.
-- Reversing a historical movement posted before a location was archived continues to work via
-- app.reverse_stock_movement / app._reverse_stock_movement.

-- ---------------------------------------------------------------------------------------------
-- 1. app.post_stock_movement (restated from 0027 + active location check)
-- ---------------------------------------------------------------------------------------------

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
    IF NOT EXISTS (
      SELECT 1 FROM public.locations l
       WHERE l.company_id = app.current_company_id()
         AND l.id = p_location_id
         AND l.active
    ) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    RETURN app._post_stock_movement(
      p_item_id, p_location_id, p_batch_id, p_type, p_qty_base, p_total_value_centimes,
      p_source_type, p_source_id, p_project_id, p_occurred_at, p_vat_centimes);
  END
  $$;

ALTER FUNCTION app.post_stock_movement(uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, uuid, timestamptz, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.post_stock_movement(uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, uuid, timestamptz, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_stock_movement(uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, uuid, timestamptz, bigint) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. app._transfer_stock (restated from 0054 + active check on both from and to locations)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._transfer_stock(p_item_id uuid, p_from_location_id uuid, p_to_location_id uuid, p_batch_id uuid,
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
    IF NOT EXISTS (
      SELECT 1 FROM public.locations l
       WHERE l.company_id = v_company AND l.id = p_from_location_id AND l.active
    ) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    SELECT l.kind INTO v_to_kind FROM public.locations l
     WHERE l.company_id = v_company AND l.id = p_to_location_id AND l.active;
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

-- ---------------------------------------------------------------------------------------------
-- 3. app.scrap_stock_once (restated from 0102 + active check on damaged location)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.scrap_stock_once(p_event uuid, p_item_id uuid, p_from_location_id uuid, p_batch_id uuid, p_qty_base numeric,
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
    SELECT l.id INTO v_damaged FROM public.locations l
     WHERE l.company_id = app.current_company_id() AND l.kind = 'damaged' AND l.active;
    IF v_damaged IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_reason IS NULL OR btrim(p_reason) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._require_batch_if_tracked(p_item_id, p_batch_id);
    v := app._transfer_stock(p_item_id, p_from_location_id, v_damaged, p_batch_id, p_qty_base, p_reason);
    RETURN app._event_end(p_event, 'stock_scrap', h, v);
  END
  $$;

ALTER FUNCTION app.scrap_stock_once(uuid, uuid, uuid, uuid, numeric, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.scrap_stock_once(uuid, uuid, uuid, uuid, numeric, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.scrap_stock_once(uuid, uuid, uuid, uuid, numeric, text) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. app.count_stock_once (restated from 0102 + active location check)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.count_stock_once(p_event uuid, p_item_id uuid, p_location_id uuid, p_batch_id uuid, p_counted numeric) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    v_kind app.location_kind;
    v_active boolean;
    v_level numeric;
    v_diff numeric(14,3);
  BEGIN
    PERFORM app.require_permission('stock.post');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_item_id, p_location_id, p_batch_id, p_counted::numeric(14,3))::text);
    v := app._event_begin(p_event, 'stock_count', h);
    IF v IS NOT NULL THEN
      -- A count that moved nothing is stored with the location's id (result_id is NOT NULL): NULL again.
      RETURN CASE WHEN EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = c AND m.id = v) THEN v END;
    END IF;
    IF p_counted IS NULL OR p_counted < 0 OR p_counted >= 100000000000 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = c AND i.id = p_item_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT l.kind, l.active INTO v_kind, v_active FROM public.locations l
     WHERE l.company_id = c AND l.id = p_location_id;
    IF v_kind IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_kind = 'site' OR NOT v_active THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    PERFORM app._require_batch_if_tracked(p_item_id, p_batch_id);
    PERFORM app._check_item_batch(c, p_item_id, p_batch_id);
    PERFORM 1 FROM public.companies x WHERE x.id = c FOR SHARE;
    PERFORM app._lock_item_costs(c, p_item_id);
    v_level := app._lock_level(c, p_item_id, p_location_id, p_batch_id);
    v_diff := (p_counted::numeric(14,3) - v_level)::numeric(14,3);
    IF v_diff <> 0 THEN
      v := app.post_stock_movement(p_item_id, p_location_id, p_batch_id, 'adjustment', v_diff, NULL, 'stock_count', NULL, NULL);
    END IF;
    PERFORM app._event_end(p_event, 'stock_count', h, coalesce(v, p_location_id));
    RETURN v;
  END
  $$;

ALTER FUNCTION app.count_stock_once(uuid, uuid, uuid, uuid, numeric) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.count_stock_once(uuid, uuid, uuid, uuid, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.count_stock_once(uuid, uuid, uuid, uuid, numeric) TO app_user;

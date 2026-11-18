-- 0102: Inventaire / Fabrication ops left open by the web QA (step SP1, gaps files I-00 / F-00).
-- REVIEW STOP: stock moves. Same pattern as 0047 / 0052 / 0054, no rule of an existing function
-- changed: the original function's permission first, then app._event_begin (per-(company, event)
-- lock; the same event with the same content -> the first result; another kind or other content
-- -> invalid_event), then the original function, then app._event_end.
--
--   app.create_production_run_once(event, product, qty, project)       production.manage  'run_create'
--   app.save_product_with_steps_once(event, product jsonb, steps jsonb) catalog.edit       'product_save'
--       app.save_product then app.save_product_steps in ONE transaction (both or none; a lost
--       answer replayed never adds a step twice). steps NULL = the steps are not touched. The
--       result stored is the product id; the function answers (product id, the product's active
--       step ids now, in order), on the first call and on a replay.
--   app.create_delivery_note_once(event, customer, lines, order, project, location) sales.manage 'delivery_create'
--   app.post_delivery_note_once(event, note)    sales.post  'delivery_post'   replay -> the note's number
--   app.cancel_delivery_note_once(event, note, reason) sales.post 'delivery_cancel'
--   app.count_stock_once(event, item, location, batch, counted)  stock.post  'stock_count'
--       A count in a depot (warehouse / vehicle / damaged; a site store -> invalid_movement: use
--       site_stock.count, which carries the project): one 'adjustment' of (counted - level),
--       source 'stock_count', at CMUP (app.post_stock_movement); same quantity -> no movement,
--       NULL (stored with the location id as its result, as site_stock_count does). Locks as the
--       posting does (company share -> item costs -> level), so the level read is the one moved.
--
-- Event id NULL (older callers that send none: deliveries.create / post / cancel and runs.create
-- keep clientEventId optional in the contract so the web build does not break): the permission is
-- checked, then the original function runs as before, with no replay protection. Every new caller
-- sends one.
--
-- Batches (gap I-16 / I-21): app.transfer_stock_once and app.scrap_stock_once restated from their
-- 0054 bodies (the latest: no later migration restates them) with ONE change: a batch-tracked item
-- sent with no batch -> batch_required (was invalid_movement from app._check_item_batch, which is
-- unchanged and still answers a batch on an untracked item, or a batch of another item / company,
-- with invalid_movement). A batch not held in the from location -> insufficient_stock (unchanged).
-- count_stock_once has the same batch_required rule.
--
-- New client_events kinds (db/README.md): run_create, product_save, delivery_create,
-- delivery_post, delivery_cancel, stock_count.

-- ---------------------------------------------------------------------------------------------
-- 1. Runs
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.create_production_run_once(p_event uuid, p_product_id uuid, p_quantity numeric, p_project_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('production.manage');
    IF p_event IS NULL THEN
      RETURN app.create_production_run(p_product_id, p_quantity, p_project_id);
    END IF;
    h := md5(jsonb_build_array(p_product_id, p_quantity::numeric(14,3), p_project_id)::text);
    v := app._event_begin(p_event, 'run_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.create_production_run(p_product_id, p_quantity, p_project_id);
    RETURN app._event_end(p_event, 'run_create', h, v);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Product + steps in one write
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.save_product_with_steps_once(p_event uuid, p_product jsonb, p_steps jsonb)
  RETURNS TABLE (product_id uuid, step_ids uuid[])
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('catalog.edit');
    IF p_product IS NULL OR jsonb_typeof(p_product) <> 'object'
       OR (p_steps IS NOT NULL AND jsonb_typeof(p_steps) NOT IN ('array', 'null')) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := md5(jsonb_build_array(p_product, coalesce(p_steps, 'null'::jsonb))::text);
    v := app._event_begin(p_event, 'product_save', h);
    IF v IS NULL THEN
      v := app.save_product(p_product);
      IF p_steps IS NOT NULL AND jsonb_typeof(p_steps) = 'array' THEN
        PERFORM app.save_product_steps(v, p_steps);
      END IF;
      PERFORM app._event_end(p_event, 'product_save', h, v);
    END IF;
    -- The product's active steps now, in order (first call: the ones just saved).
    RETURN QUERY
      SELECT v, coalesce(array_agg(s.id ORDER BY s.position), '{}'::uuid[])
        FROM public.product_steps s
       WHERE s.company_id = app.current_company_id() AND s.product_id = v AND s.active;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Delivery notes
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.create_delivery_note_once(p_event uuid, p_customer_id uuid, p_lines jsonb, p_sales_order_id uuid,
                                              p_project_id uuid, p_location_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    IF p_event IS NULL THEN
      RETURN app.create_delivery_note(p_customer_id, p_lines, p_sales_order_id, p_project_id, p_location_id);
    END IF;
    h := md5(jsonb_build_array(p_customer_id, coalesce(p_lines, 'null'::jsonb), p_sales_order_id, p_project_id, p_location_id)::text);
    v := app._event_begin(p_event, 'delivery_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.create_delivery_note(p_customer_id, p_lines, p_sales_order_id, p_project_id, p_location_id);
    RETURN app._event_end(p_event, 'delivery_create', h, v);
  END
  $$;

CREATE FUNCTION app.post_delivery_note_once(p_event uuid, p_delivery_note_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    n integer;
  BEGIN
    PERFORM app.require_permission('sales.post');
    IF p_event IS NULL THEN
      RETURN app.post_delivery_note(p_delivery_note_id);
    END IF;
    h := md5(jsonb_build_array(p_delivery_note_id)::text);
    v := app._event_begin(p_event, 'delivery_post', h);
    IF v IS NOT NULL THEN
      SELECT d.number INTO n FROM public.delivery_notes d WHERE d.company_id = app.current_company_id() AND d.id = v;
      RETURN n;
    END IF;
    n := app.post_delivery_note(p_delivery_note_id);
    PERFORM app._event_end(p_event, 'delivery_post', h, p_delivery_note_id);
    RETURN n;
  END
  $$;

CREATE FUNCTION app.cancel_delivery_note_once(p_event uuid, p_delivery_note_id uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('sales.post');
    IF p_event IS NULL THEN
      PERFORM app.cancel_delivery_note(p_delivery_note_id, p_reason);
      RETURN p_delivery_note_id;
    END IF;
    h := md5(jsonb_build_array(p_delivery_note_id, p_reason)::text);
    v := app._event_begin(p_event, 'delivery_cancel', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app.cancel_delivery_note(p_delivery_note_id, p_reason);
    RETURN app._event_end(p_event, 'delivery_cancel', h, p_delivery_note_id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Batches on transfers and scrap (0054 bodies + batch_required)
-- ---------------------------------------------------------------------------------------------

-- Internal: a batch-tracked item needs a batch (batch_required). Other cases are left to
-- app._check_item_batch (invalid_movement), so an unknown item still reads as before.
CREATE FUNCTION app._require_batch_if_tracked(p_item_id uuid, p_batch_id uuid) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_batch_id IS NULL AND EXISTS (
         SELECT 1 FROM public.items i WHERE i.company_id = app.current_company_id() AND i.id = p_item_id AND i.tracks_batches) THEN
      RAISE EXCEPTION 'batch_required';
    END IF;
  END
  $$;
ALTER FUNCTION app._require_batch_if_tracked(uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._require_batch_if_tracked(uuid, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.transfer_stock_once(p_event uuid, p_item_id uuid, p_from_location_id uuid, p_to_location_id uuid,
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
    PERFORM app._require_batch_if_tracked(p_item_id, p_batch_id);
    v := app.transfer_stock(p_item_id, p_from_location_id, p_to_location_id, p_batch_id, p_qty_base);
    RETURN app._event_end(p_event, 'stock_transfer', h, v);
  END
  $$;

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
    SELECT l.id INTO v_damaged FROM public.locations l WHERE l.company_id = app.current_company_id() AND l.kind = 'damaged';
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

-- ---------------------------------------------------------------------------------------------
-- 5. A count in a depot
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.count_stock_once(p_event uuid, p_item_id uuid, p_location_id uuid, p_batch_id uuid, p_counted numeric) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    v_kind app.location_kind;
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
    SELECT l.kind INTO v_kind FROM public.locations l WHERE l.company_id = c AND l.id = p_location_id;
    IF v_kind IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_kind = 'site' THEN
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

-- ---------------------------------------------------------------------------------------------
-- 6. Ownership and grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.create_production_run_once(uuid,uuid,numeric,uuid)',
    'app.save_product_with_steps_once(uuid,jsonb,jsonb)',
    'app.create_delivery_note_once(uuid,uuid,jsonb,uuid,uuid,uuid)',
    'app.post_delivery_note_once(uuid,uuid)',
    'app.cancel_delivery_note_once(uuid,uuid,text)',
    'app.count_stock_once(uuid,uuid,uuid,uuid,numeric)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;

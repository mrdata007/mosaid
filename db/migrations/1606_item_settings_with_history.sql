-- 1606 (REVIEW STOP: stock): two settings of a product stay what they are once its history rests on them, whoever saves it.
--
-- 1. Batch tracking (items.tracks_batches): not switched, on or off, while the item has stock that fits its setting
--    -> invalid_transition (409), the answer of app.set_item_stock_settings (0594). It is free at zero stock, and when at
--    least one level does not fit the setting (stock without a batch on an item that tracks them, or the reverse; undoing an
--    older document can bring some back): switching is then how each part is moved out, mixed stock included.
--    One check, app._batch_setting_held, for the trigger items_batch_tracking_with_stock and for
--    app.set_item_stock_settings (restated from 0594, its latest definition: only that check changed). Locks, in the order of 0594: the item row (the UPDATE holds it already), the
--    company row (share), the item_costs row. It never waits for the last two (NOWAIT): a document of several lines holds its
--    item_costs rows and then needs the item row, so waiting here would deadlock with it. Taken by someone else ->
--    lock_not_available, which the API answers as « busy » (409): nothing was written, the person saves again.
-- 2. app._check_item_batch (restated from 0011, its latest definition) takes the item row FOR SHARE, so it is VOLATILE: a
--    movement and a change of these settings wait for each other, the later one sees what the first one did. Movements do
--    not wait for each other. Same checks, same errors.
-- 3. Service or goods (items.item_type, 1604): a product does not become a service, nor a service a product, once it has
--    stock, a stock movement, or a line on an order, a delivery note, a receipt, an invoice, a credit note or a supplier
--    bill -> item_type_in_use (409): a new product is created instead. Between two types of goods it stays free.
--    Trigger items_service_switch_with_history. What a service is stays written once: app._is_service_type, which
--    app._is_service_item (1604) now calls. Quotes are left out on purpose: a quote moves nothing and keeps no type of
--    its own (quote_lines names the item only); app.accept_quote copies the item to the order, and the deliveries and
--    invoices of that order read the type the item has then.
--
-- An unchanged value is always accepted. app.save_item is not restated. No row is written.
-- Rollback: a new migration that drops the two triggers and their functions and restates app._check_item_batch from 0011,
-- app.set_item_stock_settings from 0594 and app._is_service_item from 1604.

-- ---------------------------------------------------------------------------------------------
-- 1. Batch tracking
-- ---------------------------------------------------------------------------------------------

-- The item has stock and all of it fits its current setting: the setting stays. Asked under the item_costs lock.
CREATE FUNCTION app._batch_setting_held(p_company_id uuid, p_item_id uuid, p_tracks boolean) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(bool_and((l.batch_id IS NOT NULL) = p_tracks), false)
      FROM public.stock_levels l
     WHERE l.company_id = p_company_id AND l.item_id = p_item_id AND l.qty_base <> 0
  $$;
ALTER FUNCTION app._batch_setting_held(uuid, uuid, boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._batch_setting_held(uuid, uuid, boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.set_item_stock_settings(p_item_id uuid, p_min_qty_base numeric, p_tracks_batches boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_tracks boolean;
  BEGIN
    PERFORM app.require_any_permission(ARRAY['stock.post', 'catalog.edit']);
    c := app.current_company_id();
    IF p_tracks_batches IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_min_qty_base IS NOT NULL AND (p_min_qty_base < 0 OR p_min_qty_base <> round(p_min_qty_base, 3) OR p_min_qty_base >= 100000000000) THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = c AND i.id = p_item_id FOR UPDATE;
    IF v_tracks IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_tracks IS DISTINCT FROM p_tracks_batches THEN
      PERFORM 1 FROM public.companies x WHERE x.id = c FOR SHARE;
      PERFORM app._lock_item_costs(c, p_item_id);
      IF app._batch_setting_held(c, p_item_id, v_tracks) THEN -- 1606
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    END IF;
    UPDATE public.items i
       SET min_qty_base = p_min_qty_base::numeric(14,3), tracks_batches = p_tracks_batches
     WHERE i.company_id = c AND i.id = p_item_id
       AND (i.min_qty_base IS DISTINCT FROM p_min_qty_base::numeric(14,3) OR i.tracks_batches IS DISTINCT FROM p_tracks_batches);
  END
  $$;

-- SECURITY DEFINER: the levels of every store count, also those the caller may not see.
CREATE FUNCTION app.tg_items_batch_tracking_with_stock() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM 1 FROM public.companies x WHERE x.id = NEW.company_id FOR SHARE NOWAIT;
    -- app._lock_item_costs (0006) without the wait. No row yet = the item never moved: it is created, so that a first
    -- movement waits for this switch.
    INSERT INTO public.item_costs (company_id, item_id) VALUES (NEW.company_id, NEW.id) ON CONFLICT (item_id) DO NOTHING;
    PERFORM 1 FROM public.item_costs ic WHERE ic.company_id = NEW.company_id AND ic.item_id = NEW.id FOR UPDATE NOWAIT;
    IF app._batch_setting_held(NEW.company_id, NEW.id, OLD.tracks_batches) THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_items_batch_tracking_with_stock() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_items_batch_tracking_with_stock() FROM PUBLIC;

CREATE TRIGGER items_batch_tracking_with_stock BEFORE UPDATE OF tracks_batches ON public.items
  FOR EACH ROW WHEN (NEW.tracks_batches IS DISTINCT FROM OLD.tracks_batches)
  EXECUTE FUNCTION app.tg_items_batch_tracking_with_stock();

-- ---------------------------------------------------------------------------------------------
-- 2. A movement and a change of the settings of the same item wait for each other
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._check_item_batch(p_company_id uuid, p_item_id uuid, p_batch_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    tracks boolean;
  BEGIN
    -- 1606: FOR SHARE (0011 read it without a lock).
    SELECT i.tracks_batches INTO tracks FROM public.items i WHERE i.company_id = p_company_id AND i.id = p_item_id FOR SHARE;
    IF tracks IS NULL THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF tracks <> (p_batch_id IS NOT NULL) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF p_batch_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.batches b WHERE b.company_id = p_company_id AND b.item_id = p_item_id AND b.id = p_batch_id) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Service or goods
-- ---------------------------------------------------------------------------------------------

-- NULL (older items) and 'consumable' are goods (1604).
CREATE FUNCTION app._is_service_type(p_type text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT p_type IS NOT DISTINCT FROM 'service' $$;
ALTER FUNCTION app._is_service_type(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._is_service_type(text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app._is_service_item(p_item_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.items i
                    WHERE i.company_id = app.current_company_id() AND i.id = p_item_id AND app._is_service_type(i.item_type))
  $$;

-- Drafts and cancelled documents count too: they keep their lines. Invoices and credit notes share invoice_lines, supplier
-- bills and supplier credit notes share supplier_invoice_lines.
CREATE FUNCTION app.tg_items_service_switch_with_history() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF app._is_service_type(NEW.item_type) = app._is_service_type(OLD.item_type) THEN
      RETURN NEW;
    END IF;
    IF EXISTS (SELECT 1 FROM public.stock_levels l WHERE l.company_id = NEW.company_id AND l.item_id = NEW.id AND l.qty_base <> 0)
       OR EXISTS (SELECT 1 FROM public.stock_movements l WHERE l.company_id = NEW.company_id AND l.item_id = NEW.id)
       OR EXISTS (SELECT 1 FROM public.sales_order_lines l WHERE l.company_id = NEW.company_id AND l.item_id = NEW.id)
       OR EXISTS (SELECT 1 FROM public.purchase_order_lines l WHERE l.company_id = NEW.company_id AND l.item_id = NEW.id)
       OR EXISTS (SELECT 1 FROM public.delivery_note_lines l WHERE l.company_id = NEW.company_id AND l.item_id = NEW.id)
       OR EXISTS (SELECT 1 FROM public.receipt_lines l WHERE l.company_id = NEW.company_id AND l.item_id = NEW.id)
       OR EXISTS (SELECT 1 FROM public.invoice_lines l WHERE l.company_id = NEW.company_id AND l.item_id = NEW.id)
       OR EXISTS (SELECT 1 FROM public.supplier_invoice_lines l WHERE l.company_id = NEW.company_id AND l.item_id = NEW.id) THEN
      RAISE EXCEPTION 'item_type_in_use';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_items_service_switch_with_history() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_items_service_switch_with_history() FROM PUBLIC;

CREATE TRIGGER items_service_switch_with_history BEFORE UPDATE OF item_type ON public.items
  FOR EACH ROW WHEN (NEW.item_type IS DISTINCT FROM OLD.item_type)
  EXECUTE FUNCTION app.tg_items_service_switch_with_history();

-- 1606 (REVIEW STOP: stock): a product that has stock cannot have its batch tracking switched, on or off, by any path.
--
-- Why. app.set_item_stock_settings (0594) refuses the switch while a store still holds the item, but app.save_item (0575: the
-- product form, the product import) wrote items.tracks_batches without looking. The stock stayed on screen and could no
-- longer be delivered, transferred or counted: its rows have no batch (or have one) and the item now asks the opposite.
--
-- 1. Trigger items_batch_tracking_with_stock (BEFORE UPDATE OF tracks_batches, only when the value changes): any level of
--    the item other than 0 -> invalid_transition (409), the answer of 0594. It holds for every writer, a direct UPDATE
--    included. Neither app.save_item nor app.set_item_stock_settings is restated.
--    Locks, in the order of 0594: the item row (the UPDATE holds it already), the company row (share), the item_costs row.
--    It never waits for the last two (NOWAIT): a document of several lines holds its item_costs rows and then needs the
--    item row, so waiting here would deadlock with it. Taken by someone else -> lock_not_available, which the API answers
--    as « busy » (409): nothing was written, the person saves again. Through 0594 both rows are already ours.
-- 2. app._check_item_batch (restated from 0011, its latest definition) now takes the item row FOR SHARE, so it is VOLATILE.
--    Every stock write asks it whether the item tracks batches, and it read that without a lock: a movement that read
--    « no batch » just before a switch committed was then posted without a batch on an item that had become batch-tracked.
--    Now the later one waits for the first: the switch then sees the stock, or the movement sees the new setting
--    (invalid_movement). Movements do not wait for each other. A save of the item already conflicted with a movement (its
--    foreign key takes the item row). Same checks, same errors.
--
-- No row is written or changed: an item already switched while it had stock stays as it is, and since this guard switching it
-- back is refused too while that stock is there.
-- Rollback: a new migration that drops the trigger and its function and restates app._check_item_batch from 0011.

-- ---------------------------------------------------------------------------------------------
-- 1. The guard
-- ---------------------------------------------------------------------------------------------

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
    IF EXISTS (SELECT 1 FROM public.stock_levels l WHERE l.company_id = NEW.company_id AND l.item_id = NEW.id AND l.qty_base <> 0) THEN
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
-- 2. A movement and a switch of the same item wait for each other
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

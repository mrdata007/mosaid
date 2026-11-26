-- 0594: L3 Stock, stock settings, lots, and one rule for counts (docs/specs/2026-11-25/L3-stock.md part C;
-- DECISIONS-2026-11-25.md items 2 and 6). REVIEW STOP: stock.
--
-- 1. app.set_item_stock_settings(item, min_qty_base, tracks_batches)          stock.post OR catalog.edit
--    The narrow write for the stock keeper: the stock minimum (NULL = none, else >= 0 with at most 3
--    decimals, invalid_quantity) and lot tracking. Nothing else of the item can change through it (no price,
--    name, code or unit). Lot tracking switches only while the item holds zero stock in EVERY location
--    (no level row above 0): otherwise unlotted stock would be stuck -> invalid_transition (409). The item
--    row is locked, then its item_costs row (the stock engine's first lock for an item), so a movement
--    cannot land between the check and the switch.
-- 2. app.count_stock_once (0236 body, the latest; no later migration restates it) now requires
--    stock.correct instead of stock.post (decision 6: the old single-line count follows the count sheet's
--    rule). Nothing else changes. The API guard of stock.count moves with it (lead change).
-- 3. app._system_source_types (0323 body, the latest) + 'stock_count_line' and 'supplier_return_line': a
--    manual movement cannot impersonate a count or a return, and stock.reverse cannot undo one (a posted
--    count is corrected by a new count; a return by its own cancel).
-- 4. Read app.stock_lots_list: one row per (lot, location) holding stock, FEFO order by default (earliest
--    expiry first, no expiry last). stock.view_movements; hidden site stores left out.

-- ---------------------------------------------------------------------------------------------
-- 1. Stock settings
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.set_item_stock_settings(p_item_id uuid, p_min_qty_base numeric, p_tracks_batches boolean) RETURNS void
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
      IF EXISTS (SELECT 1 FROM public.stock_levels l WHERE l.company_id = c AND l.item_id = p_item_id AND l.qty_base <> 0) THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    END IF;
    UPDATE public.items i
       SET min_qty_base = p_min_qty_base::numeric(14,3), tracks_batches = p_tracks_batches
     WHERE i.company_id = c AND i.id = p_item_id
       AND (i.min_qty_base IS DISTINCT FROM p_min_qty_base::numeric(14,3) OR i.tracks_batches IS DISTINCT FROM p_tracks_batches);
  END
  $$;

ALTER FUNCTION app.set_item_stock_settings(uuid, numeric, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_item_stock_settings(uuid, numeric, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_item_stock_settings(uuid, numeric, boolean) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. app.count_stock_once: stock.correct (0236 body, one word changed)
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
    PERFORM app.require_permission('stock.correct');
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

-- ---------------------------------------------------------------------------------------------
-- 3. Reserved source types (0323 body + two names)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._system_source_types() RETURNS text[]
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT ARRAY['material_usage', 'production_run', 'stock_correction', 'transfer',
                 'receipt_line', 'delivery_note_line', 'invoice_line', 'supplier_invoice_line',
                 'delivery_return_line', 'stock_destruction', 'stock_count_line', 'supplier_return_line']::text[]
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Lots read
-- ---------------------------------------------------------------------------------------------

-- One page of (lot, location) rows holding stock. Filters AND-ed: expired (expiry before today),
-- expiring (expiry today .. today + 30 days). Search: item, batch, location. groupBy: item | location.
-- Sort: expiry (FEFO: earliest first, no expiry last), item, batch, location, qty.
CREATE FUNCTION app.stock_lots_list(p_filters text[], p_group_by text, p_search_field text, p_search text,
                                    p_sort text, p_dir text, p_offset integer, p_limit integer,
                                    p_has_group boolean, p_group_value text)
  RETURNS TABLE (total integer, totals json, list json, groups json)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_today date := app.today();
  BEGIN
    PERFORM app.require_permission('stock.view_movements');
    RETURN QUERY
    WITH base AS (
      SELECT l.batch_id, l.item_id, i.code AS item_code, i.name AS item_name, u.code AS unit_code,
             b.batch_number, b.expiry_date, l.location_id, lo.name AS location_name, l.qty_base
        FROM public.stock_levels l
        JOIN public.batches b ON b.company_id = l.company_id AND b.id = l.batch_id
        JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
        JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
        JOIN public.locations lo ON lo.company_id = l.company_id AND lo.id = l.location_id
       WHERE l.company_id = app.current_company_id() AND l.batch_id IS NOT NULL AND l.qty_base > 0
         AND NOT (l.location_id = ANY (app.hidden_stock_locations()))
         AND (NOT ('expired' = ANY (coalesce(p_filters, '{}'))) OR b.expiry_date < v_today)
         AND (NOT ('expiring' = ANY (coalesce(p_filters, '{}'))) OR b.expiry_date BETWEEN v_today AND v_today + 30)
         AND (p_search_field IS NULL
              OR (p_search_field = 'item' AND (strpos(lower(i.name), lower(p_search)) > 0 OR strpos(lower(i.code), lower(p_search)) > 0))
              OR (p_search_field = 'batch' AND strpos(lower(b.batch_number), lower(p_search)) > 0)
              OR (p_search_field = 'location' AND strpos(lower(lo.name), lower(p_search)) > 0))
         AND (NOT p_has_group
              OR (p_group_by = 'item' AND l.item_id::text IS NOT DISTINCT FROM p_group_value)
              OR (p_group_by = 'location' AND l.location_id::text IS NOT DISTINCT FROM p_group_value))
    ),
    ranked AS (
      SELECT b.*, row_number() OVER (ORDER BY
               CASE WHEN p_sort = 'expiry' AND p_dir = 'asc' THEN b.expiry_date END ASC NULLS LAST,
               CASE WHEN p_sort = 'expiry' AND p_dir = 'desc' THEN b.expiry_date END DESC NULLS LAST,
               CASE WHEN p_sort = 'item' AND p_dir = 'asc' THEN lower(b.item_name) END ASC,
               CASE WHEN p_sort = 'item' AND p_dir = 'desc' THEN lower(b.item_name) END DESC,
               CASE WHEN p_sort = 'batch' AND p_dir = 'asc' THEN b.batch_number END ASC,
               CASE WHEN p_sort = 'batch' AND p_dir = 'desc' THEN b.batch_number END DESC,
               CASE WHEN p_sort = 'location' AND p_dir = 'asc' THEN lower(b.location_name) END ASC,
               CASE WHEN p_sort = 'location' AND p_dir = 'desc' THEN lower(b.location_name) END DESC,
               CASE WHEN p_sort = 'qty' AND p_dir = 'asc' THEN b.qty_base END ASC,
               CASE WHEN p_sort = 'qty' AND p_dir = 'desc' THEN b.qty_base END DESC,
               b.expiry_date ASC NULLS LAST, b.batch_number, b.location_name, b.batch_id, b.location_id) AS rn
        FROM base b
    )
    SELECT (SELECT count(*)::int FROM base),
           (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM base),
           (SELECT json_agg(json_build_object(
                     'id', r.batch_id::text || ':' || r.location_id::text,
                     'batchId', r.batch_id, 'itemId', r.item_id, 'itemCode', r.item_code, 'itemName', r.item_name,
                     'unitCode', r.unit_code, 'batchNumber', r.batch_number, 'expiryDate', r.expiry_date,
                     'expired', r.expiry_date < v_today,
                     'locationId', r.location_id, 'locationName', r.location_name, 'qtyBase', r.qty_base::text) ORDER BY r.rn)
              FROM ranked r WHERE r.rn > p_offset AND r.rn <= p_offset + p_limit),
           (SELECT json_agg(json_build_object('key', g.key, 'label', g.label, 'count', g.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                            ORDER BY g.label, g.key)
              FROM (SELECT CASE p_group_by WHEN 'item' THEN b.item_id::text ELSE b.location_id::text END AS key,
                           CASE p_group_by WHEN 'item' THEN b.item_code || ' ' || b.item_name ELSE b.location_name END AS label,
                           count(*)::int AS n
                      FROM base b WHERE p_group_by IS NOT NULL AND NOT p_has_group GROUP BY 1, 2) g);
  END
  $$;

ALTER FUNCTION app.stock_lots_list(text[], text, text, text, text, text, integer, integer, boolean, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.stock_lots_list(text[], text, text, text, text, text, integer, integer, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.stock_lots_list(text[], text, text, text, text, text, integer, integer, boolean, text) TO app_user;

-- 0230: hide invisible site stores in public.locations RLS (T09-001 / T05-001 / X1-004).
--
-- Migration 0170/0171 hid other sites' stores on stock_levels, stock_movements, receipts,
-- receipt_lines, and stock_movement_values via app.hidden_stock_locations(), but left
-- locations_select open to the entire company. As a result, locations.list and every location
-- picker exposed hidden site store names and IDs to site-scoped callers (chef_chantier, site
-- phone, etc.).
--
-- 1. Tighten locations_select with the same InitPlan array test used on stock_levels_select
--    (0170). Non-site stores (warehouse, vehicle, damaged), visible site stores, and all reads by
--    office roles / members without a site code (hidden_stock_locations() = '{}') are unchanged.
-- 2. app.shown_transfer_location_name(transfer_id, location_id): returns a location's name ONLY
--    when transfer_id is in app.shown_stock_transfers() (Ali 2026-11-19 ruling 4: a transfer with
--    one leg in the caller's own site store) AND location_id is actually a leg of that transfer.
--    Used by transfers.list / transfers.get / stock.moves (LEFT JOIN public.locations) so those
--    shown transfers keep both endpoint names while public.locations itself never leaks hidden
--    site stores.

ALTER POLICY locations_select ON public.locations
  USING (company_id = (SELECT app.current_company_id())
         AND NOT (id = ANY ((SELECT app.hidden_stock_locations())::uuid[])));

CREATE FUNCTION app.shown_transfer_location_name(p_transfer_id uuid, p_location_id uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT l.name
      FROM public.locations l
     WHERE l.company_id = app.current_company_id()
       AND l.id = p_location_id
       AND p_transfer_id IS NOT NULL
       AND p_transfer_id = ANY (app.shown_stock_transfers())
       AND EXISTS (
         SELECT 1
           FROM public.stock_movements m
          WHERE m.company_id = l.company_id
            AND m.transfer_id = p_transfer_id
            AND m.location_id = l.id
       )
  $$;
ALTER FUNCTION app.shown_transfer_location_name(uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.shown_transfer_location_name(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.shown_transfer_location_name(uuid, uuid) TO app_user;

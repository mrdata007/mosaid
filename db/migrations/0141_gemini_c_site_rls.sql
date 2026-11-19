-- 0141: Gemini money / stock review, group C, H9: the site row rule on stock reads.
-- locations, stock_levels and stock_movements were readable company-wide, so a site chief read the
-- store, the levels and the movements of chantiers he is not on (0079 only walled the writes).
-- Now a site store (a location with a project, kind 'site') and its levels / movements are read only
-- by who may see that site (app.can_see_site: owner, sites.view_all, or a member).
--
-- app._hidden_site_locations(): the caller's company's site store ids the caller may NOT see
-- (definer: reads locations / chantier_members whatever the caller may read; never NULL). Each policy
-- calls it once per query as a sub-select (an init plan), not once per row: one small array, then an
-- "= ANY" test per row. A movement without a location (revaluation) is unaffected.
-- The other parts of each policy are the live ones (0005 loop, 0006, 0030), unchanged.

CREATE FUNCTION app._hidden_site_locations() RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(l.id), '{}'::uuid[])
      FROM public.locations l
     WHERE l.company_id = app.current_company_id()
       AND l.project_id IS NOT NULL
       AND NOT app.can_see_site(l.project_id)
  $$;
ALTER FUNCTION app._hidden_site_locations() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._hidden_site_locations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._hidden_site_locations() TO app_user;

ALTER POLICY locations_select ON public.locations
  USING (company_id = (SELECT app.current_company_id())
         AND NOT (id = ANY ((SELECT app._hidden_site_locations())::uuid[])));

ALTER POLICY stock_levels_select ON public.stock_levels
  USING (company_id = (SELECT app.current_company_id())
         AND NOT (location_id = ANY ((SELECT app._hidden_site_locations())::uuid[])));

ALTER POLICY stock_movements_select ON public.stock_movements
  USING (company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_permission('stock.view_movements'))
         AND (movement_type <> 'revaluation' OR (SELECT app.has_permission('purchase_prices.view')))
         AND (location_id IS NULL OR NOT (location_id = ANY ((SELECT app._hidden_site_locations())::uuid[]))));

-- 0171: Ali's rulings on 0170 site stock privacy (2026-11-19). REVIEW STOP: stock reads. No write path
-- changed; no table changed. 0170 is merged as is; this file only changes what the rulings change.
--
-- 1. Depot, vehicles, damaged store: a site-scoped caller reads quantities only, no money.
--      app.can_see_stock_value() = stock_value.view AND NOT site-scoped: item_costs_select (the item
--      value over every store) and the stock.items / items.get value and unit cost (api inventory.ts).
--      app.hidden_stock_value_locations(): '{}' when not site-scoped, else every store of the company
--      except the site stores whose chantier the caller may see; stock_movement_values hides them.
-- 2. Chantier membership never removes access: app.stock_site_scoped() (restated) counts the site codes
--      only (sites.view, site_requests.draft, attendance.draft, without sites.view_all). A member with no
--      site code reads like an office role (all sites).
-- 3. Partial totals stay (sums over what the caller sees); the web Stock / Réassort lists say so.
-- 4. A transfer shows when one end is the caller's OWN site store (not the depot: a depot -> other site
--      transfer stays hidden): app.shown_stock_transfers() (InitPlan array, both arrays built once per
--      call); stock_movements_select reads its legs too. Transfer legs are never reversed (0020), so no
--      reversal row is left half-shown. Values of such a leg still follow hidden_stock_value_locations.
-- 5. The 0170 locationId guard (magasin / ventes / production may filter by any store) is kept.
-- Explicit price rights win (Ali 2026-11-19): purchase_prices.view still shows receipt / opening values in
--   the depot to a site-scoped caller (as receipt prices do), never in another site's store. The role
--   editor warns when a role mixes site rights and price rights.

-- ---------------------------------------------------------------------------------------------
-- 2. Who is site-scoped: the site codes only
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.stock_site_scoped() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.current_company_id() IS NOT NULL
       AND NOT app.is_owner()
       AND NOT app.has_permission('sites.view_all')
       AND (app.has_permission('sites.view')
            OR app.has_permission('site_requests.draft')
            OR app.has_permission('attendance.draft'))
  $$;

-- ---------------------------------------------------------------------------------------------
-- 1 and 4. Money stores, stock value, shown transfers
-- ---------------------------------------------------------------------------------------------

-- Stock money for a site-scoped caller (Ali 2026-11-19: depot, vehicles, damaged store = quantities only,
-- no money): '{}' when not site-scoped, else every store of the company except the site stores whose
-- chantier it may see. Used by stock_movement_values (InitPlan, as above).
CREATE FUNCTION app.hidden_stock_value_locations() RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN NOT app.stock_site_scoped() THEN '{}'::uuid[]
                ELSE coalesce((SELECT array_agg(lo.id) FROM public.locations lo
                                WHERE lo.company_id = app.current_company_id()
                                  AND NOT (lo.kind = 'site' AND coalesce(app.can_see_site(lo.project_id), false))), '{}'::uuid[]) END
  $$;
ALTER FUNCTION app.hidden_stock_value_locations() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.hidden_stock_value_locations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.hidden_stock_value_locations() TO app_user;

-- The item stock value (item_costs: the total of every store) is money of the depot and of other sites:
-- shown with stock_value.view to a caller that is not site-scoped only.
CREATE FUNCTION app.can_see_stock_value() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.has_permission('stock_value.view') AND NOT app.stock_site_scoped()
  $$;
ALTER FUNCTION app.can_see_stock_value() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.can_see_stock_value() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.can_see_stock_value() TO app_user;

-- Transfers (Ali 2026-11-19: show a transfer if either end is the caller's): '{}' when not site-scoped,
-- else the transfers with one leg in a hidden store and the other leg in a SITE store of a chantier the
-- caller may see ("theirs" = its own site, not the depot: a depot -> other site transfer stays hidden, or
-- every chief would read every site's deliveries). Both legs of such a transfer are readable
-- (transfers.list / transfers.get, stock.moves); their values still follow hidden_stock_value_locations.
CREATE FUNCTION app.shown_stock_transfers() RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    -- QA: the site test once per site store (two small arrays), then plain array tests on the legs.
    WITH h AS (SELECT app.hidden_stock_locations() AS ids),
         own AS (SELECT coalesce(array_agg(lo.id), '{}'::uuid[]) AS ids FROM public.locations lo
                  WHERE lo.company_id = app.current_company_id() AND lo.kind = 'site'
                    AND coalesce(app.can_see_site(lo.project_id), false))
    SELECT CASE WHEN cardinality(h.ids) = 0 OR cardinality(own.ids) = 0 THEN '{}'::uuid[]
                ELSE coalesce((SELECT array_agg(DISTINCT a.transfer_id)
                                 FROM public.stock_movements a
                                 JOIN public.stock_movements b ON b.company_id = a.company_id AND b.transfer_id = a.transfer_id
                                WHERE a.company_id = app.current_company_id() AND a.transfer_id IS NOT NULL
                                  AND a.location_id = ANY (h.ids) AND b.location_id = ANY (own.ids)), '{}'::uuid[]) END
      FROM h, own
  $$;
ALTER FUNCTION app.shown_stock_transfers() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.shown_stock_transfers() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.shown_stock_transfers() TO app_user;

-- ---------------------------------------------------------------------------------------------
-- Row rules and the movement values view
-- ---------------------------------------------------------------------------------------------

ALTER POLICY stock_movements_select ON public.stock_movements
  USING (company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_permission('stock.view_movements'))
         AND (movement_type <> 'revaluation' OR (SELECT app.has_permission('purchase_prices.view')))
         AND (NOT (location_id = ANY ((SELECT app.hidden_stock_locations())::uuid[]))
              OR (transfer_id IS NOT NULL AND transfer_id = ANY ((SELECT app.shown_stock_transfers())::uuid[]))));

-- = app.can_see_stock_value(), written out so the permission check stays visible in the policy
-- (permission-meta test: every *_centimes table's SELECT policy checks has_permission).
ALTER POLICY item_costs_select ON public.item_costs
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('stock_value.view'))
         AND NOT (SELECT app.stock_site_scoped()));

CREATE OR REPLACE VIEW public.stock_movement_values WITH (security_barrier = true) AS
  SELECT m.id, m.item_id, m.value_centimes, m.vat_centimes
    FROM public.stock_movements m
   WHERE m.company_id = (SELECT app.current_company_id())
     AND (
       -- stock value: a site-scoped caller only on its own site stores (ruling 1)
       ((SELECT app.has_permission('stock_value.view'))
        AND NOT (m.location_id = ANY ((SELECT app.hidden_stock_value_locations())::uuid[])))
       -- purchase prices: an explicit price right wins (ruling 5, Ali 2026-11-19): receipt / opening
       -- values of the depot too, never of another site's store (the 0170 site rule)
       OR (m.movement_type IN ('receipt', 'opening') AND (SELECT app.has_permission('purchase_prices.view'))
           AND NOT (m.location_id = ANY ((SELECT app.hidden_stock_locations())::uuid[])))
     );

-- 0170: site store quantities follow the site row rule (closes the known issue of 0104 / verdict C1
-- ruling 1: "quantities of other sites stay readable").
-- REVIEW STOP: stock reads (row rules on the stock and receipt tables). No write path changed; no table changed.
--
-- WHO IS SITE-SCOPED (app.stock_site_scoped()): not the owner, no sites.view_all, AND one of
--   sites.view, site_requests.draft, attendance.draft (the site codes). That is the site chief and the
--   site phone. Every office template (admin and achats hold sites.view_all; ventes, magasin,
--   production, finance, rh, checker, office hold no site code) is NOT site-scoped and keeps the full
--   view, unchanged. Ali 2026-11-19: chantier membership alone never removes access (a member without
--   a site code reads like an office role: all sites).
-- WHAT A SITE-SCOPED CALLER LOSES: the rows of a SITE store (locations.kind = 'site') whose chantier
--   it may not see (app.can_see_site). Its own sites' stores are readable as before; the depot,
--   vehicles and the damaged store: quantities only, no money (Ali 2026-11-19): no item_costs row (the
--   item value over every store, app.can_see_stock_value) and no stock_movement_values row outside its
--   own site stores (app.hidden_stock_value_locations). A transfer with one end in its own site store
--   is shown, both legs (Ali 2026-11-19; app.shown_stock_transfers); a depot -> other site transfer
--   is not. Its totals stay sums over what it sees; the web Stock / Réassort lists say so.
--
-- 1. app.stock_site_scoped(): the test above (definer, STABLE; evaluated once per statement as an
--    InitPlan in the policies, so office callers pay one lookup, not one per row).
-- 2. app.hidden_stock_locations(): '{}' when not site-scoped, else the ids of the company's site
--    stores whose chantier the caller may not see. Called ONCE per statement (InitPlan) by the row
--    rules, then a plain array test per row (QA: no per-row function call). app.can_see_stock_location
--    (location) = not in that list (the locationId guard).
-- 3. Row rules (ALTER POLICY, SELECT for app_user):
--      stock_levels_select     own company AND location not hidden
--      stock_movements_select  0030 rule (stock.view_movements, revaluations behind purchase prices)
--                              AND (location not hidden OR a transfer leg of app.shown_stock_transfers)
--      item_costs_select       0013 rule with app.can_see_stock_value() (stock_value.view, not scoped)
--      receipts_select / receipt_lines_select  0025 rule (purchases.view) AND the receipt's store not
--                              hidden (QA: a custom site-scoped role with purchases.view read the
--                              received quantities of other sites' direct stores)
--    Every read of quantities through app_user follows: stock.on_hand, stock.moves, stock.items,
--    items.get (qtyBase, usableQtyBase, movesIn / movesOut, belowMin; valueCentimes / unitCostCentimes
--    through app.can_see_stock_value), stock.reorder (app.low_stock_items, invoker), transfers.list /
--    transfers.get (both legs needed: shown when one end is the caller's own site store),
--    batches.list, batches.suggest (app.suggest_batches, invoker),
--    the catalogue's qty (catalog.ts). For a site-scoped caller the totals (items qty, belowMin) are
--    sums over the stores it may see.
-- 4. public.stock_movement_values (owner-rights view: RLS of stock_movements does not apply to it):
--    the 0016 filter + app.hidden_stock_value_locations (own site stores only for a site-scoped
--    caller). CREATE OR REPLACE keeps owner and grants.
--
-- 5. app.require_stock_location (the locationId filter of stock.on_hand / stock.moves, 0104) follows
--    the same test: a site store is not_found only for a site-scoped caller that may not see the site.
--    Before, an office role without sites.view_all (magasin, ventes, production) got not_found when
--    filtering by a site store it reads in the unfiltered list; now the filter and the list agree.
--
-- Write paths: the definer functions (owner app_owner, RLS not forced) are not affected; the site
-- wall of 0079 on writes is unchanged.

-- ---------------------------------------------------------------------------------------------
-- 1. Who is site-scoped
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.stock_site_scoped() RETURNS boolean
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
ALTER FUNCTION app.stock_site_scoped() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.stock_site_scoped() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.stock_site_scoped() TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. The stores the caller may not see
-- ---------------------------------------------------------------------------------------------

-- '{}' for a caller that is not site-scoped; else the ids of the company's site stores whose
-- chantier the caller may not see (a site store without a visible chantier is hidden too). Called as
-- an InitPlan ((SELECT ...)) in the row rules: ONE call per statement, then a plain array test per row.
CREATE FUNCTION app.hidden_stock_locations() RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN NOT app.stock_site_scoped() THEN '{}'::uuid[]
                ELSE coalesce((SELECT array_agg(lo.id) FROM public.locations lo
                                WHERE lo.company_id = app.current_company_id() AND lo.kind = 'site'
                                  AND NOT coalesce(app.can_see_site(lo.project_id), false)), '{}'::uuid[]) END
  $$;
ALTER FUNCTION app.hidden_stock_locations() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.hidden_stock_locations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.hidden_stock_locations() TO app_user;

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

-- One store (the locationId guard, tests): true unless it is in the caller's hidden list.
CREATE FUNCTION app.can_see_stock_location(p_location_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT p_location_id IS NULL OR NOT (p_location_id = ANY (app.hidden_stock_locations()))
  $$;
ALTER FUNCTION app.can_see_stock_location(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.can_see_stock_location(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.can_see_stock_location(uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. Row rules
-- ---------------------------------------------------------------------------------------------

ALTER POLICY stock_levels_select ON public.stock_levels
  USING (company_id = (SELECT app.current_company_id())
         AND NOT (location_id = ANY ((SELECT app.hidden_stock_locations())::uuid[])));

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

-- Receipts (purchases.view, 0025): a receipt into a hidden site store and its lines (quantities
-- received) are hidden too. Only a custom role holds purchases.view while site-scoped (the chef
-- template has purchases.draft only, achats has sites.view_all), so no template changes.
ALTER POLICY receipts_select ON public.receipts
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('purchases.view'))
         AND (location_id IS NULL OR NOT (location_id = ANY ((SELECT app.hidden_stock_locations())::uuid[]))));

-- A line follows its receipt: visible only when the receipt row is visible to the caller (the inner
-- SELECT runs under receipts_select above). Not site-scoped -> the plain 0025 rule, no lookup.
ALTER POLICY receipt_lines_select ON public.receipt_lines
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('purchases.view'))
         AND (cardinality((SELECT app.hidden_stock_locations())::uuid[]) = 0
              OR EXISTS (SELECT 1 FROM public.receipts r
                          WHERE r.company_id = receipt_lines.company_id AND r.id = receipt_lines.receipt_id)));

-- ---------------------------------------------------------------------------------------------
-- 4. Movement values (owner-rights view)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE VIEW public.stock_movement_values WITH (security_barrier = true) AS
  SELECT m.id, m.item_id, m.value_centimes, m.vat_centimes
    FROM public.stock_movements m
   WHERE m.company_id = (SELECT app.current_company_id())
     AND (
       (SELECT app.has_permission('stock_value.view'))
       OR (m.movement_type IN ('receipt', 'opening') AND (SELECT app.has_permission('purchase_prices.view')))
     )
     AND NOT (m.location_id = ANY ((SELECT app.hidden_stock_value_locations())::uuid[]));

-- ---------------------------------------------------------------------------------------------
-- 5. The locationId filter guard (0104 body; the site test of section 1-2)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.require_stock_location(p_location_id uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
  BEGIN
    IF p_location_id IS NULL THEN
      RETURN true;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.locations lo WHERE c IS NOT NULL AND lo.company_id = c AND lo.id = p_location_id)
       OR NOT app.can_see_stock_location(p_location_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN true;
  END
  $$;

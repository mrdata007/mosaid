-- Pricing plans, finish (lead's decisions of 2026-11-21 on the review of 0420-0423).
-- 1. Every company that exists when this runs gets 'marches' (the most complete plan): nobody loses a
--    module at deploy. The column default for NEW companies stays 'pro'; Mosaid staff set the real plan.
-- 2. app.price_base_for: the item's own sale price only (no customer price, no price list), for
--    prices.for_line on Atelier (no price list module; a downgraded company's old lists stay unused).
-- 3. app.admin_set_plan_tier: no tier event when the tier does not change.
-- 4. app.plan_legacy_modules: the locked modules (by the plan) where the company has records, with the
--    caller's own codes there, for the read-only "Données de votre ancienne formule" entry. Reads only:
--    the API refuses every write of a locked module (403 plan_module_locked).

-- ---------------------------------------------------------------------------------------------
-- 1. Existing companies -> marches
-- ---------------------------------------------------------------------------------------------
UPDATE public.companies SET plan_tier = 'marches' WHERE plan_tier IS DISTINCT FROM 'marches';

-- ---------------------------------------------------------------------------------------------
-- 2. Base price (step c of app._price_resolve, 0089, unchanged: unit factor, quantity bounds, VAT mode)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.price_base_for(p_item uuid, p_unit uuid, p_qty numeric) RETURNS app.price_answer
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_base_unit uuid;
    v_unit uuid;
    v_factor numeric;
    sp public.item_sale_prices%ROWTYPE;
    a app.price_answer;
  BEGIN
    PERFORM app.require_permission('sale_prices.view');
    v_company := app.current_company_id();
    SELECT i.base_unit_id INTO v_base_unit FROM public.items i WHERE i.company_id = v_company AND i.id = p_item;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_unit := coalesce(p_unit, v_base_unit);
    IF v_unit = v_base_unit THEN
      v_factor := 1;
    ELSE
      SELECT cv.factor_to_base INTO v_factor FROM public.item_unit_conversions cv
       WHERE cv.company_id = v_company AND cv.item_id = p_item AND cv.unit_id = v_unit;
      IF v_factor IS NULL THEN
        RAISE EXCEPTION 'no_conversion';
      END IF;
    END IF;
    IF p_qty IS NULL OR p_qty <= 0 OR p_qty >= 100000000000 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    SELECT * INTO sp FROM public.item_sale_prices s WHERE s.company_id = v_company AND s.item_id = p_item;
    a.vat_rate_bp := sp.vat_rate_bp;
    a.vat_mode_skipped := false;
    IF sp.price_centimes IS NOT NULL THEN
      a.price_centimes := app._price_in_mode(round(sp.price_centimes * v_factor)::bigint,
                                             sp.vat_rate_bp, sp.price_includes_vat, app.company_prices_include_vat());
      a.list_price_centimes := a.price_centimes;
      a.source := 'item';
    END IF;
    RETURN a;
  END
  $$;

ALTER FUNCTION app.price_base_for(uuid, uuid, numeric) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.price_base_for(uuid, uuid, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.price_base_for(uuid, uuid, numeric) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. admin_set_plan_tier (0420 body; the event only on a real change)
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.admin_set_plan_tier(p_company_id uuid, p_tier text, p_note text DEFAULT '', p_staff_id uuid DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_old text;
    v_note text := left(coalesce(btrim(p_note), ''), 500);
  BEGIN
    IF p_company_id IS NULL OR p_tier IS NULL OR NOT EXISTS (SELECT 1 FROM public.plan_tiers WHERE code = p_tier) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT c.plan_tier INTO v_old FROM public.companies c WHERE c.id = p_company_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_old IS DISTINCT FROM p_tier THEN
      UPDATE public.companies SET plan_tier = p_tier WHERE id = p_company_id;
      INSERT INTO public.company_plan_tier_events (company_id, from_tier, to_tier, note, changed_by)
      VALUES (p_company_id, v_old, p_tier, v_note, p_staff_id);
    END IF;
    RETURN jsonb_build_object('companyId', p_company_id, 'fromTier', v_old, 'toTier', p_tier, 'changed', v_old IS DISTINCT FROM p_tier);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Locked modules with records (read-only entry of the web)
-- ---------------------------------------------------------------------------------------------
-- Module -> its codes (the ones app.plan_excluded_codes() leaves out, 0420) and its records. Wholesale
-- (price lists, credit, reps) has no entry: its records are read from Ventes / Comptabilité as before.
CREATE FUNCTION app.plan_legacy_modules() RETURNS TABLE (module text, codes text[])
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_excluded text[];
    v_mine text[];
  BEGIN
    PERFORM app.require_member();
    v_company := app.current_company_id();
    v_excluded := app.plan_excluded_codes();
    IF cardinality(v_excluded) = 0 THEN
      RETURN;
    END IF;
    v_mine := app.my_permissions();
    RETURN QUERY
      SELECT m.module, ARRAY(SELECT c FROM unnest(m.codes) c WHERE c = ANY (v_mine) AND c = ANY (v_excluded) ORDER BY c)
        FROM (VALUES
          ('marches', ARRAY['tenders.view', 'tenders.manage', 'tenders.submit', 'contracts.view', 'contracts.manage', 'contracts.post'],
             EXISTS (SELECT 1 FROM public.tenders x WHERE x.company_id = v_company)
             OR EXISTS (SELECT 1 FROM public.contracts x WHERE x.company_id = v_company)),
          ('fabrication', ARRAY['production.draft', 'production.manage', 'production.confirm'],
             EXISTS (SELECT 1 FROM public.production_runs x WHERE x.company_id = v_company)),
          ('chantiers', ARRAY['sites.view', 'sites.view_all', 'sites.manage', 'site_requests.draft', 'attendance.draft', 'attendance.approve'],
             EXISTS (SELECT 1 FROM public.chantiers x WHERE x.company_id = v_company)),
          ('crm', ARRAY['crm.view', 'crm.view_all', 'crm.manage', 'crm.configure'],
             EXISTS (SELECT 1 FROM public.opportunities x WHERE x.company_id = v_company)),
          ('projets', ARRAY['projects.manage', 'projects.assign_run', 'projects.close', 'tasks.manage', 'timesheets.log', 'timesheets.approve'],
             EXISTS (SELECT 1 FROM public.projects x WHERE x.company_id = v_company))
        ) AS m (module, codes, has_data)
       WHERE m.has_data
         AND m.codes && v_excluded
         AND m.codes && v_mine
       ORDER BY m.module;
  END
  $$;

ALTER FUNCTION app.plan_legacy_modules() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.plan_legacy_modules() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.plan_legacy_modules() TO app_user;

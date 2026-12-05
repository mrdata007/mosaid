-- 1446: Calculateur, review of PR #378, B3 (re-check): no CMUP default for a site-scoped caller; M6 note.
-- REVIEW STOP: MONEY - Fable review.
--
-- Restated from 1402_calc_engine.sql (_calc_item_cost; nobody restated it since). The CMUP is the stock value of every store
-- (item_costs), money that a site-scoped person never sees (app.can_see_stock_value(), 0171). The cost snapshot of a line
-- (_calc_default_cost) was taken from this function whoever saved the line, so a site-scoped person holding calc.price read
-- the CMUP back in calc.get. Now, for a site-scoped caller (app.stock_site_scoped()) the CMUP is skipped: the usable cost is
-- the last purchase price when the caller holds purchase_prices.view (an explicit price right, 0171), else nothing
-- (« Coût manquant »). Everyone else is unchanged (a calc.use-only person still gets the snapshot, shown to nobody).
-- M6: item_costs and _last_purchase_price already follow companies.cost_basis (0728), so this function and the purchase
-- lines (1445) now give figures on the same basis.

CREATE OR REPLACE FUNCTION app._calc_item_cost(p_item uuid, p_unit text, OUT per100 bigint, OUT source text)
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  v_base numeric;
  v_factor numeric;
  v_site boolean;
BEGIN
  v_site := app.stock_site_scoped();
  IF NOT v_site THEN
    SELECT CASE WHEN ic.total_qty_base > 0 AND ic.total_value_centimes > 0 THEN ic.total_value_centimes::numeric / ic.total_qty_base END
      INTO v_base FROM public.item_costs ic WHERE ic.company_id = c AND ic.item_id = p_item;
  END IF;
  IF v_base IS NOT NULL THEN
    source := 'cmup';
  ELSIF NOT v_site OR app.has_permission('purchase_prices.view') THEN
    v_base := app._last_purchase_price(c, p_item);
    IF v_base IS NOT NULL AND v_base > 0 THEN
      source := 'last_purchase';
    ELSE
      v_base := NULL;
    END IF;
  END IF;
  IF v_base IS NULL THEN
    RETURN;
  END IF;
  v_factor := app._calc_unit_factor(p_item, p_unit);
  IF v_factor IS NULL THEN
    source := NULL;
    RETURN;
  END IF;
  per100 := round(v_base * v_factor * 100)::bigint;
  IF per100 <= 0 THEN
    per100 := NULL;
    source := NULL;
  END IF;
END $$;

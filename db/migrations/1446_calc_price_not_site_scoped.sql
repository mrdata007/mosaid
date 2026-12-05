-- 1446: Calculateur, review of PR #378, B3 (Fable review of #408, F1): a site-scoped person never sees Calculateur money.
-- REVIEW STOP: SECURITY - Fable review.
--
-- Restated from 1402_calc_engine.sql (_calc_require, _calc_can_price; nobody restated them since). Every Calculateur money op
-- goes through _calc_require('calc.price') or _calc_can_price(). A site-scoped person (app.stock_site_scoped(), 0171: not owner,
-- no sites.view_all, holds a site code) reads no stock money, and the CMUP is stock money that could be read back through the
-- costs, the margins, the prices and the totals of a calculation. So even with calc.price ticked on the role, that person
-- works as a metreur (quantities, items by name) and is refused every cost, margin and price: today's ops and future ones.
-- Nothing is hidden field by field. The cost snapshot of a line they save is still taken (the owner sees a cost).

CREATE OR REPLACE FUNCTION app._calc_require(p_code text) RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._calc_wall();
  IF p_code = 'calc.use' THEN
    PERFORM app.require_permission('calc.use');
  ELSIF p_code = 'calc.price' THEN
    PERFORM app.require_permission('calc.price');
    IF app.stock_site_scoped() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
  ELSIF p_code = 'calc.templates' THEN
    PERFORM app.require_permission('calc.templates');
  ELSE
    RAISE EXCEPTION 'unknown_permission';
  END IF;
END $$;

-- May the caller see money in a calc answer? (calc.price, never on an AI channel, never site-scoped)
CREATE OR REPLACE FUNCTION app._calc_can_price() RETURNS boolean
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
BEGIN
  RETURN NOT app._payroll_ai_channel() AND app.has_permission('calc.price') AND NOT app.stock_site_scoped();
END $$;

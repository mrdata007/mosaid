-- 1456: Calculateur, issue #443 (S1): costs and margins need calc.price AND costs.view, and never reach a site-scoped person.
-- REVIEW STOP: SECURITY - Fable review.
--
-- Restated from 1446_calc_price_not_site_scoped.sql (_calc_require, _calc_can_price; nobody restated them since).
-- A delegated pricer holding calc.price without costs.view saw the owner-only costs and margins in the normal editor.
-- Every Calculateur money op goes through _calc_require('calc.price') or _calc_can_price(), so the rule lives here only:
-- calc.price is refused (forbidden_role / no money in the answers, canPrice false) unless the caller also holds costs.view.
-- Owner and the rest of 1446 are unchanged (the owner holds every permission; a site-scoped person is still refused).

CREATE OR REPLACE FUNCTION app._calc_require(p_code text) RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._calc_wall();
  IF p_code = 'calc.use' THEN
    PERFORM app.require_permission('calc.use');
  ELSIF p_code = 'calc.price' THEN
    PERFORM app.require_permission('calc.price');
    IF NOT app.has_permission('costs.view') OR app.stock_site_scoped() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
  ELSIF p_code = 'calc.templates' THEN
    PERFORM app.require_permission('calc.templates');
  ELSE
    RAISE EXCEPTION 'unknown_permission';
  END IF;
END $$;

-- May the caller see money in a calc answer? (calc.price AND costs.view, never on an AI channel, never site-scoped)
CREATE OR REPLACE FUNCTION app._calc_can_price() RETURNS boolean
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
BEGIN
  RETURN NOT app._payroll_ai_channel() AND app.has_permission('calc.price') AND app.has_permission('costs.view')
         AND NOT app.stock_site_scoped();
END $$;

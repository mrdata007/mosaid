-- 1447: Calculateur, review of PR #378, M6 (Fable review of #408, F3): no HT figure is written into a TTC company's costs.
-- REVIEW STOP: MONEY - Fable review.
--
-- Restated from 1408_calc_price_base.sql (calc_price_base_use_rate, calc_price_base_use_line) and from
-- 1420_calc_price_list_functions.sql (calc_price_list_use_line); nobody restated them since. A company whose stock is valued TTC
-- (companies.cost_basis = 'ttc', 0728) carries VAT in its costs. The three « Utiliser » writes put an HT figure there:
--   - the two Base de prix writes now refuse with calc_basis_ttc (the Repere stays shown, HT, for everyone; Mosaid's base is
--     HT and has no VAT rate to convert with);
--   - a price list row is written TTC: round(unit cost x (10000 + vat_rate_bp) / 10000); a row with no VAT rate is refused
--     with calc_list_vat_missing.
-- An HT company is unchanged.

CREATE OR REPLACE FUNCTION app.calc_price_base_use_rate(p_key text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  b record;
  l record;
BEGIN
  PERFORM app._calc_require('calc.price');
  IF coalesce((SELECT co.cost_basis::text = 'ttc' FROM public.companies co WHERE co.id = app.current_company_id()), false) THEN
    RAISE EXCEPTION 'calc_basis_ttc';
  END IF;
  SELECT * INTO b FROM app._calc_price_base_rate(p_key) x;
  IF b.rate_key IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT * INTO l FROM app._calc_rate_label(b.rate_key) x;
  RETURN app._calc_rate_write(b.rate_key, coalesce(l.kind, 'material'), coalesce(l.fr, b.rate_key), coalesce(l.ar, l.fr, b.rate_key),
                              coalesce(l.unit, 'u'), b.centimes, 'market', b.on_date);
END $$;

CREATE OR REPLACE FUNCTION app.calc_price_base_use_line(p_id uuid, p_revision integer, p_line uuid, p_key text) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  r public.calc_price_base_rows%ROWTYPE;
  l public.calc_lines%ROWTYPE;
BEGIN
  PERFORM app._calc_require('calc.price');
  IF coalesce((SELECT co.cost_basis::text = 'ttc' FROM public.companies co WHERE co.id = app.current_company_id()), false) THEN
    RAISE EXCEPTION 'calc_basis_ttc';
  END IF;
  PERFORM app._calc_for_write(p_id, p_revision);
  SELECT * INTO l FROM public.calc_lines x WHERE x.id = p_line AND x.estimate_id = p_id AND x.kind <> 'percent' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT x.* INTO r FROM public.calc_price_base_rows x JOIN public.calc_price_base_switches w ON w.provider = x.provider AND w.enabled
   WHERE x.key = p_key;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF r.tax = 'ttc' OR app._calc_unit_norm(l.unit) IS DISTINCT FROM app._calc_unit_norm(r.unit) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  UPDATE public.calc_lines
     SET unit_cost_centimes = r.median_centimes, cost_basis = 1, cost_source = 'market', cost_source_at = now(), cost_source_ref = 'base:' || r.key
   WHERE id = l.id;
  PERFORM app._calc_recompute(p_id);
  RETURN app._calc_bump(p_id);
END $$;

CREATE OR REPLACE FUNCTION app.calc_price_list_use_line(p_id uuid, p_revision integer, p_line uuid, p_row uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  r public.calc_price_list_rows%ROWTYPE;
  l public.calc_lines%ROWTYPE;
  v_cost bigint;
BEGIN
  PERFORM app._calc_require('calc.price');
  PERFORM app._calc_for_write(p_id, p_revision);
  SELECT * INTO l FROM public.calc_lines x WHERE x.id = p_line AND x.estimate_id = p_id AND x.kind <> 'percent' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT * INTO r FROM public.calc_price_list_rows x WHERE x.company_id = c AND x.id = p_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF app._calc_unit_norm(l.unit) IS DISTINCT FROM app._calc_unit_norm(r.unit) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  -- a company whose stock is valued TTC (M6): the list price is HT, so it goes in with the row's VAT; no VAT rate = refused
  v_cost := r.unit_cost_centimes;
  IF coalesce((SELECT co.cost_basis::text = 'ttc' FROM public.companies co WHERE co.id = c), false) THEN
    IF r.vat_rate_bp IS NULL THEN
      RAISE EXCEPTION 'calc_list_vat_missing';
    END IF;
    v_cost := round(r.unit_cost_centimes::numeric * (10000 + r.vat_rate_bp) / 10000)::bigint;
  END IF;
  UPDATE public.calc_lines
     SET unit_cost_centimes = v_cost, cost_basis = 1, cost_source = 'library', cost_source_at = now(),
         cost_source_ref = 'pl:' || r.id::text || ':v' || r.version::text
   WHERE id = l.id;
  PERFORM app._calc_recompute(p_id);
  RETURN app._calc_bump(p_id);
END $$;

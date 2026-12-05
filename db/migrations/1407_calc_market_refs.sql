-- 1407: Calculateur de devis — « Repère Mosaid », the anonymised cross-company market reference (Ali 2026-12-05).
-- AFTER THE RELEASE. REVIEW STOP: SECURITY + MONEY (Fable review; personal / company data).
--
-- What it is: for a STANDARD key (a money rate key of the shipped templates: acier_kg, soudeur_h, ciment_t ...), the
-- median of what companies pay or charge over the last 90 days, shown only when at least 5 distinct OWNERS contribute
-- (one owner with several companies counts once); the p25 / p75 band only from 10 owners; every published figure
-- rounded to 3 significant digits (Fable B6: never an exact company figure). Never a company's own item names, never a supplier, never a document: only aggregates are stored.
--
-- Sources, per contributing company and key (one value per company: its purchase median if any, else its rate):
--   - purchases: confirmed supplier bills (kind invoice) of the last 90 days, HT (line total - VAT), converted to the
--     item's base unit (item_unit_conversions), for stock items the company itself tied to that key in the calculator
--     (a calc line with that item and that rate key) and whose base unit code is the key's unit;
--   - rate cards: the company's current rate for that key, set in the last 90 days.
-- Exclusions: test companies (app.test_companies: demos and test copies), companies on trial, and companies that turned
-- « Contribuer au Repère Mosaid » off (calc_settings.contribute_market, default ON; the owner turns it off; it leaves the next aggregation).
--
-- Storage: public.calc_market_refs holds ONLY aggregates (key, unit, period, median / p25 / p75 per 100 units,
-- n_companies, computed_at): no company id, no supplier, no document reference. Rows below the threshold are never
-- written. RLS on, no policy, no privilege for app_user (or any connector): read through app.calc_market_refs (calc.price,
-- refused on every AI channel), which again returns only keys with n_companies >= 5.
-- Refresh: app.calc_market_refresh(days, min) — no app_user grant; run WEEKLY by the admin CLI (comparing two runs
-- must not show one joiner's figure; api/src/cli/calc-market.ts, `npm run calc-market`; the timer is the lead's).
-- Display: « Repère Mosaid (médiane de N entreprises, 90 j) », calc.price only, one tap to use (a new dated rate of the
-- company, origin 'market'), never applied silently.

CREATE TABLE public.calc_market_refs (
  key           text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  unit          text NOT NULL CHECK (btrim(unit) <> '' AND length(unit) <= 20),
  period_start  date NOT NULL,
  period_end    date NOT NULL,
  median_per100 bigint NOT NULL CHECK (median_per100 >= 0),
  -- the band only from 10 distinct owners
  p25_per100    bigint CHECK (p25_per100 >= 0),
  p75_per100    bigint CHECK (p75_per100 >= 0),
  -- distinct OWNERS contributing (the column keeps its name: what the screen calls « entreprises »)
  n_companies   integer NOT NULL CHECK (n_companies >= 5),
  computed_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (key, unit),
  CHECK (period_start <= period_end),
  CHECK ((p25_per100 IS NULL) = (p75_per100 IS NULL) AND (p25_per100 IS NULL OR n_companies >= 10)),
  CHECK (p25_per100 IS NULL OR (p25_per100 <= median_per100 AND median_per100 <= p75_per100))
);
ALTER TABLE public.calc_market_refs OWNER TO app_owner;
ALTER TABLE public.calc_market_refs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.calc_market_refs FROM PUBLIC, app_user;

-- The standard keys: every money rate key of the shipped templates, with its unit.
CREATE FUNCTION app._calc_standard_keys() RETURNS TABLE (key text, unit text)
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT DISTINCT r ->> 'key', r ->> 'unit'
    FROM public.calc_templates t, jsonb_array_elements(t.body -> 'rates') r
   WHERE t.company_id IS NULL AND t.active
$$;

-- 3 significant digits (a hint, never an exact company figure).
CREATE FUNCTION app._calc_sig3(v numeric) RETURNS bigint
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE WHEN v IS NULL THEN NULL WHEN v < 1000 THEN round(v)::bigint
              ELSE (round(v / 10 ^ (floor(log(v)) - 2)) * 10 ^ (floor(log(v)) - 2))::bigint END
$$;

-- Weekly: replaces every aggregate. Returns the number of keys written. Not callable by app_user.
CREATE FUNCTION app.calc_market_refresh(p_days integer DEFAULT 90, p_min integer DEFAULT 5) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  v_from date := (now() AT TIME ZONE 'Africa/Casablanca')::date - p_days;
  v_to date := (now() AT TIME ZONE 'Africa/Casablanca')::date;
  n integer;
BEGIN
  IF p_days IS NULL OR p_days < 30 OR p_min IS NULL OR p_min < 5 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  DELETE FROM public.calc_market_refs WHERE true;
  WITH keys AS (SELECT * FROM app._calc_standard_keys()),
  contributors AS (
    SELECT c.id,
           -- the owner (one person with several companies counts once)
           (SELECT m.user_id FROM public.memberships m JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
             WHERE m.company_id = c.id AND r.is_owner ORDER BY m.user_id LIMIT 1) AS owner_id
      FROM public.companies c
     WHERE NOT EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = c.id)
       AND c.plan_state IS DISTINCT FROM 'trial'
       AND coalesce((SELECT s.contribute_market FROM public.calc_settings s WHERE s.company_id = c.id), true)
  ),
  -- items a company tied to a key in its own calculations (never by name)
  item_keys AS (
    SELECT DISTINCT l.company_id, l.item_id, l.rate_key AS key
      FROM public.calc_lines l JOIN contributors k ON k.id = l.company_id
     WHERE l.item_id IS NOT NULL AND l.rate_key IS NOT NULL
  ),
  purchases AS (
    SELECT ik.company_id, ik.key, ky.unit,
           (sil.line_total_centimes - sil.vat_centimes)::numeric * 100
             / (sil.qty * coalesce((SELECT cv.factor_to_base FROM public.item_unit_conversions cv
                                     WHERE cv.company_id = sil.company_id AND cv.item_id = sil.item_id AND cv.unit_id = sil.unit_id),
                                    CASE WHEN sil.unit_id IS NULL OR sil.unit_id = it.base_unit_id THEN 1 END)) AS per100
      FROM item_keys ik
      JOIN keys ky ON ky.key = ik.key
      JOIN public.items it ON it.company_id = ik.company_id AND it.id = ik.item_id
      JOIN public.units bu ON bu.company_id = it.company_id AND bu.id = it.base_unit_id AND lower(btrim(bu.code)) = lower(btrim(ky.unit))
      JOIN public.supplier_invoice_lines sil ON sil.company_id = ik.company_id AND sil.item_id = ik.item_id
      JOIN public.supplier_invoices b ON b.company_id = sil.company_id AND b.id = sil.supplier_invoice_id
     WHERE b.status = 'confirmed' AND b.kind = 'invoice' AND b.invoice_date BETWEEN v_from AND v_to
       AND sil.qty > 0 AND sil.line_total_centimes IS NOT NULL AND sil.return_qty IS NULL
  ),
  per_company_purchase AS (
    SELECT company_id, key, unit, percentile_cont(0.5) WITHIN GROUP (ORDER BY per100) AS v
      FROM purchases WHERE per100 IS NOT NULL GROUP BY company_id, key, unit
  ),
  per_company_rate AS (
    SELECT DISTINCT ON (r.company_id, r.key) r.company_id, r.key, ky.unit, r.amount_centimes::numeric * 100 AS v
      FROM public.calc_rates r
      JOIN contributors k ON k.id = r.company_id
      JOIN keys ky ON ky.key = r.key AND lower(btrim(ky.unit)) = lower(btrim(r.unit))
     WHERE r.valid_from BETWEEN v_from AND v_to AND r.origin <> 'market'
     ORDER BY r.company_id, r.key, r.valid_from DESC
  ),
  per_company AS (
    SELECT p.company_id, p.key, p.unit, p.v FROM per_company_purchase p
    UNION ALL
    SELECT r.company_id, r.key, r.unit, r.v FROM per_company_rate r
     WHERE NOT EXISTS (SELECT 1 FROM per_company_purchase p WHERE p.company_id = r.company_id AND p.key = r.key)
  ),
  -- one value per owner: the median of his companies' values
  per_owner AS (
    SELECT k.owner_id, pc.key, pc.unit, percentile_cont(0.5) WITHIN GROUP (ORDER BY pc.v) AS v
      FROM per_company pc JOIN contributors k ON k.id = pc.company_id
     WHERE k.owner_id IS NOT NULL
     GROUP BY k.owner_id, pc.key, pc.unit
  ),
  agg AS (
    SELECT key, unit, percentile_cont(0.5) WITHIN GROUP (ORDER BY v) AS med, percentile_cont(0.25) WITHIN GROUP (ORDER BY v) AS p25,
           percentile_cont(0.75) WITHIN GROUP (ORDER BY v) AS p75, count(*)::integer AS n_owners
      FROM per_owner GROUP BY key, unit
  )
  INSERT INTO public.calc_market_refs (key, unit, period_start, period_end, median_per100, p25_per100, p75_per100, n_companies)
  SELECT key, unit, v_from, v_to, app._calc_sig3(med::numeric),
         CASE WHEN n_owners >= 10 THEN least(app._calc_sig3(p25::numeric), app._calc_sig3(med::numeric)) END,
         CASE WHEN n_owners >= 10 THEN greatest(app._calc_sig3(p75::numeric), app._calc_sig3(med::numeric)) END,
         n_owners
    FROM agg
   WHERE n_owners >= p_min;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- calc.price. The references of these keys (all when NULL), only with at least 5 companies; never on an AI channel.
CREATE FUNCTION app.calc_market_refs(p_keys text[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._calc_require('calc.price');
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('key', m.key, 'unit', m.unit, 'medianPer100Centimes', m.median_per100,
                    'p25Per100Centimes', m.p25_per100, 'p75Per100Centimes', m.p75_per100, 'nCompanies', m.n_companies,
                    'periodDays', m.period_end - m.period_start, 'computedAt', m.computed_at) ORDER BY m.key)
                    FROM public.calc_market_refs m
                   WHERE m.n_companies >= 5 AND (p_keys IS NULL OR m.key = ANY (p_keys))), '[]'::jsonb);
END $$;

-- calc.price. « Utiliser le Repère Mosaid »: the median copied into the company's rate card (a new dated rate, origin
-- market, never counted back into the reference). Only a key with at least 5 companies.
CREATE FUNCTION app.calc_market_use(p_key text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  m public.calc_market_refs%ROWTYPE;
  v_kind text;
  v_fr text;
  v_ar text;
BEGIN
  PERFORM app._calc_require('calc.price');
  SELECT * INTO m FROM public.calc_market_refs x WHERE x.key = p_key AND x.n_companies >= 5 ORDER BY x.unit LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT r ->> 'kind', r -> 'label' ->> 'fr', r -> 'label' ->> 'ar' INTO v_kind, v_fr, v_ar
    FROM public.calc_templates t, jsonb_array_elements(t.body -> 'rates') r
   WHERE t.company_id IS NULL AND r ->> 'key' = p_key LIMIT 1;
  RETURN app._calc_rate_write(p_key, coalesce(v_kind, 'other'), coalesce(v_fr, p_key), coalesce(v_ar, p_key), m.unit,
                              round(m.median_per100::numeric / 100)::bigint, 'market', m.computed_at::date);
END $$;

ALTER FUNCTION app._calc_standard_keys() OWNER TO app_owner;
ALTER FUNCTION app._calc_sig3(numeric) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._calc_sig3(numeric) FROM PUBLIC;
ALTER FUNCTION app.calc_market_refresh(integer, integer) OWNER TO app_owner;
ALTER FUNCTION app.calc_market_refs(text[]) OWNER TO app_owner;
ALTER FUNCTION app.calc_market_use(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._calc_standard_keys(), app.calc_market_refresh(integer, integer), app.calc_market_refs(text[]),
  app.calc_market_use(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.calc_market_refs(text[]), app.calc_market_use(text) TO app_user;

-- Settings: the opt-out (owner only to change) is part of calc_settings get / save. Restated from 1404 (this PR).
CREATE OR REPLACE FUNCTION app.calc_settings_get() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  s public.calc_settings%ROWTYPE;
BEGIN
  PERFORM app._calc_require('calc.price');
  SELECT * INTO s FROM public.calc_settings x WHERE x.company_id = app.current_company_id();
  RETURN jsonb_build_object('defaultMode', coalesce(s.default_mode, 'margin'), 'defaultRateBp', coalesce(s.default_rate_bp, 0),
    'minMarginBp', app.calc_min_margin_bp(), 'minJobPriceCentimes', s.min_job_price_centimes, 'priceRounding', coalesce(s.price_rounding, 0),
    'contributeMarket', coalesce(s.contribute_market, true));
END $$;

CREATE OR REPLACE FUNCTION app.calc_settings_save(p jsonb) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  cur public.calc_settings%ROWTYPE;
  v_contribute boolean;
  v_min integer;
  v_min_price bigint;
  v_mode text;
BEGIN
  PERFORM app._calc_require('calc.price');
  PERFORM app._json_keys(p, ARRAY['defaultMode', 'defaultRateBp', 'minMarginBp', 'minJobPriceCentimes', 'priceRounding', 'contributeMarket']);
  SELECT * INTO cur FROM public.calc_settings s WHERE s.company_id = app.current_company_id();
  -- an absent key keeps the value in force (never a silent reset to the defaults)
  v_mode := coalesce(p ->> 'defaultMode', cur.default_mode, 'margin');
  IF v_mode NOT IN ('margin', 'markup') THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF NOT app._calc_rate_ok(coalesce(app._j_int(p, 'defaultRateBp'), cur.default_rate_bp, 0), v_mode) THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  v_min := CASE WHEN p ? 'minMarginBp' THEN app._j_int(p, 'minMarginBp') ELSE cur.min_margin_bp END;
  v_min_price := CASE WHEN p ? 'minJobPriceCentimes' THEN app._j_bigint(p, 'minJobPriceCentimes') ELSE cur.min_job_price_centimes END;
  v_contribute := coalesce(app._j_bool(p, 'contributeMarket'), cur.contribute_market, true);
  -- the owner decides the minimum margin, the minimum job price (the calculator's price control, Fable B5) and
  -- « Contribuer au Repère Mosaid »
  IF NOT app.is_owner() AND (app.calc_min_margin_bp() IS DISTINCT FROM coalesce(v_min, 1000)
                             OR cur.min_job_price_centimes IS DISTINCT FROM v_min_price
                             OR coalesce(cur.contribute_market, true) IS DISTINCT FROM v_contribute) THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  INSERT INTO public.calc_settings AS s (company_id, default_mode, default_rate_bp, min_margin_bp, min_job_price_centimes, price_rounding, contribute_market)
  VALUES (app.current_company_id(), v_mode, coalesce(app._j_int(p, 'defaultRateBp'), cur.default_rate_bp, 0), v_min,
          v_min_price, coalesce(app._j_int(p, 'priceRounding'), cur.price_rounding, 0), v_contribute)
  ON CONFLICT (company_id) DO UPDATE
    SET default_mode = EXCLUDED.default_mode, default_rate_bp = EXCLUDED.default_rate_bp, min_margin_bp = EXCLUDED.min_margin_bp,
        min_job_price_centimes = EXCLUDED.min_job_price_centimes, price_rounding = EXCLUDED.price_rounding,
        contribute_market = EXCLUDED.contribute_market, updated_at = now();
  RETURN true;
END $$;
ALTER FUNCTION app.calc_settings_get() OWNER TO app_owner;
ALTER FUNCTION app.calc_settings_save(jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.calc_settings_get(), app.calc_settings_save(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.calc_settings_get(), app.calc_settings_save(jsonb) TO app_user;

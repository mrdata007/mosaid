-- 1402: Calculateur de devis, phase 1: rights helpers, money engine, save by id with revision, money writes, reads.
-- Architecture v2: D3 (formulas give quantities, money only here), 2.3 (waste then step), 2.5 (money rules), 4.1
-- (pricing), 5 (split save, revision lock), D9 (costs and margins hidden in the database). AFTER THE RELEASE.
-- REVIEW STOP: MONEY - Fable review.
--
-- Money rules (house rules, unchanged):
--   line cost          = round(gross qty x unit cost / cost basis)                 (half away from zero, exact numeric)
--   percent line       = round(base x percent_bp / 10000), base = stored costs of the lines placed before it
--                        (scope 'section': its own section; 'before': every 'lines' section line before it), by category
--   section (lines)    = sum of its stored line costs
--   section (per_unit) = unit cost = sum of its stored line costs (one unit); cost = round(qty x unit cost)
--   calculation        = sum of the stored section costs. Every total is a sum of STORED rounded amounts.
--   price (margin)     = app._price_from_cost(cost, m) = round(cost x 10000 / (10000 - m)), m 0..9500
--   price (mark-up)    = round(cost x (10000 + k) / 10000), k 0..100000
--   rate in force      = line > section > calculation (per_unit sections: section > calculation, on the unit cost)
-- A missing unit cost on an active line is a gap (cost NULL, counted in costsMissing, blocks the quote), never zero.
-- Totals add the known amounts and the gap counters say what is missing.
--
-- Rights: calc.use reads and saves structure / quantities; every money column is NULL in its answers. calc.price reads
-- and writes money. Every function refuses an AI channel (app._calc_wall: app.ai_channel or a connector device; the
-- codes are not connector-safe anyway): Mosaid IA never sees a cost or a margin.
-- calc.save carries no money field for anyone: the patch keys are a closed list (app._json_keys) without any cost,
-- price, margin or rate amount. Quantities come from the API's evaluator (contract/src/calc/patch.ts) over the whole
-- stored document after the change; this file re-checks them (typed lines, waste then step, bounds) and refuses a
-- mismatch (invalid_event).

-- ---------------------------------------------------------------------------------------------
-- 1. Rights and small helpers
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._calc_wall() RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
BEGIN
  IF app._payroll_ai_channel() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
END $$;

CREATE FUNCTION app._calc_require(p_code text) RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._calc_wall();
  IF p_code = 'calc.use' THEN
    PERFORM app.require_permission('calc.use');
  ELSIF p_code = 'calc.price' THEN
    PERFORM app.require_permission('calc.price');
  ELSIF p_code = 'calc.templates' THEN
    PERFORM app.require_permission('calc.templates');
  ELSE
    RAISE EXCEPTION 'unknown_permission';
  END IF;
END $$;

-- May the caller see money in a calc answer? (calc.price, never on an AI channel)
CREATE FUNCTION app._calc_can_price() RETURNS boolean
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
BEGIN
  RETURN NOT app._payroll_ai_channel() AND app.has_permission('calc.price');
END $$;

-- The one price-from-cost helper of the margin mode (architecture 1: same formula as app.tender_line_price_from_estimate
-- 0068 and app.create_quote_from_estimate 0028; a test proves it on shared vectors).
CREATE FUNCTION app._price_from_cost(p_cost bigint, p_margin_bp integer) RETURNS bigint
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE WHEN p_cost IS NULL OR p_margin_bp IS NULL OR p_margin_bp < 0 OR p_margin_bp >= 10000 THEN NULL
              ELSE round(p_cost::numeric * 10000 / (10000 - p_margin_bp))::bigint END
$$;

CREATE FUNCTION app._calc_price(p_cost bigint, p_mode text, p_rate integer) RETURNS bigint
  LANGUAGE sql IMMUTABLE SET search_path = app, pg_catalog AS $$
  SELECT CASE WHEN p_cost IS NULL THEN NULL
              WHEN p_mode = 'markup' THEN round(p_cost::numeric * (10000 + coalesce(p_rate, 0)) / 10000)::bigint
              ELSE app._price_from_cost(p_cost, coalesce(p_rate, 0)) END
$$;

-- Gross quantity from the net one (2.3): x (1 + waste), then up to a multiple of the step; without a step 3 decimals.
-- Same rule as contract/src/calc/engine.ts grossQty (net in thousandths x (10000 + waste) is exact).
CREATE FUNCTION app._calc_gross(p_net numeric, p_waste_bp integer, p_step numeric) RETURNS numeric
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE WHEN p_net IS NULL THEN NULL
              WHEN p_step IS NULL THEN round(p_net * (10000 + p_waste_bp) / 10000, 3)
              ELSE (ceil(p_net * (10000 + p_waste_bp) / 10000 / p_step) * p_step)::numeric(14,3) END
$$;

-- Lead Q7: 10 % when the company has no settings row or never set it; 0 = alert off.
CREATE FUNCTION app.calc_min_margin_bp() RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
  SELECT coalesce((SELECT s.min_margin_bp FROM public.calc_settings s WHERE s.company_id = app.current_company_id()), 1000)
$$;

-- A decimal given as JSON text or number ("12.5"); NULL for absent / null; anything else -> invalid_event.
CREATE FUNCTION app._calc_dec(p jsonb, k text) RETURNS numeric
  LANGUAGE plpgsql IMMUTABLE SET search_path = app, public, pg_temp AS $$
DECLARE
  v jsonb := p -> k;
BEGIN
  IF v IS NULL OR jsonb_typeof(v) = 'null' THEN
    RETURN NULL;
  END IF;
  IF jsonb_typeof(v) = 'number' THEN
    RETURN (p ->> k)::numeric;
  END IF;
  IF jsonb_typeof(v) = 'string' AND (p ->> k) ~ '^-?[0-9]{1,15}(\.[0-9]{1,6})?$' THEN
    RETURN (p ->> k)::numeric;
  END IF;
  RAISE EXCEPTION 'invalid_event';
END $$;

-- The status shown, computed from the live linked quote (never stored twice).
CREATE FUNCTION app._calc_status(p_state text, p_quote_status text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE WHEN p_state = 'abandoned' THEN 'abandoned'
              WHEN p_quote_status IS NULL THEN 'draft'
              WHEN p_quote_status = 'draft' THEN 'quoted'
              WHEN p_quote_status = 'sent' THEN 'sent'
              WHEN p_quote_status = 'accepted' THEN 'won'
              WHEN p_quote_status = 'refused' THEN 'lost'
              WHEN p_quote_status = 'expired' THEN 'expired'
              ELSE 'cancelled' END
$$;

-- The calculation for a write: mine (not_found), not frozen (calc_frozen), not abandoned (already_decided), same
-- revision as the one the client started from (stale: "Quelqu'un a modifié ce calcul — recharger"). Locked.
CREATE FUNCTION app._calc_for_write(p_id uuid, p_revision integer) RETURNS public.calc_estimates
  LANGUAGE plpgsql VOLATILE SET search_path = app, public, pg_temp AS $$
DECLARE
  e public.calc_estimates%ROWTYPE;
BEGIN
  SELECT * INTO e FROM public.calc_estimates x WHERE x.company_id = app.current_company_id() AND x.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF e.frozen_at IS NOT NULL THEN
    RAISE EXCEPTION 'calc_frozen';
  END IF;
  IF e.state <> 'draft' THEN
    RAISE EXCEPTION 'already_decided';
  END IF;
  IF p_revision IS NULL OR p_revision <> e.revision THEN
    RAISE EXCEPTION 'stale';
  END IF;
  RETURN e;
END $$;

CREATE FUNCTION app._calc_bump(p_id uuid) RETURNS integer
  LANGUAGE sql VOLATILE SET search_path = app, public, pg_temp AS $$
  UPDATE public.calc_estimates SET revision = revision + 1, updated_at = now() WHERE id = p_id RETURNING revision
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. Default costs (dated snapshots, D13): stock item, company rate, company library price
-- ---------------------------------------------------------------------------------------------

-- How many base units one `p_unit` of the item is: 1 for its base unit (or no unit), the conversion factor for a unit it
-- has a conversion for, NULL for any other unit (Fable B2: an unknown unit is a gap, never factor 1).
CREATE FUNCTION app._calc_unit_factor(p_item uuid, p_unit text) RETURNS numeric
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT CASE
           WHEN p_unit IS NULL OR btrim(p_unit) = '' THEN 1
           WHEN EXISTS (SELECT 1 FROM public.items i JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
                         WHERE i.company_id = app.current_company_id() AND i.id = p_item AND lower(btrim(u.code)) = lower(btrim(p_unit))) THEN 1
           ELSE (SELECT k.factor_to_base FROM public.item_unit_conversions k JOIN public.units u ON u.company_id = k.company_id AND u.id = k.unit_id
                  WHERE k.company_id = app.current_company_id() AND k.item_id = p_item AND lower(btrim(u.code)) = lower(btrim(p_unit)) LIMIT 1)
         END
$$;

-- An item's usable cost per 100 units of `p_unit` (the line's unit text: the item's base unit, or a unit it has a
-- conversion for): CMUP (stock value / quantity) when the stock has a value, else the last purchase price. A cost of
-- 0 DH or unknown answers NULL ("Coût manquant"): an item is never used at 0 (Ali 2026-12-05).
CREATE FUNCTION app._calc_item_cost(p_item uuid, p_unit text, OUT per100 bigint, OUT source text)
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  v_base numeric;
  v_factor numeric;
BEGIN
  SELECT CASE WHEN ic.total_qty_base > 0 AND ic.total_value_centimes > 0 THEN ic.total_value_centimes::numeric / ic.total_qty_base END
    INTO v_base FROM public.item_costs ic WHERE ic.company_id = c AND ic.item_id = p_item;
  IF v_base IS NOT NULL THEN
    source := 'cmup';
  ELSE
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

-- The default cost of a line after its item / rate / library row was set (server-side snapshot, never client money).
CREATE FUNCTION app._calc_default_cost(p_line public.calc_lines) RETURNS public.calc_lines
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
DECLARE
  l public.calc_lines := p_line;
  ic record;
  v_amount bigint;
BEGIN
  l.unit_cost_centimes := NULL;
  -- the price basis stays the line's (a rate per tonne on a line in kg keeps 1000); a stock snapshot is per 100 units
  l.cost_basis := coalesce(p_line.cost_basis, 1);
  l.cost_source := NULL;
  l.cost_source_at := NULL;
  l.cost_source_ref := NULL;
  IF l.kind = 'percent' THEN
    RETURN l;
  END IF;
  IF l.item_id IS NOT NULL THEN
    SELECT * INTO ic FROM app._calc_item_cost(l.item_id, l.unit) x;
    IF ic.per100 IS NOT NULL THEN
      l.unit_cost_centimes := ic.per100;
      l.cost_basis := 100;
      l.cost_source := ic.source;
      l.cost_source_at := now();
      l.cost_source_ref := l.item_id::text;
    END IF;
    RETURN l;
  END IF;
  IF l.rate_id IS NOT NULL THEN
    SELECT r.amount_centimes INTO v_amount FROM public.calc_rates r WHERE r.company_id = l.company_id AND r.id = l.rate_id;
    IF v_amount IS NOT NULL THEN
      l.unit_cost_centimes := v_amount;
      l.cost_source := 'rate';
      l.cost_source_at := now();
      l.cost_source_ref := l.rate_id::text;
    END IF;
    RETURN l;
  END IF;
  IF l.library_row_id IS NOT NULL THEN
    SELECT r.unit_cost_centimes INTO v_amount FROM public.calc_library_rows r
     WHERE r.id = l.library_row_id AND r.company_id = l.company_id;
    IF v_amount IS NOT NULL THEN
      l.unit_cost_centimes := v_amount;
      l.cost_source := 'library';
      l.cost_source_at := now();
      l.cost_source_ref := l.library_row_id::text;
    END IF;
  END IF;
  RETURN l;
END $$;

-- The company's current rate row for a key (valid_from <= today, latest).
CREATE FUNCTION app._calc_current_rate(p_key text) RETURNS uuid
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT r.id FROM public.calc_rates r
   WHERE r.company_id = app.current_company_id() AND r.key = p_key AND r.valid_from <= app.today()
   ORDER BY r.valid_from DESC LIMIT 1
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. The money engine: recomputes every stored amount of one calculation
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._calc_recompute(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SET search_path = app, public, pg_temp AS $$
DECLARE
  e public.calc_estimates%ROWTYPE;
  p record;
  v_base numeric;
  v_cats text[];
BEGIN
  SELECT * INTO e FROM public.calc_estimates x WHERE x.id = p_id;

  -- 1. Lines with a quantity: inactive = 0, error = NULL, no unit cost = NULL (gap).
  UPDATE public.calc_lines l
     SET cost_centimes = CASE WHEN l.error_code IS NOT NULL OR l.qty IS NULL THEN NULL
                              WHEN l.qty = 0 THEN 0
                              WHEN l.unit_cost_centimes IS NULL THEN NULL
                              ELSE round(l.qty * l.unit_cost_centimes / l.cost_basis)::bigint END
   WHERE l.estimate_id = p_id AND l.kind <> 'percent';

  -- 2. Percent lines, in document order (section position, line position): base = stored costs placed before.
  FOR p IN
    SELECT l.id, l.section_id, l.position, l.percent_bp, l.percent_base, s.position AS spos, s.mode
      FROM public.calc_lines l JOIN public.calc_sections s ON s.id = l.section_id
     WHERE l.estimate_id = p_id AND l.kind = 'percent'
     ORDER BY s.position, l.position
  LOOP
    v_cats := ARRAY(SELECT jsonb_array_elements_text(coalesce(p.percent_base -> 'categories', '[]'::jsonb)));
    IF p.percent_base ->> 'scope' = 'before' AND p.mode = 'lines' THEN
      SELECT coalesce(sum(b.cost_centimes), 0) INTO v_base
        FROM public.calc_lines b JOIN public.calc_sections bs ON bs.id = b.section_id
       WHERE b.estimate_id = p_id AND bs.mode = 'lines'
         AND (bs.position, b.position) < (p.spos, p.position)
         AND (cardinality(v_cats) = 0 OR b.cost_category = ANY (v_cats));
    ELSE
      SELECT coalesce(sum(b.cost_centimes), 0) INTO v_base
        FROM public.calc_lines b
       WHERE b.estimate_id = p_id AND b.section_id = p.section_id AND b.position < p.position
         AND (cardinality(v_cats) = 0 OR b.cost_category = ANY (v_cats));
    END IF;
    UPDATE public.calc_lines
       SET cost_centimes = CASE WHEN p.percent_bp IS NULL THEN NULL ELSE round(v_base * p.percent_bp / 10000)::bigint END
     WHERE id = p.id;
  END LOOP;

  -- 3. Sections: costs.
  UPDATE public.calc_sections s
     SET unit_cost_centimes = CASE WHEN s.mode = 'per_unit' THEN x.total END,
         cost_centimes = CASE WHEN s.mode = 'per_unit' THEN round(coalesce(s.qty, 0) * x.total)::bigint ELSE x.total END
    FROM (SELECT sec.id, coalesce((SELECT sum(l.cost_centimes) FROM public.calc_lines l WHERE l.section_id = sec.id), 0)::bigint AS total
            FROM public.calc_sections sec WHERE sec.estimate_id = p_id) x
   WHERE s.id = x.id;

  -- 4. Prices: lines of 'lines' sections (line > section > calculation rate), then sections.
  UPDATE public.calc_lines l
     SET price_centimes = CASE WHEN s.mode = 'per_unit' OR l.cost_centimes IS NULL THEN NULL
                               ELSE app._calc_price(l.cost_centimes, e.pricing_mode, coalesce(l.rate_bp, s.rate_bp, e.rate_bp)) END
    FROM public.calc_sections s
   WHERE l.estimate_id = p_id AND s.id = l.section_id;

  UPDATE public.calc_sections s
     SET unit_price_centimes = CASE WHEN s.mode = 'per_unit'
                                    THEN app._calc_price(s.unit_cost_centimes, e.pricing_mode, coalesce(s.rate_bp, e.rate_bp)) END,
         price_centimes = CASE WHEN s.mode = 'per_unit'
                               THEN round(coalesce(s.qty, 0) * app._calc_price(s.unit_cost_centimes, e.pricing_mode, coalesce(s.rate_bp, e.rate_bp)))::bigint
                               ELSE coalesce((SELECT sum(l.price_centimes) FROM public.calc_lines l WHERE l.section_id = s.id), 0)::bigint END
   WHERE s.estimate_id = p_id;

  -- 5. The calculation: sums of the stored section amounts.
  UPDATE public.calc_estimates x
     SET cost_centimes = coalesce((SELECT sum(s.cost_centimes) FROM public.calc_sections s WHERE s.estimate_id = p_id), 0),
         price_centimes = coalesce((SELECT sum(s.price_centimes) FROM public.calc_sections s WHERE s.estimate_id = p_id), 0)
   WHERE x.id = p_id
     AND (x.cost_centimes IS DISTINCT FROM coalesce((SELECT sum(s.cost_centimes) FROM public.calc_sections s WHERE s.estimate_id = p_id), 0)
          OR x.price_centimes IS DISTINCT FROM coalesce((SELECT sum(s.price_centimes) FROM public.calc_sections s WHERE s.estimate_id = p_id), 0));
END $$;

-- ---------------------------------------------------------------------------------------------
-- 4. The quantity document the API evaluates (structure and quantities only, never money)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._calc_formula_doc(p_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT jsonb_build_object(
    'revision', e.revision,
    'frozen', e.frozen_at IS NOT NULL,
    'variables', coalesce((SELECT jsonb_agg(jsonb_build_object('key', v.key, 'value', v.value::text) ORDER BY v.position)
                             FROM public.calc_variables v WHERE v.estimate_id = e.id), '[]'::jsonb),
    'groups', coalesce((SELECT jsonb_agg(jsonb_build_object('id', g.id, 'position', g.position) ORDER BY g.position)
                          FROM public.calc_groups g WHERE g.estimate_id = e.id), '[]'::jsonb),
    'sections', coalesce((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'groupId', s.group_id, 'position', s.position) ORDER BY s.position)
                            FROM public.calc_sections s WHERE s.estimate_id = e.id), '[]'::jsonb),
    'lines', coalesce((SELECT jsonb_agg(jsonb_build_object(
                         'id', l.id, 'sectionId', l.section_id, 'position', l.position, 'label', l.label, 'kind', l.kind,
                         'qtyTyped', l.qty_typed::text, 'qtyFormula', l.qty_formula, 'inputs', l.inputs, 'refValues', l.ref_values,
                         'wasteBp', l.waste_bp, 'step', l.step::text, 'publishes', l.publishes, 'publishesBasis', l.publishes_basis,
                         'libraryRowId', l.library_row_id) ORDER BY s.position, l.position)
                         FROM public.calc_lines l JOIN public.calc_sections s ON s.id = l.section_id WHERE l.estimate_id = e.id), '[]'::jsonb))
    FROM public.calc_estimates e WHERE e.company_id = app.current_company_id() AND e.id = p_id
$$;

-- calc.use. Read by the API before a save (contract/src/calc/patch.ts).
CREATE FUNCTION app.calc_formula_doc(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  d jsonb;
BEGIN
  PERFORM app._calc_require('calc.use');
  d := app._calc_formula_doc(p_id);
  IF d IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  RETURN d;
END $$;

-- calc.use. The reference values of library rows the caller may use (shipped, or the company's own), by id.
CREATE FUNCTION app.calc_library_values(p_ids uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._calc_require('calc.use');
  RETURN coalesce((SELECT jsonb_object_agg(r.id::text, r."values") FROM public.calc_library_rows r
                    WHERE r.id = ANY (coalesce(p_ids, '{}')) AND (r.company_id IS NULL OR r.company_id = app.current_company_id())), '{}'::jsonb);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 5. The patch writer (calc.save and calc.create): rows by id, structure and quantities only
-- ---------------------------------------------------------------------------------------------

-- Quantities come from the API's evaluator (contract/src/calc/patch.ts); this writer re-checks typed lines, waste, step
-- and bounds. A direct app_user caller holding calc.use could still send its own formula results: accepted (Fable review:
-- a calc.use person can type any quantity anyway); revisit if any door other than the API ever reaches the database.
-- p_internal: the template / quote copy built by the API for calc.create (may carry inputLabels, rateKey, library
-- row code, costBasis, qtyOrigin, variable labels). A client calc.save never reaches these keys (strict schema).
CREATE FUNCTION app._calc_apply_patch(p_id uuid, p_patch jsonb, p_quantities jsonb, p_internal boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  e public.calc_estimates%ROWTYPE;
  x jsonb;
  q jsonb;
  old public.calc_lines%ROWTYPE;
  l public.calc_lines%ROWTYPE;
  v_customer uuid;
  v_id uuid;
  v_formula text;
  v_changed boolean;
  v_row uuid;
  v_n integer;
  v_kind text;
  v_cat text;
  v_shapes constant text[] := ARRAY['longueur * nombre', 'longueur * largeur', 'longueur * largeur * hauteur'];
  v_line_keys constant text[] := ARRAY['id', 'sectionId', 'position', 'kind', 'costCategory', 'label', 'unit', 'itemId',
    'libraryRowId', 'rateId', 'inputs', 'qtyTyped', 'qtyFormula', 'wasteBp', 'step', 'publishes', 'publishesBasis', 'percentBase'];
  v_internal_line_keys constant text[] := ARRAY['inputLabels', 'rateKey', 'costBasis', 'qtyOrigin'];
  v_net numeric;
  v_gross numeric;
BEGIN
  SELECT * INTO e FROM public.calc_estimates z WHERE z.id = p_id;
  PERFORM app._json_keys(p_patch, ARRAY['title', 'customerId', 'variables', 'groups', 'sections', 'lines']);

  -- Header
  IF p_patch ? 'title' THEN
    UPDATE public.calc_estimates SET title = btrim(p_patch ->> 'title') WHERE id = p_id;
  END IF;
  IF p_patch ? 'customerId' THEN
    v_customer := app._j_uuid(p_patch, 'customerId');
    IF v_customer IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.customers k WHERE k.company_id = c AND k.id = v_customer) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.calc_estimates SET customer_id = v_customer WHERE id = p_id AND customer_id IS DISTINCT FROM v_customer;
  END IF;

  -- Variables (by key; values only for a client, labels too for the template copy)
  FOR x IN SELECT value FROM jsonb_array_elements(coalesce(p_patch -> 'variables', '[]'::jsonb)) LOOP
    PERFORM app._json_keys(x, ARRAY['key', 'value', 'labelFr', 'labelAr', 'unit']);
    IF NOT ((x ->> 'key') ~ '^[a-z][a-z0-9_]{0,39}$') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF app._calc_dec(x, 'value') < 0 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    INSERT INTO public.calc_variables AS v (company_id, estimate_id, key, label_fr, label_ar, unit, value, position)
    VALUES (c, p_id, x ->> 'key', coalesce(nullif(btrim(x ->> 'labelFr'), ''), x ->> 'key'), coalesce(nullif(btrim(x ->> 'labelAr'), ''), x ->> 'key'),
            nullif(btrim(x ->> 'unit'), ''), app._calc_dec(x, 'value'),
            coalesce((SELECT max(z.position) FROM public.calc_variables z WHERE z.estimate_id = p_id), 0) + 1)
    ON CONFLICT (estimate_id, key) DO UPDATE
      SET value = EXCLUDED.value,
          label_fr = CASE WHEN x ? 'labelFr' THEN EXCLUDED.label_fr ELSE v.label_fr END,
          label_ar = CASE WHEN x ? 'labelAr' THEN EXCLUDED.label_ar ELSE v.label_ar END,
          unit = CASE WHEN x ? 'unit' THEN EXCLUDED.unit ELSE v.unit END;
  END LOOP;

  -- Groups
  IF p_patch ? 'groups' THEN
    PERFORM app._json_keys(p_patch -> 'groups', ARRAY['upsert', 'remove']);
    UPDATE public.calc_sections SET group_id = NULL
     WHERE estimate_id = p_id AND group_id IN (SELECT jsonb_array_elements_text(coalesce(p_patch -> 'groups' -> 'remove', '[]'::jsonb))::uuid);
    DELETE FROM public.calc_groups
     WHERE estimate_id = p_id AND id IN (SELECT jsonb_array_elements_text(coalesce(p_patch -> 'groups' -> 'remove', '[]'::jsonb))::uuid);
    FOR x IN SELECT value FROM jsonb_array_elements(coalesce(p_patch -> 'groups' -> 'upsert', '[]'::jsonb)) LOOP
      PERFORM app._json_keys(x, ARRAY['id', 'position', 'title']);
      v_id := app._j_uuid(x, 'id');
      IF EXISTS (SELECT 1 FROM public.calc_groups g WHERE g.id = v_id AND g.estimate_id <> p_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      INSERT INTO public.calc_groups AS g (id, company_id, estimate_id, position, title)
      VALUES (v_id, c, p_id, app._j_int(x, 'position'), btrim(x ->> 'title'))
      ON CONFLICT (id) DO UPDATE SET position = EXCLUDED.position, title = EXCLUDED.title;
    END LOOP;
  END IF;

  -- Sections (removing one removes its lines)
  IF p_patch ? 'sections' THEN
    PERFORM app._json_keys(p_patch -> 'sections', ARRAY['upsert', 'remove']);
    DELETE FROM public.calc_lines
     WHERE estimate_id = p_id AND section_id IN (SELECT jsonb_array_elements_text(coalesce(p_patch -> 'sections' -> 'remove', '[]'::jsonb))::uuid);
    DELETE FROM public.calc_sections
     WHERE estimate_id = p_id AND id IN (SELECT jsonb_array_elements_text(coalesce(p_patch -> 'sections' -> 'remove', '[]'::jsonb))::uuid);
    FOR x IN SELECT value FROM jsonb_array_elements(coalesce(p_patch -> 'sections' -> 'upsert', '[]'::jsonb)) LOOP
      PERFORM app._json_keys(x, ARRAY['id', 'groupId', 'position', 'title', 'mode', 'priceNo', 'unit', 'qty',
                                      'customerMode', 'customerUnit', 'customerQtyFrom']);
      IF NOT p_internal AND (x ? 'customerMode' OR x ? 'customerUnit' OR x ? 'customerQtyFrom') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_id := app._j_uuid(x, 'id');
      IF EXISTS (SELECT 1 FROM public.calc_sections s WHERE s.id = v_id AND s.estimate_id <> p_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF coalesce(x ->> 'mode', 'lines') NOT IN ('lines', 'per_unit') OR app._calc_dec(x, 'qty') < 0 OR app._calc_dec(x, 'qty') >= 100000000000 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      INSERT INTO public.calc_sections AS s (id, company_id, estimate_id, group_id, position, title, mode, price_no, unit, qty,
                                             customer_mode, customer_unit, customer_qty_from)
      VALUES (v_id, c, p_id, app._j_uuid(x, 'groupId'), app._j_int(x, 'position'), btrim(x ->> 'title'), coalesce(x ->> 'mode', 'lines'),
              nullif(btrim(x ->> 'priceNo'), ''), nullif(btrim(x ->> 'unit'), ''),
              CASE WHEN coalesce(x ->> 'mode', 'lines') = 'per_unit' THEN coalesce(app._calc_dec(x, 'qty'), 0) ELSE app._calc_dec(x, 'qty') END,
              coalesce(x ->> 'customerMode', CASE WHEN coalesce(x ->> 'mode', 'lines') = 'per_unit' THEN 'one_line' ELSE 'detail' END),
              nullif(btrim(x ->> 'customerUnit'), ''), nullif(btrim(x ->> 'customerQtyFrom'), ''))
      ON CONFLICT (id) DO UPDATE
        SET group_id = EXCLUDED.group_id, position = EXCLUDED.position, title = EXCLUDED.title, mode = EXCLUDED.mode,
            price_no = EXCLUDED.price_no, unit = EXCLUDED.unit, qty = EXCLUDED.qty;
    END LOOP;
  END IF;

  -- Lines
  IF p_patch ? 'lines' THEN
    PERFORM app._json_keys(p_patch -> 'lines', ARRAY['upsert', 'remove']);
    DELETE FROM public.calc_lines
     WHERE estimate_id = p_id AND id IN (SELECT jsonb_array_elements_text(coalesce(p_patch -> 'lines' -> 'remove', '[]'::jsonb))::uuid);
    FOR x IN SELECT value FROM jsonb_array_elements(coalesce(p_patch -> 'lines' -> 'upsert', '[]'::jsonb)) LOOP
      PERFORM app._json_keys(x, CASE WHEN p_internal THEN v_line_keys || v_internal_line_keys ELSE v_line_keys END);
      v_id := app._j_uuid(x, 'id');
      SELECT * INTO old FROM public.calc_lines z WHERE z.id = v_id;
      IF FOUND AND old.estimate_id <> p_id THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      v_kind := x ->> 'kind';
      v_cat := x ->> 'costCategory';
      IF v_kind NOT IN ('material', 'labour', 'machine', 'subcontract', 'transport', 'other', 'percent')
         OR v_cat NOT IN ('material', 'labour', 'subcontract', 'equipment', 'transport', 'overhead', 'other') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF jsonb_typeof(coalesce(x -> 'inputs', '{}'::jsonb)) <> 'object'
         OR (SELECT count(*) FROM jsonb_object_keys(coalesce(x -> 'inputs', '{}'::jsonb))) > 8
         OR EXISTS (SELECT 1 FROM jsonb_each(coalesce(x -> 'inputs', '{}'::jsonb)) i
                     WHERE i.key !~ '^[a-z][a-z0-9_]{0,39}$'
                        OR NOT (jsonb_typeof(i.value) = 'null' OR (jsonb_typeof(i.value) = 'string' AND i.value #>> '{}' ~ '^[0-9]{1,11}(\.[0-9]{1,3})?$'))) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      -- Formulas: a calc.use person may only put one of the three common shapes; anything else needs calc.templates.
      v_formula := nullif(btrim(x ->> 'qtyFormula'), '');
      IF v_formula IS NOT NULL AND NOT p_internal AND v_formula IS DISTINCT FROM old.qty_formula
         AND NOT (v_formula = ANY (v_shapes)) AND NOT app.has_permission('calc.templates') THEN
        RAISE EXCEPTION 'forbidden_role';
      END IF;
      l := NULL;
      l.id := v_id;
      l.company_id := c;
      l.estimate_id := p_id;
      l.section_id := app._j_uuid(x, 'sectionId');
      l.position := app._j_int(x, 'position');
      l.kind := v_kind;
      l.cost_category := v_cat;
      l.label := btrim(x ->> 'label');
      l.unit := nullif(btrim(x ->> 'unit'), '');
      l.item_id := app._j_uuid(x, 'itemId');
      l.library_row_id := app._j_uuid(x, 'libraryRowId');
      l.rate_id := CASE WHEN p_internal AND x ? 'rateKey' THEN app._calc_current_rate(x ->> 'rateKey') ELSE app._j_uuid(x, 'rateId') END;
      l.rate_key := CASE WHEN p_internal AND x ? 'rateKey' THEN x ->> 'rateKey'
                         WHEN l.rate_id IS NOT NULL THEN (SELECT r.key FROM public.calc_rates r WHERE r.company_id = c AND r.id = l.rate_id)
                         ELSE old.rate_key END;
      l.inputs := coalesce(x -> 'inputs', '{}'::jsonb);
      l.input_labels := CASE WHEN p_internal AND x ? 'inputLabels' THEN x -> 'inputLabels' WHEN old.id IS NOT NULL THEN old.input_labels ELSE '{}'::jsonb END;
      l.qty_typed := app._calc_dec(x, 'qtyTyped');
      l.qty_formula := v_formula;
      l.qty_origin := CASE WHEN p_internal AND x ? 'qtyOrigin' THEN x ->> 'qtyOrigin'
                           WHEN v_formula IS NOT NULL THEN 'formula'
                           WHEN old.id IS NOT NULL AND old.qty_typed IS NOT DISTINCT FROM l.qty_typed AND old.qty_formula IS NULL THEN old.qty_origin
                           ELSE 'typed' END;
      l.waste_bp := coalesce(app._j_int(x, 'wasteBp'), 0);
      l.step := app._calc_dec(x, 'step');
      l.publishes := nullif(btrim(x ->> 'publishes'), '');
      l.publishes_basis := coalesce(x ->> 'publishesBasis', 'net');
      l.percent_base := CASE WHEN v_kind = 'percent' THEN coalesce(x -> 'percentBase', jsonb_build_object('scope', 'section', 'categories', '[]'::jsonb)) END;
      IF l.percent_base IS NOT NULL AND (coalesce(l.percent_base ->> 'scope', '') NOT IN ('section', 'before')
                                         OR jsonb_typeof(coalesce(l.percent_base -> 'categories', '[]'::jsonb)) <> 'array') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.calc_sections s WHERE s.id = l.section_id AND s.estimate_id = p_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF l.item_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = c AND i.id = l.item_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF l.rate_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.calc_rates r WHERE r.company_id = c AND r.id = l.rate_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      -- A library row: shipped (no company) or mine; another company's row answers as unknown.
      IF l.library_row_id IS NOT NULL THEN
        SELECT r.id INTO v_row FROM public.calc_library_rows r
         WHERE r.id = l.library_row_id AND (r.company_id IS NULL OR r.company_id = c);
        IF v_row IS NULL THEN
          RAISE EXCEPTION 'not_found';
        END IF;
      END IF;
      -- Reference values: the server's snapshot of the row (never the client's).
      l.ref_values := CASE WHEN l.library_row_id IS NULL THEN '{}'::jsonb
                           WHEN old.id IS NOT NULL AND old.library_row_id IS NOT DISTINCT FROM l.library_row_id THEN old.ref_values
                           ELSE (SELECT r."values" FROM public.calc_library_rows r WHERE r.id = l.library_row_id) END;
      -- What the line IS changed (item, row, rate) -> the old cost snapshot no longer fits: the default is taken again.
      v_changed := old.id IS NULL OR old.item_id IS DISTINCT FROM l.item_id OR old.library_row_id IS DISTINCT FROM l.library_row_id
                   OR old.rate_id IS DISTINCT FROM l.rate_id
                   OR (old.kind IS DISTINCT FROM l.kind AND (l.kind = 'percent' OR old.kind = 'percent'
                       OR l.item_id IS NOT NULL OR l.rate_id IS NOT NULL OR l.library_row_id IS NOT NULL))
                   OR (l.item_id IS NOT NULL AND old.unit IS DISTINCT FROM l.unit);
      l.cost_basis := CASE WHEN p_internal AND x ? 'costBasis' THEN app._j_int(x, 'costBasis') ELSE coalesce(old.cost_basis, 1) END;
      IF l.cost_basis NOT IN (1, 100, 1000) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF v_changed THEN
        l := app._calc_default_cost(l);
        l.percent_bp := CASE WHEN old.id IS NOT NULL AND old.kind = 'percent' AND l.kind = 'percent' THEN old.percent_bp END;
        l.rate_bp := old.rate_bp;
      ELSE
        l.unit_cost_centimes := old.unit_cost_centimes;
        l.cost_basis := old.cost_basis;
        l.cost_source := old.cost_source;
        l.cost_source_at := old.cost_source_at;
        l.cost_source_ref := old.cost_source_ref;
        l.percent_bp := old.percent_bp;
        l.rate_bp := old.rate_bp;
      END IF;
      l.qty_net := old.qty_net;
      l.qty := old.qty;
      l.error_code := old.error_code;
      l.error_detail := old.error_detail;
      INSERT INTO public.calc_lines VALUES (l.*)
      ON CONFLICT (id) DO UPDATE SET
        section_id = EXCLUDED.section_id, position = EXCLUDED.position, kind = EXCLUDED.kind, cost_category = EXCLUDED.cost_category,
        label = EXCLUDED.label, unit = EXCLUDED.unit, item_id = EXCLUDED.item_id, library_row_id = EXCLUDED.library_row_id,
        rate_id = EXCLUDED.rate_id, rate_key = EXCLUDED.rate_key, inputs = EXCLUDED.inputs, input_labels = EXCLUDED.input_labels, ref_values = EXCLUDED.ref_values,
        qty_typed = EXCLUDED.qty_typed, qty_formula = EXCLUDED.qty_formula, qty_origin = EXCLUDED.qty_origin,
        waste_bp = EXCLUDED.waste_bp, step = EXCLUDED.step, publishes = EXCLUDED.publishes, publishes_basis = EXCLUDED.publishes_basis,
        percent_base = EXCLUDED.percent_base, unit_cost_centimes = EXCLUDED.unit_cost_centimes, cost_basis = EXCLUDED.cost_basis,
        cost_source = EXCLUDED.cost_source, cost_source_at = EXCLUDED.cost_source_at, cost_source_ref = EXCLUDED.cost_source_ref,
        percent_bp = EXCLUDED.percent_bp, rate_bp = EXCLUDED.rate_bp;
    END LOOP;
  END IF;

  -- Positions are unique (Fable M4: the percent base and the customer order must not depend on row order)
  IF EXISTS (SELECT 1 FROM public.calc_sections z WHERE z.estimate_id = p_id GROUP BY z.position HAVING count(*) > 1)
     OR EXISTS (SELECT 1 FROM public.calc_lines z WHERE z.estimate_id = p_id GROUP BY z.section_id, z.position HAVING count(*) > 1)
     OR EXISTS (SELECT 1 FROM public.calc_groups z WHERE z.estimate_id = p_id GROUP BY z.position HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;

  -- Limits (2.1)
  IF (SELECT count(*) FROM public.calc_groups g WHERE g.estimate_id = p_id) > 60
     OR (SELECT count(*) FROM public.calc_sections s WHERE s.estimate_id = p_id) > 500
     OR (SELECT count(*) FROM public.calc_lines z WHERE z.estimate_id = p_id) > 2000
     OR (SELECT count(*) FROM public.calc_variables v WHERE v.estimate_id = p_id) > 40 THEN
    RAISE EXCEPTION 'too_many';
  END IF;

  -- Quantities of EVERY line after the change (the API's evaluation of the whole document), re-checked here.
  PERFORM app._json_array(p_quantities);
  SELECT count(*) INTO v_n FROM public.calc_lines z WHERE z.estimate_id = p_id;
  IF jsonb_array_length(p_quantities) <> v_n THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  FOR q IN SELECT value FROM jsonb_array_elements(p_quantities) LOOP
    PERFORM app._json_keys(q, ARRAY['id', 'qtyNet', 'qty', 'state', 'error', 'detail']);
    SELECT * INTO l FROM public.calc_lines z WHERE z.id = app._j_uuid(q, 'id') AND z.estimate_id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_net := app._calc_dec(q, 'qtyNet');
    v_gross := app._calc_dec(q, 'qty');
    IF q ->> 'state' = 'none' THEN
      IF l.kind <> 'percent' THEN RAISE EXCEPTION 'invalid_event'; END IF;
      v_net := NULL;
      v_gross := NULL;
    ELSIF q ->> 'state' = 'error' THEN
      IF v_net IS NOT NULL OR (q ->> 'error') IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
    ELSIF q ->> 'state' IN ('active', 'inactive') THEN
      IF v_net IS NULL OR v_net < 0 OR v_net >= 100000000000 OR v_net <> round(v_net, 3)
         OR (q ->> 'state' = 'inactive') <> (v_net = 0)
         OR v_gross IS DISTINCT FROM (CASE WHEN v_net = 0 THEN 0 ELSE app._calc_gross(v_net, l.waste_bp, l.step) END)
         OR v_gross >= 100000000000
         OR (l.qty_formula IS NULL AND v_net IS DISTINCT FROM l.qty_typed) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.calc_lines
       SET qty_net = v_net, qty = v_gross,
           error_code = CASE WHEN q ->> 'state' = 'error' THEN left(q ->> 'error', 40) END,
           error_detail = CASE WHEN q ->> 'state' = 'error' THEN left(q ->> 'detail', 200) END
     WHERE id = l.id
       AND (qty_net IS DISTINCT FROM v_net OR qty IS DISTINCT FROM v_gross
            OR error_code IS DISTINCT FROM CASE WHEN q ->> 'state' = 'error' THEN left(q ->> 'error', 40) END
            OR error_detail IS DISTINCT FROM CASE WHEN q ->> 'state' = 'error' THEN left(q ->> 'detail', 200) END);
  END LOOP;

  PERFORM app._calc_recompute(p_id);
END $$;

-- calc.use. Save by id with the revision lock. Returns the new revision.
CREATE FUNCTION app.calc_save(p_id uuid, p_revision integer, p_patch jsonb, p_quantities jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._calc_require('calc.use');
  PERFORM app._calc_for_write(p_id, p_revision);
  PERFORM app._calc_apply_patch(p_id, p_patch, p_quantities, false);
  RETURN app._calc_bump(p_id);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Create (from a template, or a manual quote's lines)
-- ---------------------------------------------------------------------------------------------

-- calc.use. The template the API instantiates (latest active version; the company's own copy first), with the ids
-- and values of the library rows its lines name ("libraryKey/code" -> {id, values}).
CREATE FUNCTION app.calc_template_for_create(p_key text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  t public.calc_templates%ROWTYPE;
BEGIN
  PERFORM app._calc_require('calc.use');
  SELECT * INTO t FROM public.calc_templates x
   WHERE x.key = p_key AND x.active AND (x.company_id IS NULL OR x.company_id = app.current_company_id())
   ORDER BY (x.company_id IS NOT NULL) DESC, x.version DESC LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  RETURN jsonb_build_object('key', t.key, 'version', t.version, 'body', t.body,
    'rows', coalesce((SELECT jsonb_object_agg(lib.key || '/' || r.code, jsonb_build_object('id', r.id, 'values', r."values"))
                        FROM public.calc_library_rows r JOIN public.calc_libraries lib ON lib.id = r.library_id
                       WHERE lib.company_id IS NULL AND r.company_id IS NULL
                         AND (lib.key || '/' || r.code) IN (
                           SELECT ln ->> 'library' || '/' || (ln ->> 'libraryRow')
                             FROM jsonb_array_elements(t.body -> 'sections') sec, jsonb_array_elements(sec -> 'lines') ln
                            WHERE ln ? 'library' AND ln ? 'libraryRow')), '{}'::jsonb));
END $$;

-- calc.use + sales.view. « Calculer cette offre »: a manual draft quote's customer and lines (labels, quantities,
-- units; never a price). Not a calculator-backed quote (calc_linked).
CREATE FUNCTION app.calc_quote_copy_source(p_quote uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  qt public.quotes%ROWTYPE;
BEGIN
  PERFORM app._calc_require('calc.use');
  PERFORM app.require_permission('sales.view');
  SELECT * INTO qt FROM public.quotes x WHERE x.company_id = c AND x.id = p_quote;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF qt.status <> 'draft' THEN
    RAISE EXCEPTION 'already_decided';
  END IF;
  IF EXISTS (SELECT 1 FROM public.calc_quote_links k WHERE k.quote_id = p_quote AND k.detached_at IS NULL) THEN
    RAISE EXCEPTION 'calc_linked';
  END IF;
  RETURN jsonb_build_object('customerId', qt.customer_id, 'displayNumber', NULL,
    'lines', coalesce((SELECT jsonb_agg(jsonb_build_object('description', l.description, 'qty', l.qty::text, 'unit', u.code, 'itemId', l.item_id)
                                        ORDER BY l.position)
                         FROM public.quote_lines l LEFT JOIN public.units u ON u.company_id = l.company_id AND u.id = l.unit_id
                        WHERE l.company_id = c AND l.quote_id = p_quote), '[]'::jsonb));
END $$;

-- calc.use. A new calculation: header from the template / settings, then the API-built patch and its quantities.
-- Replay-safe on the event (kind calc_create).
CREATE FUNCTION app.calc_create(p_event uuid, p_meta jsonb, p_patch jsonb, p_quantities jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  v_id uuid;
  h text;
  st public.calc_settings%ROWTYPE;
  v_customer uuid;
  v_origin text;
BEGIN
  PERFORM app._calc_require('calc.use');
  PERFORM app._json_keys(p_meta, ARRAY['templateKey', 'templateVersion', 'title', 'customerId', 'origin', 'picture', 'keyUnit', 'rateKeys',
                                       'customerMode', 'customerLabel', 'customerUnit', 'customerQtyFrom']);
  h := md5(jsonb_build_array(p_meta, p_patch)::text);
  v_id := app._event_begin(p_event, 'calc_create', h);
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;
  v_customer := app._j_uuid(p_meta, 'customerId');
  IF v_customer IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.customers k WHERE k.company_id = c AND k.id = v_customer) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  v_origin := coalesce(p_meta ->> 'origin', 'calculateur');
  SELECT * INTO st FROM public.calc_settings s WHERE s.company_id = c;
  v_id := gen_random_uuid();
  INSERT INTO public.calc_estimates (id, company_id, root_id, title, customer_id, template_key, template_version, picture, origin,
                                     pricing_mode, rate_bp, price_rounding, key_unit, rate_keys, customer_mode, customer_label,
                                     customer_unit, customer_qty_from, created_by)
  VALUES (v_id, c, v_id, left(btrim(coalesce(nullif(p_meta ->> 'title', ''), 'Calcul')), 160), v_customer, p_meta ->> 'templateKey',
          app._j_int(p_meta, 'templateVersion'), p_meta ->> 'picture', v_origin,
          coalesce(st.default_mode, 'margin'), coalesce(st.default_rate_bp, 0), coalesce(st.price_rounding, 0),
          nullif(p_meta -> 'keyUnit', 'null'::jsonb), ARRAY(SELECT jsonb_array_elements_text(coalesce(p_meta -> 'rateKeys', '[]'::jsonb))),
          coalesce(p_meta ->> 'customerMode', 'by_section'), left(nullif(btrim(p_meta ->> 'customerLabel'), ''), 300),
          left(nullif(btrim(p_meta ->> 'customerUnit'), ''), 20), nullif(btrim(p_meta ->> 'customerQtyFrom'), ''),
          app.current_user_id());
  PERFORM app._calc_apply_patch(v_id, p_patch, p_quantities, true);
  RETURN app._event_end(p_event, 'calc_create', h, v_id);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Money writes (calc.price): costs, margins and the customer view
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.calc_costs_set(p_id uuid, p_revision integer, p_lines jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  x jsonb;
  l public.calc_lines%ROWTYPE;
  v_cost bigint;
BEGIN
  PERFORM app._calc_require('calc.price');
  PERFORM app._calc_for_write(p_id, p_revision);
  PERFORM app._json_array(p_lines);
  FOR x IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    PERFORM app._json_keys(x, ARRAY['lineId', 'unitCostCentimes', 'costBasis', 'costSource', 'costSourceRef', 'percentBp']);
    SELECT * INTO l FROM public.calc_lines z WHERE z.id = app._j_uuid(x, 'lineId') AND z.estimate_id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF x ? 'percentBp' THEN
      IF l.kind <> 'percent' THEN RAISE EXCEPTION 'invalid_event'; END IF;
      l.percent_bp := app._j_int(x, 'percentBp');
      IF l.percent_bp < 0 OR l.percent_bp > 100000 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    END IF;
    IF x ? 'unitCostCentimes' THEN
      IF l.kind = 'percent' THEN RAISE EXCEPTION 'invalid_event'; END IF;
      v_cost := app._j_bigint(x, 'unitCostCentimes');
      IF v_cost < 0 OR v_cost > 1000000000000 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
      l.unit_cost_centimes := v_cost;
      l.cost_source := CASE WHEN v_cost IS NULL THEN NULL ELSE coalesce(x ->> 'costSource', 'typed') END;
      IF l.cost_source IS NOT NULL AND l.cost_source NOT IN ('typed', 'cmup', 'last_purchase', 'purchase_line', 'best_price',
                                                             'supplier_price', 'library', 'rate') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      l.cost_source_ref := CASE WHEN v_cost IS NULL THEN NULL ELSE left(x ->> 'costSourceRef', 80) END;
      l.cost_source_at := CASE WHEN v_cost IS NULL THEN NULL ELSE now() END;
    END IF;
    IF x ? 'costBasis' THEN
      l.cost_basis := app._j_int(x, 'costBasis');
      IF l.cost_basis NOT IN (1, 100, 1000) THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    UPDATE public.calc_lines
       SET unit_cost_centimes = l.unit_cost_centimes, cost_basis = l.cost_basis, cost_source = l.cost_source,
           cost_source_ref = l.cost_source_ref, cost_source_at = l.cost_source_at, percent_bp = l.percent_bp
     WHERE id = l.id;
  END LOOP;
  PERFORM app._calc_recompute(p_id);
  RETURN app._calc_bump(p_id);
END $$;

-- Mode switch keeps the price (4.1): margin m -> mark-up m / (1 - m); mark-up k -> margin k / (1 + k), nearest bp.
CREATE FUNCTION app._calc_convert_rate(p_rate integer, p_to text) RETURNS integer
  LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE
  v numeric;
BEGIN
  IF p_rate IS NULL THEN
    RETURN NULL;
  END IF;
  IF p_to = 'markup' THEN
    IF p_rate >= 10000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    v := round(p_rate::numeric * 10000 / (10000 - p_rate));
    -- a margin over 90,9 % is a mark-up over the 1 000 % limit (Fable B1): refused in words, never a raw check
    IF v > 100000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
  ELSE
    v := round(p_rate::numeric * 10000 / (10000 + p_rate));
    IF v > 9500 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
  END IF;
  RETURN v::integer;
END $$;

CREATE FUNCTION app._calc_rate_ok(p_rate integer, p_mode text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT p_rate IS NULL OR (p_rate >= 0 AND ((p_mode = 'margin' AND p_rate <= 9500) OR (p_mode = 'markup' AND p_rate <= 100000)))
$$;

CREATE FUNCTION app.calc_price_set(p_id uuid, p_revision integer, p jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  e public.calc_estimates%ROWTYPE;
  x jsonb;
  v_mode text;
  v_convert boolean;
BEGIN
  PERFORM app._calc_require('calc.price');
  e := app._calc_for_write(p_id, p_revision);
  PERFORM app._json_keys(p, ARRAY['pricingMode', 'convertRates', 'rateBp', 'discountBp', 'targetHtCentimes', 'priceRounding', 'vatRateBp',
                                  'customerMode', 'customerLabel', 'customerUnit', 'customerQtyFrom', 'sections', 'lines']);
  v_mode := coalesce(p ->> 'pricingMode', e.pricing_mode);
  IF v_mode NOT IN ('margin', 'markup') THEN RAISE EXCEPTION 'invalid_event'; END IF;
  v_convert := coalesce(app._j_bool(p, 'convertRates'), true);
  IF v_mode <> e.pricing_mode AND v_convert THEN
    -- every stored rate converted so each price stays (the screen shows old and new price before applying)
    UPDATE public.calc_lines SET rate_bp = app._calc_convert_rate(rate_bp, v_mode) WHERE estimate_id = p_id AND rate_bp IS NOT NULL;
    UPDATE public.calc_sections SET rate_bp = app._calc_convert_rate(rate_bp, v_mode) WHERE estimate_id = p_id AND rate_bp IS NOT NULL;
    e.rate_bp := app._calc_convert_rate(e.rate_bp, v_mode);
  END IF;
  IF p ? 'rateBp' THEN e.rate_bp := app._j_int(p, 'rateBp'); END IF;
  IF NOT app._calc_rate_ok(e.rate_bp, v_mode) OR e.rate_bp IS NULL THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  IF p ? 'discountBp' THEN e.discount_bp := app._j_int(p, 'discountBp'); END IF;
  IF p ? 'targetHtCentimes' THEN e.target_ht_centimes := app._j_bigint(p, 'targetHtCentimes'); END IF;
  IF p ? 'priceRounding' THEN e.price_rounding := app._j_int(p, 'priceRounding'); END IF;
  IF p ? 'vatRateBp' THEN e.vat_rate_bp := app._j_int(p, 'vatRateBp'); END IF;
  IF p ? 'customerMode' THEN e.customer_mode := p ->> 'customerMode'; END IF;
  IF p ? 'customerLabel' THEN e.customer_label := nullif(btrim(p ->> 'customerLabel'), ''); END IF;
  IF p ? 'customerUnit' THEN e.customer_unit := nullif(btrim(p ->> 'customerUnit'), ''); END IF;
  IF p ? 'customerQtyFrom' THEN e.customer_qty_from := nullif(btrim(p ->> 'customerQtyFrom'), ''); END IF;
  IF e.discount_bp < 0 OR e.discount_bp > 9900 OR e.target_ht_centimes < 0 OR e.vat_rate_bp < 0 OR e.vat_rate_bp > 10000 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  UPDATE public.calc_estimates
     SET pricing_mode = v_mode, rate_bp = e.rate_bp, discount_bp = e.discount_bp, target_ht_centimes = e.target_ht_centimes,
         price_rounding = e.price_rounding, vat_rate_bp = e.vat_rate_bp, customer_mode = e.customer_mode,
         customer_label = e.customer_label, customer_unit = e.customer_unit, customer_qty_from = e.customer_qty_from
   WHERE id = p_id;
  FOR x IN SELECT value FROM jsonb_array_elements(coalesce(p -> 'sections', '[]'::jsonb)) LOOP
    PERFORM app._json_keys(x, ARRAY['sectionId', 'rateBp', 'customerMode', 'customerUnit', 'customerQtyFrom', 'vatRateBp']);
    IF NOT EXISTS (SELECT 1 FROM public.calc_sections s WHERE s.id = app._j_uuid(x, 'sectionId') AND s.estimate_id = p_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF x ? 'rateBp' AND NOT app._calc_rate_ok(app._j_int(x, 'rateBp'), v_mode) THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    IF x ? 'customerMode' AND x ->> 'customerMode' NOT IN ('detail', 'one_line', 'merged') THEN RAISE EXCEPTION 'invalid_event'; END IF;
    UPDATE public.calc_sections s
       SET rate_bp = CASE WHEN x ? 'rateBp' THEN app._j_int(x, 'rateBp') ELSE s.rate_bp END,
           customer_mode = coalesce(x ->> 'customerMode', s.customer_mode),
           customer_unit = CASE WHEN x ? 'customerUnit' THEN nullif(btrim(x ->> 'customerUnit'), '') ELSE s.customer_unit END,
           customer_qty_from = CASE WHEN x ? 'customerQtyFrom' THEN nullif(btrim(x ->> 'customerQtyFrom'), '') ELSE s.customer_qty_from END,
           vat_rate_bp = CASE WHEN x ? 'vatRateBp' THEN app._j_int(x, 'vatRateBp') ELSE s.vat_rate_bp END
     WHERE s.id = app._j_uuid(x, 'sectionId');
  END LOOP;
  FOR x IN SELECT value FROM jsonb_array_elements(coalesce(p -> 'lines', '[]'::jsonb)) LOOP
    PERFORM app._json_keys(x, ARRAY['lineId', 'rateBp']);
    IF NOT app._calc_rate_ok(app._j_int(x, 'rateBp'), v_mode) THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    UPDATE public.calc_lines SET rate_bp = app._j_int(x, 'rateBp') WHERE id = app._j_uuid(x, 'lineId') AND estimate_id = p_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  END LOOP;
  -- every stored rate must mean something in the mode in force (Fable B1: a switch without conversion)
  IF EXISTS (SELECT 1 FROM public.calc_lines z WHERE z.estimate_id = p_id AND z.rate_bp IS NOT NULL AND NOT app._calc_rate_ok(z.rate_bp, v_mode))
     OR EXISTS (SELECT 1 FROM public.calc_sections z WHERE z.estimate_id = p_id AND z.rate_bp IS NOT NULL AND NOT app._calc_rate_ok(z.rate_bp, v_mode)) THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  PERFORM app._calc_recompute(p_id);
  RETURN app._calc_bump(p_id);
END $$;

-- calc.price. The Tarifs step: lines that ask a rate (the template's rate key) get the company's current rate and its
-- amount (a dated snapshot, source rate); lines whose snapshot is still the rate's are left alone.
CREATE FUNCTION app.calc_apply_rates(p_id uuid, p_revision integer) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  l public.calc_lines%ROWTYPE;
  v_rate uuid;
BEGIN
  PERFORM app._calc_require('calc.price');
  PERFORM app._calc_for_write(p_id, p_revision);
  FOR l IN SELECT * FROM public.calc_lines x WHERE x.estimate_id = p_id AND x.rate_key IS NOT NULL AND x.item_id IS NULL AND x.kind <> 'percent'
                                              AND (x.unit_cost_centimes IS NULL OR x.cost_source = 'rate') FOR UPDATE LOOP
    v_rate := app._calc_current_rate(l.rate_key);
    CONTINUE WHEN v_rate IS NULL OR (v_rate = l.rate_id AND l.unit_cost_centimes IS NOT NULL);
    l.rate_id := v_rate;
    l := app._calc_default_cost(l);
    UPDATE public.calc_lines SET rate_id = l.rate_id, unit_cost_centimes = l.unit_cost_centimes, cost_basis = l.cost_basis,
           cost_source = l.cost_source, cost_source_at = l.cost_source_at, cost_source_ref = l.cost_source_ref
     WHERE id = l.id;
  END LOOP;
  PERFORM app._calc_recompute(p_id);
  RETURN app._calc_bump(p_id);
END $$;

-- calc.use. Abandon a draft (not frozen).
CREATE FUNCTION app.calc_abandon(p_id uuid, p_revision integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._calc_require('calc.use');
  PERFORM app._calc_for_write(p_id, p_revision);
  -- detach or cancel the quote first (Fable B4: sending it from Ventes must never fail on an abandoned calculation)
  IF EXISTS (SELECT 1 FROM public.calc_quote_links k WHERE k.estimate_id = p_id AND k.detached_at IS NULL) THEN
    RAISE EXCEPTION 'calc_linked';
  END IF;
  UPDATE public.calc_estimates SET state = 'abandoned', revision = revision + 1, updated_at = now() WHERE id = p_id;
  RETURN true;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Reads
-- ---------------------------------------------------------------------------------------------

-- The company's industries for the template order (D17, 3.1): the owner-chosen list (public.company_industries, 1370
-- on feat/onboarding-industry) when that table exists and the company has rows; else the staff-set company_sectors
-- through the fixed fallback table (no primary). The table is read with a constant statement (no user text) so this
-- file works before and after 1370 is merged; it never writes either table.
CREATE FUNCTION app._calc_company_industries(OUT industries text[], OUT primary_industry text, OUT via text)
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  n integer;
BEGIN
  IF to_regclass('public.company_industries') IS NOT NULL THEN
    EXECUTE 'SELECT array_agg(industry ORDER BY is_primary DESC, industry) FILTER (WHERE industry <> ''autre''),
                    max(industry) FILTER (WHERE is_primary AND industry <> ''autre''), count(*)::integer
               FROM public.company_industries WHERE company_id = $1'
      INTO industries, primary_industry, n USING c;
    -- any choice on file wins over the sectors; a company that chose only 'autre' matches nothing and sees everything (3.1)
    IF n > 0 THEN
      via := 'industries';
      RETURN;
    END IF;
  END IF;
  SELECT array_agg(DISTINCT m.industry) INTO industries
    FROM public.company_sectors s
    CROSS JOIN LATERAL unnest(CASE s.sector
      WHEN 'btp' THEN ARRAY['btp_gros_oeuvre', 'btp_second_oeuvre']
      WHEN 'amenagement' THEN ARRAY['btp_second_oeuvre', 'peinture', 'menuiserie']
      WHEN 'negoce' THEN ARRAY['negoce_distribution', 'commerce_detail']
      WHEN 'fabrication' THEN ARRAY['atelier_fabrication', 'charpente_metallique'] END) AS m(industry)
   WHERE s.company_id = c;
  primary_industry := NULL;
  via := CASE WHEN industries IS NULL THEN 'none' ELSE 'sectors' END;
END $$;

CREATE FUNCTION app._calc_template_cards() RETURNS jsonb
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
DECLARE
  ci record;
BEGIN
  SELECT * INTO ci FROM app._calc_company_industries() x;
  RETURN coalesce((
    SELECT jsonb_agg(card ORDER BY rk, nm)
      FROM (SELECT jsonb_build_object('id', t.id, 'key', t.key, 'version', t.version,
                     'name', jsonb_build_object('fr', t.name_fr, 'ar', t.name_ar),
                     'description', CASE WHEN t.body ? 'description' THEN t.body -> 'description' END,
                     'picture', t.picture, 'industries', to_jsonb(t.industries), 'shipped', t.company_id IS NULL,
                     'rank', CASE WHEN t.key = 'libre' AND t.company_id IS NULL THEN 'free'
                                  WHEN t.company_id IS NOT NULL THEN 'own'
                                  WHEN ci.primary_industry IS NOT NULL AND ci.primary_industry = ANY (t.industries) THEN 'primary'
                                  WHEN t.industries && coalesce(ci.industries, '{}') THEN 'industry'
                                  WHEN 'commun' = ANY (t.industries) THEN 'commun'
                                  ELSE 'other' END) AS card,
                   CASE WHEN t.key = 'libre' AND t.company_id IS NULL THEN 1
                        WHEN t.company_id IS NOT NULL THEN 2
                        WHEN ci.primary_industry IS NOT NULL AND ci.primary_industry = ANY (t.industries) THEN 3
                        WHEN t.industries && coalesce(ci.industries, '{}') THEN 4
                        WHEN 'commun' = ANY (t.industries) THEN 5
                        ELSE 6 END AS rk,
                   t.name_fr AS nm
              FROM public.calc_templates t
             WHERE t.active AND (t.company_id IS NULL OR t.company_id = app.current_company_id())
               AND t.version = (SELECT max(t2.version) FROM public.calc_templates t2
                                 WHERE t2.key = t.key AND t2.company_id IS NOT DISTINCT FROM t.company_id AND t2.active)) z), '[]'::jsonb);
END $$;

CREATE FUNCTION app._calc_card(e public.calc_estimates, p_money boolean) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT jsonb_build_object('id', e.id, 'rootId', e.root_id, 'version', e.version, 'title', e.title, 'customerId', e.customer_id,
           'customerName', (SELECT k.name FROM public.customers k WHERE k.company_id = e.company_id AND k.id = e.customer_id),
           'templateKey', e.template_key, 'picture', e.picture,
           'status', app._calc_status(e.state, q.status::text), 'frozen', e.frozen_at IS NOT NULL, 'quoteId', q.id,
           'priceCentimes', CASE WHEN p_money THEN coalesce(q.ht_centimes, e.price_centimes) END,
           'updatedAt', e.updated_at)
    FROM (SELECT 1) one
    LEFT JOIN public.calc_quote_links k ON k.estimate_id = e.id AND k.detached_at IS NULL
    LEFT JOIN public.quotes q ON q.company_id = e.company_id AND q.id = k.quote_id
$$;

CREATE FUNCTION app.calc_list(p_status text, p_all_versions boolean, p_limit integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  v_money boolean;
BEGIN
  PERFORM app._calc_require('calc.use');
  v_money := app._calc_can_price();
  RETURN coalesce((
    SELECT jsonb_agg(card ORDER BY upd DESC)
      FROM (SELECT app._calc_card(e, v_money) AS card, e.updated_at AS upd
              FROM public.calc_estimates e
             WHERE e.company_id = app.current_company_id()
               AND (p_all_versions OR e.version = (SELECT max(e2.version) FROM public.calc_estimates e2
                                                    WHERE e2.company_id = e.company_id AND e2.root_id = e.root_id))
             ORDER BY e.updated_at DESC
             LIMIT 500) z
     WHERE p_status IS NULL OR z.card ->> 'status' = p_status
     LIMIT greatest(1, least(coalesce(p_limit, 100), 200))), '[]'::jsonb);
END $$;

CREATE FUNCTION app.calc_home() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  ci record;
BEGIN
  PERFORM app._calc_require('calc.use');
  SELECT * INTO ci FROM app._calc_company_industries() x;
  RETURN jsonb_build_object('templates', app._calc_template_cards(), 'recent', app.calc_list(NULL, false, 12), 'orderedBy', ci.via);
END $$;

CREATE FUNCTION app.calc_templates_list() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._calc_require('calc.use');
  RETURN app._calc_template_cards();
END $$;

-- calc.use. One calculation. Every money field is NULL without calc.price.
CREATE FUNCTION app.calc_get(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  e public.calc_estimates%ROWTYPE;
  m boolean;
  qt public.quotes%ROWTYPE;
  v_open integer;
BEGIN
  PERFORM app._calc_require('calc.use');
  SELECT * INTO e FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  m := app._calc_can_price();
  SELECT q.* INTO qt FROM public.calc_quote_links k JOIN public.quotes q ON q.company_id = k.company_id AND q.id = k.quote_id
   WHERE k.estimate_id = e.id AND k.detached_at IS NULL;
  SELECT count(*) INTO v_open FROM public.calc_quote_links k JOIN public.calc_estimates o ON o.id = k.estimate_id
    JOIN public.quotes q ON q.company_id = k.company_id AND q.id = k.quote_id
   WHERE o.company_id = c AND o.root_id = e.root_id AND o.id <> e.id AND k.detached_at IS NULL AND q.status::text IN ('draft', 'sent');
  RETURN jsonb_build_object(
    'id', e.id, 'rootId', e.root_id, 'version', e.version, 'revision', e.revision, 'title', e.title,
    'customerId', e.customer_id,
    'customerName', (SELECT k.name FROM public.customers k WHERE k.company_id = c AND k.id = e.customer_id),
    'templateKey', e.template_key, 'templateVersion', e.template_version, 'picture', e.picture, 'origin', e.origin,
    'state', e.state, 'status', app._calc_status(e.state, qt.status::text), 'frozen', e.frozen_at IS NOT NULL, 'frozenAt', e.frozen_at,
    'quoteId', qt.id, 'quoteStatus', qt.status::text,
    'quoteNumber', CASE WHEN qt.number IS NOT NULL THEN 'DV-' || qt.year || '-' || lpad(qt.number::text, 4, '0') END,
    'openQuotes', v_open,
    -- the calculation changed after its quote was last written (Fable M5)
    'quoteOutOfDate', coalesce((SELECT k.synced_revision < e.revision - 1 FROM public.calc_quote_links k
                                 WHERE k.estimate_id = e.id AND k.detached_at IS NULL), false),
    'openQuoteIds', coalesce((SELECT jsonb_agg(q.id ORDER BY q.created_at) FROM public.calc_quote_links k
                               JOIN public.calc_estimates o ON o.id = k.estimate_id
                               JOIN public.quotes q ON q.company_id = k.company_id AND q.id = k.quote_id
                              WHERE o.company_id = c AND o.root_id = e.root_id AND o.id <> e.id AND k.detached_at IS NULL
                                AND q.status::text IN ('draft', 'sent')), '[]'::jsonb),
    'pricingMode', e.pricing_mode, 'discountBp', CASE WHEN m THEN e.discount_bp END, 'priceRounding', e.price_rounding, 'vatRateBp', e.vat_rate_bp,
    'customerMode', e.customer_mode, 'customerLabel', e.customer_label, 'customerUnit', e.customer_unit,
    'customerQtyFrom', e.customer_qty_from, 'keyUnit', e.key_unit, 'rateKeys', to_jsonb(e.rate_keys),
    'variables', coalesce((SELECT jsonb_agg(jsonb_build_object('key', v.key, 'labelFr', v.label_fr, 'labelAr', v.label_ar, 'unit', v.unit,
                             'value', CASE WHEN v.value IS NULL THEN NULL ELSE trim_scale(v.value)::text END, 'position', v.position) ORDER BY v.position)
                             FROM public.calc_variables v WHERE v.estimate_id = e.id), '[]'::jsonb),
    'groups', coalesce((SELECT jsonb_agg(jsonb_build_object('id', g.id, 'position', g.position, 'title', g.title) ORDER BY g.position)
                          FROM public.calc_groups g WHERE g.estimate_id = e.id), '[]'::jsonb),
    'sections', coalesce((SELECT jsonb_agg(jsonb_build_object(
                  'id', s.id, 'groupId', s.group_id, 'position', s.position, 'title', s.title, 'mode', s.mode, 'priceNo', s.price_no,
                  'unit', s.unit, 'qty', s.qty::text, 'customerMode', s.customer_mode, 'customerUnit', s.customer_unit,
                  'customerQtyFrom', s.customer_qty_from, 'vatRateBp', s.vat_rate_bp,
                  'rateBp', CASE WHEN m THEN s.rate_bp END, 'unitCostCentimes', CASE WHEN m THEN s.unit_cost_centimes END,
                  'costCentimes', CASE WHEN m THEN s.cost_centimes END, 'unitPriceCentimes', CASE WHEN m THEN s.unit_price_centimes END,
                  'priceCentimes', CASE WHEN m THEN s.price_centimes END) ORDER BY s.position)
                  FROM public.calc_sections s WHERE s.estimate_id = e.id), '[]'::jsonb),
    'lines', coalesce((SELECT jsonb_agg(jsonb_build_object(
                  'id', l.id, 'sectionId', l.section_id, 'position', l.position, 'kind', l.kind, 'costCategory', l.cost_category,
                  'label', l.label, 'unit', l.unit, 'itemId', l.item_id,
                  'itemName', (SELECT i.name FROM public.items i WHERE i.company_id = c AND i.id = l.item_id),
                  'libraryRowId', l.library_row_id,
                  'libraryRowCode', (SELECT r.code FROM public.calc_library_rows r WHERE r.id = l.library_row_id),
                  'rateId', l.rate_id, 'rateKey', l.rate_key,
                  'libraryKey', (SELECT lib.key FROM public.calc_library_rows r JOIN public.calc_libraries lib ON lib.id = r.library_id
                                  WHERE r.id = l.library_row_id),
                  'inputs', l.inputs, 'inputLabels', l.input_labels, 'refValues', l.ref_values,
                  'qtyTyped', l.qty_typed::text, 'qtyFormula', l.qty_formula, 'qtyOrigin', l.qty_origin, 'wasteBp', l.waste_bp,
                  'step', l.step::text, 'publishes', l.publishes, 'publishesBasis', l.publishes_basis, 'percentBase', l.percent_base,
                  'qtyNet', l.qty_net::text, 'qty', l.qty::text,
                  'state', CASE WHEN l.error_code IS NOT NULL THEN 'error' WHEN l.kind = 'percent' THEN 'none'
                                WHEN coalesce(l.qty, 0) = 0 THEN 'inactive' ELSE 'active' END,
                  'errorCode', l.error_code, 'errorDetail', l.error_detail,
                  'costMissing', l.error_code IS NULL AND ((l.kind = 'percent' AND l.percent_bp IS NULL)
                                 OR (l.kind <> 'percent' AND coalesce(l.qty, 0) > 0 AND l.unit_cost_centimes IS NULL)),
                  'unitCostCentimes', CASE WHEN m THEN l.unit_cost_centimes END, 'costBasis', CASE WHEN m THEN l.cost_basis END,
                  'costSource', CASE WHEN m THEN l.cost_source END, 'costSourceAt', CASE WHEN m THEN l.cost_source_at END,
                  'costSourceRef', CASE WHEN m THEN l.cost_source_ref END, 'percentBp', CASE WHEN m THEN l.percent_bp END,
                  'rateBp', CASE WHEN m THEN l.rate_bp END, 'costCentimes', CASE WHEN m THEN l.cost_centimes END,
                  'priceCentimes', CASE WHEN m THEN l.price_centimes END) ORDER BY s.position, l.position)
                  FROM public.calc_lines l JOIN public.calc_sections s ON s.id = l.section_id WHERE l.estimate_id = e.id), '[]'::jsonb),
    'published', coalesce((SELECT jsonb_object_agg(z.publishes, trim_scale(z.total)::text) FROM (
                  SELECT l.publishes, sum(CASE WHEN l.publishes_basis = 'gross' THEN l.qty ELSE l.qty_net END) AS total
                    FROM public.calc_lines l WHERE l.estimate_id = e.id AND l.publishes IS NOT NULL AND l.error_code IS NULL
                   GROUP BY l.publishes) z), '{}'::jsonb),
    'linesToFix', (SELECT count(*) FROM public.calc_lines l WHERE l.estimate_id = e.id AND l.error_code IS NOT NULL),
    'costsMissing', (SELECT count(*) FROM public.calc_lines l WHERE l.estimate_id = e.id AND l.error_code IS NULL
                       AND ((l.kind = 'percent' AND l.percent_bp IS NULL) OR (l.kind <> 'percent' AND coalesce(l.qty, 0) > 0 AND l.unit_cost_centimes IS NULL))),
    'canPrice', m,
    'rateBp', CASE WHEN m THEN e.rate_bp END, 'targetHtCentimes', CASE WHEN m THEN e.target_ht_centimes END,
    'costCentimes', CASE WHEN m THEN e.cost_centimes END, 'priceCentimes', CASE WHEN m THEN e.price_centimes END,
    'minMarginBp', CASE WHEN m THEN app.calc_min_margin_bp() END,
    'minJobPriceCentimes', CASE WHEN m THEN (SELECT s.min_job_price_centimes FROM public.calc_settings s WHERE s.company_id = c) END,
    'quoteHtCentimes', CASE WHEN m THEN qt.ht_centimes END);
END $$;

-- calc.use. The calculation of a Ventes quote (« Ouvrir le calcul »).
CREATE FUNCTION app.calc_for_quote(p_quote uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  r record;
BEGIN
  PERFORM app._calc_require('calc.use');
  SELECT e.id, e.frozen_at, k.synced_revision < e.revision - 1 AS stale INTO r
    FROM public.calc_quote_links k JOIN public.calc_estimates e ON e.id = k.estimate_id
   WHERE k.company_id = app.current_company_id() AND k.quote_id = p_quote AND k.detached_at IS NULL;
  RETURN jsonb_build_object('estimateId', r.id, 'frozen', coalesce(r.frozen_at IS NOT NULL, false), 'outOfDate', coalesce(r.stale, false));
END $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Ownership and privileges
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._calc_wall()', 'app._calc_require(text)', 'app._calc_can_price()', 'app._price_from_cost(bigint, integer)',
    'app._calc_price(bigint, text, integer)', 'app._calc_gross(numeric, integer, numeric)', 'app.calc_min_margin_bp()',
    'app._calc_dec(jsonb, text)', 'app._calc_status(text, text)', 'app._calc_for_write(uuid, integer)', 'app._calc_bump(uuid)',
    'app._calc_unit_factor(uuid, text)', 'app._calc_item_cost(uuid, text)', 'app._calc_default_cost(public.calc_lines)', 'app._calc_current_rate(text)',
    'app._calc_recompute(uuid)', 'app._calc_formula_doc(uuid)', 'app.calc_formula_doc(uuid)', 'app.calc_library_values(uuid[])',
    'app._calc_apply_patch(uuid, jsonb, jsonb, boolean)', 'app.calc_save(uuid, integer, jsonb, jsonb)',
    'app.calc_template_for_create(text)', 'app.calc_quote_copy_source(uuid)', 'app.calc_create(uuid, jsonb, jsonb, jsonb)',
    'app.calc_costs_set(uuid, integer, jsonb)', 'app._calc_convert_rate(integer, text)', 'app._calc_rate_ok(integer, text)',
    'app.calc_price_set(uuid, integer, jsonb)', 'app.calc_abandon(uuid, integer)', 'app._calc_company_industries()',
    'app.calc_apply_rates(uuid, integer)',
    'app._calc_template_cards()', 'app._calc_card(public.calc_estimates, boolean)', 'app.calc_list(text, boolean, integer)',
    'app.calc_home()', 'app.calc_templates_list()', 'app.calc_get(uuid)', 'app.calc_for_quote(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.calc_min_margin_bp()', 'app.calc_formula_doc(uuid)', 'app.calc_library_values(uuid[])', 'app.calc_save(uuid, integer, jsonb, jsonb)',
    'app.calc_template_for_create(text)', 'app.calc_quote_copy_source(uuid)', 'app.calc_create(uuid, jsonb, jsonb, jsonb)',
    'app.calc_costs_set(uuid, integer, jsonb)', 'app.calc_price_set(uuid, integer, jsonb)', 'app.calc_abandon(uuid, integer)',
    'app.calc_apply_rates(uuid, integer)', 'app.calc_list(text, boolean, integer)', 'app.calc_home()', 'app.calc_templates_list()', 'app.calc_get(uuid)',
    'app.calc_for_quote(uuid)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END $$;

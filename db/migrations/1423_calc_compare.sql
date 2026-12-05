-- 1423: Calculateur de devis, phase 2e: version compare, « Et si… » (what-if), the reason of a new version, the
-- « Aléas / risque » cost category (architecture v2 section 5 versions; research 2026-12-05 addendum: version compare with
-- per-category deltas and a reason, what-if scenarios shown without saving, a labelled risk line, a fixed surcharge order).
-- REVIEW STOP: MONEY - Fable review.
--
-- No second money formula. Every figure comes from the engine that is already there (app._calc_recompute, 1402):
--   * a version compare READS the amounts the engine stored on both versions; nothing is recomputed;
--   * « Et si… » makes a throw-away copy of the calculation with THE copy code of « Nouvelle version » (app._calc_copy,
--     below), applies the temporary % changes to the copy through THE money write of the editor (app.calc_costs_set),
--     reads the amounts the engine stored on the copy, and rolls the whole sub-transaction back (the pattern of
--     app.calc_quote_preview, 1403). Nothing is written: no row, no audit line, no revision bump on the original, and it
--     works on a frozen calculation. « Créer une version avec ces changements » (app.calc_whatif_version) runs the same
--     copy and the same money write for real, so a saved version equals what the screen showed, to the centime.
--
-- What a % change touches (« acier +10 % », « main-d'œuvre +5 % »): per cost category, every active line of that category
-- that has a unit cost (new unit cost = round(unit cost x (10000 + pct) / 10000), a whole centime per unit like any typed
-- cost, same rule as the editor), and every percent line of that category (new percent = round(bp x (10000 + pct) / 10000)).
-- Quantities, margins and the customer view never change. A percent line placed after the changed lines follows them on
-- its own (frais généraux, aléas: their base moved), which is the fixed order of the surcharges: pertes (quantity) ->
-- frais généraux -> aléas / risque -> marge -> arrondi.
--
-- Matching sections and lines between two versions: « Nouvelle version » now records on every section and line the row
-- it was copied from (origin_id, kept from the first version: lineage = coalesce(origin_id, id)), so a renamed or moved
-- row is still the same row. Sections that share no lineage fall back to the same title (versions made before this
-- file); anything else is « ajouté » / « supprimé ».
--
-- Category attribution. Cost and price by category: in a 'lines' section each line's own stored amounts; in a 'per_unit'
-- section the section's stored cost and price are split across the categories of its unit lines in proportion to their
-- unit cost (largest remainder, ties by category name), so the categories add up to the calculation to the centime.

-- ---------------------------------------------------------------------------------------------
-- 1. Columns: reason of a version, lineage of a row
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.calc_estimates
  ADD COLUMN revise_reason text CHECK (revise_reason IS NULL OR (btrim(revise_reason) <> '' AND length(revise_reason) <= 300));
ALTER TABLE public.calc_sections ADD COLUMN origin_id uuid;
ALTER TABLE public.calc_lines ADD COLUMN origin_id uuid;

-- ---------------------------------------------------------------------------------------------
-- 2. The « Aléas / risque » cost category (a percent line kind with its own category)
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  v_name text;
BEGIN
  SELECT c.conname INTO v_name FROM pg_constraint c
   WHERE c.conrelid = 'public.calc_lines'::regclass AND c.contype = 'c'
     AND pg_get_constraintdef(c.oid) LIKE '%cost_category%' AND pg_get_constraintdef(c.oid) LIKE '%equipment%';
  IF v_name IS NULL THEN
    RAISE EXCEPTION 'calc_lines cost_category check not found';
  END IF;
  EXECUTE format('ALTER TABLE public.calc_lines DROP CONSTRAINT %I', v_name);
  ALTER TABLE public.calc_lines ADD CONSTRAINT calc_lines_cost_category_check
    CHECK (cost_category IN ('material', 'labour', 'subcontract', 'equipment', 'transport', 'overhead', 'risk', 'other'));
END $$;

-- The line writer validates the category inline: restated in full from its latest definition (1402:398-691, the only
-- one: 1403-1409 do not touch it), with the one new word 'risk' in the category list. Owner and grants are kept by
-- CREATE OR REPLACE. Whoever restates it later starts from THIS body.
CREATE OR REPLACE FUNCTION app._calc_apply_patch(p_id uuid, p_patch jsonb, p_quantities jsonb, p_internal boolean) RETURNS void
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
         OR v_cat NOT IN ('material', 'labour', 'subcontract', 'equipment', 'transport', 'overhead', 'risk', 'other') THEN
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

-- ---------------------------------------------------------------------------------------------
-- 3. One copy code: « Nouvelle version » and « Et si… » both use it
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._calc_copy(p_id uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  e public.calc_estimates%ROWTYPE;
  v_id uuid;
  v_map jsonb;
BEGIN
  SELECT * INTO e FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  -- serialise versions of the same job
  PERFORM 1 FROM public.calc_estimates x WHERE x.company_id = c AND x.id = e.root_id FOR UPDATE;
  IF (SELECT max(x.version) FROM public.calc_estimates x WHERE x.company_id = c AND x.root_id = e.root_id) >= 999 THEN
    RAISE EXCEPTION 'too_many';
  END IF;
  v_id := gen_random_uuid();
  INSERT INTO public.calc_estimates (id, company_id, root_id, version, title, customer_id, template_key, template_version, picture,
         origin, pricing_mode, discount_bp, price_rounding, vat_rate_bp, customer_mode, customer_label, customer_unit,
         customer_qty_from, key_unit, rate_keys, rate_bp, target_ht_centimes, created_by, revise_reason)
  SELECT v_id, c, e.root_id, (SELECT max(x.version) FROM public.calc_estimates x WHERE x.company_id = c AND x.root_id = e.root_id) + 1,
         e.title, e.customer_id, e.template_key, e.template_version, e.picture, e.origin, e.pricing_mode, e.discount_bp,
         e.price_rounding, e.vat_rate_bp, e.customer_mode, e.customer_label, e.customer_unit, e.customer_qty_from, e.key_unit,
         e.rate_keys, e.rate_bp, e.target_ht_centimes, app.current_user_id(), nullif(btrim(p_reason), '');
  INSERT INTO public.calc_variables (company_id, estimate_id, key, label_fr, label_ar, unit, value, position)
  SELECT c, v_id, v.key, v.label_fr, v.label_ar, v.unit, v.value, v.position FROM public.calc_variables v WHERE v.estimate_id = p_id;
  -- new ids for every group, section and line (old id -> new id)
  v_map := coalesce((SELECT jsonb_object_agg(x.id::text, gen_random_uuid()) FROM (
             SELECT g.id FROM public.calc_groups g WHERE g.estimate_id = p_id
             UNION ALL SELECT s.id FROM public.calc_sections s WHERE s.estimate_id = p_id
             UNION ALL SELECT l.id FROM public.calc_lines l WHERE l.estimate_id = p_id) x), '{}'::jsonb);
  INSERT INTO public.calc_groups (id, company_id, estimate_id, position, title)
  SELECT (v_map ->> g.id::text)::uuid, c, v_id, g.position, g.title FROM public.calc_groups g WHERE g.estimate_id = p_id;
  INSERT INTO public.calc_sections (id, company_id, estimate_id, group_id, position, title, mode, price_no, unit, qty, customer_mode,
         customer_unit, customer_qty_from, vat_rate_bp, rate_bp, origin_id)
  SELECT (v_map ->> s.id::text)::uuid, c, v_id, (v_map ->> s.group_id::text)::uuid, s.position, s.title, s.mode, s.price_no, s.unit, s.qty,
         s.customer_mode, s.customer_unit, s.customer_qty_from, s.vat_rate_bp, s.rate_bp, coalesce(s.origin_id, s.id)
    FROM public.calc_sections s WHERE s.estimate_id = p_id;
  INSERT INTO public.calc_lines (id, company_id, estimate_id, section_id, position, kind, cost_category, label, unit, item_id,
         library_row_id, rate_id, rate_key, inputs, input_labels, ref_values, qty_typed, qty_formula, qty_origin, waste_bp, step, publishes,
         publishes_basis, percent_base, qty_net, qty, error_code, error_detail, unit_cost_centimes, cost_basis, cost_source,
         cost_source_at, cost_source_ref, percent_bp, rate_bp, origin_id)
  SELECT (v_map ->> l.id::text)::uuid, c, v_id, (v_map ->> l.section_id::text)::uuid, l.position, l.kind, l.cost_category, l.label, l.unit,
         l.item_id, l.library_row_id, l.rate_id, l.rate_key, l.inputs, l.input_labels, l.ref_values, l.qty_typed, l.qty_formula, l.qty_origin,
         l.waste_bp, l.step, l.publishes, l.publishes_basis, l.percent_base, l.qty_net, l.qty, l.error_code, l.error_detail,
         l.unit_cost_centimes, l.cost_basis, l.cost_source, l.cost_source_at, l.cost_source_ref, l.percent_bp, l.rate_bp,
         coalesce(l.origin_id, l.id)
    FROM public.calc_lines l WHERE l.estimate_id = p_id;
  PERFORM app._calc_recompute(v_id);
  RETURN v_id;
END $$;

-- « Nouvelle version » with the reason it was made (optional, 300 characters). The old quote is never touched.
DROP FUNCTION app.calc_revise(uuid, uuid);
CREATE FUNCTION app.calc_revise(p_event uuid, p_id uuid, p_reason text DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  v_id uuid;
  h text;
BEGIN
  PERFORM app._calc_require('calc.use');
  IF p_reason IS NOT NULL AND length(btrim(p_reason)) > 300 THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  h := md5(p_id::text || '|' || coalesce(btrim(p_reason), ''));
  v_id := app._event_begin(p_event, 'calc_revise', h);
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;
  v_id := app._calc_copy(p_id, p_reason);
  RETURN app._event_end(p_event, 'calc_revise', h, v_id);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Reading two calculations side by side (amounts the engine stored; nothing recomputed)
-- ---------------------------------------------------------------------------------------------

-- 'per_unit' sections: the section's stored cost and price split across the categories of its unit lines.
CREATE FUNCTION app._calc_alloc_per_unit(p_id uuid) RETURNS TABLE (section_id uuid, category text, cost bigint, price bigint)
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  WITH w AS (
    SELECT s.id AS sid, l.cost_category AS cat, sum(coalesce(l.cost_centimes, 0))::numeric AS wt,
           coalesce(s.cost_centimes, 0)::numeric AS cost, coalesce(s.price_centimes, 0)::numeric AS price
      FROM public.calc_sections s JOIN public.calc_lines l ON l.section_id = s.id
     WHERE s.estimate_id = p_id AND s.mode = 'per_unit'
     GROUP BY s.id, l.cost_category, s.cost_centimes, s.price_centimes
  ), t AS (
    SELECT sid, sum(wt) AS tw FROM w GROUP BY sid
  ), x AS (
    -- share of each category = its weight / the total weight; with no weight at all the first category takes everything
    SELECT w.sid, w.cat, w.cost, w.price,
           CASE WHEN t.tw > 0 THEN w.wt WHEN row_number() OVER (PARTITION BY w.sid ORDER BY w.cat) = 1 THEN 1 ELSE 0 END AS num,
           CASE WHEN t.tw > 0 THEN t.tw ELSE 1 END AS den
      FROM w JOIN t ON t.sid = w.sid
  ), y AS (
    SELECT x.sid, x.cat, mod(x.cost * x.num, x.den) AS rc, (x.cost * x.num - mod(x.cost * x.num, x.den)) / x.den AS fc,
           mod(x.price * x.num, x.den) AS rp, (x.price * x.num - mod(x.price * x.num, x.den)) / x.den AS fp,
           x.cost, x.price
      FROM x
  ), z AS (
    SELECT y.sid, y.cat, y.fc, y.fp,
           y.cost - sum(y.fc) OVER (PARTITION BY y.sid) AS extra_c,
           y.price - sum(y.fp) OVER (PARTITION BY y.sid) AS extra_p,
           row_number() OVER (PARTITION BY y.sid ORDER BY y.rc DESC, y.cat) AS rank_c,
           row_number() OVER (PARTITION BY y.sid ORDER BY y.rp DESC, y.cat) AS rank_p
      FROM y
  )
  SELECT z.sid, z.cat,
         (z.fc + CASE WHEN z.rank_c <= z.extra_c THEN 1 ELSE 0 END)::bigint,
         (z.fp + CASE WHEN z.rank_p <= z.extra_p THEN 1 ELSE 0 END)::bigint
    FROM z
$$;

-- Stored cost and price by section and category (adds up to the calculation).
CREATE FUNCTION app._calc_cat_rows(p_id uuid) RETURNS TABLE (section_id uuid, category text, cost bigint, price bigint)
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT l.section_id, l.cost_category, coalesce(sum(l.cost_centimes), 0)::bigint, coalesce(sum(l.price_centimes), 0)::bigint
    FROM public.calc_lines l JOIN public.calc_sections s ON s.id = l.section_id
   WHERE l.estimate_id = p_id AND s.mode = 'lines'
   GROUP BY l.section_id, l.cost_category
  UNION ALL
  SELECT a.section_id, a.category, a.cost, a.price FROM app._calc_alloc_per_unit(p_id) a
$$;

-- The header and totals of one calculation (stored amounts).
CREATE FUNCTION app._calc_side(p_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT jsonb_build_object(
    'id', e.id, 'version', e.version, 'title', e.title, 'reason', e.revise_reason,
    'status', app._calc_status(e.state, q.status::text), 'frozen', e.frozen_at IS NOT NULL, 'createdAt', e.created_at,
    'quoteNumber', CASE WHEN q.number IS NOT NULL THEN 'DV-' || q.year || '-' || lpad(q.number::text, 4, '0') END,
    'pricingMode', e.pricing_mode, 'rateBp', e.rate_bp,
    'costCentimes', coalesce(e.cost_centimes, 0), 'priceCentimes', coalesce(e.price_centimes, 0),
    'marginCentimes', coalesce(e.price_centimes, 0) - coalesce(e.cost_centimes, 0),
    'marginBp', CASE WHEN coalesce(e.price_centimes, 0) > 0
                     THEN round((e.price_centimes - coalesce(e.cost_centimes, 0))::numeric * 10000 / e.price_centimes)::integer END,
    'markupBp', CASE WHEN coalesce(e.cost_centimes, 0) > 0
                     THEN round((coalesce(e.price_centimes, 0) - e.cost_centimes)::numeric * 10000 / e.cost_centimes)::integer END,
    'costsMissing', (SELECT count(*) FROM public.calc_lines l WHERE l.estimate_id = e.id AND l.error_code IS NULL
                       AND ((l.kind = 'percent' AND l.percent_bp IS NULL)
                            OR (l.kind <> 'percent' AND coalesce(l.qty, 0) > 0 AND l.unit_cost_centimes IS NULL))),
    'quoteHtCentimes', q.ht_centimes)
    FROM public.calc_estimates e
    LEFT JOIN public.calc_quote_links k ON k.estimate_id = e.id AND k.detached_at IS NULL
    LEFT JOIN public.quotes q ON q.company_id = e.company_id AND q.id = k.quote_id
   WHERE e.id = p_id
$$;

-- A against B: totals, categories, sections, changed lines. Deltas are B minus A.
CREATE FUNCTION app._calc_diff(p_a uuid, p_b uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
DECLARE
  v_a jsonb := app._calc_side(p_a);
  v_b jsonb := app._calc_side(p_b);
  v_cats jsonb;
  v_secs jsonb;
  v_lines jsonb;
  v_total_lines integer;
BEGIN
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'category', z.c,
           'a', jsonb_build_object('costCentimes', z.ac, 'priceCentimes', z.ap, 'marginCentimes', z.ap - z.ac),
           'b', jsonb_build_object('costCentimes', z.bc, 'priceCentimes', z.bp, 'marginCentimes', z.bp - z.bc),
           'delta', jsonb_build_object('costCentimes', z.bc - z.ac, 'priceCentimes', z.bp - z.ap,
                                       'marginCentimes', (z.bp - z.bc) - (z.ap - z.ac))) ORDER BY z.ord), '[]'::jsonb)
    INTO v_cats
    FROM (SELECT k.c, k.ord, coalesce(a.cost, 0) AS ac, coalesce(a.price, 0) AS ap, coalesce(b.cost, 0) AS bc, coalesce(b.price, 0) AS bp
            FROM unnest(ARRAY['material', 'labour', 'subcontract', 'equipment', 'transport', 'overhead', 'risk', 'other']) WITH ORDINALITY k (c, ord)
            LEFT JOIN (SELECT r.category, sum(r.cost) AS cost, sum(r.price) AS price FROM app._calc_cat_rows(p_a) r GROUP BY r.category) a ON a.category = k.c
            LEFT JOIN (SELECT r.category, sum(r.cost) AS cost, sum(r.price) AS price FROM app._calc_cat_rows(p_b) r GROUP BY r.category) b ON b.category = k.c) z
   WHERE z.ac <> 0 OR z.bc <> 0 OR z.ap <> 0 OR z.bp <> 0;

  WITH sa AS (
    SELECT s.id, coalesce(s.origin_id, s.id) AS lin, s.title, s.position, coalesce(s.cost_centimes, 0) AS cost, coalesce(s.price_centimes, 0) AS price
      FROM public.calc_sections s WHERE s.estimate_id = p_a
  ), sb AS (
    SELECT s.id, coalesce(s.origin_id, s.id) AS lin, s.title, s.position, coalesce(s.cost_centimes, 0) AS cost, coalesce(s.price_centimes, 0) AS price
      FROM public.calc_sections s WHERE s.estimate_id = p_b
  ), m1 AS (
    SELECT sa.id AS aid, sb.id AS bid FROM sa JOIN sb ON sb.lin = sa.lin
  ), ra AS (
    SELECT sa.id, lower(sa.title) AS lt, row_number() OVER (PARTITION BY lower(sa.title) ORDER BY sa.position) AS rn
      FROM sa WHERE sa.id NOT IN (SELECT aid FROM m1)
  ), rb AS (
    SELECT sb.id, lower(sb.title) AS lt, row_number() OVER (PARTITION BY lower(sb.title) ORDER BY sb.position) AS rn
      FROM sb WHERE sb.id NOT IN (SELECT bid FROM m1)
  ), m AS (
    SELECT aid, bid FROM m1
    UNION ALL
    SELECT ra.id, rb.id FROM ra JOIN rb ON rb.lt = ra.lt AND rb.rn = ra.rn
  ), j AS (
    SELECT sa.id AS aid, sa.title AS atitle, sa.position AS apos, sa.cost AS acost, sa.price AS aprice,
           sb.id AS bid, sb.title AS btitle, sb.position AS bpos, sb.cost AS bcost, sb.price AS bprice
      FROM sa FULL JOIN m ON m.aid = sa.id FULL JOIN sb ON sb.id = m.bid
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'title', coalesce(j.btitle, j.atitle),
           'titleBefore', CASE WHEN j.aid IS NOT NULL AND j.bid IS NOT NULL AND j.atitle <> j.btitle THEN j.atitle END,
           'status', CASE WHEN j.aid IS NULL THEN 'added' WHEN j.bid IS NULL THEN 'removed'
                          WHEN j.acost <> j.bcost OR j.aprice <> j.bprice THEN 'changed' ELSE 'same' END,
           'a', CASE WHEN j.aid IS NULL THEN NULL
                     ELSE jsonb_build_object('costCentimes', j.acost, 'priceCentimes', j.aprice, 'marginCentimes', j.aprice - j.acost) END,
           'b', CASE WHEN j.bid IS NULL THEN NULL
                     ELSE jsonb_build_object('costCentimes', j.bcost, 'priceCentimes', j.bprice, 'marginCentimes', j.bprice - j.bcost) END,
           'delta', jsonb_build_object('costCentimes', coalesce(j.bcost, 0) - coalesce(j.acost, 0),
                                       'priceCentimes', coalesce(j.bprice, 0) - coalesce(j.aprice, 0),
                                       'marginCentimes', (coalesce(j.bprice, 0) - coalesce(j.bcost, 0)) - (coalesce(j.aprice, 0) - coalesce(j.acost, 0))))
           ORDER BY coalesce(j.bpos, j.apos), j.apos), '[]'::jsonb)
    INTO v_secs FROM j;

  WITH la AS (
    SELECT l.id, coalesce(l.origin_id, l.id) AS lin, l.label, l.kind, l.cost_category AS cat, l.qty, l.unit_cost_centimes AS uc,
           l.percent_bp AS pbp, l.cost_centimes AS cost, s.title AS stitle, s.mode = 'per_unit' AS pu
      FROM public.calc_lines l JOIN public.calc_sections s ON s.id = l.section_id WHERE l.estimate_id = p_a
  ), lb AS (
    SELECT l.id, coalesce(l.origin_id, l.id) AS lin, l.label, l.kind, l.cost_category AS cat, l.qty, l.unit_cost_centimes AS uc,
           l.percent_bp AS pbp, l.cost_centimes AS cost, s.title AS stitle, s.mode = 'per_unit' AS pu
      FROM public.calc_lines l JOIN public.calc_sections s ON s.id = l.section_id WHERE l.estimate_id = p_b
  ), j AS (
    SELECT la.id AS aid, la.label AS alabel, la.cat AS acat, la.qty AS aqty, la.uc AS auc, la.pbp AS apbp, la.cost AS acost,
           lb.id AS bid, lb.label AS blabel, lb.cat AS bcat, lb.qty AS bqty, lb.uc AS buc, lb.pbp AS bpbp, lb.cost AS bcost,
           coalesce(lb.kind, la.kind) AS kind, coalesce(lb.stitle, la.stitle) AS stitle, coalesce(lb.pu, la.pu) AS pu
      FROM la FULL JOIN lb ON lb.lin = la.lin
  ), d AS (
    SELECT j.*, CASE WHEN j.aid IS NULL THEN 'added' WHEN j.bid IS NULL THEN 'removed' ELSE 'changed' END AS status,
           coalesce(j.bcost, 0) - coalesce(j.acost, 0) AS dcost
      FROM j
     WHERE j.aid IS NULL OR j.bid IS NULL OR j.alabel IS DISTINCT FROM j.blabel OR j.acat IS DISTINCT FROM j.bcat
        OR j.aqty IS DISTINCT FROM j.bqty OR j.auc IS DISTINCT FROM j.buc OR j.apbp IS DISTINCT FROM j.bpbp
        OR j.acost IS DISTINCT FROM j.bcost
  )
  SELECT count(*)::integer,
         coalesce(jsonb_agg(jsonb_build_object(
           'label', coalesce(x.blabel, x.alabel), 'sectionTitle', x.stitle, 'kind', x.kind,
           'category', coalesce(x.bcat, x.acat), 'perUnit', x.pu, 'status', x.status,
           'a', CASE WHEN x.aid IS NULL THEN NULL ELSE jsonb_build_object('qty', trim_scale(x.aqty)::text, 'unitCostCentimes', x.auc,
                  'percentBp', x.apbp, 'costCentimes', x.acost) END,
           'b', CASE WHEN x.bid IS NULL THEN NULL ELSE jsonb_build_object('qty', trim_scale(x.bqty)::text, 'unitCostCentimes', x.buc,
                  'percentBp', x.bpbp, 'costCentimes', x.bcost) END,
           'deltaCostCentimes', x.dcost) ORDER BY abs(x.dcost) DESC, coalesce(x.blabel, x.alabel)) FILTER (WHERE x.rn <= 300), '[]'::jsonb)
    INTO v_total_lines, v_lines
    FROM (SELECT d.*, row_number() OVER (ORDER BY abs(d.dcost) DESC, coalesce(d.blabel, d.alabel)) AS rn FROM d) x;

  RETURN jsonb_build_object(
    'a', v_a, 'b', v_b,
    'delta', jsonb_build_object(
      'costCentimes', (v_b ->> 'costCentimes')::bigint - (v_a ->> 'costCentimes')::bigint,
      'priceCentimes', (v_b ->> 'priceCentimes')::bigint - (v_a ->> 'priceCentimes')::bigint,
      'marginCentimes', (v_b ->> 'marginCentimes')::bigint - (v_a ->> 'marginCentimes')::bigint,
      -- the margin rate moved by this many basis points (null when a side has no price)
      'marginBp', CASE WHEN v_a ->> 'marginBp' IS NOT NULL AND v_b ->> 'marginBp' IS NOT NULL
                       THEN (v_b ->> 'marginBp')::integer - (v_a ->> 'marginBp')::integer END),
    'categories', v_cats, 'sections', v_secs, 'lines', v_lines, 'linesTotal', v_total_lines);
END $$;

-- calc.price. Two versions of the same job, side by side. Deltas are B minus A.
CREATE FUNCTION app.calc_compare(p_a uuid, p_b uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  v_ra uuid;
  v_rb uuid;
BEGIN
  PERFORM app._calc_require('calc.price');
  SELECT x.root_id INTO v_ra FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_a;
  SELECT x.root_id INTO v_rb FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_b;
  IF v_ra IS NULL OR v_rb IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF v_ra <> v_rb THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  RETURN app._calc_diff(p_a, p_b);
END $$;

-- calc.use. The versions of a job, newest first, with the reason each was made. Money only with calc.price.
CREATE FUNCTION app.calc_versions(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  v_root uuid;
  m boolean;
BEGIN
  PERFORM app._calc_require('calc.use');
  SELECT x.root_id INTO v_root FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_id;
  IF v_root IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  m := app._calc_can_price();
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'id', e.id, 'version', e.version, 'reason', e.revise_reason, 'status', app._calc_status(e.state, q.status::text),
             'frozen', e.frozen_at IS NOT NULL, 'createdAt', e.created_at,
             'quoteNumber', CASE WHEN q.number IS NOT NULL THEN 'DV-' || q.year || '-' || lpad(q.number::text, 4, '0') END,
             'costCentimes', CASE WHEN m THEN coalesce(e.cost_centimes, 0) END,
             'priceCentimes', CASE WHEN m THEN coalesce(e.price_centimes, 0) END,
             'quoteHtCentimes', CASE WHEN m THEN q.ht_centimes END) ORDER BY e.version DESC)
      FROM public.calc_estimates e
      LEFT JOIN public.calc_quote_links k ON k.estimate_id = e.id AND k.detached_at IS NULL
      LEFT JOIN public.quotes q ON q.company_id = e.company_id AND q.id = k.quote_id
     WHERE e.company_id = c AND e.root_id = v_root), '[]'::jsonb);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 5. « Et si… »: temporary % per cost category, computed on a throw-away copy, never saved
-- ---------------------------------------------------------------------------------------------

-- [{category, pctBp}] : 1 to 8 distinct categories, pctBp -10000 .. 100000 (-100 % .. +1000 %).
CREATE FUNCTION app._calc_whatif_check(p_changes jsonb) RETURNS void
  LANGUAGE plpgsql IMMUTABLE SET search_path = app, public, pg_temp AS $$
DECLARE
  x jsonb;
  v_seen text[] := '{}';
BEGIN
  PERFORM app._json_array(p_changes);
  IF jsonb_array_length(p_changes) < 1 OR jsonb_array_length(p_changes) > 8 THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  FOR x IN SELECT value FROM jsonb_array_elements(p_changes) LOOP
    PERFORM app._json_keys(x, ARRAY['category', 'pctBp']);
    IF x ->> 'category' IS NULL OR x ->> 'category' NOT IN ('material', 'labour', 'subcontract', 'equipment', 'transport', 'overhead', 'risk', 'other')
       OR (x ->> 'category') = ANY (v_seen) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_seen := v_seen || (x ->> 'category');
    IF app._j_int(x, 'pctBp') < -10000 OR app._j_int(x, 'pctBp') > 100000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
  END LOOP;
END $$;

-- The calc.costs_set rows of the changes, for the lines of calculation p_id: the ONE place that says what a % change touches.
CREATE FUNCTION app._calc_whatif_lines(p_id uuid, p_changes jsonb) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT coalesce(jsonb_agg(
           CASE WHEN l.kind = 'percent'
                THEN jsonb_build_object('lineId', l.id,
                       'percentBp', round(l.percent_bp::numeric * (10000 + ch.pct) / 10000)::integer)
                ELSE jsonb_build_object('lineId', l.id,
                       'unitCostCentimes', round(l.unit_cost_centimes::numeric * (10000 + ch.pct) / 10000)::bigint) END
           ORDER BY s.position, l.position), '[]'::jsonb)
    FROM public.calc_lines l
    JOIN public.calc_sections s ON s.id = l.section_id
    JOIN (SELECT x ->> 'category' AS category, (x ->> 'pctBp')::integer AS pct FROM jsonb_array_elements(p_changes) x) ch ON ch.category = l.cost_category
   WHERE l.estimate_id = p_id AND l.error_code IS NULL
     AND ((l.kind = 'percent' AND l.percent_bp IS NOT NULL) OR (l.kind <> 'percent' AND l.unit_cost_centimes IS NOT NULL))
$$;

-- calc.price. What the calculation would be with the changes: A = as it is, B = with the changes. Nothing is written:
-- the copy and its money write run in a sub-transaction that is rolled back. Works on a frozen calculation.
CREATE FUNCTION app.calc_whatif(p_id uuid, p_changes jsonb) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  v_copy uuid;
  v_lines jsonb;
  v_result jsonb;
BEGIN
  PERFORM app._calc_require('calc.price');
  IF NOT EXISTS (SELECT 1 FROM public.calc_estimates x WHERE x.company_id = app.current_company_id() AND x.id = p_id) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  PERFORM app._calc_whatif_check(p_changes);
  BEGIN
    v_copy := app._calc_copy(p_id, NULL);
    v_lines := app._calc_whatif_lines(v_copy, p_changes);
    IF jsonb_array_length(v_lines) > 0 THEN
      PERFORM app.calc_costs_set(v_copy, 1, v_lines);
    END IF;
    v_result := app._calc_diff(p_id, v_copy);
    RAISE EXCEPTION 'calc_whatif_done';
  EXCEPTION
    WHEN raise_exception THEN
      IF SQLERRM <> 'calc_whatif_done' THEN
        RAISE;
      END IF;
  END;
  -- the copy is gone: it has no id and no version number to show
  RETURN jsonb_set(jsonb_set(v_result, '{b,id}', 'null'::jsonb), '{b,version}', 'null'::jsonb);
END $$;

-- calc.price. « Créer une version avec ces changements »: the same copy and the same money write, kept. Replay-safe.
CREATE FUNCTION app.calc_whatif_version(p_event uuid, p_id uuid, p_changes jsonb, p_reason text DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  v_id uuid;
  v_lines jsonb;
  h text;
BEGIN
  PERFORM app._calc_require('calc.use');
  PERFORM app._calc_require('calc.price');
  IF p_reason IS NOT NULL AND length(btrim(p_reason)) > 300 THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  PERFORM app._calc_whatif_check(p_changes);
  h := md5(p_id::text || '|' || p_changes::text || '|' || coalesce(btrim(p_reason), ''));
  v_id := app._event_begin(p_event, 'calc_whatif_version', h);
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;
  v_id := app._calc_copy(p_id, p_reason);
  v_lines := app._calc_whatif_lines(v_id, p_changes);
  IF jsonb_array_length(v_lines) = 0 THEN
    -- nothing in the calculation has that category (or no cost to change): no empty version
    RAISE EXCEPTION 'invalid_event';
  END IF;
  PERFORM app.calc_costs_set(v_id, 1, v_lines);
  RETURN app._event_end(p_event, 'calc_whatif_version', h, v_id);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Ownership and privileges
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._calc_copy(uuid, text)', 'app.calc_revise(uuid, uuid, text)', 'app._calc_alloc_per_unit(uuid)', 'app._calc_cat_rows(uuid)',
    'app._calc_side(uuid)', 'app._calc_diff(uuid, uuid)', 'app.calc_compare(uuid, uuid)', 'app.calc_versions(uuid)',
    'app._calc_whatif_check(jsonb)', 'app._calc_whatif_lines(uuid, jsonb)', 'app.calc_whatif(uuid, jsonb)',
    'app.calc_whatif_version(uuid, uuid, jsonb, text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.calc_revise(uuid, uuid, text)', 'app.calc_compare(uuid, uuid)', 'app.calc_versions(uuid)', 'app.calc_whatif(uuid, jsonb)',
    'app.calc_whatif_version(uuid, uuid, jsonb, text)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END $$;

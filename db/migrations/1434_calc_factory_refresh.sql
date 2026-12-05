-- Refresh a manufactured line against its company history, preserving the accepted snapshot until explicitly applied.
-- Restated from 1404_calc_items_rates.sql.
CREATE OR REPLACE FUNCTION app.calc_refresh_costs(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  l record;
  ic record;
  v_new bigint;
  v_ref text;
  v_at timestamptz;
  out_rows jsonb := '[]'::jsonb;
  r record;
BEGIN
  PERFORM app._calc_require('calc.price');
  PERFORM app.require_permission('purchase_prices.view');
  IF NOT EXISTS (SELECT 1 FROM public.calc_estimates e WHERE e.company_id = c AND e.id = p_id) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  FOR l IN SELECT * FROM public.calc_lines x WHERE x.estimate_id = p_id AND x.kind <> 'percent' AND x.cost_source IS NOT NULL ORDER BY x.position LOOP
    v_new := NULL;
    v_ref := l.cost_source_ref;
    v_at := NULL;
    IF l.cost_source IN ('cmup', 'last_purchase') AND l.item_id IS NOT NULL THEN
      SELECT * INTO ic FROM app._calc_item_cost(l.item_id, l.unit) x;
      IF ic.per100 IS NOT NULL THEN
        v_new := CASE WHEN l.cost_basis = 100 THEN ic.per100 ELSE round(ic.per100::numeric * l.cost_basis / 100)::bigint END;
      END IF;
    ELSIF l.cost_source = 'factory' AND app.is_owner() AND app.has_permission('costs.view')
          AND app.company_plan_tier() IN ('pro','marches') THEN
      v_new := (app.product_cost_for_calc(l.id,l.cost_source_ref::uuid)->>'per100Centimes')::bigint;
      IF coalesce(v_new,0) <= 0 THEN v_new := NULL; END IF;
    ELSIF l.cost_source = 'rate' AND l.rate_id IS NOT NULL THEN
      SELECT nr.id::text AS id, nr.amount_centimes, nr.created_at INTO r FROM public.calc_rates o
        JOIN public.calc_rates nr ON nr.company_id = o.company_id AND nr.key = o.key
       WHERE o.company_id = c AND o.id = l.rate_id AND nr.valid_from <= app.today()
       ORDER BY nr.valid_from DESC LIMIT 1;
      v_new := r.amount_centimes;
      v_ref := r.id;
      v_at := r.created_at;
    ELSIF l.cost_source IN ('purchase_line', 'best_price', 'supplier_price') AND l.item_id IS NOT NULL THEN
      -- the newest purchase line of the item (bills first), converted to the line's unit
      SELECT p.source_ref, p.line_per100, p.doc_date INTO r FROM app._calc_purchase_rows(l.item_id, '', 3650, l.unit) p
       WHERE p.line_per100 IS NOT NULL ORDER BY p.doc_date DESC NULLS LAST, p.doc_at DESC, p.source_ref LIMIT 1;
      IF r.line_per100 IS NOT NULL AND r.source_ref IS DISTINCT FROM l.cost_source_ref THEN
        v_new := CASE WHEN l.cost_basis = 100 THEN r.line_per100 ELSE round(r.line_per100::numeric * l.cost_basis / 100)::bigint END;
        v_ref := r.source_ref;
        v_at := r.doc_date;
      END IF;
    END IF;
    IF v_new IS NOT NULL AND v_new IS DISTINCT FROM l.unit_cost_centimes THEN
      out_rows := out_rows || jsonb_build_object('lineId', l.id, 'label', l.label, 'source', l.cost_source,
        'oldUnitCostCentimes', l.unit_cost_centimes, 'newUnitCostCentimes', v_new, 'costBasis', l.cost_basis,
        'sourceRef', v_ref, 'sourceAt', v_at);
    END IF;
  END LOOP;
  RETURN out_rows;
END $$;

-- Restated from 1402_calc_engine.sql.
CREATE OR REPLACE FUNCTION app.calc_costs_set(p_id uuid, p_revision integer, p_lines jsonb) RETURNS integer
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
    -- Choosing a new factory source goes through product_apply_calc_cost. A refresh
    -- can only accept the current history for the same product, at its original basis.
    IF x->>'costSource' = 'factory' THEN
      PERFORM app._calc_bridge_require('pro');
      IF l.cost_source IS DISTINCT FROM 'factory' OR l.cost_source_ref IS DISTINCT FROM (x->>'costSourceRef')
         OR NOT (x ? 'unitCostCentimes') OR coalesce((x->>'costBasis')::integer,100) <> 100 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_cost := (app.product_cost_for_calc(l.id,l.cost_source_ref::uuid)->>'per100Centimes')::bigint;
      IF coalesce(v_cost,0) <= 0 OR v_cost IS DISTINCT FROM app._j_bigint(x,'unitCostCentimes') THEN
        RAISE EXCEPTION 'stale';
      END IF;
    ELSIF l.cost_source = 'factory' AND x ? 'costBasis' AND NOT (x ? 'unitCostCentimes') AND (x->>'costBasis')::integer IS DISTINCT FROM 100 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF x ? 'unitCostCentimes' THEN
      IF l.kind = 'percent' THEN RAISE EXCEPTION 'invalid_event'; END IF;
      v_cost := app._j_bigint(x, 'unitCostCentimes');
      IF v_cost < 0 OR v_cost > 1000000000000 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
      l.unit_cost_centimes := v_cost;
      l.cost_source := CASE WHEN v_cost IS NULL THEN NULL ELSE coalesce(x ->> 'costSource', 'typed') END;
      IF l.cost_source IS NOT NULL AND l.cost_source NOT IN ('typed', 'cmup', 'last_purchase', 'purchase_line', 'best_price',
                                                             'supplier_price', 'library', 'rate', 'factory') THEN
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

-- 1404: Calculateur de devis, phase 1: stock items, purchase prices, rate cards, settings, reference
-- tables, attachments, cost refresh (architecture v2, 3.3, 3.4, 9.1 / 9.2 Inventaire + Achats rows). AFTER THE RELEASE.
-- REVIEW STOP: MONEY - Fable review.
--
-- One owner per figure (D13): the stock cost is Inventaire's (CMUP, item_costs), the purchase price is Achats'
-- (confirmed supplier bills, sent / closed purchase orders). The calculator keeps a dated snapshot on the line with its
-- source (cost_source + cost_source_ref = the purchase line, the item, the rate) and never writes a stock cost.
--   calc.items           calc.use: the company's own items (name / code / barcode), most used first, unit and quantity on
--                        hand; the cost only with calc.price + purchase_prices.view; an item with no usable cost (0 DH
--                        or unknown) is marked « sans valeur » for everyone (no figure for the métreur).
--   calc.purchase_prices calc.price + purchase_prices.view: the real purchase lines (bills first, then orders), newest
--                        first, and the quick choices (last price, CMUP, best price over 30 / 90 / 365 days).
--   calc.unvalued_items  calc.price + purchase_prices.view: « Articles sans valeur » with the last purchase price when
--                        one exists. There is no Inventaire cost-correction op for "take the last purchase price" today,
--                        so nothing is written to stock from here (listed only; reported to the lead).
--   calc.refresh_costs   calc.price + purchase_prices.view: lines whose source has a different figure now, old -> new.
--                        Applying is calc.costs_set (per line or all): never silent.
-- Rates (3.4): calc_rates.list (calc.use, names only) / amounts (calc.price) / save (calc.price). The clients fill in
-- every price (Ali 2026-12-05, replaces D6): Mosaid ships no indicative price; a rate not filled = « Coût manquant ».

-- ---------------------------------------------------------------------------------------------
-- 1. Stock items for the line picker
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.calc_items(p_search text, p_limit integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  m boolean;
  v_stock boolean;
  s text := lower(btrim(coalesce(p_search, '')));
BEGIN
  PERFORM app._calc_require('calc.use');
  -- the cost (CMUP = stock value) only with calc.price (which requires stock_value.view) and the site stock rule
  m := app._calc_can_price() AND app.has_permission('purchase_prices.view') AND app.can_see_stock_value();
  -- the quantity on hand only with the stock read right (Fable M8)
  v_stock := app.has_permission('stock.view_movements');
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'id', z.id, 'code', z.code, 'name', z.name, 'unitCode', z.unit_code, 'qtyOnHand', CASE WHEN v_stock THEN trim_scale(z.on_hand)::text END,
             'noValue', z.per100 IS NULL, 'costPer100Centimes', CASE WHEN m THEN z.per100 END,
             'costSource', CASE WHEN m THEN z.source END, 'uses', z.uses) ORDER BY z.uses DESC, z.name)
      FROM (SELECT i.id, i.code, i.name, u.code AS unit_code,
                   coalesce((SELECT sum(sl.qty_base) FROM public.stock_levels sl
                              WHERE sl.company_id = c AND sl.item_id = i.id AND NOT (sl.location_id = ANY (app.hidden_stock_locations()))), 0) AS on_hand,
                   ic.per100, ic.source,
                   (SELECT count(*)::integer FROM public.calc_lines cl WHERE cl.company_id = c AND cl.item_id = i.id) AS uses
              FROM public.items i
              JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
              CROSS JOIN LATERAL app._calc_item_cost(i.id, u.code) ic
             WHERE i.company_id = c AND i.active
               AND (s = '' OR lower(i.name) LIKE '%' || s || '%' OR lower(i.code) LIKE '%' || s || '%'
                    OR EXISTS (SELECT 1 FROM public.item_barcodes b WHERE b.company_id = c AND b.item_id = i.id AND lower(b.code) = s))
             ORDER BY uses DESC, i.name
             LIMIT greatest(1, least(coalesce(p_limit, 30), 100))) z), '[]'::jsonb);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Purchase prices (« Prix depuis mes achats »)
-- ---------------------------------------------------------------------------------------------

-- HT price per 100 purchase units of a purchase line, and converted to `p_unit` when the item has that conversion.
CREATE FUNCTION app._calc_purchase_rows(p_item uuid, p_search text, p_days integer, p_line_unit text) RETURNS TABLE (
  source_ref text, doc_kind text, doc_id uuid, doc_number text, doc_date date, supplier_name text, item_id uuid,
  description text, qty numeric, unit_code text, per100 bigint, line_per100 bigint, doc_at timestamptz)
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  WITH raw AS (
    SELECT 'sil:' || l.id AS source_ref, 'supplier_invoice'::text AS doc_kind, b.id AS doc_id,
           coalesce(b.supplier_ref, CASE WHEN b.number IS NOT NULL THEN 'FA-' || b.year || '-' || lpad(b.number::text, 4, '0') END) AS doc_number,
           b.invoice_date AS doc_date, sp.name AS supplier_name, l.item_id, l.description, l.qty, l.unit_id,
           (l.line_total_centimes - l.vat_centimes)::numeric AS ht, 1 AS pri, coalesce(b.decided_at, b.proposed_at) AS doc_at
      FROM public.supplier_invoice_lines l
      JOIN public.supplier_invoices b ON b.company_id = l.company_id AND b.id = l.supplier_invoice_id
      LEFT JOIN public.suppliers sp ON sp.company_id = b.company_id AND sp.id = b.supplier_id
     WHERE l.company_id = app.current_company_id() AND b.status = 'confirmed' AND b.kind = 'invoice'
       AND l.qty > 0 AND l.line_total_centimes IS NOT NULL AND l.return_qty IS NULL
    UNION ALL
    SELECT 'pol:' || l.id, 'purchase_order', o.id,
           CASE WHEN o.number IS NOT NULL THEN 'BC-' || o.year || '-' || lpad(o.number::text, 4, '0') END,
           o.order_date, sp.name, l.item_id, NULL::text, l.qty, l.unit_id,
           (l.line_total_centimes - l.vat_centimes)::numeric, 2, o.created_at
      FROM public.purchase_order_lines l
      JOIN public.purchase_orders o ON o.company_id = l.company_id AND o.id = l.purchase_order_id
      LEFT JOIN public.suppliers sp ON sp.company_id = o.company_id AND sp.id = o.supplier_id
     WHERE l.company_id = app.current_company_id() AND o.status::text IN ('sent', 'closed')
  )
  SELECT r.source_ref, r.doc_kind, r.doc_id, r.doc_number, r.doc_date, r.supplier_name, r.item_id,
         coalesce(r.description, i.name), r.qty, u.code,
         round(r.ht * 100 / r.qty)::bigint,
         CASE WHEN r.item_id IS NOT NULL AND p_line_unit IS NOT NULL THEN
           round(r.ht * 100 / r.qty
                 / coalesce((SELECT k.factor_to_base FROM public.item_unit_conversions k WHERE k.company_id = app.current_company_id()
                               AND k.item_id = r.item_id AND k.unit_id = r.unit_id), CASE WHEN r.unit_id = i.base_unit_id THEN 1 END)
                 * coalesce((SELECT k.factor_to_base FROM public.item_unit_conversions k JOIN public.units lu ON lu.company_id = k.company_id AND lu.id = k.unit_id
                              WHERE k.company_id = app.current_company_id() AND k.item_id = r.item_id AND lower(btrim(lu.code)) = lower(btrim(p_line_unit))),
                            CASE WHEN lower(btrim(bu.code)) = lower(btrim(p_line_unit)) THEN 1 END))::bigint
         END,
         r.doc_at
    FROM raw r
    LEFT JOIN public.items i ON i.company_id = app.current_company_id() AND i.id = r.item_id
    LEFT JOIN public.units u ON u.company_id = app.current_company_id() AND u.id = r.unit_id
    LEFT JOIN public.units bu ON bu.company_id = app.current_company_id() AND bu.id = i.base_unit_id
   WHERE (p_item IS NULL OR r.item_id = p_item)
     AND (p_item IS NOT NULL OR p_search = '' OR lower(coalesce(r.description, i.name, '')) LIKE '%' || lower(p_search) || '%'
          OR lower(coalesce(r.supplier_name, '')) LIKE '%' || lower(p_search) || '%')
     AND (p_days IS NULL OR r.doc_date IS NULL OR r.doc_date >= app.today() - p_days)
   ORDER BY r.pri, r.doc_date DESC NULLS LAST, r.doc_at DESC, r.source_ref
   LIMIT 100
$$;

CREATE FUNCTION app.calc_purchase_prices(p_line uuid, p_item uuid, p_search text, p_days integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  v_item uuid := p_item;
  v_unit text;
  v_cmup bigint;
  v_last numeric;
  v_factor numeric;
  best record;
BEGIN
  PERFORM app._calc_require('calc.price');
  PERFORM app.require_permission('purchase_prices.view');
  IF p_line IS NOT NULL THEN
    SELECT l.item_id, l.unit INTO v_item, v_unit FROM public.calc_lines l WHERE l.company_id = c AND l.id = p_line;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_item := coalesce(p_item, v_item);
  END IF;
  IF v_item IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = c AND i.id = v_item) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF v_unit IS NULL AND v_item IS NOT NULL THEN
    SELECT u.code INTO v_unit FROM public.items i JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
     WHERE i.company_id = c AND i.id = v_item;
  END IF;
  IF v_item IS NOT NULL THEN
    -- both at the line's unit (Fable B2), NULL when the unit has no conversion; the CMUP only with stock value (B3)
    v_factor := app._calc_unit_factor(v_item, v_unit);
    SELECT CASE WHEN x.total_qty_base > 0 AND x.total_value_centimes > 0 AND v_factor IS NOT NULL AND app.can_see_stock_value()
                THEN round(x.total_value_centimes::numeric * 100 * v_factor / x.total_qty_base)::bigint END
      INTO v_cmup FROM public.item_costs x WHERE x.company_id = c AND x.item_id = v_item;
    v_last := app._last_purchase_price(c, v_item) * v_factor;
  END IF;
  SELECT r.source_ref, r.line_per100 INTO best FROM app._calc_purchase_rows(v_item, coalesce(p_search, ''), p_days, v_unit) r
   WHERE r.line_per100 IS NOT NULL AND r.line_per100 > 0 ORDER BY r.line_per100, r.doc_date DESC NULLS LAST LIMIT 1;
  RETURN jsonb_build_object(
    'lines', coalesce((SELECT jsonb_agg(jsonb_build_object('sourceRef', r.source_ref, 'docKind', r.doc_kind, 'docId', r.doc_id,
                         'docNumber', r.doc_number, 'docDate', r.doc_date, 'supplierName', r.supplier_name, 'itemId', r.item_id,
                         'description', r.description, 'qty', trim_scale(r.qty)::text, 'unitCode', r.unit_code,
                         'unitPriceHtPer100Centimes', r.per100, 'linePricePer100Centimes', r.line_per100))
                         FROM app._calc_purchase_rows(v_item, coalesce(p_search, ''), 3650, v_unit) r), '[]'::jsonb),
    'lastPricePer100Centimes', CASE WHEN v_last > 0 THEN round(v_last * 100)::bigint END,
    'cmupPer100Centimes', v_cmup,
    'bestPricePer100Centimes', best.line_per100,
    'bestPriceRef', best.source_ref);
END $$;

CREATE FUNCTION app.calc_unvalued_items() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
BEGIN
  PERFORM app._calc_require('calc.price');
  PERFORM app.require_permission('purchase_prices.view');
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object('id', i.id, 'code', i.code, 'name', i.name, 'unitCode', u.code,
             'qtyOnHand', trim_scale(coalesce((SELECT sum(sl.qty_base) FROM public.stock_levels sl WHERE sl.company_id = c AND sl.item_id = i.id
                                                AND NOT (sl.location_id = ANY (app.hidden_stock_locations()))), 0))::text,
             'lastPricePer100Centimes', CASE WHEN app._last_purchase_price(c, i.id) > 0 THEN round(app._last_purchase_price(c, i.id) * 100)::bigint END)
             ORDER BY i.name)
      FROM public.items i JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
     WHERE i.company_id = c AND i.active
       AND NOT EXISTS (SELECT 1 FROM public.item_costs x WHERE x.company_id = c AND x.item_id = i.id
                         AND x.total_qty_base > 0 AND x.total_value_centimes > 0)
       AND EXISTS (SELECT 1 FROM public.stock_levels sl WHERE sl.company_id = c AND sl.item_id = i.id AND sl.qty_base > 0)), '[]'::jsonb);
END $$;

-- « Mettre à jour les prix »: each line whose source now gives another figure (old -> new). Nothing is applied here.
CREATE FUNCTION app.calc_refresh_costs(p_id uuid) RETURNS jsonb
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

-- « D'après vos données » (Ali 2026-12-05): hints from the company's OWN figures, computed here (deterministic), shown to
-- calc.price + purchase_prices.view only, never applied without a tap, never sent to a model (the calc wall):
--   per stock-item line: the newest purchase line of the item (bills first, then orders) at the line's unit, supplier, date;
--   per calculation: the median header margin of the company's WON quotes made from the same template (min 1 quote).
-- (Rates: the company's rate card already IS its usual rate; nothing more to hint.)
CREATE FUNCTION app.calc_own_hints(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  e public.calc_estimates%ROWTYPE;
  v_lines jsonb := '[]'::jsonb;
  l record;
  r record;
  m record;
BEGIN
  PERFORM app._calc_require('calc.price');
  PERFORM app.require_permission('purchase_prices.view');
  SELECT * INTO e FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  FOR l IN SELECT x.id, x.item_id, x.unit FROM public.calc_lines x WHERE x.estimate_id = p_id AND x.item_id IS NOT NULL ORDER BY x.position LOOP
    SELECT p.source_ref, p.line_per100, p.doc_date, p.supplier_name INTO r
      FROM app._calc_purchase_rows(l.item_id, '', 3650, l.unit) p
     WHERE p.line_per100 IS NOT NULL AND p.line_per100 > 0
     ORDER BY p.doc_date DESC NULLS LAST, p.doc_at DESC, p.source_ref LIMIT 1;
    IF r.source_ref IS NOT NULL THEN
      v_lines := v_lines || jsonb_build_object('lineId', l.id, 'pricePer100Centimes', r.line_per100, 'supplierName', r.supplier_name,
                                               'docDate', r.doc_date, 'sourceRef', r.source_ref);
    END IF;
  END LOOP;
  SELECT count(*)::integer AS n, (percentile_disc(0.5) WITHIN GROUP (ORDER BY q.margin_bp))::integer AS median INTO m
    FROM public.calc_estimates o
    JOIN public.calc_quote_links k ON k.estimate_id = o.id AND k.detached_at IS NULL
    JOIN public.quotes q ON q.company_id = k.company_id AND q.id = k.quote_id
   WHERE o.company_id = c AND o.template_key IS NOT DISTINCT FROM e.template_key AND q.status::text = 'accepted' AND q.margin_bp IS NOT NULL;
  RETURN jsonb_build_object('lines', v_lines,
    'usualMarginBp', CASE WHEN m.n > 0 THEN m.median END, 'usualMarginCount', coalesce(m.n, 0));
END $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Rates, settings
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._calc_current_rates() RETURNS SETOF public.calc_rates
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT DISTINCT ON (r.key) r.* FROM public.calc_rates r
   WHERE r.company_id = app.current_company_id() AND r.valid_from <= app.today()
   ORDER BY r.key, r.valid_from DESC
$$;

CREATE FUNCTION app.calc_rates_list() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._calc_require('calc.use');
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'key', r.key, 'kind', r.kind, 'labelFr', r.label_fr,
                    'labelAr', r.label_ar, 'unit', r.unit) ORDER BY r.label_fr) FROM app._calc_current_rates() r), '[]'::jsonb);
END $$;

CREATE FUNCTION app.calc_rates_amounts() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._calc_require('calc.price');
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'key', r.key, 'kind', r.kind, 'labelFr', r.label_fr,
                    'labelAr', r.label_ar, 'unit', r.unit, 'amountCentimes', r.amount_centimes, 'validFrom', r.valid_from,
                    'origin', r.origin, 'originDate', r.origin_date) ORDER BY r.label_fr) FROM app._calc_current_rates() r), '[]'::jsonb);
END $$;

-- A new dated row (an old calculation keeps the snapshot it used); the same day replaces that day's row.
CREATE FUNCTION app._calc_rate_write(p_key text, p_kind text, p_fr text, p_ar text, p_unit text, p_amount bigint, p_origin text, p_origin_date date)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SET search_path = app, public, pg_temp AS $$
DECLARE
  v uuid;
BEGIN
  IF p_amount IS NULL OR p_amount < 0 OR p_amount > 1000000000000 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  INSERT INTO public.calc_rates AS r (company_id, key, kind, label_fr, label_ar, unit, amount_centimes, valid_from, origin, origin_date, created_by)
  VALUES (app.current_company_id(), p_key, p_kind, btrim(p_fr), btrim(p_ar), btrim(p_unit), p_amount, app.today(), p_origin, p_origin_date,
          app.current_user_id())
  ON CONFLICT (company_id, key, valid_from) DO UPDATE
    SET kind = EXCLUDED.kind, label_fr = EXCLUDED.label_fr, label_ar = EXCLUDED.label_ar, unit = EXCLUDED.unit,
        amount_centimes = EXCLUDED.amount_centimes, origin = EXCLUDED.origin, origin_date = EXCLUDED.origin_date
  RETURNING id INTO v;
  RETURN v;
END $$;

CREATE FUNCTION app.calc_rates_save(p_key text, p_kind text, p_fr text, p_ar text, p_unit text, p_amount bigint) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._calc_require('calc.price');
  RETURN app._calc_rate_write(p_key, p_kind, p_fr, p_ar, p_unit, p_amount, 'typed', NULL);
END $$;

CREATE FUNCTION app.calc_settings_get() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  s public.calc_settings%ROWTYPE;
BEGIN
  PERFORM app._calc_require('calc.price');
  SELECT * INTO s FROM public.calc_settings x WHERE x.company_id = app.current_company_id();
  RETURN jsonb_build_object('defaultMode', coalesce(s.default_mode, 'margin'), 'defaultRateBp', coalesce(s.default_rate_bp, 0),
    'minMarginBp', app.calc_min_margin_bp(), 'minJobPriceCentimes', s.min_job_price_centimes, 'priceRounding', coalesce(s.price_rounding, 0));
END $$;

CREATE FUNCTION app.calc_settings_save(p jsonb) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._calc_require('calc.price');
  PERFORM app._json_keys(p, ARRAY['defaultMode', 'defaultRateBp', 'minMarginBp', 'minJobPriceCentimes', 'priceRounding']);
  IF NOT app._calc_rate_ok(app._j_int(p, 'defaultRateBp'), p ->> 'defaultMode') OR app._j_int(p, 'defaultRateBp') IS NULL THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  INSERT INTO public.calc_settings AS s (company_id, default_mode, default_rate_bp, min_margin_bp, min_job_price_centimes, price_rounding)
  VALUES (app.current_company_id(), p ->> 'defaultMode', app._j_int(p, 'defaultRateBp'), app._j_int(p, 'minMarginBp'),
          app._j_bigint(p, 'minJobPriceCentimes'), coalesce(app._j_int(p, 'priceRounding'), 0))
  ON CONFLICT (company_id) DO UPDATE
    SET default_mode = EXCLUDED.default_mode, default_rate_bp = EXCLUDED.default_rate_bp, min_margin_bp = EXCLUDED.min_margin_bp,
        min_job_price_centimes = EXCLUDED.min_job_price_centimes, price_rounding = EXCLUDED.price_rounding, updated_at = now();
  RETURN true;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Reference tables (never a price for calc.use)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.calc_libraries_list() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._calc_require('calc.use');
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('key', lib.key, 'nameFr', lib.name_fr, 'nameAr', lib.name_ar,
                    'columns', (SELECT coalesce(jsonb_agg(jsonb_build_object('key', col ->> 'key', 'labelFr', col ->> 'label_fr',
                                  'labelAr', col ->> 'label_ar', 'unit', col ->> 'unit')), '[]'::jsonb) FROM jsonb_array_elements(lib.columns) col),
                    'source', coalesce(lib.source, ''),
                    'rows', (SELECT count(*) FROM public.calc_library_rows r WHERE r.library_id = lib.id
                               AND (r.company_id IS NULL OR r.company_id = app.current_company_id()))) ORDER BY lib.name_fr)
                    FROM public.calc_libraries lib WHERE lib.company_id IS NULL OR lib.company_id = app.current_company_id()), '[]'::jsonb);
END $$;

-- A company row with the same code replaces the shipped row for that company only (overlay, 3.3).
CREATE FUNCTION app.calc_libraries_rows(p_key text, p_family text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
BEGIN
  PERFORM app._calc_require('calc.use');
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object('id', r.id, 'libraryKey', lib.key, 'code', r.code, 'family', r.family, 'labelFr', r.label_fr,
             'labelAr', r.label_ar, 'values', r."values", 'shipped', r.company_id IS NULL, 'itemId', r.item_id) ORDER BY r.family NULLS FIRST, r.code)
      FROM public.calc_libraries lib JOIN public.calc_library_rows r ON r.library_id = lib.id
     WHERE lib.key = p_key AND (lib.company_id IS NULL OR lib.company_id = c)
       AND (r.company_id = c OR (r.company_id IS NULL AND NOT EXISTS (
              SELECT 1 FROM public.calc_library_rows o WHERE o.library_id = r.library_id AND o.company_id = c AND o.code = r.code)))
       AND (p_family IS NULL OR r.family = p_family)), '[]'::jsonb);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Attachments (plans, photos, the customer's bordereau: existing Drive documents)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.calc_attachments(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
BEGIN
  PERFORM app._calc_require('calc.use');
  IF NOT EXISTS (SELECT 1 FROM public.calc_estimates e WHERE e.company_id = c AND e.id = p_id) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('documentId', d.id, 'name', d.name, 'attachedAt', a.attached_at) ORDER BY a.attached_at)
                     FROM public.calc_attachments a JOIN public.drive_documents d ON d.company_id = a.company_id AND d.id = a.document_id
                    WHERE a.estimate_id = p_id AND d.trashed_at IS NULL AND d.purged_at IS NULL
                      AND app.drive_doc_visible(d.folder_id, d.linked_type, d.linked_id, d.doc_type)), '[]'::jsonb);
END $$;

CREATE FUNCTION app.calc_attach(p_id uuid, p_document uuid, p_attach boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  d public.drive_documents%ROWTYPE;
BEGIN
  PERFORM app._calc_require('calc.use');
  PERFORM app.require_permission('drive.upload');
  IF NOT EXISTS (SELECT 1 FROM public.calc_estimates e WHERE e.company_id = c AND e.id = p_id) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT * INTO d FROM public.drive_documents x WHERE x.company_id = c AND x.id = p_document;
  IF NOT FOUND OR d.trashed_at IS NOT NULL OR NOT app.drive_doc_visible(d.folder_id, d.linked_type, d.linked_id, d.doc_type) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF p_attach THEN
    INSERT INTO public.calc_attachments (company_id, estimate_id, document_id, attached_by)
    VALUES (c, p_id, p_document, app.current_user_id()) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.calc_attachments WHERE estimate_id = p_id AND document_id = p_document;
  END IF;
  RETURN true;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Ownership and privileges
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.calc_items(text, integer)', 'app._calc_purchase_rows(uuid, text, integer, text)',
    'app.calc_purchase_prices(uuid, uuid, text, integer)', 'app.calc_unvalued_items()', 'app.calc_refresh_costs(uuid)',
    'app.calc_own_hints(uuid)', 'app._calc_current_rates()', 'app.calc_rates_list()', 'app.calc_rates_amounts()',
    'app._calc_rate_write(text, text, text, text, text, bigint, text, date)',
    'app.calc_rates_save(text, text, text, text, text, bigint)',
    'app.calc_settings_get()', 'app.calc_settings_save(jsonb)', 'app.calc_libraries_list()', 'app.calc_libraries_rows(text, text)',
    'app.calc_attachments(uuid)', 'app.calc_attach(uuid, uuid, boolean)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.calc_items(text, integer)', 'app.calc_purchase_prices(uuid, uuid, text, integer)', 'app.calc_unvalued_items()',
    'app.calc_refresh_costs(uuid)', 'app.calc_own_hints(uuid)', 'app.calc_rates_list()', 'app.calc_rates_amounts()',
    'app.calc_rates_save(text, text, text, text, text, bigint)',
    'app.calc_settings_get()', 'app.calc_settings_save(jsonb)', 'app.calc_libraries_list()', 'app.calc_libraries_rows(text, text)',
    'app.calc_attachments(uuid)', 'app.calc_attach(uuid, uuid, boolean)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END $$;

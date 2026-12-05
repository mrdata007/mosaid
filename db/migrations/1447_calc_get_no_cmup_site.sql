-- 1447: Calculateur, review of PR #378, B3 (re-check): calc.get shows no CMUP figure to a site-scoped person.
-- REVIEW STOP: MONEY - Fable review.
--
-- Restated from 1402_calc_engine.sql (calc_get; nobody restated it since). A line whose cost was taken from the stock
-- (cost_source = 'cmup', a snapshot of the stock value of every store) shows its unit cost and its line cost to a
-- site-scoped caller (app.stock_site_scoped(), 0171) as NULL, whoever took the snapshot. Nothing else changes: the source
-- label stays, the totals stay (they mix several figures and are not a stock value).

-- calc.use. One calculation. Every money field is NULL without calc.price.
CREATE OR REPLACE FUNCTION app.calc_get(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  e public.calc_estimates%ROWTYPE;
  m boolean;
  qt public.quotes%ROWTYPE;
  v_open integer;
  v_site boolean;
BEGIN
  PERFORM app._calc_require('calc.use');
  SELECT * INTO e FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  m := app._calc_can_price();
  v_site := app.stock_site_scoped();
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
                  'unitCostCentimes', CASE WHEN m AND NOT (l.cost_source = 'cmup' AND v_site) THEN l.unit_cost_centimes END, 'costBasis', CASE WHEN m THEN l.cost_basis END,
                  'costSource', CASE WHEN m THEN l.cost_source END, 'costSourceAt', CASE WHEN m THEN l.cost_source_at END,
                  'costSourceRef', CASE WHEN m THEN l.cost_source_ref END, 'percentBp', CASE WHEN m THEN l.percent_bp END,
                  'rateBp', CASE WHEN m THEN l.rate_bp END, 'costCentimes', CASE WHEN m AND NOT (l.cost_source = 'cmup' AND v_site) THEN l.cost_centimes END,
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

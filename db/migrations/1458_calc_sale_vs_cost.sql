-- 1458: Calculateur, issue #456 (S2 of Codex R4 round 2): sale figures and cost figures are two different rights.
-- REVIEW STOP: SECURITY - Fable review.
--
-- 1456 (#443) made calc.price need costs.view for ALL money. Too broad: a delegated seller (calc.price, no « Voir les coûts »)
-- could not set a sale price or make the quote. The two kinds of money are split here:
--   SALE figures  (sale prices, quote lines, quote totals HT / VAT / TTC, to_quote / update_quote, the wanted price, the discount,
--                  the rounding, the customer view): calc.price only, never site-scoped, never on an AI channel.
--   COST figures  (unit costs, rates, price lists, price base, unvalued items, margins, mark-ups, cost breakdowns, the AI prices
--                  task, the audit rows of the money tables): calc.price AND costs.view, as 1456.
-- A seller never gets a cost, a margin or a rate in an answer: the figures are redacted (null), the op is not refused as a whole.
--
-- How, with the smallest restatement:
--   * app._calc_can_sell() / app._calc_can_cost() are new. app._calc_can_price() stays and means COST (= _calc_can_cost()), and
--     _calc_require('calc.price') stays the COST gate: every cost op written before (rates, price lists, price base, costs_set,
--     compare, what-if, unvalued, refresh, AI prices, ...) keeps its 1456 rule untouched. New codes: 'calc.sell' and 'calc.cost'.
--   * Restated from their LATEST definitions: _calc_require, _calc_can_price (1456); _audit_hidden_tables (1456, same rule);
--     calc_get (1449); calc_list (1402, never restated); calc_price_set, (1402, never restated); calc_quote_preview,
--     calc_to_quote, calc_update_quote (1403, never restated).
--   * calc_price_set: a seller writes the wanted price, the discount, the rounding, the VAT and the customer view; the mode and
--     every rate (the margin) stay cost writes (forbidden_role without costs.view).
--   * calc_quote_preview: a seller gets the lines, HT / VAT / TTC and the sale checks; costCentimes, marginBp, markupBp are null.
--     belowMinimumMargin stays a yes/no (to_quote refuses with calc_margin_low either way); no figure.
--   * calc_get answers canPrice = cost right (as before) and canSell = sale right.
--   * #466 review M1: with a 0 % rate (the default of a new calculation) the sale price IS the cost. So a seller sees a sale
--     price only once the calculation is priced (app._calc_priced: no costed line or per-unit section has an effective rate of 0).
--     Not priced: calc_get has no estimate price, the list cards no price (unless a quote exists), the preview answers the blocker
--     'to_price' (« À chiffrer ») with no lines, and to_quote / update_quote refuse (calc_costs_missing). A wanted price typed by the
--     seller is their own figure and is allowed. Line and section price figures of calc_get need the cost right (cost build-up).
--     basePriceCentimes (the price before the wanted price) is null for a seller. cost_missing / unpriced checks and the
--     costs_missing / price_missing blockers are shown to a seller as 'to_price' (no link to a cost box).
-- Not changed: calc_stats / the CRM tiles and calc_versions stay on the cost right (counts only for a seller).

CREATE OR REPLACE FUNCTION app._calc_can_cost() RETURNS boolean
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
BEGIN
  RETURN NOT app._payroll_ai_channel() AND app.has_permission('calc.price') AND app.has_permission('costs.view')
         AND NOT app.stock_site_scoped();
END $$;

CREATE OR REPLACE FUNCTION app._calc_can_sell() RETURNS boolean
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
BEGIN
  RETURN NOT app._payroll_ai_channel() AND app.has_permission('calc.price') AND NOT app.stock_site_scoped();
END $$;

-- the old name keeps its 1456 meaning: COST money
CREATE OR REPLACE FUNCTION app._calc_can_price() RETURNS boolean
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
BEGIN
  RETURN app._calc_can_cost();
END $$;

-- true when no costed line (of a 'lines' section) and no per-unit section has an effective rate of 0 (line > section > calculation,
-- the same coalesce as app._calc_recompute): at a 0 % rate the price equals the cost, so it is not a price yet.
CREATE OR REPLACE FUNCTION app._calc_priced(p_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.calc_estimates e
                       JOIN public.calc_sections s ON s.estimate_id = e.id
                       JOIN public.calc_lines l ON l.section_id = s.id
                      WHERE e.id = p_id AND s.mode <> 'per_unit' AND coalesce(l.cost_centimes, 0) > 0
                        AND coalesce(l.rate_bp, s.rate_bp, e.rate_bp, 0) = 0)
     AND NOT EXISTS (SELECT 1 FROM public.calc_estimates e
                       JOIN public.calc_sections s ON s.estimate_id = e.id
                      WHERE e.id = p_id AND s.mode = 'per_unit' AND coalesce(s.cost_centimes, 0) > 0
                        AND coalesce(s.rate_bp, e.rate_bp, 0) = 0)
$$;

ALTER FUNCTION app._calc_priced(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._calc_priced(uuid) FROM PUBLIC;
ALTER FUNCTION app._calc_can_cost() OWNER TO app_owner;
ALTER FUNCTION app._calc_can_sell() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._calc_can_cost() FROM PUBLIC;
REVOKE ALL ON FUNCTION app._calc_can_sell() FROM PUBLIC;

CREATE OR REPLACE FUNCTION app._calc_require(p_code text) RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._calc_wall();
  IF p_code = 'calc.use' THEN
    PERFORM app.require_permission('calc.use');
  ELSIF p_code = 'calc.sell' THEN
    -- sale figures: calc.price, not site-scoped (the wall above already refuses an AI channel)
    PERFORM app.require_permission('calc.price');
    IF app.stock_site_scoped() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
  ELSIF p_code IN ('calc.price', 'calc.cost') THEN
    -- cost figures (the historic code 'calc.price' keeps its 1456 meaning): calc.price AND costs.view, not site-scoped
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

-- the audit rows of the money tables: cost right (as 1456)
CREATE OR REPLACE FUNCTION app._audit_hidden_tables() RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(DISTINCT t), '{}'::text[])
      FROM (
        SELECT r.table_name AS t
          FROM public.audit_read_rules r
          WHERE NOT app.has_permission(r.permission_code)
        UNION ALL
        SELECT m.t
          FROM unnest(ARRAY['calc_estimates', 'calc_rates', 'calc_library_rows', 'calc_settings']) AS m(t)
          WHERE NOT app._calc_can_cost()
      ) x
  $$;

-- calc_get (from 1449): sale figures with the sale right, cost figures with the cost right
CREATE OR REPLACE FUNCTION app.calc_get(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  e public.calc_estimates%ROWTYPE;
  m boolean;
  sl boolean;
  qt public.quotes%ROWTYPE;
  v_open integer;
BEGIN
  PERFORM app._calc_require('calc.use');
  SELECT * INTO e FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  m := app._calc_can_cost();
  sl := app._calc_can_sell();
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
    'pricingMode', e.pricing_mode, 'discountBp', CASE WHEN sl THEN e.discount_bp END, 'priceRounding', e.price_rounding, 'vatRateBp', e.vat_rate_bp,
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
                  'priceCentimes', CASE WHEN m THEN l.price_centimes END,
                  -- 1449: a line costed from a manufactured product (1429). A flag, not a figure: shown to everyone.
                  'manufactured', l.factory_product_id IS NOT NULL) ORDER BY s.position, l.position)
                  FROM public.calc_lines l JOIN public.calc_sections s ON s.id = l.section_id WHERE l.estimate_id = e.id), '[]'::jsonb),
    'published', coalesce((SELECT jsonb_object_agg(z.publishes, trim_scale(z.total)::text) FROM (
                  SELECT l.publishes, sum(CASE WHEN l.publishes_basis = 'gross' THEN l.qty ELSE l.qty_net END) AS total
                    FROM public.calc_lines l WHERE l.estimate_id = e.id AND l.publishes IS NOT NULL AND l.error_code IS NULL
                   GROUP BY l.publishes) z), '{}'::jsonb),
    'linesToFix', (SELECT count(*) FROM public.calc_lines l WHERE l.estimate_id = e.id AND l.error_code IS NOT NULL),
    'costsMissing', (SELECT count(*) FROM public.calc_lines l WHERE l.estimate_id = e.id AND l.error_code IS NULL
                       AND ((l.kind = 'percent' AND l.percent_bp IS NULL) OR (l.kind <> 'percent' AND coalesce(l.qty, 0) > 0 AND l.unit_cost_centimes IS NULL))),
    'canPrice', m, 'canSell', sl,
    -- 1449: « À chiffrer » sent and not yet done (a planned activity on this calculation). No figure.
    'priceAsked', EXISTS (SELECT 1 FROM public.record_activities a WHERE a.company_id = c AND a.record_type = 'calc_estimate'
                           AND a.record_id = e.id AND a.state = 'planned'),
    'rateBp', CASE WHEN m THEN e.rate_bp END, 'targetHtCentimes', CASE WHEN sl THEN e.target_ht_centimes END,
    'costCentimes', CASE WHEN m THEN e.cost_centimes END, 'priceCentimes', CASE WHEN m OR (sl AND app._calc_priced(e.id)) THEN e.price_centimes END,
    'minMarginBp', CASE WHEN m THEN app.calc_min_margin_bp() END,
    'minJobPriceCentimes', CASE WHEN m THEN (SELECT s.min_job_price_centimes FROM public.calc_settings s WHERE s.company_id = c) END,
    'quoteHtCentimes', CASE WHEN sl THEN qt.ht_centimes END);
END $$;

-- calc_list (from 1402): the card's price (the quote's HT or the sale price) is a sale figure
CREATE OR REPLACE FUNCTION app.calc_list(p_status text, p_all_versions boolean, p_limit integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  v_cost boolean;
  v_sell boolean;
BEGIN
  PERFORM app._calc_require('calc.use');
  v_cost := app._calc_can_cost();
  v_sell := app._calc_can_sell();
  RETURN coalesce((
    SELECT jsonb_agg(card ORDER BY upd DESC)
      FROM (SELECT app._calc_card(e, v_cost OR (v_sell AND (app._calc_priced(e.id)
                       OR EXISTS (SELECT 1 FROM public.calc_quote_links k WHERE k.estimate_id = e.id AND k.detached_at IS NULL)))) AS card, e.updated_at AS upd
              FROM public.calc_estimates e
             WHERE e.company_id = app.current_company_id()
               AND (p_all_versions OR e.version = (SELECT max(e2.version) FROM public.calc_estimates e2
                                                    WHERE e2.company_id = e.company_id AND e2.root_id = e.root_id))
             ORDER BY e.updated_at DESC
             LIMIT 500) z
     WHERE p_status IS NULL OR z.card ->> 'status' = p_status
     LIMIT greatest(1, least(coalesce(p_limit, 100), 200))), '[]'::jsonb);
END $$;

-- calc_price_set (from 1402)
CREATE OR REPLACE FUNCTION app.calc_price_set(p_id uuid, p_revision integer, p jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  e public.calc_estimates%ROWTYPE;
  x jsonb;
  v_mode text;
  v_convert boolean;
BEGIN
  PERFORM app._calc_require('calc.sell');
  -- the mode and every rate (the margin) are cost writes: a seller without costs.view writes the wanted price, the discount,
  -- the rounding, the VAT and the customer view only
  IF NOT app._calc_can_cost() AND (p ?| ARRAY['pricingMode', 'rateBp']
     OR coalesce(p -> 'lines', '[]'::jsonb) <> '[]'::jsonb
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(p -> 'sections', '[]'::jsonb)) z WHERE z ? 'rateBp')) THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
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

-- calc_quote_preview (from 1403): lines, totals and checks for a seller; cost, margin and mark-up only with the cost right
CREATE OR REPLACE FUNCTION app.calc_quote_preview(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  e public.calc_estimates%ROWTYPE;
  cl record;
  v_incl boolean;
  v_json jsonb;
  v_ht bigint;
  v_vat bigint;
  v_ttc bigint;
  v_exact boolean := false;
  v_lines jsonb := '[]'::jsonb;
  v_line_ht bigint[];
  v_blockers text[];
  v_q uuid;
  v_min integer;
  v_minprice bigint;
  z jsonb;
  i integer := 0;
  m boolean;
  v_blind boolean := false;
BEGIN
  PERFORM app._calc_require('calc.sell');
  m := app._calc_can_cost();
  SELECT * INTO e FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT * INTO cl FROM app._calc_customer_lines(p_id) x;
  v_blockers := app._calc_blockers(e, cl.problems);
  IF NOT m THEN
    -- a seller never gets a cost box to open: not priced -> « À chiffrer » (to_price); not priced and no wanted price -> no lines
    v_blind := NOT app._calc_priced(p_id) AND e.target_ht_centimes IS NULL;
    IF v_blind OR 'costs_missing' = ANY (v_blockers) OR 'price_missing' = ANY (v_blockers) THEN
      v_blockers := array_remove(array_remove(v_blockers, 'costs_missing'), 'price_missing') || 'to_price'::text;
    END IF;
    IF v_blind THEN
      RETURN jsonb_build_object('lines', '[]'::jsonb, 'count', 0, 'costCentimes', NULL, 'basePriceCentimes', NULL, 'htCentimes', 0,
        'vatCentimes', NULL, 'ttcCentimes', NULL, 'exact', false, 'targetHtCentimes', NULL, 'marginBp', NULL, 'markupBp', NULL,
        'belowMinimumMargin', false, 'belowMinimumPrice', false, 'blockers', to_jsonb(v_blockers), 'checks', '[]'::jsonb);
    END IF;
  END IF;
  SELECT x.prices_include_vat INTO v_incl FROM public.companies x WHERE x.id = c;
  v_json := app._calc_quote_json(cl.lines, v_incl);
  -- line maths of the quote (HT mode exact; TTC mode until the dry run)
  v_ht := 0;
  v_line_ht := '{}';
  FOR z IN SELECT value FROM jsonb_array_elements(v_json) LOOP
    v_line_ht := v_line_ht || (SELECT a.ht FROM app._line_amounts((z ->> 'qty')::numeric, (z ->> 'unit_price_centimes')::bigint,
                                  (z ->> 'vat_rate_bp')::integer, v_incl, (z ->> 'list_price_centimes')::bigint, (z ->> 'discount_bp')::integer) a);
    v_ht := v_ht + v_line_ht[cardinality(v_line_ht)];
  END LOOP;
  v_exact := NOT v_incl;
  -- exact dry run with the real writer when a customer is chosen (rolled back; nothing is kept)
  IF e.customer_id IS NOT NULL AND jsonb_array_length(v_json) BETWEEN 1 AND 200 AND NOT ('nothing_to_show' = ANY (cl.problems)) THEN
    BEGIN
      v_q := app._create_quote(e.customer_id, v_json, NULL, NULL);
      SELECT q.ht_centimes, q.vat_centimes, q.ttc_centimes INTO v_ht, v_vat, v_ttc FROM public.quotes q WHERE q.id = v_q;
      v_line_ht := ARRAY(SELECT l.ht_centimes FROM public.quote_lines l WHERE l.company_id = c AND l.quote_id = v_q ORDER BY l.position);
      v_exact := true;
      RAISE EXCEPTION 'calc_dry_run';
    EXCEPTION
      WHEN raise_exception THEN
        IF SQLERRM <> 'calc_dry_run' THEN
          v_blockers := v_blockers || SQLERRM;
          v_exact := false;
        END IF;
      WHEN read_only_sql_transaction THEN
        v_exact := NOT v_incl;
    END;
  END IF;
  FOR z IN SELECT value FROM jsonb_array_elements(cl.lines) LOOP
    i := i + 1;
    v_lines := v_lines || jsonb_build_object('position', (z ->> 'position')::integer, 'description', z ->> 'description',
      'qty', z ->> 'qty', 'unitCode', z ->> 'unitCode', 'unitId', z -> 'unitId', 'listUnitPriceCentimes', (z ->> 'listUnitPriceCentimes')::bigint,
      'discountBp', (z ->> 'discountBp')::integer, 'vatRateBp', (z ->> 'vatRateBp')::integer, 'htCentimes', coalesce(v_line_ht[i], 0),
      'costCentimes', CASE WHEN m THEN (z ->> 'costCentimes')::bigint END, 'sectionId', z -> 'sectionId', 'lineId', z -> 'lineId');
  END LOOP;
  v_min := app.calc_min_margin_bp();
  SELECT s.min_job_price_centimes INTO v_minprice FROM public.calc_settings s WHERE s.company_id = c;
  RETURN jsonb_build_object(
    'lines', v_lines, 'count', jsonb_array_length(v_lines), 'costCentimes', CASE WHEN m THEN coalesce(e.cost_centimes, 0) END,
    'basePriceCentimes', CASE WHEN m THEN cl.base_price END, 'htCentimes', v_ht,
    'vatCentimes', CASE WHEN v_exact AND v_vat IS NOT NULL THEN v_vat END,
    'ttcCentimes', CASE WHEN v_exact AND v_ttc IS NOT NULL THEN v_ttc END,
    'exact', v_exact, 'targetHtCentimes', e.target_ht_centimes,
    'marginBp', CASE WHEN m AND v_ht > 0 THEN round((v_ht - coalesce(e.cost_centimes, 0))::numeric * 10000 / v_ht)::integer END,
    'markupBp', CASE WHEN m AND coalesce(e.cost_centimes, 0) > 0 THEN round((v_ht - e.cost_centimes)::numeric * 10000 / e.cost_centimes)::integer END,
    'belowMinimumMargin', v_min > 0 AND (v_ht <= 0 OR (v_ht - coalesce(e.cost_centimes, 0))::numeric * 10000 < v_min::numeric * v_ht),
    'belowMinimumPrice', v_minprice IS NOT NULL AND v_ht < v_minprice,
    'blockers', to_jsonb(v_blockers), 'checks', (SELECT coalesce(jsonb_agg(x), '[]'::jsonb) FROM jsonb_array_elements(app._calc_checks(p_id)) x
                WHERE m OR x ->> 'code' NOT IN ('cost_missing', 'unpriced')));
END $$;

-- calc_to_quote (from 1403): the quote is a sale act: calc.price + sales.manage, no costs.view needed
CREATE OR REPLACE FUNCTION app.calc_to_quote(p_event uuid, p_id uuid, p_revision integer, p_confirm boolean, p_replace uuid, p_valid_until date)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  e public.calc_estimates%ROWTYPE;
  cl record;
  h text;
  v_q uuid;
  v_incl boolean;
  v_link uuid;
BEGIN
  PERFORM app._calc_require('calc.sell');
  PERFORM app.require_permission('sales.manage');
  h := md5(jsonb_build_array(p_id, p_revision, p_confirm, p_replace, p_valid_until)::text);
  v_q := app._event_begin(p_event, 'calc_to_quote', h);
  IF v_q IS NOT NULL THEN
    RETURN v_q;
  END IF;
  e := app._calc_for_write(p_id, p_revision);
  IF NOT app._calc_can_cost() AND e.target_ht_centimes IS NULL AND NOT app._calc_priced(p_id) THEN
    -- not priced yet (0 % rate = the cost) and no wanted price: a seller has nothing to quote (« À chiffrer »)
    RAISE EXCEPTION 'calc_costs_missing';
  END IF;
  IF EXISTS (SELECT 1 FROM public.calc_quote_links k WHERE k.estimate_id = p_id AND k.detached_at IS NULL) THEN
    RAISE EXCEPTION 'already_decided';
  END IF;
  SELECT * INTO cl FROM app._calc_customer_lines(p_id) x;
  PERFORM app._calc_raise_blockers(app._calc_blockers(e, cl.problems));
  -- « Remplacer et annuler le devis n° X »: an earlier version's quote (draft or sent; an accepted one -> already_decided)
  IF p_replace IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.calc_quote_links k JOIN public.calc_estimates o ON o.id = k.estimate_id
                    WHERE k.company_id = c AND k.quote_id = p_replace AND o.root_id = e.root_id AND o.id <> e.id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app.cancel_quote(p_replace);
  END IF;
  SELECT x.prices_include_vat INTO v_incl FROM public.companies x WHERE x.id = c;
  v_q := app._create_quote(e.customer_id, app._calc_quote_json(cl.lines, v_incl), NULL, p_valid_until);
  INSERT INTO public.calc_quote_links (company_id, estimate_id, quote_id, created_by, synced_revision)
  VALUES (c, p_id, v_q, app.current_user_id(), e.revision) RETURNING id INTO v_link;
  PERFORM app._calc_after_write(e, v_q, v_link, cl.lines, coalesce(p_confirm, false));
  PERFORM app._calc_bump(p_id);
  RETURN app._event_end(p_event, 'calc_to_quote', h, v_q);
END $$;

-- calc_update_quote (from 1403): the quote is a sale act: calc.price + sales.manage, no costs.view needed
CREATE OR REPLACE FUNCTION app.calc_update_quote(p_id uuid, p_revision integer, p_confirm boolean) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  e public.calc_estimates%ROWTYPE;
  cl record;
  q public.quotes%ROWTYPE;
  v_link uuid;
BEGIN
  PERFORM app._calc_require('calc.sell');
  PERFORM app.require_permission('sales.manage');
  e := app._calc_for_write(p_id, p_revision);
  IF NOT app._calc_can_cost() AND e.target_ht_centimes IS NULL AND NOT app._calc_priced(p_id) THEN
    -- not priced yet (0 % rate = the cost) and no wanted price: a seller has nothing to quote (« À chiffrer »)
    RAISE EXCEPTION 'calc_costs_missing';
  END IF;
  SELECT k.id INTO v_link FROM public.calc_quote_links k WHERE k.estimate_id = p_id AND k.detached_at IS NULL;
  IF v_link IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT x.* INTO q FROM public.calc_quote_links k JOIN public.quotes x ON x.company_id = k.company_id AND x.id = k.quote_id
   WHERE k.id = v_link FOR UPDATE OF x;
  IF q.status <> 'draft' THEN
    RAISE EXCEPTION 'already_decided';
  END IF;
  IF q.customer_id IS DISTINCT FROM e.customer_id THEN
    RAISE EXCEPTION 'calc_customer_changed';
  END IF;
  SELECT * INTO cl FROM app._calc_customer_lines(p_id) x;
  PERFORM app._calc_raise_blockers(app._calc_blockers(e, cl.problems));
  PERFORM app._write_quote_lines(q.id, q.prices_include_vat, app._calc_quote_json(cl.lines, q.prices_include_vat));
  PERFORM app._calc_after_write(e, q.id, v_link, cl.lines, coalesce(p_confirm, false));
  UPDATE public.calc_quote_links SET synced_revision = e.revision WHERE id = v_link;
  PERFORM app._calc_bump(p_id);
  RETURN q.id;
END $$;

-- 1445: Calculateur, review of PR #378, M6: the purchase lines follow the company's cost basis.
-- REVIEW STOP: MONEY - Fable review.
--
-- Restated from 1404_calc_items_rates.sql (_calc_purchase_rows; nobody restated it since). Companies whose stock is valued
-- TTC (companies.cost_basis = 'ttc', 0728) carry VAT in the CMUP and in the last purchase price (item_costs,
-- _last_purchase_price). The purchase picker was always HT, so one calculation mixed both. Now the per-100 figures are the
-- line total TTC when the company's basis is 'ttc', HT otherwise. A new company is HT (0727): nothing changes for it.
-- The Repere / Base de prix Mosaid (calc_rates) is not a purchase line and stays HT for everyone.


-- Price per 100 purchase units of a purchase line (HT, or TTC when the company's stock is valued TTC), and converted to `p_unit` when the item has that conversion.
CREATE OR REPLACE FUNCTION app._calc_purchase_rows(p_item uuid, p_search text, p_days integer, p_line_unit text) RETURNS TABLE (
  source_ref text, doc_kind text, doc_id uuid, doc_number text, doc_date date, supplier_name text, item_id uuid,
  description text, qty numeric, unit_code text, per100 bigint, line_per100 bigint, doc_at timestamptz)
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  WITH basis AS (
    SELECT coalesce((SELECT c.cost_basis::text = 'ttc' FROM public.companies c WHERE c.id = app.current_company_id()), false) AS ttc
  ), raw AS (
    SELECT 'sil:' || l.id AS source_ref, 'supplier_invoice'::text AS doc_kind, b.id AS doc_id,
           coalesce(b.supplier_ref, CASE WHEN b.number IS NOT NULL THEN 'FA-' || b.year || '-' || lpad(b.number::text, 4, '0') END) AS doc_number,
           b.invoice_date AS doc_date, sp.name AS supplier_name, l.item_id, l.description, l.qty, l.unit_id,
           (CASE WHEN bs.ttc THEN l.line_total_centimes ELSE l.line_total_centimes - l.vat_centimes END)::numeric AS ht, 1 AS pri, coalesce(b.decided_at, b.proposed_at) AS doc_at
      FROM public.supplier_invoice_lines l
      JOIN public.supplier_invoices b ON b.company_id = l.company_id AND b.id = l.supplier_invoice_id
      LEFT JOIN public.suppliers sp ON sp.company_id = b.company_id AND sp.id = b.supplier_id
      CROSS JOIN basis bs
     WHERE l.company_id = app.current_company_id() AND b.status = 'confirmed' AND b.kind = 'invoice'
       AND l.qty > 0 AND l.line_total_centimes IS NOT NULL AND l.return_qty IS NULL
    UNION ALL
    SELECT 'pol:' || l.id, 'purchase_order', o.id,
           CASE WHEN o.number IS NOT NULL THEN 'BC-' || o.year || '-' || lpad(o.number::text, 4, '0') END,
           o.order_date, sp.name, l.item_id, NULL::text, l.qty, l.unit_id,
           (CASE WHEN bs.ttc THEN l.line_total_centimes ELSE l.line_total_centimes - l.vat_centimes END)::numeric, 2, o.created_at
      FROM public.purchase_order_lines l
      JOIN public.purchase_orders o ON o.company_id = l.company_id AND o.id = l.purchase_order_id
      LEFT JOIN public.suppliers sp ON sp.company_id = o.company_id AND sp.id = o.supplier_id
      CROSS JOIN basis bs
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

-- calc.purchase_prices (restated from 1404_calc_items_rates.sql; nobody restated it since): the only change is that the answer
-- carries valuationBasis ('ht' | 'ttc'), the company's stock valuation basis, so the picker writes « TTC » or « HT » (1445 lines).

CREATE OR REPLACE FUNCTION app.calc_purchase_prices(p_line uuid, p_item uuid, p_search text, p_days integer) RETURNS jsonb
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
    'bestPriceRef', best.source_ref,
    'valuationBasis', coalesce((SELECT co.cost_basis::text FROM public.companies co WHERE co.id = c), 'ht'));
END $$;

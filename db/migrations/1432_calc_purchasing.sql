-- Project is the cost centre. Physical purchases enter actuals on stock issue. Subcontract
-- services enter actuals on a confirmed non-stock supplier bill, with no fictitious stock receipt.
ALTER TABLE public.purchase_orders ADD COLUMN project_id uuid,
  ADD FOREIGN KEY (company_id,project_id) REFERENCES public.projects(company_id,id);
ALTER TABLE public.purchase_order_lines ALTER COLUMN item_id DROP NOT NULL, ALTER COLUMN unit_id DROP NOT NULL,
  ADD COLUMN service_label text CHECK (length(btrim(service_label)) BETWEEN 1 AND 300),
  ADD COLUMN service_unit text CHECK (length(service_unit) <= 20),
  ADD CHECK ((item_id IS NOT NULL AND unit_id IS NOT NULL AND service_label IS NULL AND service_unit IS NULL)
          OR (item_id IS NULL AND unit_id IS NULL AND service_label IS NOT NULL));
ALTER TABLE public.supplier_invoice_lines ADD COLUMN po_service_line_id uuid,
  ADD FOREIGN KEY (company_id,po_service_line_id) REFERENCES public.purchase_order_lines(company_id,id);
CREATE INDEX supplier_bill_po_service_idx ON public.supplier_invoice_lines(company_id,po_service_line_id) WHERE po_service_line_id IS NOT NULL;

CREATE TABLE public.calc_purchase_links (
  company_id uuid NOT NULL REFERENCES public.companies(id),
  estimate_id uuid NOT NULL,
  purchase_order_id uuid PRIMARY KEY,
  FOREIGN KEY (company_id,estimate_id) REFERENCES public.calc_estimates(company_id,id),
  FOREIGN KEY (company_id,purchase_order_id) REFERENCES public.purchase_orders(company_id,id)
);
CREATE INDEX calc_purchase_links_estimate_idx ON public.calc_purchase_links(company_id,estimate_id);
ALTER TABLE public.calc_purchase_links OWNER TO app_owner;
ALTER TABLE public.calc_purchase_links ENABLE ROW LEVEL SECURITY;
CREATE POLICY calc_purchase_links_company ON public.calc_purchase_links FOR SELECT TO app_user USING (company_id = (SELECT app.current_company_id()));

-- Prefer a supplier the estimator actually selected from purchase history. Otherwise use the most
-- frequent supplier from confirmed bills, then sent orders. Resolve ties by recency and supplier id.
CREATE FUNCTION app._calc_usual_supplier(p_item uuid,p_ref text) RETURNS uuid
LANGUAGE sql STABLE SET search_path = app,public,pg_temp AS $$
  WITH history AS (
    SELECT b.supplier_id,b.id,b.invoice_date AS d,1 AS priority,bool_or('sil:'||l.id = p_ref) AS chosen
      FROM public.supplier_invoice_lines l JOIN public.supplier_invoices b ON b.id = l.supplier_invoice_id AND b.company_id = l.company_id
     WHERE l.company_id = app.current_company_id() AND b.status = 'confirmed' AND b.kind = 'invoice'
       AND (l.item_id = p_item OR 'sil:'||l.id = p_ref) GROUP BY b.id,b.supplier_id,b.invoice_date
    UNION ALL
    SELECT o.supplier_id,o.id,o.order_date,2,bool_or('pol:'||l.id = p_ref)
      FROM public.purchase_order_lines l JOIN public.purchase_orders o ON o.id = l.purchase_order_id AND o.company_id = l.company_id
     WHERE l.company_id = app.current_company_id() AND o.status IN ('sent','closed')
       AND (l.item_id = p_item OR 'pol:'||l.id = p_ref) GROUP BY o.id,o.supplier_id,o.order_date
  )
  SELECT h.supplier_id FROM history h JOIN public.suppliers s ON s.company_id = app.current_company_id() AND s.id = h.supplier_id AND s.active
   GROUP BY h.supplier_id ORDER BY coalesce(bool_or(h.chosen),false) DESC, min(h.priority),
     count(*) FILTER (WHERE h.priority=1) DESC,count(*) DESC,max(h.d) DESC,h.supplier_id LIMIT 1
$$;

-- The buyer can resolve a free material to its catalogue article and choose a supplier, or say
-- « je n'achète pas cette ligne » (skip): a skipped line buys 0, takes no shared stock and never
-- blocks the other orders. All quantities and available stock are recomputed by the database.
CREATE FUNCTION app._calc_purchase_needs(p_id uuid,p_choices jsonb,p_project uuid)
RETURNS TABLE(line_id uuid,kind text,label text,item_id uuid,unit_id uuid,unit text,required_qty numeric,
              available_qty numeric,buy_qty numeric,supplier_id uuid,unit_price_ht bigint,vat_rate integer,skipped boolean)
LANGUAGE sql STABLE SET search_path = app,public,pg_temp AS $$
  WITH choices AS (
    SELECT * FROM jsonb_to_recordset(p_choices) AS z("lineId" uuid,"itemId" uuid,"supplierId" uuid,"unitPriceHtCentimes" bigint,"vatRateBp" integer,"skip" boolean)
  ), source AS (
    SELECT l.id,l.kind,l.label,coalesce(l.item_id,z."itemId") AS item_id,l.unit,l.cost_source_ref,
           round(l.qty * CASE WHEN s.mode='per_unit' THEN s.qty ELSE 1 END,3) AS qty,
           l.unit_cost_centimes,l.cost_basis,s.position AS sp,l.position AS lp,
           z."supplierId",z."unitPriceHtCentimes",z."vatRateBp",coalesce(z."skip",false) AS skipped
      FROM public.calc_lines l JOIN public.calc_sections s ON s.id=l.section_id LEFT JOIN choices z ON z."lineId"=l.id
     WHERE l.company_id=app.current_company_id() AND l.estimate_id=p_id AND l.kind IN ('material','subcontract')
       AND l.factory_product_id IS NULL AND l.qty>0 AND (s.mode <> 'per_unit' OR s.qty>0)
  ), units AS (
    SELECT l.*,i.base_unit_id,u.code,CASE WHEN l.kind='material' THEN app._calc_unit_factor(i.id,l.unit) ELSE 1 END AS factor
      FROM source l LEFT JOIN public.items i ON i.company_id=app.current_company_id() AND i.id=l.item_id AND i.active
      LEFT JOIN public.units u ON u.id=i.base_unit_id
  ), need AS (
    SELECT l.*,round(l.qty*l.factor,3) AS required,
      CASE WHEN l.kind='material' AND l.base_unit_id IS NOT NULL THEN greatest(0,coalesce((
         SELECT sum(b.qty_base) FROM public.stock_levels b JOIN public.locations loc ON loc.id=b.location_id AND loc.company_id=b.company_id
          WHERE b.company_id=app.current_company_id() AND b.item_id=l.item_id AND loc.active AND loc.kind<>'damaged'
            AND (loc.project_id IS NULL OR loc.project_id=p_project)
            AND NOT (b.location_id=ANY(app.hidden_stock_locations()))),0)) ELSE 0 END AS on_hand
      FROM units l
  ), apportioned AS (
    SELECT n.*,greatest(0,n.on_hand-coalesce(sum(CASE WHEN n.skipped THEN 0 ELSE n.required END) OVER (PARTITION BY n.kind,n.item_id ORDER BY n.sp,n.lp,n.id
               ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0)) AS available
      FROM need n
  )
  SELECT n.id,n.kind,n.label,CASE WHEN n.kind='material' THEN n.item_id END,
         CASE WHEN n.kind='material' THEN n.base_unit_id END,CASE WHEN n.kind='material' THEN coalesce(n.code,n.unit) ELSE n.unit END,
         n.required,least(n.required,n.available),
         CASE WHEN n.skipped THEN 0 WHEN n.required IS NOT NULL THEN greatest(n.required-n.available,0) END,
         coalesce(n."supplierId",app._calc_usual_supplier(n.item_id,n.cost_source_ref)),
         coalesce(n."unitPriceHtCentimes",CASE WHEN (SELECT c.cost_basis FROM public.companies c WHERE c.id=app.current_company_id())='ht'
           THEN round(n.unit_cost_centimes::numeric / n.cost_basis / nullif(n.factor,0))::bigint END),
         n."vatRateBp",n.skipped
    FROM apportioned n ORDER BY n.sp,n.lp,n.id
$$;

CREATE FUNCTION app.calc_purchase_plan(p_id uuid,p_choices jsonb,p_project uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app,public,pg_temp AS $$
DECLARE q public.quotes%ROWTYPE; p uuid;
BEGIN
  PERFORM app._calc_bridge_require('atelier');
  PERFORM app.require_permission('purchases.manage');
  PERFORM app.require_permission('stock.view_movements');
  q:=app._calc_won_quote(p_id,false);
  SELECT project_id INTO p FROM public.calc_project_links WHERE estimate_id=p_id AND company_id=q.company_id;
  p:=coalesce(p,q.project_id);
  IF p_project IS NOT NULL AND (NOT app.can_see_project(p_project) OR (p IS NOT NULL AND p<>p_project)) THEN RAISE EXCEPTION 'not_found'; END IF;
  RETURN jsonb_build_object('projectId',p,'orders',coalesce((SELECT jsonb_agg(k.purchase_order_id ORDER BY k.purchase_order_id)
       FROM public.calc_purchase_links k WHERE k.company_id=q.company_id AND k.estimate_id=p_id),'[]'::jsonb),
    'lines',coalesce((SELECT jsonb_agg(jsonb_build_object('lineId',n.line_id,'kind',n.kind,'label',n.label,'itemId',n.item_id,'unit',n.unit,
         'requiredQty',trim_scale(n.required_qty)::text,'availableQty',trim_scale(n.available_qty)::text,'buyQty',trim_scale(n.buy_qty)::text,
         'supplierId',n.supplier_id,'supplierName',(SELECT s.name FROM public.suppliers s WHERE s.company_id=q.company_id AND s.id=n.supplier_id),'unitPriceHtCentimes',n.unit_price_ht,'vatRateBp',n.vat_rate,'skipped',n.skipped))
       FROM app._calc_purchase_needs(p_id,p_choices,coalesce(p,p_project)) n),'[]'::jsonb));
END $$;

CREATE FUNCTION app.purchase_orders_create_from_calc(p_id uuid,p_project uuid,p_choices jsonb) RETURNS uuid[]
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app,public,pg_temp AS $$
DECLARE
  q public.quotes%ROWTYPE;
  p uuid;
  ids uuid[];
  g record;
  po uuid;
  req uuid;
  incl boolean;
  is_site boolean;
BEGIN
  PERFORM app._calc_bridge_require('atelier');
  PERFORM app.require_permission('purchases.manage');
  PERFORM app.require_permission('stock.view_movements');
  q:=app._calc_won_quote(p_id);
  SELECT project_id INTO p FROM public.calc_project_links WHERE estimate_id=p_id AND company_id=q.company_id;
  p:=coalesce(p,q.project_id,p_project);
  IF p IS NULL THEN RAISE EXCEPTION 'calc_project_required'; END IF;
  IF p_project IS NOT NULL AND p_project<>p THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF NOT app.can_see_project(p) THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT array_agg(k.purchase_order_id ORDER BY k.purchase_order_id) INTO ids FROM public.calc_purchase_links k
   JOIN public.purchase_orders o ON o.id=k.purchase_order_id AND o.company_id=k.company_id
   WHERE k.company_id=q.company_id AND k.estimate_id=p_id AND o.project_id=p;
  IF ids IS NOT NULL THEN RETURN ids; END IF;
  IF EXISTS(SELECT 1 FROM public.calc_purchase_links WHERE company_id=q.company_id AND estimate_id=p_id) THEN RAISE EXCEPTION 'already_decided'; END IF;
  PERFORM app._require_open_project(p);
  SELECT EXISTS(SELECT 1 FROM public.chantiers WHERE project_id=p AND company_id=q.company_id) INTO is_site;
  IF is_site THEN PERFORM app._calc_bridge_require('pro',true); END IF;
  IF jsonb_typeof(p_choices)<>'array' OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_choices) z GROUP BY z->>'lineId' HAVING count(*)>1) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  SELECT prices_include_vat INTO incl FROM public.companies WHERE id=q.company_id;
  ids:='{}';
  FOR g IN WITH rows AS (
    SELECT n.*,row_number() OVER(PARTITION BY n.supplier_id ORDER BY n.line_id) AS pos
      FROM app._calc_purchase_needs(p_id,p_choices,p) n WHERE n.buy_qty IS DISTINCT FROM 0
  ) SELECT supplier_id, bool_and(buy_qty IS NOT NULL AND buy_qty>0 AND (kind='subcontract' OR (unit_id IS NOT NULL AND item_id IS NOT NULL))
                AND vat_rate IS NOT NULL AND unit_price_ht IS NOT NULL AND unit_price_ht>=0 AND app._rate_active(vat_rate)) AS ready,
         jsonb_agg(jsonb_strip_nulls(jsonb_build_object('item_id',item_id,'unit_id',unit_id,'qty',buy_qty,
           'service_label',CASE WHEN kind='subcontract' THEN label END,'service_unit',CASE WHEN kind='subcontract' THEN unit END,
           'unit_price_centimes',CASE WHEN incl THEN round(unit_price_ht::numeric*(10000+vat_rate)/10000)::bigint ELSE unit_price_ht END,
           'vat_rate_bp',vat_rate)) ORDER BY pos) AS po_lines,
         jsonb_agg(jsonb_strip_nulls(jsonb_build_object('item_id',item_id,'unit_id',unit_id,'text',label,'qty',buy_qty)) ORDER BY pos) AS site_lines
    FROM rows GROUP BY supplier_id,(pos-1)/(CASE WHEN is_site THEN 100 ELSE 200 END) ORDER BY supplier_id,min(pos)
  LOOP
    IF g.ready IS DISTINCT FROM true OR NOT EXISTS(SELECT 1 FROM public.suppliers WHERE id=g.supplier_id AND company_id=q.company_id AND active) THEN
      RAISE EXCEPTION 'calc_purchase_incomplete';
    END IF;
    IF is_site THEN
      req:=app.draft_site_request_once(gen_random_uuid(),p,NULL,'',g.site_lines);
      po:=app.site_request_to_po_once(gen_random_uuid(),req,g.supplier_id,g.po_lines,NULL);
    ELSE
      po:=app.create_purchase_order(g.supplier_id,g.po_lines,NULL);
    END IF;
    UPDATE public.purchase_orders SET project_id=p WHERE id=po AND company_id=q.company_id;
    INSERT INTO public.calc_purchase_links VALUES(q.company_id,p_id,po);
    ids:=array_append(ids,po);
  END LOOP;
  RETURN ids;
END $$;

ALTER FUNCTION app._calc_usual_supplier(uuid,text) OWNER TO app_owner;
ALTER FUNCTION app._calc_purchase_needs(uuid,jsonb,uuid) OWNER TO app_owner;
ALTER FUNCTION app.calc_purchase_plan(uuid,jsonb,uuid) OWNER TO app_owner;
ALTER FUNCTION app.purchase_orders_create_from_calc(uuid,uuid,jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._calc_usual_supplier(uuid,text),app._calc_purchase_needs(uuid,jsonb,uuid),
 app.calc_purchase_plan(uuid,jsonb,uuid),app.purchase_orders_create_from_calc(uuid,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.calc_purchase_plan(uuid,jsonb,uuid),app.purchase_orders_create_from_calc(uuid,uuid,jsonb) TO app_user;

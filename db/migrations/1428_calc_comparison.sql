-- Live sources only: the frozen calculation, the signed quote, posted invoices, and Projets.
CREATE FUNCTION app._calc_job_margins(p_id uuid)
RETURNS TABLE(estimated bigint, quoted bigint, actual bigint, invoiced_ht bigint)
LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT e.price_centimes - e.cost_centimes, q.ht_centimes - q.estimate_cost_centimes,
         a.gross_margin_centimes, billed.ht
    FROM public.calc_project_links j
    JOIN public.calc_estimates e ON e.company_id = j.company_id AND e.id = j.estimate_id
    JOIN public.calc_quote_links k ON k.company_id = j.company_id AND k.estimate_id = e.id AND k.detached_at IS NULL
    JOIN public.quotes q ON q.company_id = k.company_id AND q.id = k.quote_id
    CROSS JOIN LATERAL app.project_actuals(j.project_id) a
    LEFT JOIN LATERAL (
      SELECT sum(CASE WHEN i.kind = 'credit_note' THEN -i.ht_centimes ELSE i.ht_centimes END)::bigint AS ht
        FROM public.invoices i
        LEFT JOIN public.invoices original ON original.id = i.corrects_invoice_id AND original.company_id = i.company_id
        LEFT JOIN public.sales_orders so ON so.id = coalesce(i.sales_order_id, original.sales_order_id) AND so.company_id = i.company_id
       WHERE i.company_id = j.company_id AND i.status = 'posted' AND i.kind IN ('invoice','credit_note')
         AND (coalesce(i.project_id, original.project_id) = j.project_id OR (coalesce(i.project_id, original.project_id) IS NULL AND so.quote_id = q.id))
    ) billed ON true
   WHERE j.company_id = app.current_company_id() AND j.estimate_id = p_id AND app.can_see_project(j.project_id)
$$;

CREATE FUNCTION app.projects_calc_compare(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  p uuid;
  sheet jsonb;
  act jsonb;
  kinds jsonb;
  items jsonb;
  lots jsonb;
  m record;
BEGIN
  PERFORM app._calc_bridge_require('pro');
  IF NOT EXISTS (SELECT 1 FROM public.calc_estimates WHERE company_id = c AND id = p_id) THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT project_id INTO p FROM public.calc_project_links WHERE company_id = c AND estimate_id = p_id;
  IF p IS NULL THEN RETURN NULL; END IF;
  sheet := app.project_sheet(p);
  act := sheet -> 'actual';
  SELECT jsonb_agg(jsonb_build_object('kind', k.kind, 'plannedCentimes', coalesce(planned.cents, 0),
                  'actualCentimes', k.cents) ORDER BY k.pos) INTO kinds
    FROM (VALUES
      (1,'material',(act->>'materialsCentimes')::bigint),
      (2,'labour',(act->>'labourCentimes')::bigint),
      (3,'subcontract',(act#>>'{otherByKind,subcontracting}')::bigint),
      (4,'equipment',(act#>>'{otherByKind,equipment}')::bigint),
      (5,'transport',(act#>>'{otherByKind,transport}')::bigint),
      -- Projets records no separate overhead actual. Untagged costs stay in Other.
      (6,'overhead',NULL::bigint),
      -- Aléas / risque is a planned reserve; no cost is ever booked against it.
      (7,'risk',NULL::bigint),
      (8,'other',(act->>'otherCentimes')::bigint - (act#>>'{otherByKind,subcontracting}')::bigint
            - (act#>>'{otherByKind,equipment}')::bigint - (act#>>'{otherByKind,transport}')::bigint)
    ) k(pos, kind, cents)
    LEFT JOIN (SELECT b.cost_sub_kind, sum(b.planned_centimes) AS cents FROM public.project_budget_lines b
                WHERE b.company_id = c AND b.project_id = p GROUP BY b.cost_sub_kind) planned ON planned.cost_sub_kind = k.kind;
  WITH planned AS (
    SELECT b.item_id, CASE WHEN bool_and(b.planned_qty IS NOT NULL) THEN sum(b.planned_qty) END AS qty
      FROM public.project_budget_lines b WHERE b.company_id = c AND b.project_id = p AND b.item_id IS NOT NULL GROUP BY b.item_id
  ), issued AS (
    SELECT s.item_id, -sum(s.qty_base) AS qty FROM public.stock_movements s
     WHERE s.company_id = c AND s.project_id = p GROUP BY s.item_id
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('itemId', i.id, 'name', i.name, 'unit', u.code,
           'plannedQty', CASE WHEN b.item_id IS NULL THEN '0' ELSE trim_scale(b.qty)::text END,
           'issuedQty', trim_scale(coalesce(x.qty, 0))::text) ORDER BY i.name, i.id), '[]'::jsonb) INTO items
    FROM planned b FULL JOIN issued x USING (item_id)
    JOIN public.items i ON i.id = coalesce(b.item_id, x.item_id) AND i.company_id = c
    JOIN public.units u ON u.id = i.base_unit_id AND u.company_id = c;
  IF app.construction_pack_on() AND app.has_permission('sites.view') AND
       EXISTS (SELECT 1 FROM public.chantiers WHERE company_id = c AND project_id = p) THEN
    lots := app.chantier_costs_by_lot(p, false);
  END IF;
  SELECT * INTO m FROM app._calc_job_margins(p_id);
  RETURN jsonb_build_object('projectId', p, 'byKind', kinds, 'byItem', items, 'byLot', lots,
    'plannedCentimes', (sheet#>>'{planned,totalCentimes}')::bigint, 'actualCentimes', (act->>'totalCostCentimes')::bigint,
    'estimatedMarginCentimes', m.estimated, 'quotedMarginCentimes', m.quoted, 'actualMarginCentimes', m.actual,
    'invoicedHtCentimes', m.invoiced_ht);
END $$;

CREATE FUNCTION app.projects_calc_margins() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._calc_bridge_require('pro');
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('templateKey', t.key, 'jobs', t.jobs,
     'estimatedMarginCentimes', t.estimated, 'quotedMarginCentimes', t.quoted, 'actualMarginCentimes', t.actual,
     'invoicedHtCentimes', t.invoiced) ORDER BY t.key NULLS LAST)
    FROM (SELECT e.template_key AS key, count(*) AS jobs, sum(m.estimated) AS estimated, sum(m.quoted) AS quoted,
                 sum(m.actual) AS actual, sum(m.invoiced_ht) AS invoiced
            FROM public.calc_project_links j JOIN public.calc_estimates e ON e.company_id = j.company_id AND e.id = j.estimate_id
            CROSS JOIN LATERAL app._calc_job_margins(j.estimate_id) m
           WHERE j.company_id = app.current_company_id() AND app.can_see_project(j.project_id)
           GROUP BY e.template_key) t),'[]'::jsonb);
END $$;

ALTER FUNCTION app._calc_job_margins(uuid) OWNER TO app_owner;
ALTER FUNCTION app.projects_calc_compare(uuid) OWNER TO app_owner;
ALTER FUNCTION app.projects_calc_margins() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._calc_job_margins(uuid), app.projects_calc_compare(uuid), app.projects_calc_margins() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.projects_calc_compare(uuid), app.projects_calc_margins() TO app_user;

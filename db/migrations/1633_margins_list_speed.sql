-- 1633. The Marges page: the list of sites and contracts asks for the caller's project rights once, not once per row.
--
-- app.money_margins (1548) checked app.can_see_project and app.can_see_site on every row. Each call reads about 20
-- permissions (4 to 13 ms a site), and a plan made on old statistics ran them on every (site, project) pair before the
-- join: 100 sites and 200 projects passed the 15 s limit. Same trap and same cure as 0250.
--
-- Now: app.visible_projects(false), the set form of app.can_see_project (0250), read once. app.can_see_site adds nothing
-- for a site: for a project that has a chantier, both rules are "owner, sites.view_all, or member of the site".
-- Nothing else changes: the rest of the function is 1548's, word for word. Same figures, same rights, same errors.

CREATE OR REPLACE FUNCTION app.money_margins(p_scope text, p_id uuid, p_search text)
  RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  tier text;
  basis text;
  scopes text[] := ARRAY['site','product','price'];
  project uuid;
  item uuid;
  unit_code text;
  title text;
  hidden uuid[];
  proof jsonb := '[]';
  entries jsonb;
  choices jsonb;
  issues text[] := '{}';
  act app.project_actuals;
  revenue numeric;
  cost numeric;
  margin numeric;
  incomplete boolean;
  stock_access boolean;
  mixed boolean;
BEGIN
  PERFORM app.require_member();
  IF app._payroll_ai_channel()
     OR EXISTS (SELECT 1 FROM public.enrolled_devices WHERE id = app.current_device_id() AND kind = 'shop')
     OR EXISTS (SELECT 1 FROM public.users WHERE id = app.current_user_id() AND is_shop_account)
     OR NOT (app.is_owner() OR (app.has_permission('cash.view') AND app.has_permission('payments.view')
                                AND app.has_permission('supplier_payments.view'))) THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  PERFORM app.require_permission('sales.view');
  PERFORM app.require_permission('sale_prices.view');
  PERFORM app.require_permission('purchases.view');
  PERFORM app.require_permission('purchase_prices.view');
  PERFORM app.require_permission('expenses.view');
  PERFORM app.require_permission('costs.view');
  SELECT co.plan_tier::text, co.cost_basis::text INTO tier, basis
    FROM public.companies co WHERE co.id = c AND co.weekly_money_brief;
  IF NOT FOUND OR tier NOT IN ('pro','marches') THEN RETURN '{"state":"off"}'; END IF;
  IF tier = 'marches' AND app.has_permission('contracts.view') THEN scopes := array_append(scopes,'contract'); END IF;
  IF p_scope IS NULL OR NOT p_scope = ANY(scopes) THEN RAISE EXCEPTION 'forbidden_role'; END IF;
  hidden := app.hidden_stock_locations();
  stock_access := app.can_see_stock_value() AND app.has_permission('stock.view_movements')
                  AND 'sites_all' = ANY(app.project_access()) AND cardinality(hidden) = 0;

  -- Search and detail use the same subject predicate. An inaccessible ID behaves like an absent one.
  -- visible: read once, never per row (1633). MATERIALIZED on purpose: no plan may run it again inside a join.
  WITH visible(id) AS MATERIALIZED (
    SELECT app.visible_projects(false)
  ), subjects(id, name, project_id, item_id) AS (
    SELECT p.id, p.name, p.id, NULL::uuid FROM public.chantiers ch
      JOIN public.projects p ON p.company_id = c AND p.id = ch.project_id
     WHERE p_scope = 'site' AND ch.company_id = c AND p.id IN (SELECT v.id FROM visible v)
    UNION ALL
    SELECT k.id, k.number || ' · ' || k.object, k.project_id, NULL FROM public.contracts k
     WHERE p_scope = 'contract' AND k.company_id = c AND k.project_id IN (SELECT v.id FROM visible v)
    UNION ALL
    SELECT p.id, p.name, NULL, p.stock_item_id FROM public.products p
     WHERE p_scope = 'product' AND p.company_id = c
    UNION ALL
    SELECT i.id, i.name, NULL, i.id FROM public.items i WHERE p_scope = 'price' AND i.company_id = c
  ), hits AS (
    SELECT * FROM subjects WHERE CASE WHEN p_id IS NOT NULL THEN id = p_id
      ELSE strpos(lower(name), lower(coalesce(p_search,''))) > 0 END ORDER BY name, id LIMIT 41
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) ORDER BY name, id),'[]'),
         min(name), (array_agg(project_id))[1], (array_agg(item_id))[1]
    INTO choices, title, project, item FROM hits;
  IF p_id IS NULL THEN
    RETURN jsonb_build_object('state','list','scopes',scopes,'items',choices - 40,'more',jsonb_array_length(choices)>40);
  END IF;
  IF title IS NULL THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT u.code INTO unit_code FROM public.items i JOIN public.units u ON u.company_id = c AND u.id = i.base_unit_id
    WHERE i.company_id = c AND i.id = item;

  IF p_scope = 'price' THEN
    -- Like 1445, compare per 100 base units. Only actual bills. Never reprice
    -- a historic purchase with today's conversion factor.
    WITH purchases AS (
      SELECT b.id, b.invoice_date, concat_ws(' · ',sp.name,b.supplier_ref,l.position::text) AS supplier_ref, l.position,
        CASE WHEN basis = 'ttc' THEN l.line_total_centimes ELSE l.line_total_centimes - l.vat_centimes END AS amount,
        CASE WHEN l.unit_id = i.base_unit_id THEN l.qty
             WHEN rl.unit_id = l.unit_id AND rl.qty = l.qty AND rl.item_id = item THEN rl.qty_base
             WHEN l.receipt_line_id IS NULL AND m.item_id = item AND m.movement_type = 'receipt' THEN m.qty_base END AS qty
      FROM public.supplier_invoice_lines l
      JOIN public.supplier_invoices b ON b.company_id = c AND b.id = l.supplier_invoice_id
      JOIN public.items i ON i.company_id = c AND i.id = item
      JOIN public.suppliers sp ON sp.company_id = c AND sp.id = b.supplier_id
      LEFT JOIN public.receipt_lines rl ON rl.company_id = c AND rl.id = l.receipt_line_id
      LEFT JOIN public.stock_movements m ON m.company_id = c AND m.id = l.stock_movement_id
      WHERE l.company_id = c AND l.item_id = item AND b.kind = 'invoice' AND b.status = 'confirmed'
        AND l.return_qty IS NULL AND l.qty > 0 AND app._finance_document_visible(c,'infinity'::date,NULL,b.id,hidden)
    )
    SELECT coalesce(jsonb_agg(app._margin_row('price', id, supplier_ref, invoice_date,
      round(amount::numeric * 100 / nullif(qty,0)), NULL, qty, amount) ORDER BY invoice_date DESC, id, position),'[]'),
      bool_or(qty IS NULL OR amount IS NULL) INTO proof, incomplete FROM purchases;
    IF incomplete THEN issues := array_append(issues,'conversion'); END IF;
  ELSIF p_scope = 'product' THEN
    IF item IS NULL THEN issues := array_append(issues,'unlinked'); END IF;
    -- Count each billed line, including signed credits. Value only a whole
    -- uniquely invoiced delivery. Financial credits alone do not return stock.
    WITH billed AS MATERIALIZED (
      SELECT i.id, i.display_number, i.invoice_date, i.kind, l.id AS line, l.position, l.qty_base,
        l.delivery_note_line_id AS delivery, l.return_to, l.ht_centimes,
        app._finance_document_visible(c,'infinity'::date,i.id,NULL,hidden)
          AND (i.corrects_invoice_id IS NULL OR app._finance_document_visible(c,'infinity'::date,i.corrects_invoice_id,NULL,hidden)) AS visible
      FROM public.invoice_lines l JOIN public.invoices i ON i.company_id = c AND i.id = l.invoice_id
      WHERE l.company_id = c AND l.item_id = item AND i.status = 'posted' AND i.kind IN ('invoice','credit_note')
    ), valued AS (
      SELECT b.*, v.cost, v.move_id, v.qty, v.unpriced, v.prior,
        count(*) FILTER (WHERE b.kind = 'invoice') OVER (PARTITION BY b.delivery) AS links
      FROM billed b
      LEFT JOIN LATERAL (
        SELECT -sum(m.value_centimes) AS cost, (array_agg(m.id ORDER BY m.seq))[1] AS move_id,
          abs(sum(m.qty_base)) AS qty, bool_or(m.value_centimes = 0) AS unpriced,
          bool_or(app._cost_basis_at_movement(c,m.seq,m.created_at)::text <> basis) AS prior
        FROM public.stock_movements m
        WHERE stock_access AND m.company_id = c AND m.item_id = item
          AND (m.project_id IS NULL OR app.can_see_project(m.project_id))
          AND ((b.kind = 'invoice' AND m.source_type = 'delivery_note_line' AND m.source_id = b.delivery AND m.movement_type = 'delivery')
            OR (b.kind = 'credit_note' AND b.return_to IS NOT NULL AND m.source_type = 'invoice_line' AND m.source_id = b.line AND m.movement_type = 'customer_return'))
          AND NOT EXISTS (SELECT 1 FROM public.stock_movements rev WHERE rev.company_id = c AND rev.reverses_id = m.id)
      ) v ON true
    ), matched AS (
      SELECT *, (kind = 'invoice' OR return_to IS NOT NULL) AS needs_cost,
        (qty = qty_base AND NOT unpriced AND NOT prior AND (kind <> 'invoice' OR links = 1)) AS ok
      FROM valued WHERE visible
    )
    SELECT coalesce(jsonb_agg(app._margin_row(CASE WHEN kind = 'invoice' THEN 'sale' ELSE 'credit' END,
      id,display_number,invoice_date,CASE WHEN kind = 'invoice' THEN ht_centimes ELSE -ht_centimes END,NULL,qty_base)
      ORDER BY invoice_date,id,position),'[]') ||
      coalesce(jsonb_agg(app._margin_row('sold',move_id,display_number,invoice_date,matched.cost,NULL,qty)
      ORDER BY invoice_date,id,position) FILTER (WHERE needs_cost AND ok),'[]'),
      bool_or(needs_cost AND ok IS NOT TRUE)
      INTO proof, incomplete FROM matched;
    IF stock_access IS NOT TRUE THEN issues := array_append(issues,'restricted');
    ELSIF incomplete THEN issues := array_append(issues,'unmatched'); END IF;

    -- Closed production is context only. Its costs are already embedded in
    -- stock value. Never apportion an entire run or project across invoices.
    IF stock_access AND app.has_permission('production.manage') THEN
      WITH runs AS (
        SELECT r.id, r.number::text AS ref, (r.closed_at AT TIME ZONE 'Africa/Casablanca')::date AS day,
          (SELECT -sum(m.value_centimes) FROM public.stock_movements m
            WHERE m.company_id = c AND m.source_type = 'material_usage'
              AND EXISTS (SELECT 1 FROM public.material_usages u WHERE u.company_id = c AND u.id = m.source_id AND u.run_id = r.id)
              AND NOT EXISTS (SELECT 1 FROM public.stock_movements rv WHERE rv.company_id = c AND rv.reverses_id = m.id)) AS material,
          (SELECT sum(t.minutes) FROM public.run_step_totals t WHERE t.company_id = c AND t.run_id = r.id) AS minutes,
          (SELECT sum(t.labour_centimes) FROM public.run_step_totals t WHERE t.company_id = c AND t.run_id = r.id) AS labour
        FROM public.production_runs r WHERE r.company_id = c AND r.product_id = p_id AND r.status = 'closed'
          AND (r.project_id IS NULL OR app.can_see_project(r.project_id))
      )
      SELECT coalesce(jsonb_agg(app._margin_row('runMaterial',id,ref,day,material) ORDER BY day,id),'[]')
          || coalesce(jsonb_agg(app._margin_row('runTime',id,ref,day,labour,minutes) ORDER BY day,id),'[]')
        INTO entries FROM runs;
      proof := proof || entries;
    END IF;
  ELSE
    -- 1140 bills by décompte. 1428 uses the original invoice's project
    -- for credits. Never use contract price, planned sales or cash receipts.
    WITH billed AS MATERIALIZED (
      SELECT i.id, i.display_number, i.invoice_date, i.ht_centimes, i.kind,
        app._finance_document_visible(c,'infinity'::date,i.id,NULL,hidden)
          AND (i.corrects_invoice_id IS NULL OR app._finance_document_visible(c,'infinity'::date,i.corrects_invoice_id,NULL,hidden)) AS visible
      FROM public.invoices i
      LEFT JOIN public.invoices orig ON orig.company_id = c AND orig.id = i.corrects_invoice_id
      WHERE i.company_id = c AND i.status = 'posted' AND i.kind IN ('invoice','credit_note')
        AND CASE WHEN p_scope = 'contract' THEN EXISTS (
          SELECT 1 FROM public.decomptes d WHERE d.company_id = c AND d.contract_id = p_id
            AND d.invoice_id = coalesce(i.corrects_invoice_id,i.id))
        ELSE coalesce(orig.project_id,i.project_id) = project END
    )
    SELECT coalesce(jsonb_agg(app._margin_row(CASE WHEN kind = 'invoice' THEN 'sale' ELSE 'credit' END,
      id,display_number,invoice_date,CASE WHEN kind = 'invoice' THEN ht_centimes ELSE -ht_centimes END)
      ORDER BY invoice_date,id) FILTER (WHERE visible),'[]'), bool_or(NOT visible)
      INTO proof, incomplete FROM billed;

    IF incomplete THEN
      issues := array_append(issues,'restricted');
    ELSIF p_scope = 'contract' AND (
      EXISTS (SELECT 1 FROM public.contracts k WHERE k.company_id = c AND k.project_id = project AND k.id <> p_id)
      OR EXISTS (SELECT 1 FROM public.invoices i WHERE i.company_id = c AND i.project_id = project
                   AND i.kind = 'invoice' AND i.status = 'posted' AND NOT EXISTS (
                     SELECT 1 FROM public.decomptes d WHERE d.company_id = c AND d.contract_id = p_id AND d.invoice_id = i.id))
    ) THEN
      issues := array_append(issues,'shared');
    ELSE
      act := app.project_actuals(project);
      IF stock_access IS NOT TRUE THEN issues := array_append(issues,'restricted'); END IF;
      SELECT coalesce(jsonb_agg(app._margin_row('material',m.id,i.name,
        (m.occurred_at AT TIME ZONE 'Africa/Casablanca')::date,-m.value_centimes) ORDER BY m.seq),'[]'),
        bool_or(m.value_centimes = 0)
        INTO entries,incomplete
        FROM public.stock_movements m JOIN public.items i ON i.company_id = c AND i.id = m.item_id
       WHERE stock_access AND m.company_id = c AND m.project_id = project;
      IF incomplete THEN issues := array_append(issues,'unpriced'); END IF;
      proof := proof || entries;

      -- Both stock and non-stock switch adjustments appear exactly once.
      SELECT coalesce(jsonb_agg(app._margin_row(CASE WHEN x.kind = 'materials' THEN 'material'
          WHEN x.kind = 'subcontracting' THEN 'subcontract' ELSE 'other' END,
          x.doc_id,x.label,x.doc_date,x.amount_centimes) ORDER BY x.doc_date,x.id,x.kind),'[]')
        INTO entries FROM app.project_cost_lines(project) x
       WHERE (stock_access OR x.kind <> 'materials')
         AND (x.source <> 'supplier_invoice_line' OR app._finance_document_visible(c,'infinity'::date,NULL,x.doc_id,hidden));
      proof := proof || entries;

      -- Expose the 1262 reconciled components, never a rate, wage or person.
      -- Time evidence is grouped independently; priced attendance overrides
      -- overlapping costs but does not convert half-days to invented hours.
      WITH logs AS (
        SELECT 'steps' AS kind, r.id, r.number::text AS ref, NULL::date AS day, sum(m.minutes) AS minutes
        FROM app._run_minutes(c) m JOIN public.production_runs r ON r.id = m.run_id AND r.company_id = c
        WHERE r.project_id = project GROUP BY r.id,r.number
        UNION ALL
        SELECT 'sheets',project,NULL,l.work_date,sum(l.minutes)
        FROM public.timesheet_lines l WHERE l.company_id = c AND l.project_id = project AND l.status = 'validated'
        GROUP BY l.work_date
        UNION ALL
        SELECT 'days',project,NULL,a.work_date,NULL
        FROM app._project_attendance_days(c,project) a GROUP BY a.work_date
      )
      SELECT coalesce(jsonb_agg(app._margin_row(kind,id,ref,day,NULL,minutes) ORDER BY kind,day,id),'[]')
        INTO entries FROM logs;
      IF jsonb_array_length(entries) > 0 THEN
        proof := proof || entries || jsonb_build_array(app._margin_row('labour',project,NULL,NULL,
          act.labour_centimes,act.labour_minutes));
      END IF;
      IF EXISTS (SELECT 1 FROM public.timesheet_lines t WHERE t.company_id = c AND t.project_id = project
                 AND (t.status <> 'validated' OR t.hourly_cost_centimes = 0))
        OR EXISTS (SELECT 1 FROM public.production_runs r WHERE r.company_id = c AND r.project_id = project
                   AND (r.status <> 'closed' OR r.needs_check))
        OR EXISTS (
          SELECT 1 FROM public.attendance_sheets s JOIN public.attendance_days d ON d.company_id = c AND d.sheet_id = s.id
          WHERE s.company_id = c AND s.project_id = project AND s.status = 'valide' AND d.state IN ('present','demi')
            AND NOT EXISTS (SELECT 1 FROM app._project_attendance_days(c,project) a
                             WHERE a.work_date = d.work_date AND a.employee_id = d.employee_id)
          GROUP BY d.work_date,d.employee_id HAVING sum(CASE WHEN d.entry = 'reversal' THEN -1 ELSE 1 END
            * CASE WHEN d.state = 'present' THEN 2 ELSE 1 END) > 0)
        THEN issues := array_append(issues,'pending'); END IF;
      SELECT EXISTS(SELECT 1 FROM app.project_cost_basis_markers(ARRAY[project]) WHERE marker = 'ttc_before_switch') INTO mixed;
      IF mixed THEN basis := 'ttc'; END IF;
    END IF;
  END IF;

  IF p_scope <> 'price' THEN
    SELECT sum((v->>'centimes')::numeric) FILTER (WHERE v->>'kind' IN ('sale','credit')),
           sum((v->>'centimes')::numeric) FILTER (WHERE v->>'kind' IN ('material','labour','subcontract','other','sold'))
      INTO revenue,cost FROM jsonb_array_elements(proof) v;
    IF revenue IS NULL THEN issues := array_append(issues,'noSales'); END IF;
    IF cost IS NULL THEN issues := array_append(issues,'noCosts'); END IF;
    IF stock_access AND act.total_cost_centimes IS NOT NULL AND cost IS DISTINCT FROM act.total_cost_centimes THEN
      issues := array_append(issues,'unreconciled');
    END IF;
    IF cardinality(issues) = 0 THEN margin := revenue - cost; END IF;
  END IF;
  RETURN jsonb_build_object('state','detail','name',title,'unit',unit_code,'basis',basis,
    'sales',revenue::text,'costs',cost::text,'margin',margin::text,'issues',issues,'rows',proof);
END
$$;
ALTER FUNCTION app.money_margins(text,uuid,text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.money_margins(text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.money_margins(text,uuid,text) TO app_user;

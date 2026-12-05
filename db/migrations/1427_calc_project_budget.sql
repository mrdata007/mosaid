-- Phase 3. The accepted quote and its frozen calculation seed exactly one project budget.
-- A bridge holds identities only. Acceptance, freezing and later actuals belong to Projets.
ALTER TABLE public.calc_lines ADD UNIQUE (company_id, id);
ALTER TABLE public.project_budget_lines
  ADD COLUMN cost_sub_kind text CHECK (cost_sub_kind IN ('material','labour','subcontract','equipment','transport','overhead','risk','other')),
  ADD COLUMN calc_line_id uuid,
  ADD FOREIGN KEY (company_id, calc_line_id) REFERENCES public.calc_lines (company_id, id);
CREATE UNIQUE INDEX project_budget_calc_line_uq ON public.project_budget_lines (calc_line_id) WHERE calc_line_id IS NOT NULL;

CREATE TABLE public.calc_project_links (
  company_id uuid NOT NULL REFERENCES public.companies(id),
  estimate_id uuid PRIMARY KEY,
  project_id uuid NOT NULL UNIQUE,
  FOREIGN KEY (company_id, estimate_id) REFERENCES public.calc_estimates(company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects(company_id, id)
);
ALTER TABLE public.calc_project_links OWNER TO app_owner;
ALTER TABLE public.calc_project_links ENABLE ROW LEVEL SECURITY;
CREATE POLICY calc_project_links_company ON public.calc_project_links FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
-- No table grants. The destination op and the source rights are both required.
CREATE FUNCTION app._calc_bridge_require(p_plan text, p_pack boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._calc_require('calc.price');
  PERFORM app.require_permission('costs.view');
  IF NOT app.is_owner() THEN RAISE EXCEPTION 'forbidden_role'; END IF;
  IF (p_plan = 'marches' AND app.company_plan_tier() IS DISTINCT FROM 'marches') OR
     (p_plan = 'pro' AND app.company_plan_tier() NOT IN ('pro','marches')) THEN
    RAISE EXCEPTION 'plan_module_locked';
  END IF;
  IF p_pack AND NOT app.construction_pack_on() THEN RAISE EXCEPTION 'pack_off'; END IF;
END $$;

CREATE FUNCTION app._calc_won_quote(p_id uuid, p_lock boolean DEFAULT true) RETURNS public.quotes
LANGUAGE plpgsql VOLATILE SET search_path = app, public, pg_temp AS $$
DECLARE
  q public.quotes%ROWTYPE;
BEGIN
  -- Serialize different event ids and all three downstream writers on the same job.
  IF p_lock THEN
    PERFORM 1 FROM public.calc_estimates e WHERE e.company_id = app.current_company_id() AND e.id = p_id FOR UPDATE;
  ELSE
    PERFORM 1 FROM public.calc_estimates e WHERE e.company_id = app.current_company_id() AND e.id = p_id;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT x.* INTO q FROM public.calc_quote_links k
    JOIN public.quotes x ON x.company_id = k.company_id AND x.id = k.quote_id
    JOIN public.calc_estimates e ON e.company_id = k.company_id AND e.id = k.estimate_id
   WHERE k.company_id = app.current_company_id() AND k.estimate_id = p_id
     AND k.detached_at IS NULL AND e.frozen_at IS NOT NULL AND x.status = 'accepted';
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  RETURN q;
END $$;

-- Spread a rounded per-unit section first across its cost categories, then across the source
-- lines in each category. The section total, category totals and source-line links all reconcile.
CREATE FUNCTION app._calc_budget_rows(p_estimate uuid)
RETURNS TABLE(line_id uuid, section_id uuid, category text, item_id uuid, planned_qty numeric, cents bigint)
LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  WITH lines AS MATERIALIZED (
    SELECT l.*, s.mode, CASE WHEN s.mode = 'per_unit' THEN s.qty ELSE 1 END AS multiplier,
           s.cost_centimes AS section_total
      FROM public.calc_lines l JOIN public.calc_sections s ON s.id = l.section_id
     WHERE l.company_id = app.current_company_id() AND l.estimate_id = p_estimate
  ), categories AS (
    SELECT l.section_id, l.cost_category, max(l.section_total) AS section_total,
           sum(l.cost_centimes)::bigint AS weight,
           array_agg(l.id ORDER BY l.position, l.id) AS ids,
           array_agg(l.cost_centimes ORDER BY l.position, l.id) AS weights
      FROM lines l WHERE l.mode = 'per_unit' GROUP BY l.section_id, l.cost_category
  ), shares AS (
    SELECT c.section_id,
           unnest(array_agg(c.cost_category ORDER BY c.cost_category)) AS category,
           unnest(app._calc_spread(array_agg(c.weight ORDER BY c.cost_category), max(c.section_total))) AS amount
      FROM categories c GROUP BY c.section_id
  ), allocated AS (
    SELECT unnest(c.ids) AS id, unnest(app._calc_spread(c.weights, a.amount)) AS cents
      FROM categories c JOIN shares a ON a.section_id = c.section_id AND a.category = c.cost_category
  )
  SELECT l.id, l.section_id, l.cost_category, l.item_id,
         CASE WHEN l.item_id IS NOT NULL AND l.cost_category = 'material'
                THEN round(l.qty * l.multiplier * app._calc_unit_factor(l.item_id, l.unit), 3)
              WHEN l.cost_category = 'labour' AND lower(btrim(l.unit)) IN ('h','hr','heure','heures','ساعة')
                THEN round(l.qty * l.multiplier * 60, 3)
              WHEN l.cost_category = 'labour' AND lower(btrim(l.unit)) IN ('min','mn','minute','minutes','دقيقة')
                THEN round(l.qty * l.multiplier, 3) END,
         CASE WHEN l.mode = 'per_unit' THEN a.cents ELSE l.cost_centimes END
    FROM lines l LEFT JOIN allocated a ON a.id = l.id
$$;

CREATE FUNCTION app._calc_seed_budget(p_id uuid, p_project uuid, p_site boolean) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  q public.quotes%ROWTYPE;
  e public.calc_estimates%ROWTYPE;
  v_project uuid;
  v_existing uuid;
  v_is_site boolean;
  r record;
  v_lot uuid;
  v_name text;
  suffix text;
  n integer;
  lots jsonb := '{}';
BEGIN
  PERFORM app._calc_bridge_require('pro', p_site);
  PERFORM app.require_permission('projects.manage');
  IF p_site THEN PERFORM app.require_permission('sites.manage'); END IF;
  q := app._calc_won_quote(p_id);
  SELECT * INTO e FROM public.calc_estimates WHERE company_id = c AND id = p_id;
  SELECT project_id INTO v_existing FROM public.calc_project_links WHERE company_id = c AND estimate_id = p_id;
  IF v_existing IS NOT NULL THEN
    IF NOT app.can_see_project(v_existing) THEN RAISE EXCEPTION 'not_found'; END IF;
    IF p_project IS NOT NULL AND p_project <> v_existing THEN RAISE EXCEPTION 'already_decided'; END IF;
    IF p_site AND NOT EXISTS (SELECT 1 FROM public.chantiers WHERE company_id = c AND project_id = v_existing) THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    RETURN v_existing;
  END IF;
  IF EXISTS (SELECT 1 FROM public.calc_lines l WHERE l.estimate_id = p_id AND l.cost_centimes IS NULL) THEN
    RAISE EXCEPTION 'calc_costs_missing';
  END IF;
  v_project := coalesce(p_project, q.project_id);
  IF p_project IS NOT NULL AND q.project_id IS NOT NULL AND p_project <> q.project_id THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF v_project IS NULL THEN
    v_project := app.create_project(left(e.title, 120), 'placeholder:web');
  ELSIF NOT app.can_see_project(v_project) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  PERFORM 1 FROM public.projects p WHERE p.company_id = c AND p.id = v_project AND p.status = 'draft' FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.project_budgets b WHERE b.project_id = v_project AND b.frozen_at IS NOT NULL) THEN
    RAISE EXCEPTION 'budget_frozen';
  END IF;
  IF EXISTS (SELECT 1 FROM public.projects WHERE id = v_project AND customer_id IS NOT NULL AND customer_id <> q.customer_id) THEN
    RAISE EXCEPTION 'calc_customer_changed';
  END IF;
  UPDATE public.projects SET customer_id = q.customer_id WHERE company_id = c AND id = v_project AND customer_id IS NULL;
  -- Preserve a hand-entered draft budget. Appending it would double-count the accepted estimate.
  IF EXISTS (SELECT 1 FROM public.project_budget_lines b WHERE b.project_id = v_project) THEN
    RAISE EXCEPTION 'calc_budget_not_empty';
  END IF;
  -- Same rule for the lot plan: seeded lots beside typed ones would count the job twice.
  IF p_site AND EXISTS (SELECT 1 FROM public.project_lots l WHERE l.company_id = c AND l.project_id = v_project) THEN
    RAISE EXCEPTION 'calc_budget_not_empty';
  END IF;
  SELECT EXISTS(SELECT 1 FROM public.chantiers WHERE company_id = c AND project_id = v_project) INTO v_is_site;
  IF v_is_site AND NOT p_site THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF p_site THEN
    IF NOT v_is_site THEN
      PERFORM app.create_chantier_once(gen_random_uuid(), v_project, NULL, NULL, '{}'::jsonb, 'direct', NULL);
    END IF;
    IF (SELECT count(DISTINCT coalesce(s.group_id, s.id)) FROM public.calc_sections s WHERE s.estimate_id = p_id) > 60 THEN
      RAISE EXCEPTION 'calc_group_sections';
    END IF;
    FOR r IN SELECT coalesce(s.group_id, s.id) AS source_id, coalesce(g.title, s.title) AS title,
                    sum(s.cost_centimes)::bigint AS amount
               FROM public.calc_sections s LEFT JOIN public.calc_groups g ON g.id = s.group_id
              WHERE s.estimate_id = p_id GROUP BY 1, 2 ORDER BY min(s.position), 1 LOOP
      v_name := left(r.title, 120);
      n := 1;
      WHILE EXISTS (SELECT 1 FROM public.project_lots l WHERE l.project_id = v_project AND lower(l.name) = lower(v_name)) LOOP
        n := n + 1;
        suffix := ' (' || n || ')';
        v_name := left(r.title, 120 - length(suffix)) || suffix;
      END LOOP;
      v_lot := app.save_project_lot(v_project, jsonb_build_object('name', v_name, 'planned_amount_centimes', r.amount));
      lots := lots || jsonb_build_object(r.source_id::text, v_lot);
    END LOOP;
  END IF;
  INSERT INTO public.project_budget_lines(company_id, project_id, kind, cost_sub_kind, calc_line_id, item_id, planned_qty, planned_centimes, lot_id)
  SELECT c, v_project, (CASE WHEN b.category IN ('material','labour','overhead') THEN b.category ELSE 'other' END)::app.budget_line_kind,
         b.category, b.line_id, CASE WHEN b.category = 'material' THEN b.item_id END, b.planned_qty, b.cents,
         (lots ->> coalesce(s.group_id, s.id)::text)::uuid
    FROM app._calc_budget_rows(p_id) b JOIN public.calc_sections s ON s.id = b.section_id;
  INSERT INTO public.calc_project_links(company_id, estimate_id, project_id) VALUES (c, p_id, v_project);
  PERFORM app.accept_project(v_project, q.ttc_centimes, q.vat_centimes);
  RETURN v_project;
END $$;

CREATE FUNCTION app.project_budget_from_calc(p_id uuid, p_project uuid) RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
  SELECT app._calc_seed_budget(p_id, p_project, false)
$$;
CREATE FUNCTION app.project_lots_seed_from_calc(p_id uuid, p_project uuid) RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
  SELECT app._calc_seed_budget(p_id, p_project, true)
$$;

DO $ownership$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['app._calc_bridge_require(text,boolean)', 'app._calc_won_quote(uuid,boolean)', 'app._calc_budget_rows(uuid)',
    'app._calc_seed_budget(uuid,uuid,boolean)', 'app.project_budget_from_calc(uuid,uuid)', 'app.project_lots_seed_from_calc(uuid,uuid)'] LOOP
    EXECUTE 'ALTER FUNCTION ' || f || ' OWNER TO app_owner';
    EXECUTE 'REVOKE ALL ON FUNCTION ' || f || ' FROM PUBLIC';
  END LOOP;
END $ownership$;
GRANT EXECUTE ON FUNCTION app.project_budget_from_calc(uuid,uuid), app.project_lots_seed_from_calc(uuid,uuid) TO app_user;

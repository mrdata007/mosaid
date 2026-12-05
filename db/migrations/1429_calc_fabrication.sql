-- A factory cost is a dated snapshot. The only writer of the 'factory' badge obtains a cost from Fabrication.
ALTER TABLE public.calc_lines DROP CONSTRAINT calc_lines_cost_source_check;
ALTER TABLE public.calc_lines ADD CHECK (cost_source IS NULL OR cost_source IN ('typed','cmup','last_purchase','purchase_line',
  'best_price','supplier_price','library','rate','market','factory'));
-- What the line IS (made in our workshop), kept apart from where its cost came from. A typed
-- override or an « Et si… » version changes the cost badge, never this.
ALTER TABLE public.calc_lines ADD COLUMN factory_product_id uuid,
  ADD FOREIGN KEY (company_id,factory_product_id) REFERENCES public.products(company_id,id),
  ADD CHECK (factory_product_id IS NULL OR kind = 'material');

CREATE TABLE public.calc_run_links (
  company_id uuid NOT NULL REFERENCES public.companies(id),
  line_id uuid PRIMARY KEY,
  run_id uuid NOT NULL UNIQUE,
  FOREIGN KEY (company_id,line_id) REFERENCES public.calc_lines(company_id,id),
  FOREIGN KEY (company_id,run_id) REFERENCES public.production_runs(company_id,id)
);
ALTER TABLE public.calc_run_links OWNER TO app_owner;
ALTER TABLE public.calc_run_links ENABLE ROW LEVEL SECURITY;
CREATE POLICY calc_run_links_company ON public.calc_run_links FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));

CREATE FUNCTION app._calc_factory_factor(p_product uuid, l public.calc_lines) RETURNS numeric
LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
DECLARE
  item uuid;
  f numeric;
BEGIN
  SELECT p.stock_item_id INTO item FROM public.products p WHERE p.company_id = l.company_id AND p.id = p_product;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  IF l.kind <> 'material' OR (l.item_id IS NOT NULL AND l.item_id IS DISTINCT FROM item) THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF item IS NOT NULL THEN
    f := app._calc_unit_factor(item, l.unit);
  ELSIF l.unit IS NULL OR lower(btrim(l.unit)) IN ('','u','un','unité','pc','pce','pièce','pièces','قطعة','وحدة') THEN
    f := 1;
  END IF;
  IF f IS NULL THEN RAISE EXCEPTION 'calc_unit_unknown'; END IF;
  RETURN f;
END $$;

CREATE FUNCTION app.product_cost_for_calc(p_line uuid, p_product uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  l public.calc_lines%ROWTYPE;
  est app.cost_estimate;
  factor numeric;
BEGIN
  PERFORM app._calc_bridge_require('pro');
  SELECT * INTO l FROM public.calc_lines WHERE company_id = app.current_company_id() AND id = p_line;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  factor := app._calc_factory_factor(p_product, l);
  est := app.estimate_product_cost(p_product, factor * 100);
  RETURN jsonb_build_object('runs', est.n_runs, 'per100Centimes', CASE WHEN est.n_runs > 0 AND cardinality(est.missing_price_item_ids) = 0
        THEN est.total_centimes END);
END $$;

CREATE FUNCTION app.product_apply_calc_cost(p_id uuid, p_revision integer, p_line uuid, p_product uuid) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  cents bigint;
BEGIN
  PERFORM app._calc_bridge_require('pro');
  PERFORM app._calc_for_write(p_id, p_revision);
  cents := (app.product_cost_for_calc(p_line,p_product)->>'per100Centimes')::bigint;
  IF cents IS NULL OR cents <= 0 THEN RAISE EXCEPTION 'no_estimate'; END IF;
  UPDATE public.calc_lines SET unit_cost_centimes = cents, cost_basis = 100, cost_source = 'factory',
         cost_source_ref = p_product::text, cost_source_at = now(), factory_product_id = p_product
   WHERE company_id = app.current_company_id() AND estimate_id = p_id AND id = p_line;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  PERFORM app._calc_recompute(p_id);
  RETURN app._calc_bump(p_id);
END $$;

-- On a free line the phase-1 editor preserves a typed snapshot on a change of unit or kind.
-- A factory snapshot is only valid for its original material and unit.
-- The manufactured product goes with it: it is cleared when the line becomes another thing
-- (kind, unit, article) or when the owner picks a real purchase price (then it is bought):
-- last purchase, a purchase line, best price, a supplier price, or a supplier price-list row
-- (library with a 'pl:' reference). A stock value (cmup), a rate, the Base de prix (market), a
-- reference-table figure (library without 'pl:'), a typed cost or a cleared cost keep it.
CREATE FUNCTION app.tg_calc_factory_source() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF OLD.cost_source = 'factory' AND NEW.cost_source = 'factory' AND
     (NEW.kind IS DISTINCT FROM OLD.kind OR NEW.unit IS DISTINCT FROM OLD.unit OR NEW.item_id IS DISTINCT FROM OLD.item_id) THEN
    NEW.cost_source := NULL;
    NEW.cost_source_ref := NULL;
    NEW.cost_source_at := NULL;
    NEW.unit_cost_centimes := NULL;
    NEW.cost_basis := 1;
  END IF;
  IF NEW.factory_product_id IS NOT NULL AND
     (NEW.kind IS DISTINCT FROM OLD.kind OR NEW.unit IS DISTINCT FROM OLD.unit OR NEW.item_id IS DISTINCT FROM OLD.item_id
      OR ((NEW.cost_source, NEW.cost_source_ref) IS DISTINCT FROM (OLD.cost_source, OLD.cost_source_ref)
          AND (NEW.cost_source IN ('last_purchase','purchase_line','best_price','supplier_price')
               OR (NEW.cost_source = 'library' AND NEW.cost_source_ref LIKE 'pl:%')))) THEN
    NEW.factory_product_id := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER calc_factory_source BEFORE UPDATE OF kind,unit,item_id,cost_source,cost_source_ref ON public.calc_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_calc_factory_source();

CREATE FUNCTION app.runs_create_from_calc(p_id uuid) RETURNS uuid[]
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  q public.quotes%ROWTYPE;
  p uuid;
  l public.calc_lines%ROWTYPE;
  qty numeric;
  v_product uuid;
  v_run uuid;
  ids uuid[] := '{}';
BEGIN
  PERFORM app._calc_bridge_require('pro');
  PERFORM app.require_permission('production.manage');
  q := app._calc_won_quote(p_id);
  SELECT project_id INTO p FROM public.calc_project_links WHERE company_id = c AND estimate_id = p_id;
  p := coalesce(p, q.project_id);
  IF p IS NULL OR NOT app.can_see_project(p) THEN RAISE EXCEPTION 'calc_project_required'; END IF;
  PERFORM app._require_open_project(p);
  -- The stored product, not the cost badge: a typed override or a what-if version still makes a run.
  FOR l IN SELECT x.* FROM public.calc_lines x WHERE x.estimate_id = p_id AND x.company_id = c AND x.factory_product_id IS NOT NULL
            ORDER BY x.section_id, x.position, x.id LOOP
    v_product := l.factory_product_id;
    SELECT round(l.qty * CASE WHEN s.mode = 'per_unit' THEN s.qty ELSE 1 END * app._calc_factory_factor(v_product, l), 3)
      INTO qty FROM public.calc_sections s WHERE s.id = l.section_id;
    CONTINUE WHEN qty <= 0;
    SELECT run_id INTO v_run FROM public.calc_run_links WHERE company_id = c AND line_id = l.id;
    IF NOT FOUND THEN
      v_run := app.create_production_run(v_product, qty, p);
      INSERT INTO public.calc_run_links(company_id,line_id,run_id) VALUES (c,l.id,v_run);
    END IF;
    ids := array_append(ids, v_run);
  END LOOP;
  RETURN ids;
END $$;

-- Restated from 1423_calc_compare.sql (the latest). Only change: factory_product_id is copied, so
-- « Nouvelle version » and « Et si… → créer une version » keep a manufactured line manufactured.
CREATE OR REPLACE FUNCTION app._calc_copy(p_id uuid, p_reason text) RETURNS uuid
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
         cost_source_at, cost_source_ref, percent_bp, rate_bp, origin_id, factory_product_id)
  SELECT (v_map ->> l.id::text)::uuid, c, v_id, (v_map ->> l.section_id::text)::uuid, l.position, l.kind, l.cost_category, l.label, l.unit,
         l.item_id, l.library_row_id, l.rate_id, l.rate_key, l.inputs, l.input_labels, l.ref_values, l.qty_typed, l.qty_formula, l.qty_origin,
         l.waste_bp, l.step, l.publishes, l.publishes_basis, l.percent_base, l.qty_net, l.qty, l.error_code, l.error_detail,
         l.unit_cost_centimes, l.cost_basis, l.cost_source, l.cost_source_at, l.cost_source_ref, l.percent_bp, l.rate_bp,
         coalesce(l.origin_id, l.id), l.factory_product_id
    FROM public.calc_lines l WHERE l.estimate_id = p_id;
  PERFORM app._calc_recompute(v_id);
  RETURN v_id;
END $$;

ALTER FUNCTION app._calc_factory_factor(uuid,public.calc_lines) OWNER TO app_owner;
ALTER FUNCTION app.product_cost_for_calc(uuid,uuid) OWNER TO app_owner;
ALTER FUNCTION app.product_apply_calc_cost(uuid,integer,uuid,uuid) OWNER TO app_owner;
ALTER FUNCTION app.tg_calc_factory_source() OWNER TO app_owner;
ALTER FUNCTION app.runs_create_from_calc(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._calc_factory_factor(uuid,public.calc_lines), app.product_cost_for_calc(uuid,uuid),
 app.product_apply_calc_cost(uuid,integer,uuid,uuid), app.tg_calc_factory_source(), app.runs_create_from_calc(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.product_cost_for_calc(uuid,uuid), app.product_apply_calc_cost(uuid,integer,uuid,uuid),
 app.runs_create_from_calc(uuid) TO app_user;

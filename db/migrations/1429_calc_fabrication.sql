-- A factory cost is a dated snapshot. The only writer of the 'factory' badge obtains a cost from Fabrication.
ALTER TABLE public.calc_lines DROP CONSTRAINT calc_lines_cost_source_check;
ALTER TABLE public.calc_lines ADD CHECK (cost_source IS NULL OR cost_source IN ('typed','cmup','last_purchase','purchase_line',
  'best_price','supplier_price','library','rate','market','factory'));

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
         cost_source_ref = p_product::text, cost_source_at = now()
   WHERE company_id = app.current_company_id() AND estimate_id = p_id AND id = p_line;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  PERFORM app._calc_recompute(p_id);
  RETURN app._calc_bump(p_id);
END $$;

-- On a free line the phase-1 editor preserves a typed snapshot on a change of unit or kind.
-- A factory snapshot is only valid for its original material and unit.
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
  RETURN NEW;
END $$;
CREATE TRIGGER calc_factory_source BEFORE UPDATE OF kind,unit,item_id ON public.calc_lines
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
  FOR l IN SELECT x.* FROM public.calc_lines x WHERE x.estimate_id = p_id AND x.company_id = c AND x.cost_source = 'factory'
            ORDER BY x.section_id, x.position, x.id LOOP
    v_product := l.cost_source_ref::uuid;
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

ALTER FUNCTION app._calc_factory_factor(uuid,public.calc_lines) OWNER TO app_owner;
ALTER FUNCTION app.product_cost_for_calc(uuid,uuid) OWNER TO app_owner;
ALTER FUNCTION app.product_apply_calc_cost(uuid,integer,uuid,uuid) OWNER TO app_owner;
ALTER FUNCTION app.tg_calc_factory_source() OWNER TO app_owner;
ALTER FUNCTION app.runs_create_from_calc(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._calc_factory_factor(uuid,public.calc_lines), app.product_cost_for_calc(uuid,uuid),
 app.product_apply_calc_cost(uuid,integer,uuid,uuid), app.tg_calc_factory_source(), app.runs_create_from_calc(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.product_cost_for_calc(uuid,uuid), app.product_apply_calc_cost(uuid,integer,uuid,uuid),
 app.runs_create_from_calc(uuid) TO app_user;

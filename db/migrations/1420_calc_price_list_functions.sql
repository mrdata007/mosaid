-- 1420: Calculateur de devis, phase 2c: the functions of the supplier price lists (tables: 1419). AFTER THE RELEASE.
-- Every function checks calc.price and refuses every AI channel (app._calc_require: the calc wall); the importer reaches them
-- only through the registry ops calc.price_list_ensure / calc.price_list_upsert_row (a target never has SQL of its own).

-- Never more than this many rows in one list (the importer's file cap is 5 000 lines, a list can be completed by several files).
CREATE FUNCTION app._calc_pl_max_rows() RETURNS integer
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$ SELECT 20000 $$;

-- calc.price. The company's lists, newest first; with an estimate, which one it looks at.
CREATE FUNCTION app.calc_price_lists(p_estimate uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  v_root uuid;
BEGIN
  PERFORM app._calc_require('calc.price');
  IF p_estimate IS NOT NULL THEN
    SELECT e.root_id INTO v_root FROM public.calc_estimates e WHERE e.company_id = c AND e.id = p_estimate;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'id', l.id, 'name', l.name, 'supplier', l.supplier, 'listDate', l.list_date, 'sourceFile', l.source_file,
             'rows', (SELECT count(*) FROM public.calc_price_list_rows r WHERE r.list_id = l.id),
             'selected', coalesce(ch.list_id = l.id, false),
             'updatedAt', l.updated_at) ORDER BY l.list_date DESC, l.created_at DESC, l.id)
      FROM public.calc_price_lists l
      LEFT JOIN public.calc_price_list_choice ch ON ch.company_id = l.company_id AND ch.root_id = v_root
     WHERE l.company_id = c), '[]'::jsonb);
END $$;

-- calc.price. The rows of one list (search on reference / designation, case-insensitive, no wildcard), at most p_limit.
CREATE FUNCTION app.calc_price_list_rows(p_list uuid, p_search text, p_limit integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  s text := lower(btrim(coalesce(p_search, '')));
BEGIN
  PERFORM app._calc_require('calc.price');
  IF NOT EXISTS (SELECT 1 FROM public.calc_price_lists l WHERE l.company_id = c AND l.id = p_list) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > app._calc_pl_max_rows() THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(z.x ORDER BY z.d, z.k)
      FROM (SELECT jsonb_build_object('id', r.id, 'listId', r.list_id, 'ref', r.ref, 'refKey', r.ref_key, 'designation', r.designation,
                                      'unit', r.unit, 'unitCostCentimes', r.unit_cost_centimes, 'vatRateBp', r.vat_rate_bp,
                                      'supplier', r.supplier, 'priceDate', r.price_date, 'version', r.version) AS x,
                   lower(r.designation) AS d, r.ref_key AS k
              FROM public.calc_price_list_rows r
             WHERE r.company_id = c AND r.list_id = p_list
               AND (s = '' OR position(s IN lower(r.designation)) > 0 OR position(s IN lower(coalesce(r.ref, ''))) > 0)
             ORDER BY lower(r.designation), r.ref_key
             LIMIT p_limit) z), '[]'::jsonb);
END $$;

-- calc.price. The list of a supplier and a day: found, or made (idempotent). The file name is the latest one imported into it.
CREATE FUNCTION app.calc_price_list_ensure(p_supplier text, p_date date, p_source text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  v_supplier text := btrim(coalesce(p_supplier, ''));
  v_source text := nullif(btrim(coalesce(p_source, '')), '');
  l public.calc_price_lists%ROWTYPE;
  v_created boolean := false;
BEGIN
  PERFORM app._calc_require('calc.price');
  PERFORM app.require_permission('data.import');
  IF v_supplier = '' OR length(v_supplier) > 120 OR p_date IS NULL OR (v_source IS NOT NULL AND length(v_source) > 200) THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  SELECT * INTO l FROM public.calc_price_lists x WHERE x.company_id = c AND lower(btrim(x.supplier)) = lower(v_supplier) AND x.list_date = p_date;
  IF NOT FOUND THEN
    INSERT INTO public.calc_price_lists (company_id, supplier, list_date, name, source_file, created_by)
    VALUES (c, v_supplier, p_date, 'Liste ' || v_supplier || ' ' || p_date::text, v_source, app.current_user_id())
    RETURNING * INTO l;
    v_created := true;
  ELSIF v_source IS NOT NULL AND l.source_file IS DISTINCT FROM v_source THEN
    UPDATE public.calc_price_lists SET source_file = v_source, updated_at = now() WHERE id = l.id RETURNING * INTO l;
  END IF;
  RETURN jsonb_build_object('id', l.id, 'name', l.name, 'created', v_created);
END $$;

-- calc.price. One row of a list, matched by its reference key: new -> created; same figures -> same (nothing written);
-- otherwise the row is updated in place (version + 1). Never deletes a row.
CREATE FUNCTION app.calc_price_list_upsert_row(p_list uuid, p_ref text, p_ref_key text, p_designation text, p_unit text, p_cost bigint,
                                               p_vat integer, p_supplier text, p_date date) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  r public.calc_price_list_rows%ROWTYPE;
  v_ref text := nullif(btrim(coalesce(p_ref, '')), '');
  v_unit text := nullif(btrim(coalesce(p_unit, '')), '');
  v_supplier text := nullif(btrim(coalesce(p_supplier, '')), '');
  v_id uuid;
BEGIN
  PERFORM app._calc_require('calc.price');
  PERFORM app.require_permission('data.import');
  PERFORM 1 FROM public.calc_price_lists l WHERE l.company_id = c AND l.id = p_list FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF p_ref_key IS NULL OR btrim(p_ref_key) = '' OR btrim(coalesce(p_designation, '')) = '' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_cost IS NULL OR p_cost < 0 OR p_cost > 1000000000000 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  SELECT * INTO r FROM public.calc_price_list_rows x WHERE x.list_id = p_list AND x.ref_key = p_ref_key FOR UPDATE;
  IF NOT FOUND THEN
    IF (SELECT count(*) FROM public.calc_price_list_rows x WHERE x.list_id = p_list) >= app._calc_pl_max_rows() THEN
      RAISE EXCEPTION 'too_many';
    END IF;
    INSERT INTO public.calc_price_list_rows (company_id, list_id, ref, ref_key, designation, unit, unit_cost_centimes, vat_rate_bp, supplier, price_date)
    VALUES (c, p_list, v_ref, p_ref_key, btrim(p_designation), v_unit, p_cost, p_vat, v_supplier, p_date)
    RETURNING id INTO v_id;
    UPDATE public.calc_price_lists SET updated_at = now() WHERE id = p_list;
    RETURN jsonb_build_object('id', v_id, 'outcome', 'created', 'version', 1);
  END IF;
  IF r.ref IS NOT DISTINCT FROM v_ref AND r.designation = btrim(p_designation) AND r.unit IS NOT DISTINCT FROM v_unit
     AND r.unit_cost_centimes = p_cost AND r.vat_rate_bp IS NOT DISTINCT FROM p_vat AND r.supplier IS NOT DISTINCT FROM v_supplier
     AND r.price_date IS NOT DISTINCT FROM p_date THEN
    RETURN jsonb_build_object('id', r.id, 'outcome', 'same', 'version', r.version);
  END IF;
  UPDATE public.calc_price_list_rows
     SET ref = v_ref, designation = btrim(p_designation), unit = v_unit, unit_cost_centimes = p_cost, vat_rate_bp = p_vat,
         supplier = v_supplier, price_date = p_date, version = version + 1, updated_at = now()
   WHERE id = r.id;
  UPDATE public.calc_price_lists SET updated_at = now() WHERE id = p_list;
  RETURN jsonb_build_object('id', r.id, 'outcome', 'updated', 'version', r.version + 1);
END $$;

-- calc.price. The list a calculation looks at (NULL: none). A preference of the calculation, shared by its versions; refused
-- on a frozen or decided calculation like every write; no revision check (it changes no content of the document).
CREATE FUNCTION app.calc_price_list_select(p_estimate uuid, p_list uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  e public.calc_estimates%ROWTYPE;
BEGIN
  PERFORM app._calc_require('calc.price');
  SELECT * INTO e FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_estimate;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF e.frozen_at IS NOT NULL THEN
    RAISE EXCEPTION 'calc_frozen';
  END IF;
  IF e.state <> 'draft' THEN
    RAISE EXCEPTION 'already_decided';
  END IF;
  IF p_list IS NULL THEN
    DELETE FROM public.calc_price_list_choice WHERE company_id = c AND root_id = e.root_id;
    RETURN true;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.calc_price_lists l WHERE l.company_id = c AND l.id = p_list) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  INSERT INTO public.calc_price_list_choice (company_id, root_id, list_id, chosen_by) VALUES (c, e.root_id, p_list, app.current_user_id())
  ON CONFLICT (company_id, root_id) DO UPDATE SET list_id = EXCLUDED.list_id, chosen_by = EXCLUDED.chosen_by, chosen_at = now();
  RETURN true;
END $$;

-- calc.price. « Utiliser »: a row of a list as the unit cost of a line (source 'library', dated, reference pl:<row>:v<version>), only when
-- the units agree (no silent conversion: the row's unit and the line's unit must be the same unit; a row with no unit fits only
-- a line with no unit, as the Base de prix, 1408). The price
-- is per ONE unit (cost basis 1). Revision lock as every money write.
CREATE FUNCTION app.calc_price_list_use_line(p_id uuid, p_revision integer, p_line uuid, p_row uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  r public.calc_price_list_rows%ROWTYPE;
  l public.calc_lines%ROWTYPE;
BEGIN
  PERFORM app._calc_require('calc.price');
  PERFORM app._calc_for_write(p_id, p_revision);
  SELECT * INTO l FROM public.calc_lines x WHERE x.id = p_line AND x.estimate_id = p_id AND x.kind <> 'percent' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT * INTO r FROM public.calc_price_list_rows x WHERE x.company_id = c AND x.id = p_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF app._calc_unit_norm(l.unit) IS DISTINCT FROM app._calc_unit_norm(r.unit) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  UPDATE public.calc_lines
     SET unit_cost_centimes = r.unit_cost_centimes, cost_basis = 1, cost_source = 'library', cost_source_at = now(),
         cost_source_ref = 'pl:' || r.id::text || ':v' || r.version::text
   WHERE id = l.id;
  PERFORM app._calc_recompute(p_id);
  RETURN app._calc_bump(p_id);
END $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._calc_pl_max_rows()', 'app.calc_price_lists(uuid)', 'app.calc_price_list_rows(uuid, text, integer)',
    'app.calc_price_list_ensure(text, date, text)',
    'app.calc_price_list_upsert_row(uuid, text, text, text, text, bigint, integer, text, date)',
    'app.calc_price_list_select(uuid, uuid)', 'app.calc_price_list_use_line(uuid, integer, uuid, uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.calc_price_lists(uuid)', 'app.calc_price_list_rows(uuid, text, integer)', 'app.calc_price_list_ensure(text, date, text)',
    'app.calc_price_list_upsert_row(uuid, text, text, text, text, bigint, integer, text, date)',
    'app.calc_price_list_select(uuid, uuid)', 'app.calc_price_list_use_line(uuid, integer, uuid, uuid)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END $$;

-- 0140: Gemini money / stock review, group C (stock and chantier sites). CREATE OR REPLACE only, owner,
-- grants, SECURITY DEFINER and search_path as the live definitions. New functions: owner app_owner,
-- PUBLIC revoked, app_user granted only when the API calls them.
--
-- H7  stock.post
--     app.post_stock_movement_once(event, item, location, batch, type, qty, total, source, project, vat)
--       stock.post, client_events kind 'stock_post' (same pattern as 0054: permission, app._event_begin
--       with an md5 of the content, the original function, app._event_end). The same request sent twice
--       posts once (H7b). The contract adds clientEventId and PIN step-up (H7a).
--     app._post_stock_movement: an 'opening' or a 'receipt' with a project -> invalid_movement (H7c: the
--       project was charged a negative cost, materials = -sum(value)). An 'adjustment' in a site store
--       must carry that site's project (H7d).
--     app.post_stock_movement: a manual 'adjustment' in a site store -> invalid_movement (H7d;
--       site_stock.count does that, source 'site_count', with the project).
-- H13 app._post_stock_movement: total value (opening / receipt / production_output) above
--       1 000 000 000 000 centimes -> invalid_movement. app._line_amounts: a unit price or a line total
--       above 1 000 000 000 000 centimes -> invalid_amount (sales, invoices, credit notes, tender lines).
--       Same cap as the contract (money.ts).
-- H8a A 'transfer_in' row into a 'direct' site store is used at once like a receipt: the trigger
--       stock_movements_site_direct now fires on 'receipt' and 'transfer_in' (app.tg_site_direct_use
--       unchanged: issue_production at the row's own value, the site's project, source 'site_direct').
-- H8b app._chantier_apply: suivi -> direct while the site store holds stock -> invalid_transition.
-- H11 app.site_request_to_transfer_once: the item cost rows of all lines are locked first, in item id
--       order (two transfers with the same items in another order no longer deadlock).
-- M2  app.confirm_material_usage: the FEFO plan is read after the project, company and item cost
--       locks (the order of app._post_stock_movement), so a concurrent usage cannot change it.
-- M6b app.scrap_stock_once: the damaged location must be active.

-- ---------------------------------------------------------------------------------------------
-- 1. Posting rules (H7c, H7d, H13)
-- ---------------------------------------------------------------------------------------------

-- Same as 0023, plus: no project on opening / receipt; an adjustment in a site store carries the
-- site's project; total value capped at 1e12 centimes.
CREATE OR REPLACE FUNCTION app._post_stock_movement(
  p_item_id uuid,
  p_location_id uuid,
  p_batch_id uuid,
  p_type app.movement_type,
  p_qty_base numeric,
  p_total_value_centimes bigint,
  p_source_type text,
  p_source_id uuid,
  p_project_id uuid DEFAULT NULL,
  p_occurred_at timestamptz DEFAULT now(),
  p_vat_centimes bigint DEFAULT 0
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_basis app.cost_basis;
    v_qty numeric(14,3);   -- signed
    v_value bigint;        -- signed
    v_abs numeric(14,3);
    v_total_qty numeric;
    v_total_value bigint;
    v_level numeric;
    v_price numeric;
    v_id uuid;
    v_kind app.location_kind;
    v_site_project uuid;
  BEGIN
    v_company := app.current_company_id();
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;

    IF p_type IS NULL OR p_qty_base IS NULL OR p_location_id IS NULL
       OR p_type IN ('transfer_out', 'transfer_in', 'to_damaged', 'revaluation', 'reversal') THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    v_abs := abs(p_qty_base)::numeric(14,3);
    IF v_abs = 0 OR (p_type <> 'adjustment' AND p_qty_base < 0) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF p_type IN ('opening', 'receipt') THEN
      -- p_total_value_centimes is the TTC line total; the VAT inside it is 0 .. total.
      IF p_total_value_centimes IS NULL OR p_total_value_centimes < 0 OR p_total_value_centimes > 1000000000000
         OR p_vat_centimes IS NULL OR p_vat_centimes < 0 OR p_vat_centimes > p_total_value_centimes THEN
        RAISE EXCEPTION 'invalid_movement';
      END IF;
      -- Gemini H7c: stock coming in is never a project's cost (a use charges it).
      IF p_project_id IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_movement';
      END IF;
    ELSIF p_type = 'production_output' THEN
      IF p_total_value_centimes IS NULL OR p_total_value_centimes < 0 OR p_total_value_centimes > 1000000000000
         OR p_vat_centimes IS DISTINCT FROM 0 THEN
        RAISE EXCEPTION 'invalid_movement';
      END IF;
    ELSIF p_total_value_centimes IS NOT NULL OR p_vat_centimes IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    PERFORM app._check_item_batch(v_company, p_item_id, p_batch_id);
    IF p_project_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    -- Gemini H7d: an adjustment in a site store is that site's cost or return: its project only.
    SELECT l.kind, l.project_id INTO v_kind, v_site_project
      FROM public.locations l WHERE l.company_id = v_company AND l.id = p_location_id;
    IF p_type = 'adjustment' AND v_kind = 'site' AND p_project_id IS DISTINCT FROM v_site_project THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    PERFORM app._require_open_project(p_project_id);

    -- Share lock: a concurrent set_company_cost_basis waits for this movement (then basis_locked).
    SELECT c.cost_basis INTO v_basis FROM public.companies c WHERE c.id = v_company FOR SHARE;

    SELECT o_qty, o_value INTO v_total_qty, v_total_value FROM app._lock_item_costs(v_company, p_item_id);
    v_level := app._lock_level(v_company, p_item_id, p_location_id, p_batch_id);

    IF p_type IN ('opening', 'receipt') THEN
      v_qty := v_abs;
      IF v_basis = 'ht' THEN
        v_value := p_total_value_centimes - p_vat_centimes;
      ELSE
        v_value := p_total_value_centimes;
      END IF;
    ELSIF p_type = 'production_output' THEN
      v_qty := v_abs;
      v_value := p_total_value_centimes;
    ELSIF p_type IN ('return_production', 'customer_return') OR (p_type = 'adjustment' AND p_qty_base > 0) THEN
      v_qty := v_abs;
      IF v_total_qty > 0 THEN
        v_value := round(v_abs * v_total_value / v_total_qty)::bigint;
      ELSE
        v_price := app._last_purchase_price(v_company, p_item_id);
        v_value := coalesce(round(v_abs * v_price)::bigint, 0);
      END IF;
    ELSE -- issue_production, delivery, supplier_return, negative adjustment
      IF v_level < v_abs THEN
        RAISE EXCEPTION 'insufficient_stock';
      END IF;
      v_qty := -v_abs;
      v_value := -app._outbound_value(v_abs, v_total_qty, v_total_value);
    END IF;

    UPDATE public.stock_levels
       SET qty_base = qty_base + v_qty
     WHERE company_id = v_company AND item_id = p_item_id AND location_id = p_location_id
       AND batch_id IS NOT DISTINCT FROM p_batch_id;
    UPDATE public.item_costs
       SET total_qty_base = total_qty_base + v_qty,
           total_value_centimes = total_value_centimes + v_value
     WHERE company_id = v_company AND item_id = p_item_id;

    INSERT INTO public.stock_movements (
      company_id, item_id, location_id, batch_id, movement_type, qty_base, value_centimes, vat_centimes,
      source_type, source_id, project_id, occurred_at, created_by
    ) VALUES (
      v_company, p_item_id, p_location_id, p_batch_id, p_type, v_qty, v_value, coalesce(p_vat_centimes, 0),
      p_source_type, p_source_id, p_project_id, coalesce(p_occurred_at, now()), app.current_user_id()
    ) RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- Same as 0027, plus: a manual adjustment in a site store is refused (site_stock.count, source
-- 'site_count', is the one way; it carries the site's project, checked by the posting). A caller who
-- may not see that site gets not_found first (as the site wall answers), so a stranger learns nothing.
CREATE OR REPLACE FUNCTION app.post_stock_movement(
  p_item_id uuid,
  p_location_id uuid,
  p_batch_id uuid,
  p_type app.movement_type,
  p_qty_base numeric,
  p_total_value_centimes bigint,
  p_source_type text,
  p_source_id uuid,
  p_project_id uuid DEFAULT NULL,
  p_occurred_at timestamptz DEFAULT now(),
  p_vat_centimes bigint DEFAULT 0
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_site_project uuid;
  BEGIN
    PERFORM app.require_permission('stock.post');
    IF p_type IS NULL OR p_type NOT IN ('opening', 'receipt', 'issue_production', 'return_production', 'adjustment') THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF p_source_type IS NULL
       OR p_source_type !~ '^[a-z0-9_]{1,40}$'
       OR p_source_type = ANY (app._system_source_types()) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    SELECT l.project_id INTO v_site_project FROM public.locations l
     WHERE l.company_id = app.current_company_id() AND l.id = p_location_id AND l.kind = 'site';
    IF v_site_project IS NOT NULL THEN
      IF NOT app.can_see_site(v_site_project) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF p_type = 'adjustment' AND p_source_type <> 'site_count' THEN
        RAISE EXCEPTION 'invalid_movement';
      END IF;
    END IF;
    RETURN app._post_stock_movement(
      p_item_id, p_location_id, p_batch_id, p_type, p_qty_base, p_total_value_centimes,
      p_source_type, p_source_id, p_project_id, p_occurred_at, p_vat_centimes);
  END
  $$;

-- stock.post, idempotent (H7b). Quantities hashed at 3 decimals (the ledger's precision).
CREATE FUNCTION app.post_stock_movement_once(
  p_event uuid,
  p_item_id uuid,
  p_location_id uuid,
  p_batch_id uuid,
  p_type app.movement_type,
  p_qty_base numeric,
  p_total_value_centimes bigint,
  p_source_type text,
  p_project_id uuid,
  p_vat_centimes bigint
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('stock.post');
    h := md5(jsonb_build_array(p_item_id, p_location_id, p_batch_id, p_type, p_qty_base::numeric(14,3),
                               p_total_value_centimes, p_source_type, p_project_id, coalesce(p_vat_centimes, 0))::text);
    v := app._event_begin(p_event, 'stock_post', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.post_stock_movement(p_item_id, p_location_id, p_batch_id, p_type, p_qty_base, p_total_value_centimes,
                                 p_source_type, NULL, p_project_id, now(), coalesce(p_vat_centimes, 0));
    RETURN app._event_end(p_event, 'stock_post', h, v);
  END
  $$;
ALTER FUNCTION app.post_stock_movement_once(uuid, uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, bigint)
  OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.post_stock_movement_once(uuid, uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, bigint)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_stock_movement_once(uuid, uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, bigint)
  TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Line amounts capped (H13)
-- ---------------------------------------------------------------------------------------------

-- Same as 0028, plus: unit price and line total at most 1e12 centimes (invalid_amount), so no
-- document total can pass the JSON safe-integer range.
CREATE OR REPLACE FUNCTION app._line_amounts(
  p_qty numeric,
  p_unit_price_centimes bigint,
  p_vat_rate_bp integer,
  p_include_vat boolean,
  OUT ht bigint,
  OUT vat bigint,
  OUT ttc bigint
)
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_amount numeric;
  BEGIN
    IF p_qty IS NULL OR p_qty <= 0 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    IF p_unit_price_centimes IS NULL OR p_unit_price_centimes < 0 OR p_unit_price_centimes > 1000000000000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_vat_rate_bp IS NULL OR p_vat_rate_bp < 0 OR p_vat_rate_bp > 10000 THEN
      RAISE EXCEPTION 'invalid_rate';
    END IF;
    IF p_include_vat IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_amount := round(p_qty * p_unit_price_centimes);
    IF v_amount > 1000000000000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_include_vat THEN
      ttc := v_amount::bigint;
      vat := round(ttc::numeric * p_vat_rate_bp / (10000 + p_vat_rate_bp))::bigint;
      ht := ttc - vat;
    ELSE
      ht := v_amount::bigint;
      vat := round(ht::numeric * p_vat_rate_bp / 10000)::bigint;
      ttc := ht + vat;
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Direct site store: transfers used at once too (H8a); no switch to direct with stock (H8b)
-- ---------------------------------------------------------------------------------------------

DROP TRIGGER stock_movements_site_direct ON public.stock_movements;
CREATE TRIGGER stock_movements_site_direct AFTER INSERT ON public.stock_movements
  FOR EACH ROW WHEN (NEW.movement_type IN ('receipt', 'transfer_in')) EXECUTE FUNCTION app.tg_site_direct_use();

-- Same as 0079, plus: site_mode 'suivi' -> 'direct' while the site store holds stock ->
-- invalid_transition (that stock would never be charged to the project; use or count it first).
CREATE OR REPLACE FUNCTION app._chantier_apply(p_project uuid, p jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_lat numeric;
    v_lon numeric;
    v_store uuid;
    v_mode text;
  BEGIN
    PERFORM app._json_keys(p, ARRAY['address', 'city', 'region', 'latitude', 'longitude', 'client_contact', 'architect',
                                    'design_office', 'control_office', 'safety_officer', 'site_chief_employee_id',
                                    'planned_start', 'planned_end', 'progress_mode', 'archived', 'site_mode']);
    IF (p ? 'latitude') <> (p ? 'longitude') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_lat := app._j_num(p, 'latitude');
    v_lon := app._j_num(p, 'longitude');
    IF (p ? 'progress_mode' AND coalesce(app._j_text(p, 'progress_mode'), '') NOT IN ('bordereau', 'lots'))
       OR (p ? 'archived' AND app._j_bool(p, 'archived') IS NULL)
       OR (p ? 'site_mode' AND coalesce(app._j_text(p, 'site_mode'), '') NOT IN ('suivi', 'direct')) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p ? 'site_chief_employee_id' AND app._j_uuid(p, 'site_chief_employee_id') IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.company_id = c AND e.id = app._j_uuid(p, 'site_chief_employee_id')) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF app._j_text(p, 'site_mode') = 'direct' THEN
      SELECT l.id, l.site_mode INTO v_store, v_mode FROM public.locations l
       WHERE l.company_id = c AND l.project_id = p_project AND l.kind = 'site' FOR UPDATE;
      IF v_mode = 'suivi' AND EXISTS (SELECT 1 FROM public.stock_levels s
                                       WHERE s.company_id = c AND s.location_id = v_store AND s.qty_base <> 0) THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    END IF;
    BEGIN
      UPDATE public.chantiers x SET
        address                = CASE WHEN p ? 'address' THEN coalesce(app._j_text(p, 'address'), '') ELSE x.address END,
        city                   = CASE WHEN p ? 'city' THEN coalesce(app._j_text(p, 'city'), '') ELSE x.city END,
        region                 = CASE WHEN p ? 'region' THEN coalesce(app._j_text(p, 'region'), '') ELSE x.region END,
        latitude               = CASE WHEN p ? 'latitude' THEN v_lat ELSE x.latitude END,
        longitude              = CASE WHEN p ? 'longitude' THEN v_lon ELSE x.longitude END,
        client_contact         = CASE WHEN p ? 'client_contact' THEN coalesce(app._j_text(p, 'client_contact'), '') ELSE x.client_contact END,
        architect              = CASE WHEN p ? 'architect' THEN coalesce(app._j_text(p, 'architect'), '') ELSE x.architect END,
        design_office          = CASE WHEN p ? 'design_office' THEN coalesce(app._j_text(p, 'design_office'), '') ELSE x.design_office END,
        control_office         = CASE WHEN p ? 'control_office' THEN coalesce(app._j_text(p, 'control_office'), '') ELSE x.control_office END,
        safety_officer         = CASE WHEN p ? 'safety_officer' THEN coalesce(app._j_text(p, 'safety_officer'), '') ELSE x.safety_officer END,
        site_chief_employee_id = CASE WHEN p ? 'site_chief_employee_id' THEN app._j_uuid(p, 'site_chief_employee_id') ELSE x.site_chief_employee_id END,
        planned_start          = CASE WHEN p ? 'planned_start' THEN app._j_date(p, 'planned_start') ELSE x.planned_start END,
        planned_end            = CASE WHEN p ? 'planned_end' THEN app._j_date(p, 'planned_end') ELSE x.planned_end END,
        progress_mode          = CASE WHEN p ? 'progress_mode' THEN app._j_text(p, 'progress_mode') ELSE x.progress_mode END,
        archived               = CASE WHEN p ? 'archived' THEN app._j_bool(p, 'archived') ELSE x.archived END,
        updated_at             = now()
       WHERE x.company_id = c AND x.project_id = p_project;
      IF p ? 'site_mode' THEN
        UPDATE public.locations l SET site_mode = app._j_text(p, 'site_mode')
         WHERE l.company_id = c AND l.project_id = p_project AND l.kind = 'site';
      END IF;
    EXCEPTION WHEN check_violation OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'invalid_event';
    END;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Request -> transfer: item costs locked in id order first (H11)
-- ---------------------------------------------------------------------------------------------

-- Same as 0079, plus: the lines' keys checked first, then every item cost row of the lines locked in
-- item id order (company items only; an unknown item still fails in app.transfer_stock).
CREATE OR REPLACE FUNCTION app.site_request_to_transfer_once(p_event uuid, p_request uuid, p_from uuid, p_lines jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    r public.site_requests;
    l jsonb;
    v_site uuid;
    v_ids uuid[] := '{}';
    v_item uuid;
  BEGIN
    PERFORM app.require_permission('stock.post');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_request, p_from, p_lines)::text);
    v := app._event_begin(p_event, 'site_request_transfer', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    r := app._open_site_request(p_request);
    PERFORM app._require_open_site(r.project_id);
    SELECT x.site_location_id INTO v_site FROM public.chantiers x WHERE x.company_id = c AND x.project_id = r.project_id;
    IF v_site IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._json_array(p_lines);
    IF jsonb_array_length(p_lines) < 1 OR jsonb_array_length(p_lines) > 100 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      PERFORM app._json_keys(l, ARRAY['item_id', 'batch_id', 'qty_base']);
    END LOOP;
    FOR v_item IN
      SELECT i.id FROM public.items i
       WHERE i.company_id = c
         AND i.id IN (SELECT app._j_uuid(e, 'item_id') FROM jsonb_array_elements(p_lines) AS e)
       ORDER BY i.id
    LOOP
      PERFORM app._lock_item_costs(c, v_item);
    END LOOP;
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      v_ids := v_ids || app.transfer_stock(app._j_uuid(l, 'item_id'), p_from, v_site, app._j_uuid(l, 'batch_id'), app._j_num(l, 'qty_base'));
    END LOOP;
    UPDATE public.site_requests x
       SET status = 'transfere', transfer_ids = v_ids, decided_by = app.current_user_id(), decided_at = now()
     WHERE x.id = r.id;
    RETURN app._event_end(p_event, 'site_request_transfer', h, r.id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Usage: FEFO plan read under the locks (M2)
-- ---------------------------------------------------------------------------------------------

-- Same as 0027, plus: before the FEFO plan, the locks the posting takes (project share, company
-- share, item cost row), so the plan cannot change before its rows are posted.
CREATE OR REPLACE FUNCTION app.confirm_material_usage(p_usage_id uuid, p_qty_base numeric DEFAULT NULL) RETURNS app.usage_status
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_run uuid;
    u public.material_usages%ROWTYPE;
    r public.production_runs%ROWTYPE;
    v_qty numeric(14,3);
    v_type app.movement_type;
    v_tracks boolean;
    v_move uuid;
    v_first uuid;
    v_posted numeric(14,3);
    v_expired numeric(14,3);
    b record;
  BEGIN
    PERFORM app.require_permission('production.confirm');
    v_company := app.current_company_id();

    SELECT mu.run_id INTO v_run FROM public.material_usages mu WHERE mu.company_id = v_company AND mu.id = p_usage_id;
    IF v_run IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- Lock order: run (share), then the usage line, then stock (inside _post_stock_movement).
    SELECT * INTO r FROM public.production_runs pr WHERE pr.company_id = v_company AND pr.id = v_run FOR SHARE;
    SELECT * INTO u FROM public.material_usages mu WHERE mu.company_id = v_company AND mu.id = p_usage_id FOR UPDATE;

    IF u.status IN ('confirmed', 'rejected') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF r.status <> 'open' THEN
      UPDATE public.material_usages SET status = 'needs_check', check_reason = 'run_closed' WHERE id = u.id;
      RETURN 'needs_check';
    END IF;

    IF p_qty_base IS NOT NULL AND (p_qty_base <= 0 OR p_qty_base >= 100000000000) THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    v_qty := coalesce(p_qty_base, u.proposed_qty_base)::numeric(14,3);
    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    v_type := CASE u.direction WHEN 'used' THEN 'issue_production' ELSE 'return_production' END::app.movement_type;
    SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = u.item_id;

    BEGIN
      IF v_tracks AND u.batch_id IS NULL AND u.direction = 'used' THEN
        -- Gemini M2: the posting's locks first (project, company, item costs: its order), then one
        -- read of the FEFO plan (expired batches left out); each batch posted from it. A plan short
        -- of the quantity raises expired_only or insufficient_stock below (the postings are rolled back).
        PERFORM app._require_open_project(r.project_id);
        PERFORM 1 FROM public.companies x WHERE x.id = v_company FOR SHARE;
        PERFORM app._lock_item_costs(v_company, u.item_id);
        v_posted := 0;
        FOR b IN SELECT s.batch_id, s.qty_base FROM app.suggest_batches(u.item_id, u.location_id, v_qty) s LOOP
          v_move := app._post_stock_movement(
            u.item_id, u.location_id, b.batch_id, v_type, b.qty_base, NULL,
            'material_usage', u.id, r.project_id, now(), 0);
          v_first := coalesce(v_first, v_move);
          v_posted := v_posted + b.qty_base;
        END LOOP;
        IF v_posted < v_qty THEN
          SELECT coalesce(sum(l.qty_base), 0) INTO v_expired
            FROM public.stock_levels l
            JOIN public.batches bt ON bt.company_id = l.company_id AND bt.id = l.batch_id
           WHERE l.company_id = v_company
             AND l.item_id = u.item_id
             AND l.location_id = u.location_id
             AND l.qty_base > 0
             AND bt.expiry_date < app.today();
          IF v_posted + v_expired >= v_qty THEN
            RAISE EXCEPTION 'expired_only';
          END IF;
          RAISE EXCEPTION 'insufficient_stock';
        END IF;
      ELSE
        v_first := app._post_stock_movement(
          u.item_id, u.location_id, u.batch_id, v_type, v_qty, NULL,
          'material_usage', u.id, r.project_id, now(), 0);
      END IF;
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT IN ('insufficient_stock', 'expired_only') THEN
        RAISE;
      END IF;
      UPDATE public.material_usages SET status = 'needs_check', check_reason = SQLERRM WHERE id = u.id;
      RETURN 'needs_check';
    END;

    UPDATE public.material_usages
       SET status = 'confirmed', check_reason = NULL, qty_base = v_qty, stock_movement_id = v_first,
           decided_by = app.current_user_id(), decided_at = now()
     WHERE id = u.id;
    IF u.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = u.ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN 'confirmed';
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Scrap: an active damaged location only (M6b)
-- ---------------------------------------------------------------------------------------------

-- Same as 0102, plus AND l.active on the damaged location (an archived one -> not_found).
CREATE OR REPLACE FUNCTION app.scrap_stock_once(p_event uuid, p_item_id uuid, p_from_location_id uuid, p_batch_id uuid, p_qty_base numeric,
                                                p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    v_damaged uuid;
  BEGIN
    PERFORM app.require_permission('stock.post');
    h := md5(jsonb_build_array(p_item_id, p_from_location_id, p_batch_id, p_qty_base::numeric(14,3), p_reason)::text);
    v := app._event_begin(p_event, 'stock_scrap', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT l.id INTO v_damaged FROM public.locations l
     WHERE l.company_id = app.current_company_id() AND l.kind = 'damaged' AND l.active;
    IF v_damaged IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_reason IS NULL OR btrim(p_reason) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._require_batch_if_tracked(p_item_id, p_batch_id);
    v := app._transfer_stock(p_item_id, p_from_location_id, v_damaged, p_batch_id, p_qty_base, p_reason);
    RETURN app._event_end(p_event, 'stock_scrap', h, v);
  END
  $$;

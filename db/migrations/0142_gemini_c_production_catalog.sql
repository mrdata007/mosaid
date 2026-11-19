-- 0142: Gemini money / stock review, group C (production, catalog, margins, price lists).
-- CREATE OR REPLACE only: owner, grants, SECURITY DEFINER and search_path of the live definitions kept.
--
-- H12 app.record_step_event (0011): one transaction-level advisory lock per (company, run, step,
--       employee), taken before anything is read, so two events of the same worker on the same step
--       are recorded one after the other (two concurrent 'start' could both see no previous event).
--       An event whose device time is before an event already in the sequence of that worker / step
--       (sent late: another phone, a phone offline) is stored as 'past_event' (waiting for the office,
--       app.decide_step_event; the run cannot close meanwhile) instead of entering the sequence
--       silently and leaving a start open forever (a start followed by a start never ends).
--       Reason order: run_closed, no_open_start, already_started, past_event (12 h late OR before a
--       later event), long_interval, clock_ahead.
-- H15 app.save_item (0088): base_unit_id or tracks_batches changed while the item has a stock
--       movement, a stock level, or a line on any document (quote, order, delivery, invoice, purchase
--       order, receipt, supplier bill, usage, site request), a project budget line, a tender price
--       line, a live price list rule, a customer price or a sale price (QA-L3; there is no recipe /
--       BOM table) -> invalid_event (was: unit only, and only movements). app.save_product (0041): stock_item_id changed once the product has a production
--       run -> invalid_event (closed runs put their output on that item; the cost history would split).
-- M11a margins in basis points clamped to -1 000 000 000 .. 1 000 000 000 (an absurd cost on a tiny
--       sale overflowed integer -> 400 on the project sheet): app.project_actuals (0066),
--       app.quote_margin (0031), app.tender_totals (0068). app._clamp_bp(NULL) is NULL (QA-L1).
-- M11b app.save_price_list (0089): one transaction-level advisory lock per company before anything
--       is read, so two "default" saves run one after the other (the second hit the unique index
--       price_lists_one_default -> 500).

-- ---------------------------------------------------------------------------------------------
-- 1. Step events (H12)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.record_step_event(
  p_client_event_id uuid,
  p_run_id uuid,
  p_step_id uuid,
  p_employee_id uuid,
  p_kind app.step_event_kind,
  p_device_at timestamptz
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    v_status app.run_status;
    v_product uuid;
    v_cost bigint;
    v_prev app.step_event_kind;
    v_prev_at timestamptz;
    v_reason text;
    v_now timestamptz := now();
  BEGIN
    PERFORM app.require_permission('production.draft');
    v_company := app.current_company_id();
    IF p_client_event_id IS NULL OR p_device_at IS NULL OR p_kind IS NULL OR p_kind = 'auto_pause' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    -- Gemini H12: one writer at a time per worker / run / step (held until commit).
    PERFORM pg_advisory_xact_lock(hashtext('step_event'),
                                  hashtext(v_company::text || p_run_id::text || p_step_id::text || p_employee_id::text));

    SELECT e.id INTO v_id FROM public.step_events e
     WHERE e.company_id = v_company AND e.client_event_id = p_client_event_id;
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;

    -- FOR SHARE: serialised against close_production_run.
    SELECT r.status, r.product_id INTO v_status, v_product FROM public.production_runs r
     WHERE r.company_id = v_company AND r.id = p_run_id FOR SHARE;
    IF v_status IS NULL
       OR NOT EXISTS (SELECT 1 FROM public.product_steps s
                       WHERE s.company_id = v_company AND s.id = p_step_id AND s.product_id = v_product) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT e.hourly_cost_centimes INTO v_cost FROM public.employees e
     WHERE e.company_id = v_company AND e.id = p_employee_id;
    IF v_cost IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    -- Last event in the sequence of the same run / step / employee at or before this device time.
    SELECT e.kind, e.device_at INTO v_prev, v_prev_at FROM public.step_events e
     WHERE e.company_id = v_company AND e.run_id = p_run_id AND e.step_id = p_step_id
       AND e.employee_id = p_employee_id AND e.device_at <= p_device_at
       AND app._step_in_sequence(e.check_reason, e.decision)
     ORDER BY e.device_at DESC, e.server_at DESC, e.id DESC
     LIMIT 1;

    IF v_status <> 'open' THEN
      v_reason := 'run_closed';
    ELSIF p_kind = 'finish' AND v_prev IS DISTINCT FROM 'start' THEN
      v_reason := 'no_open_start';
    ELSIF p_kind = 'start' AND v_prev = 'start' THEN
      v_reason := 'already_started';
    ELSIF p_device_at < v_now - interval '12 hours'
          OR EXISTS (SELECT 1 FROM public.step_events e
                      WHERE e.company_id = v_company AND e.run_id = p_run_id AND e.step_id = p_step_id
                        AND e.employee_id = p_employee_id AND e.device_at > p_device_at
                        AND app._step_in_sequence(e.check_reason, e.decision)) THEN
      v_reason := 'past_event';
    ELSIF p_kind = 'finish' AND p_device_at - v_prev_at > interval '12 hours' THEN
      v_reason := 'long_interval';
    ELSIF p_device_at > v_now + interval '5 minutes' THEN
      v_reason := 'clock_ahead';
    END IF;

    INSERT INTO public.step_events (
      company_id, client_event_id, run_id, step_id, employee_id, device_id, kind, device_at, server_at,
      hourly_cost_centimes, needs_check, check_reason, created_by
    ) VALUES (
      v_company, p_client_event_id, p_run_id, p_step_id, p_employee_id, app.current_device_id(), p_kind, p_device_at, v_now,
      CASE WHEN p_kind = 'start' THEN v_cost END, v_reason IS NOT NULL, v_reason, app.current_user_id()
    )
    ON CONFLICT (company_id, client_event_id) DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      SELECT e.id INTO v_id FROM public.step_events e
       WHERE e.company_id = v_company AND e.client_event_id = p_client_event_id;
    END IF;
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Item unit / batch tracking and product item fixed once used (H15)
-- ---------------------------------------------------------------------------------------------

-- Internal: true when stock, any document line, a budget / tender line or a price uses the item.
CREATE FUNCTION app._item_in_use(p_company uuid, p_item uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.stock_movements x WHERE x.company_id = p_company AND x.item_id = p_item)
        OR EXISTS (SELECT 1 FROM public.stock_levels x WHERE x.company_id = p_company AND x.item_id = p_item)
        OR EXISTS (SELECT 1 FROM public.quote_lines x WHERE x.company_id = p_company AND x.item_id = p_item)
        OR EXISTS (SELECT 1 FROM public.sales_order_lines x WHERE x.company_id = p_company AND x.item_id = p_item)
        OR EXISTS (SELECT 1 FROM public.delivery_note_lines x WHERE x.company_id = p_company AND x.item_id = p_item)
        OR EXISTS (SELECT 1 FROM public.invoice_lines x WHERE x.company_id = p_company AND x.item_id = p_item)
        OR EXISTS (SELECT 1 FROM public.purchase_order_lines x WHERE x.company_id = p_company AND x.item_id = p_item)
        OR EXISTS (SELECT 1 FROM public.receipt_lines x WHERE x.company_id = p_company AND x.item_id = p_item)
        OR EXISTS (SELECT 1 FROM public.supplier_invoice_lines x WHERE x.company_id = p_company AND x.item_id = p_item)
        OR EXISTS (SELECT 1 FROM public.material_usages x WHERE x.company_id = p_company AND x.item_id = p_item)
        OR EXISTS (SELECT 1 FROM public.site_request_lines x WHERE x.company_id = p_company AND x.item_id = p_item)
        OR EXISTS (SELECT 1 FROM public.project_budget_lines x WHERE x.company_id = p_company AND x.item_id = p_item)
        OR EXISTS (SELECT 1 FROM public.tender_price_lines x WHERE x.company_id = p_company AND x.item_id = p_item)
        OR EXISTS (SELECT 1 FROM public.price_list_rules x
                    WHERE x.company_id = p_company AND x.item_id = p_item AND x.deleted_at IS NULL)
        OR EXISTS (SELECT 1 FROM public.customer_item_prices x WHERE x.company_id = p_company AND x.item_id = p_item)
        OR EXISTS (SELECT 1 FROM public.item_sale_prices x WHERE x.company_id = p_company AND x.item_id = p_item)
  $$;
ALTER FUNCTION app._item_in_use(uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._item_in_use(uuid, uuid) FROM PUBLIC;

-- Same as 0088, plus: base_unit_id or tracks_batches changed on an item in use -> invalid_event.
CREATE OR REPLACE FUNCTION app.save_item(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    v_code text;
    v_unit uuid;
    v_min numeric;
    v_old_unit uuid;
    v_old_tracks boolean;
    v_price boolean;
    v_policy text;
    v_weight integer;
  BEGIN
    PERFORM app.require_permission('catalog.edit');
    v_company := app.current_company_id();
    PERFORM app._json_keys(p, ARRAY['id', 'code', 'name', 'photo_path', 'base_unit_id', 'min_qty_base', 'tracks_batches', 'active',
                                    'sale_price_centimes', 'sale_vat_rate_bp', 'invoice_policy',
                                    'weight_grams', 'packagings', 'barcodes']);
    -- 0077: invoice policy, 'order' | 'delivery' (null or anything else -> invalid_event).
    IF p ? 'invoice_policy' THEN
      v_policy := CASE WHEN jsonb_typeof(p -> 'invoice_policy') = 'string' THEN p ->> 'invoice_policy' END;
      IF v_policy IS NULL OR v_policy NOT IN ('order', 'delivery') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    -- 0088: weight in grams, integer >= 0 or null.
    v_weight := app._j_int(p, 'weight_grams');
    IF v_weight < 0 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- Sale price keys: rights first, before anything is written.
    v_price := p ? 'sale_price_centimes';
    IF v_price OR p ? 'sale_vat_rate_bp' THEN
      PERFORM app.require_permission('sale_prices.view');
      IF NOT v_price THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    v_id := app._j_uuid(p, 'id');
    v_unit := app._j_uuid(p, 'base_unit_id');
    v_min := app._j_num(p, 'min_qty_base');
    IF v_min IS NOT NULL AND v_min < 0 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    IF p ? 'base_unit_id' AND v_unit IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_unit IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.units u WHERE u.company_id = v_company AND u.id = v_unit) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    BEGIN
      IF v_id IS NULL THEN
        IF v_unit IS NULL THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        v_code := app._j_text(p, 'code');
        IF v_code IS NULL THEN
          -- Serialised per company so two new items never get the same number.
          PERFORM pg_advisory_xact_lock(hashtext('item_code'), hashtext(v_company::text));
          SELECT 'IT-' || lpad((coalesce(max(substring(i.code FROM '^IT-([0-9]{1,9})$')::integer), 0) + 1)::text, 4, '0')
            INTO v_code FROM public.items i WHERE i.company_id = v_company;
        ELSIF length(v_code) > 40 THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        INSERT INTO public.items (company_id, code, name, photo_path, base_unit_id, min_qty_base, tracks_batches, active, invoice_policy,
                                  weight_grams)
          VALUES (v_company, v_code, coalesce(app._j_text(p, 'name'), v_code),
                  -- no photo sent -> the web placeholder (PHOTO_PLACEHOLDER_WEB); a sent one must be file:<uuid>
                  CASE WHEN p ? 'photo_path' THEN app._j_photo(p, 'photo_path', true) ELSE 'placeholder:web' END,
                  v_unit, v_min, coalesce(app._j_bool(p, 'tracks_batches'), false), coalesce(app._j_bool(p, 'active'), true),
                  coalesce(v_policy, 'order'), v_weight)
          RETURNING id INTO v_id;
      ELSE
        SELECT i.base_unit_id, i.tracks_batches INTO v_old_unit, v_old_tracks
          FROM public.items i WHERE i.company_id = v_company AND i.id = v_id FOR UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        IF (p ? 'tracks_batches' AND app._j_bool(p, 'tracks_batches') IS NULL)
           OR (p ? 'active' AND app._j_bool(p, 'active') IS NULL) THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        -- Gemini H15: the unit quantities are counted in, and the batch rule, are fixed once the item is used.
        IF ((v_unit IS NOT NULL AND v_unit <> v_old_unit)
            OR (p ? 'tracks_batches' AND app._j_bool(p, 'tracks_batches') <> v_old_tracks))
           AND app._item_in_use(v_company, v_id) THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        UPDATE public.items i SET
          code           = CASE WHEN p ? 'code' THEN app._j_required_text(p, 'code', 40) ELSE i.code END,
          name           = CASE WHEN p ? 'name' THEN app._j_required_text(p, 'name', 120) ELSE i.name END,
          photo_path     = CASE WHEN p ? 'photo_path' THEN app._j_photo(p, 'photo_path', true) ELSE i.photo_path END,
          base_unit_id   = coalesce(v_unit, i.base_unit_id),
          min_qty_base   = CASE WHEN p ? 'min_qty_base' THEN v_min ELSE i.min_qty_base END,
          tracks_batches = CASE WHEN p ? 'tracks_batches' THEN app._j_bool(p, 'tracks_batches') ELSE i.tracks_batches END,
          active         = CASE WHEN p ? 'active' THEN app._j_bool(p, 'active') ELSE i.active END,
          invoice_policy = coalesce(v_policy, i.invoice_policy),
          weight_grams   = CASE WHEN p ? 'weight_grams' THEN v_weight ELSE i.weight_grams END
         WHERE i.company_id = v_company AND i.id = v_id;
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'code_taken';
    END;

    IF v_price THEN
      PERFORM app.set_item_sale_price(v_id, app._j_bigint(p, 'sale_price_centimes'), app._j_int(p, 'sale_vat_rate_bp'));
    END IF;
    IF p ? 'packagings' THEN
      PERFORM app._save_item_packagings(v_id, p -> 'packagings');
    END IF;
    IF p ? 'barcodes' THEN
      PERFORM app._save_item_barcodes(v_id, p -> 'barcodes');
    END IF;
    RETURN v_id;
  END
  $$;

-- Same as 0041, plus: stock_item_id changed once the product has a production run -> invalid_event.
CREATE OR REPLACE FUNCTION app.save_product(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    v_item uuid;
    v_old_item uuid;
  BEGIN
    PERFORM app.require_permission('catalog.edit');
    v_company := app.current_company_id();
    PERFORM app._json_keys(p, ARRAY['id', 'name', 'photo_path', 'active', 'stock_item_id']);
    v_id := app._j_uuid(p, 'id');
    v_item := app._j_uuid(p, 'stock_item_id');
    IF v_item IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = v_item) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p ? 'active' AND app._j_bool(p, 'active') IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      IF v_id IS NULL THEN
        INSERT INTO public.products (company_id, name, photo_path, active, stock_item_id)
          VALUES (v_company, app._j_required_text(p, 'name', 120), app._j_photo(p, 'photo_path', true),
                  coalesce(app._j_bool(p, 'active'), true), v_item)
          RETURNING id INTO v_id;
      ELSE
        SELECT x.stock_item_id INTO v_old_item FROM public.products x WHERE x.company_id = v_company AND x.id = v_id FOR UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        -- Gemini H15: the made item is fixed once a run of the product exists (its output and cost
        -- history are on that item).
        IF p ? 'stock_item_id' AND v_item IS DISTINCT FROM v_old_item
           AND (EXISTS (SELECT 1 FROM public.production_runs r WHERE r.company_id = v_company AND r.product_id = v_id)
                OR EXISTS (SELECT 1 FROM public.stock_movements m
                            WHERE m.company_id = v_company AND m.movement_type = 'production_output'
                              AND m.item_id = v_old_item)) THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        UPDATE public.products x SET
          name          = CASE WHEN p ? 'name' THEN app._j_required_text(p, 'name', 120) ELSE x.name END,
          photo_path    = CASE WHEN p ? 'photo_path' THEN app._j_photo(p, 'photo_path', true) ELSE x.photo_path END,
          active        = CASE WHEN p ? 'active' THEN app._j_bool(p, 'active') ELSE x.active END,
          stock_item_id = CASE WHEN p ? 'stock_item_id' THEN v_item ELSE x.stock_item_id END
         WHERE x.company_id = v_company AND x.id = v_id;
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'invalid_event';
    END;
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Margins clamped (M11a)
-- ---------------------------------------------------------------------------------------------

-- Internal: a margin in basis points clamped to the integer range the readers expect.
CREATE FUNCTION app._clamp_bp(p numeric) RETURNS integer
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN p IS NULL THEN NULL ELSE greatest(-1000000000, least(1000000000, round(p)))::integer END
  $$;
ALTER FUNCTION app._clamp_bp(numeric) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._clamp_bp(numeric) FROM PUBLIC;

-- costs.view. Same body as 0066; gross_margin_bp clamped.
CREATE OR REPLACE FUNCTION app.project_actuals(p_project_id uuid) RETURNS app.project_actuals
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    res app.project_actuals;
    v_company uuid;
    v_found boolean;
    v_base bigint;
    v_ht boolean;
    ts record;
  BEGIN
    PERFORM app.require_permission('costs.view');
    v_company := app.current_company_id();
    SELECT true, p.sale_price_centimes, p.sale_vat_centimes
      INTO v_found, res.sale_price_centimes, res.sale_vat_centimes
      FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id;
    IF v_found IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT c.cost_basis = 'ht' INTO v_ht FROM public.companies c WHERE c.id = v_company;

    SELECT coalesce(-sum(m.value_centimes), 0)::bigint INTO res.materials_centimes
      FROM public.stock_movements m
     WHERE m.company_id = v_company AND m.project_id = p_project_id;

    SELECT coalesce(round(sum(i.minutes), 3), 0),
           coalesce(sum(i.labour_centimes), 0)::bigint
      INTO res.labour_minutes, res.labour_centimes
      FROM app._run_minutes(v_company) i
      JOIN public.production_runs r ON r.company_id = v_company AND r.id = i.run_id
     WHERE r.project_id = p_project_id;

    SELECT * INTO ts FROM app._timesheet_labour(v_company, p_project_id);
    IF ts.minutes > 0 THEN
      res.labour_minutes := res.labour_minutes + ts.minutes;
      res.labour_centimes := res.labour_centimes + ts.centimes;
    END IF;

    SELECT coalesce(sum(x.amount), 0)::bigint INTO res.other_centimes
      FROM (
        SELECT CASE s.kind WHEN 'credit_note' THEN -1 ELSE 1 END
               * (coalesce(l.line_total_centimes, 0) - CASE WHEN v_ht THEN coalesce(l.vat_centimes, 0) ELSE 0 END) AS amount
          FROM public.supplier_invoice_lines l
          JOIN public.supplier_invoices s ON s.id = l.supplier_invoice_id
         WHERE l.company_id = v_company AND l.project_id = p_project_id AND l.item_id IS NULL
           AND s.status = 'confirmed' AND s.kind IN ('invoice', 'credit_note')
        UNION ALL
        SELECT e.total_centimes - CASE WHEN v_ht THEN e.vat_centimes ELSE 0 END
          FROM public.expenses e
         WHERE e.company_id = v_company AND e.project_id = p_project_id AND e.status = 'confirmed'
      ) x;

    res.total_cost_centimes := res.materials_centimes + res.labour_centimes + res.other_centimes;
    v_base := res.sale_price_centimes - res.sale_vat_centimes;   -- NULL when no sale price
    res.gross_margin_centimes := v_base - res.total_cost_centimes;
    IF v_base > 0 THEN
      res.gross_margin_bp := app._clamp_bp(res.gross_margin_centimes::numeric * 10000 / v_base);
    END IF;
    RETURN res;
  END
  $$;

-- costs.view. Same as 0031; margin_bp clamped.
CREATE OR REPLACE FUNCTION app.quote_margin(p_quote_id uuid) RETURNS TABLE (estimate_cost_centimes bigint, margin_bp integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('costs.view');
    IF NOT EXISTS (SELECT 1 FROM public.quotes q WHERE q.company_id = app.current_company_id() AND q.id = p_quote_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY
      SELECT q.estimate_cost_centimes,
             CASE WHEN q.estimate_cost_centimes IS NOT NULL AND q.ht_centimes > 0
                  THEN app._clamp_bp((q.ht_centimes - q.estimate_cost_centimes)::numeric * 10000 / q.ht_centimes)
             END
        FROM public.quotes q
       WHERE q.company_id = app.current_company_id() AND q.id = p_quote_id;
  END
  $$;

-- tenders.view. Same as 0068; margin_bp clamped.
CREATE OR REPLACE FUNCTION app.tender_totals(p_tender uuid)
  RETURNS TABLE (lot_id uuid, is_total boolean, ht_centimes bigint, vat_centimes bigint, ttc_centimes bigint,
                 price_lines integer, unpriced_lines integer, cost_centimes bigint, margin_bp integer, vat_by_rate jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_costs boolean;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    IF NOT EXISTS (SELECT 1 FROM public.tenders t WHERE t.company_id = c AND t.id = p_tender) THEN
      RETURN;
    END IF;
    v_costs := app.has_permission('costs.view');
    RETURN QUERY
      WITH l AS (SELECT * FROM public.tender_price_lines x WHERE x.company_id = c AND x.tender_id = p_tender AND x.kind = 'prix'),
      a AS (SELECT * FROM app.tender_amounts(p_tender)),
      figures AS (
        SELECT k.lid, false AS tot,
               coalesce((SELECT sum(a.ht_centimes) FROM a WHERE a.lot_id IS NOT DISTINCT FROM k.lid), 0)::bigint AS ht,
               coalesce((SELECT sum(a.vat_centimes) FROM a WHERE a.lot_id IS NOT DISTINCT FROM k.lid), 0)::bigint AS vat,
               coalesce((SELECT jsonb_agg(jsonb_build_object('rateBp', a.rate_bp, 'htCentimes', a.ht_centimes, 'vatCentimes', a.vat_centimes)
                                          ORDER BY a.rate_bp)
                           FROM a WHERE a.lot_id IS NOT DISTINCT FROM k.lid), '[]'::jsonb) AS by_rate
          FROM (SELECT DISTINCT l.lot_id AS lid FROM l) k
        UNION ALL
        SELECT NULL::uuid, true,
               coalesce((SELECT sum(a.ht_centimes) FROM a), 0)::bigint,
               coalesce((SELECT sum(a.vat_centimes) FROM a), 0)::bigint,
               coalesce((SELECT jsonb_agg(jsonb_build_object('rateBp', r.rate_bp, 'htCentimes', r.ht, 'vatCentimes', r.vat) ORDER BY r.rate_bp)
                           FROM (SELECT a.rate_bp, sum(a.ht_centimes)::bigint AS ht, sum(a.vat_centimes)::bigint AS vat FROM a GROUP BY a.rate_bp) r),
                        '[]'::jsonb)
      )
      SELECT f.lid, f.tot, f.ht, f.vat, f.ht + f.vat,
             (SELECT count(*)::int FROM l WHERE f.tot OR l.lot_id IS NOT DISTINCT FROM f.lid),
             (SELECT count(*)::int FROM l WHERE (f.tot OR l.lot_id IS NOT DISTINCT FROM f.lid) AND l.ht_centimes IS NULL),
             CASE WHEN v_costs THEN (SELECT sum(l.estimated_cost_centimes)::bigint FROM l WHERE f.tot OR l.lot_id IS NOT DISTINCT FROM f.lid) END,
             CASE WHEN v_costs THEN (
               SELECT CASE WHEN sum(l.ht_centimes) > 0
                           THEN app._clamp_bp((sum(l.ht_centimes) - sum(l.estimated_cost_centimes))::numeric * 10000 / sum(l.ht_centimes)) END
                 FROM l WHERE (f.tot OR l.lot_id IS NOT DISTINCT FROM f.lid) AND l.ht_centimes IS NOT NULL
                              AND l.estimated_cost_centimes IS NOT NULL) END,
             f.by_rate
        FROM figures f;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Price list default: one writer per company (M11b)
-- ---------------------------------------------------------------------------------------------

-- Same as 0089, plus the per-company advisory lock first.
CREATE OR REPLACE FUNCTION app.save_price_list(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    l public.price_lists%ROWTYPE;
    v_name text;
    v_active boolean;
    v_default boolean;
    v_from date;
    v_to date;
  BEGIN
    PERFORM app.require_permission('pricelists.manage');
    v_company := app.current_company_id();
    -- Gemini M11b: two saves of the company's lists run one after the other (the default is one row).
    PERFORM pg_advisory_xact_lock(hashtext('price_list_save'), hashtext(v_company::text));
    PERFORM app._json_keys(p, ARRAY['id', 'name', 'active', 'is_default', 'valid_from', 'valid_to']);
    v_id := app._j_uuid(p, 'id');
    IF (p ? 'active' AND app._j_bool(p, 'active') IS NULL) OR (p ? 'is_default' AND app._j_bool(p, 'is_default') IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_id IS NULL THEN
      v_name := app._j_required_text(p, 'name', 80);
      v_active := coalesce(app._j_bool(p, 'active'), true);
      v_default := coalesce(app._j_bool(p, 'is_default'), false);
      v_from := app._j_date(p, 'valid_from');
      v_to := app._j_date(p, 'valid_to');
    ELSE
      SELECT * INTO l FROM public.price_lists x WHERE x.company_id = v_company AND x.id = v_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      v_name := CASE WHEN p ? 'name' THEN app._j_required_text(p, 'name', 80) ELSE l.name END;
      v_active := coalesce(app._j_bool(p, 'active'), l.active);
      v_default := CASE WHEN p ? 'is_default' THEN app._j_bool(p, 'is_default')
                        WHEN NOT v_active THEN false ELSE l.is_default END;
      v_from := CASE WHEN p ? 'valid_from' THEN app._j_date(p, 'valid_from') ELSE l.valid_from END;
      v_to := CASE WHEN p ? 'valid_to' THEN app._j_date(p, 'valid_to') ELSE l.valid_to END;
    END IF;
    IF v_default AND NOT v_active THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_from IS NOT NULL AND v_to IS NOT NULL AND v_from > v_to THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF v_default THEN
      UPDATE public.price_lists x SET is_default = false
       WHERE x.company_id = v_company AND x.is_default AND x.id IS DISTINCT FROM v_id;
    END IF;
    IF v_id IS NULL THEN
      INSERT INTO public.price_lists (company_id, name, active, is_default, prices_include_vat, valid_from, valid_to, created_by)
      VALUES (v_company, v_name, v_active, v_default, app.company_prices_include_vat(), v_from, v_to, app.current_user_id())
      RETURNING id INTO v_id;
    ELSE
      UPDATE public.price_lists x SET name = v_name, active = v_active, is_default = v_default, valid_from = v_from, valid_to = v_to
       WHERE x.id = v_id
         AND (x.name, x.active, x.is_default, x.valid_from, x.valid_to) IS DISTINCT FROM (v_name, v_active, v_default, v_from, v_to);
    END IF;
    RETURN v_id;
  END
  $$;

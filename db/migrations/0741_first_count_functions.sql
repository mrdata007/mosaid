-- 0741: First count of an imported company, the functions (tables 0740). REVIEW STOP: stock moves.
--
-- A FIRST-COUNT LINE = a count line whose item has no stock movement at all yet (in any location). The Odoo
-- importer kept the product's cost (standard_price, "Coût") in import_refs.data.cost_centimes (owner only) and
-- imported no stock, so every item of such a company starts as first-count.
--
--   app._item_import_cost(company, item) -> centimes | NULL
--       The catalogue cost (item_catalog_costs, typed or imported through the web importer) first, else the
--       latest Odoo product cost in import_refs.data.cost_centimes. HT figures (Odoo's standard_price is HT).
--   app._count_area_items(company, area) -> item ids
--       Active, non-service items of the area: category (items.category, else the Odoo category of
--       import_refs.data.category; exact text), reference prefix (code starts with, any case), search (name
--       or code contains, any case). Conditions AND-ed.
--   app.stock_count_area_options(area) -> {matching, categories: [{value, count}]}             stock.post
--       How many items the area holds now (before starting), and every category with its item count (at
--       most 500, by name).
--   app.stock_count_start_area_once(event, location, item_ids | NULL, note, area | NULL) -> sheet id   stock.post
--       0591's start plus an area: area and item_ids never together (invalid_event); an area = those items
--       (5000 at most: too_many; none: empty_document), lines as for chosen items. stock_counts.area keeps it.
--       Same event + same content -> the same sheet (the content hash of a start without an area is 0591's,
--       so a replay across this migration still answers). Every first-count line gets the import cost
--       (stock_count_line_costs, source 'import'); a first-count line without one is cost_flagged. A 'ttc'
--       company: EVERY first-count line is flagged (the Odoo cost is HT: a costs.view user must check it).
--       Area search and reference prefix compare folded text (app.search_fold 0721, items.search_name /
--       search_code 0722): "chene" finds "Chêne".
--       app.stock_count_start_once (0591) is restated to call it with no area.
--   app.stock_count_save_lines (0591 body) + key unit_cost_centimes (0 .. 10^12 centimes, first-count lines
--       only: else invalid_event; costs.view: else forbidden_role; NULL: invalid_amount): the cost becomes
--       'typed', the line is no longer flagged. A first-count line counted by someone without costs.view
--       is cost_flagged (they never saw the cost) unless a costs.view user already typed its cost; counted
--       by a costs.view user it is flagged only while it has no cost at all (or only an import cost on a
--       'ttc' company). A line found during the count gets the import cost as at the start. Counted qty x
--       cost over 10^15 centimes -> first_count_value_too_large (also checked at the post).
--   app.stock_count_post_once (0591 body) + first-count lines: under the item_costs locks (no other
--       movement can land for those items), a counted first-count line posts an 'opening' of the counted
--       quantity at unit cost x quantity (rounded half away from zero; no cost = 0), VAT 0, source
--       'stock_count_line'; counted 0 posts nothing. Such a line needs no reason (it is a count: reason
--       'count' is stored). Every other counted line: 0591's adjustment. Uncounted lines: untouched.
--       FLAGGED LINES: counted first-count lines still cost_flagged can be validated only by a costs.view user
--       (else first_count_costs_unchecked, nothing posted): someone who saw the costs answers for them.
--       COST BASIS: the opening's total is passed with VAT 0, so app._post_stock_movement stores the same
--       value for an 'ht' and a 'ttc' company (ht: total - 0; ttc: total). The line's unit cost is read as
--       the company's own basis. The import cost is HT: an 'ht' company (the pilot) gets the right figure;
--       a 'ttc' company gets the HT cost pre-filled and a costs.view user may type the TTC cost instead
--       (no VAT rate is guessed). Same rule as a typed stock opening (import target T3, VAT 0).
--   app.stock_count_sheet(sheet, with_lines) -> jsonb                                     stock.view_movements
--       0591's stock_count_get + area, summary {total, counted, differences, left, missingReason,
--       firstCount, flagged} and per line firstCount, unitCostCentimes (costs.view only), costFlagged.
--       with_lines false = lines [] (a big sheet reads its lines by page). app.stock_count_get = (sheet, true).
--   app.stock_count_lines_page(sheet, search, filter, offset, limit) -> {total, rows}       stock.view_movements
--       One page of lines, same order as the sheet. search: name / code / lot contains, or an exact barcode.
--       filter: all | todo (not counted) | counted | differences | flagged.
--   app.first_count_progress() -> {countedItems, totalItems, valueCentimes}               stock.view_movements
--       Active non-service items counted on a posted sheet (N) out of all of them (M); the stock value
--       (item_costs) with stock_value.view, else NULL.

-- ---------------------------------------------------------------------------------------------
-- 1. Helpers
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._item_import_cost(p_company uuid, p_item uuid) RETURNS bigint
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(
      (SELECT cc.cost_centimes FROM public.item_catalog_costs cc WHERE cc.company_id = p_company AND cc.item_id = p_item),
      (SELECT round((r.data ->> 'cost_centimes')::numeric)::bigint
         FROM public.import_refs r
        WHERE r.company_id = p_company AND r.entity = 'product' AND r.target_id = p_item
          AND jsonb_typeof(r.data -> 'cost_centimes') = 'number'
          AND (r.data ->> 'cost_centimes')::numeric BETWEEN 0 AND 1000000000000
        ORDER BY r.imported_at DESC, r.id
        LIMIT 1))
  $$;

-- True when the item has no stock movement at all (any location): its first count opens its stock.
CREATE FUNCTION app._item_first_count(p_company uuid, p_item uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT NOT EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = p_company AND m.item_id = p_item)
  $$;

-- An area as stored: {category, codePrefix, search}, trimmed, blank = NULL, at least one given; else invalid_event.
CREATE FUNCTION app._stock_count_area(p jsonb) RETURNS jsonb
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_cat text;
    v_prefix text;
    v_search text;
  BEGIN
    IF p IS NULL OR jsonb_typeof(p) = 'null' THEN
      RETURN NULL;
    END IF;
    PERFORM app._json_keys(p, ARRAY['category', 'codePrefix', 'search']);
    v_cat := app._j_text(p, 'category');
    v_prefix := app._j_text(p, 'codePrefix');
    v_search := app._j_text(p, 'search');
    IF (v_cat IS NULL AND v_prefix IS NULL AND v_search IS NULL)
       OR length(v_cat) > 2000 OR length(v_prefix) > 100 OR length(v_search) > 100 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN jsonb_build_object('category', v_cat, 'codePrefix', v_prefix, 'search', v_search);
  END
  $$;

-- The items of an area (p_area normalised by app._stock_count_area): active, never a service.
CREATE FUNCTION app._count_area_items(p_company uuid, p_area jsonb) RETURNS TABLE (item_id uuid, category text)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT x.id, x.cat
      FROM (SELECT i.id, i.search_code, i.search_name, coalesce(i.category, ir.cat) AS cat
              FROM public.items i
              LEFT JOIN (SELECT DISTINCT ON (r.target_id) r.target_id, nullif(btrim(r.data ->> 'category'), '') AS cat
                           FROM public.import_refs r
                          WHERE r.company_id = p_company AND r.entity = 'product' AND jsonb_typeof(r.data -> 'category') = 'string'
                          ORDER BY r.target_id, r.imported_at DESC, r.id) ir ON ir.target_id = i.id
             WHERE i.company_id = p_company AND i.active AND i.item_type IS DISTINCT FROM 'service') x
     WHERE (p_area ->> 'category' IS NULL OR x.cat = p_area ->> 'category')
       AND (p_area ->> 'codePrefix' IS NULL
            OR left(x.search_code, length(app.search_fold(p_area ->> 'codePrefix'))) = app.search_fold(p_area ->> 'codePrefix'))
       AND (p_area ->> 'search' IS NULL
            OR (x.search_name || ' ' || x.search_code) LIKE ALL (app.search_patterns(p_area ->> 'search')))
  $$;

-- The import cost of every first-count line of a sheet that has none yet; a first-count line without any cost
-- is flagged. p_line NULL = every line, else that line only.
CREATE FUNCTION app._stock_count_prefill_costs(p_company uuid, p_count_id uuid, p_line uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    -- One pass (the same rule as app._item_import_cost: the catalogue cost, else the latest Odoo cost).
    INSERT INTO public.stock_count_line_costs (company_id, count_id, line_id, unit_cost_centimes, source, basis)
    SELECT p_company, p_count_id, l.id, coalesce(cc.cost_centimes, ir.cost), 'import',
           (SELECT co.cost_basis FROM public.companies co WHERE co.id = p_company)
      FROM public.stock_count_lines l
      LEFT JOIN public.item_catalog_costs cc ON cc.company_id = p_company AND cc.item_id = l.item_id
      -- one index probe per line (import_refs_target_idx): the plan never depends on fresh, unanalysed lines
      LEFT JOIN LATERAL (SELECT round((r.data ->> 'cost_centimes')::numeric)::bigint AS cost
                           FROM public.import_refs r
                          WHERE r.company_id = p_company AND r.entity = 'product' AND r.target_id = l.item_id
                            AND jsonb_typeof(r.data -> 'cost_centimes') = 'number'
                            AND (r.data ->> 'cost_centimes')::numeric BETWEEN 0 AND 1000000000000
                          ORDER BY r.imported_at DESC, r.id
                          LIMIT 1) ir ON true
     WHERE l.company_id = p_company AND l.count_id = p_count_id AND (p_line IS NULL OR l.id = p_line)
       AND coalesce(cc.cost_centimes, ir.cost) IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = p_company AND m.item_id = l.item_id)
       AND NOT EXISTS (SELECT 1 FROM public.stock_count_line_costs k WHERE k.company_id = p_company AND k.line_id = l.id)
    ON CONFLICT DO NOTHING;
    -- No cost, or (a 'ttc' company) only the HT import cost: to be checked by a costs.view user.
    UPDATE public.stock_count_lines l SET cost_flagged = true
     WHERE l.company_id = p_company AND l.count_id = p_count_id AND (p_line IS NULL OR l.id = p_line)
       AND NOT l.cost_flagged
       AND NOT EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = p_company AND m.item_id = l.item_id)
       AND (NOT EXISTS (SELECT 1 FROM public.stock_count_line_costs k WHERE k.company_id = p_company AND k.line_id = l.id)
            OR (SELECT c.cost_basis FROM public.companies c WHERE c.id = p_company) = 'ttc');
  END
  $$;

-- 0591's app._lock_stock_rows_nowait restated set-based for big sheets (5000 lines): the missing rows are created
-- in one statement each, and the level rows are found by a join on (item, batch) instead of an EXISTS over every
-- pair for every level row of the place. Same rows, same lock order ((item), then (item, batch NULLS FIRST)), same
-- NOWAIT and retry; used by the count post and the supplier return post (0592).
CREATE OR REPLACE FUNCTION app._lock_stock_rows_nowait(p_company uuid, p_location uuid, p_items uuid[], p_batches uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_try integer := 0;
    v_none constant uuid := '00000000-0000-0000-0000-000000000000';
  BEGIN
    IF cardinality(p_items) IS DISTINCT FROM cardinality(p_batches) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    INSERT INTO public.item_costs (company_id, item_id)
    SELECT DISTINCT p_company, k.item FROM unnest(p_items) k(item) ORDER BY 2
    ON CONFLICT (item_id) DO NOTHING;
    INSERT INTO public.stock_levels (company_id, item_id, location_id, batch_id)
    SELECT DISTINCT p_company, k.item, p_location, k.batch FROM unnest(p_items, p_batches) k(item, batch) ORDER BY 2, 4 NULLS FIRST
    ON CONFLICT ON CONSTRAINT stock_levels_key DO NOTHING;
    LOOP
      BEGIN
        PERFORM 1 FROM public.item_costs ic
         WHERE ic.company_id = p_company AND ic.item_id IN (SELECT k.item FROM unnest(p_items) k(item))
         ORDER BY ic.item_id FOR UPDATE NOWAIT;
        PERFORM 1 FROM public.stock_levels l
          JOIN (SELECT DISTINCT k.item, coalesce(k.batch, v_none) AS batch FROM unnest(p_items, p_batches) k(item, batch)) k
            ON k.item = l.item_id AND k.batch = coalesce(l.batch_id, v_none)
         WHERE l.company_id = p_company AND l.location_id = p_location
         ORDER BY l.item_id, l.batch_id NULLS FIRST FOR UPDATE OF l NOWAIT;
        RETURN;
      EXCEPTION WHEN lock_not_available THEN
        v_try := v_try + 1;
        IF v_try >= 100 THEN
          RAISE;
        END IF;
        PERFORM pg_sleep(least(0.005 * v_try, 0.1));
      END;
    END LOOP;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Area options and start
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.stock_count_area_options(p_area jsonb) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_area jsonb;
  BEGIN
    PERFORM app.require_permission('stock.post');
    c := app.current_company_id();
    v_area := app._stock_count_area(p_area);
    RETURN jsonb_build_object(
      'matching', CASE WHEN v_area IS NULL THEN NULL ELSE (SELECT count(*)::int FROM app._count_area_items(c, v_area)) END,
      'categories', coalesce((
        SELECT jsonb_agg(jsonb_build_object('value', g.cat, 'count', g.n) ORDER BY lower(g.cat), g.cat)
          FROM (SELECT a.category AS cat, count(*)::int AS n
                  FROM app._count_area_items(c, '{}'::jsonb) a
                 WHERE a.category IS NOT NULL
                 GROUP BY a.category
                 ORDER BY lower(a.category), a.category
                 LIMIT 500) g), '[]'::jsonb));
  END
  $$;

CREATE FUNCTION app.stock_count_start_area_once(p_event uuid, p_location_id uuid, p_item_ids uuid[], p_note text, p_area jsonb)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    v_items uuid[];
    v_area jsonb;
    v_note text := nullif(btrim(coalesce(p_note, '')), '');
  BEGIN
    PERFORM app.require_permission('stock.post');
    c := app.current_company_id();
    v_area := app._stock_count_area(p_area);
    IF v_area IS NOT NULL AND p_item_ids IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_item_ids IS NOT NULL THEN
      SELECT coalesce(array_agg(DISTINCT x ORDER BY x), '{}') INTO v_items FROM unnest(p_item_ids) x WHERE x IS NOT NULL;
    END IF;
    -- Without an area the hash is 0591's (a replay across the upgrade answers the same sheet).
    IF v_area IS NULL THEN
      h := md5(jsonb_build_array(p_location_id, to_jsonb(v_items), v_note)::text);
    ELSE
      h := md5(jsonb_build_array(p_location_id, to_jsonb(v_items), v_note, v_area)::text);
    END IF;
    v := app._event_begin(p_event, 'stock_count_start', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app._stock_count_location(p_location_id);
    IF v_area IS NOT NULL THEN
      SELECT coalesce(array_agg(a.item_id ORDER BY a.item_id), '{}') INTO v_items FROM app._count_area_items(c, v_area) a;
    END IF;
    IF v_items IS NOT NULL THEN
      IF cardinality(v_items) = 0 THEN
        RAISE EXCEPTION 'empty_document';
      END IF;
      IF cardinality(v_items) > 5000 THEN
        RAISE EXCEPTION 'too_many';
      END IF;
      IF (SELECT count(*) FROM unnest(v_items) u(id) JOIN public.items i ON i.company_id = c AND i.id = u.id) <> cardinality(v_items) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    IF v_note IS NOT NULL AND length(v_note) > 500 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF EXISTS (SELECT 1 FROM public.stock_counts s WHERE s.company_id = c AND s.location_id = p_location_id AND s.status = 'draft') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    BEGIN
      INSERT INTO public.stock_counts (company_id, location_id, scope, note, client_event_id, started_by, area)
      VALUES (c, p_location_id, CASE WHEN v_items IS NULL THEN 'all' ELSE 'chosen' END, v_note, p_event, app.current_user_id(), v_area)
      RETURNING id INTO v;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'invalid_transition';
    END;
    INSERT INTO public.stock_count_lines (company_id, count_id, item_id, batch_id, expected_qty_base)
    SELECT c, v, l.item_id, l.batch_id, l.qty_base
      FROM public.stock_levels l
     WHERE l.company_id = c AND l.location_id = p_location_id AND l.qty_base > 0
       AND (v_items IS NULL OR l.item_id IN (SELECT u.id FROM unnest(v_items) u(id)));
    IF v_items IS NOT NULL THEN
      -- A chosen untracked item with nothing there: one line expected 0 (a lot-tracked one gets its lots as found).
      INSERT INTO public.stock_count_lines (company_id, count_id, item_id, batch_id, expected_qty_base)
      SELECT c, v, i.id, NULL, 0
        FROM unnest(v_items) u(id)
        JOIN public.items i ON i.company_id = c AND i.id = u.id
       WHERE NOT i.tracks_batches
         AND NOT EXISTS (SELECT 1 FROM public.stock_count_lines x WHERE x.count_id = v AND x.item_id = i.id);
    END IF;
    PERFORM app._stock_count_prefill_costs(c, v, NULL);
    RETURN app._event_end(p_event, 'stock_count_start', h, v);
  END
  $$;

CREATE OR REPLACE FUNCTION app.stock_count_start_once(p_event uuid, p_location_id uuid, p_item_ids uuid[], p_note text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RETURN app.stock_count_start_area_once(p_event, p_location_id, p_item_ids, p_note, NULL);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Save lines (0591 body + the unit cost of a first-count line)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.stock_count_save_lines(p_count_id uuid, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    s public.stock_counts;
    e jsonb;
    ln public.stock_count_lines;
    v_line uuid;
    v_item uuid;
    v_batch uuid;
    v_batch_no text;
    v_tracks boolean;
    v_counted numeric;
    v_reason text;
    v_note text;
    v_costs boolean;
    v_cost bigint;
    v_first boolean;
    v_new boolean;
    v_basis app.cost_basis;
  BEGIN
    PERFORM app.require_permission('stock.post');
    c := app.current_company_id();
    v_costs := app.has_permission('costs.view');
    SELECT x.cost_basis INTO v_basis FROM public.companies x WHERE x.id = c;
    s := app._stock_count_lock(p_count_id);
    IF s.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._json_array(p_lines);
    IF jsonb_array_length(p_lines) > 5000 THEN
      RAISE EXCEPTION 'too_many';
    END IF;
    FOR e IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
      PERFORM app._json_keys(e, ARRAY['line_id', 'item_id', 'batch_id', 'batch_number', 'expiry_date', 'counted_qty_base', 'reason', 'note', 'remove',
                                      'unit_cost_centimes']);
      v_counted := app._j_num(e, 'counted_qty_base');
      IF v_counted IS NOT NULL AND (v_counted < 0 OR v_counted >= 100000000000) THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_reason := app._j_text(e, 'reason');
      IF v_reason IS NOT NULL AND v_reason NOT IN ('count', 'breakage', 'loss', 'theft', 'expiry', 'entry_error', 'other') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_note := app._j_text(e, 'note');
      IF v_note IS NOT NULL AND length(v_note) > 500 THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      IF e ? 'unit_cost_centimes' THEN
        IF NOT v_costs THEN
          RAISE EXCEPTION 'forbidden_role';
        END IF;
        v_cost := app._j_bigint(e, 'unit_cost_centimes');
        IF v_cost IS NULL OR v_cost < 0 OR v_cost > 1000000000000 THEN
          RAISE EXCEPTION 'invalid_amount';
        END IF;
      END IF;
      v_line := app._j_uuid(e, 'line_id');
      v_new := false;

      IF v_line IS NULL THEN
        -- An item / lot found: the same (item, batch) again is that line.
        IF coalesce(app._j_bool(e, 'remove'), false) THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        v_item := app._j_uuid(e, 'item_id');
        SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = c AND i.id = v_item;
        IF v_tracks IS NULL THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        v_batch := app._j_uuid(e, 'batch_id');
        v_batch_no := app._j_text(e, 'batch_number');
        IF v_batch IS NOT NULL AND v_batch_no IS NOT NULL THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        IF v_batch_no IS NOT NULL THEN
          IF NOT v_tracks OR length(v_batch_no) > 100 THEN
            RAISE EXCEPTION 'invalid_movement';
          END IF;
          INSERT INTO public.batches (company_id, item_id, batch_number, expiry_date)
          VALUES (c, v_item, v_batch_no, app._j_date(e, 'expiry_date'))
          ON CONFLICT (company_id, item_id, batch_number) DO NOTHING;
          SELECT b.id INTO v_batch FROM public.batches b WHERE b.company_id = c AND b.item_id = v_item AND b.batch_number = v_batch_no;
        ELSIF e ? 'expiry_date' AND jsonb_typeof(e -> 'expiry_date') <> 'null' THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        PERFORM app._require_batch_if_tracked(v_item, v_batch);
        PERFORM app._check_item_batch(c, v_item, v_batch);
        SELECT * INTO ln FROM public.stock_count_lines x
         WHERE x.count_id = s.id AND x.item_id = v_item AND x.batch_id IS NOT DISTINCT FROM v_batch;
        IF NOT FOUND THEN
          INSERT INTO public.stock_count_lines (company_id, count_id, item_id, batch_id, expected_qty_base, added)
          VALUES (c, s.id, v_item, v_batch, app._stock_level_now(c, v_item, s.location_id, v_batch), true)
          RETURNING * INTO ln;
          v_new := true;
        END IF;
      ELSE
        IF e ? 'item_id' OR e ? 'batch_id' OR e ? 'batch_number' OR e ? 'expiry_date' THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        SELECT * INTO ln FROM public.stock_count_lines x WHERE x.count_id = s.id AND x.id = v_line;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        IF coalesce(app._j_bool(e, 'remove'), false) THEN
          IF NOT ln.added THEN
            RAISE EXCEPTION 'invalid_event';
          END IF;
          DELETE FROM public.stock_count_lines x WHERE x.id = ln.id;
          CONTINUE;
        END IF;
      END IF;

      v_first := app._item_first_count(c, ln.item_id);
      IF v_new THEN
        PERFORM app._stock_count_prefill_costs(c, s.id, ln.id);
      END IF;
      IF e ? 'unit_cost_centimes' THEN
        IF NOT v_first THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        INSERT INTO public.stock_count_line_costs AS k (company_id, count_id, line_id, unit_cost_centimes, source, basis)
        VALUES (c, s.id, ln.id, v_cost, 'typed', v_basis)
        ON CONFLICT (company_id, line_id) DO UPDATE SET unit_cost_centimes = excluded.unit_cost_centimes, source = 'typed', basis = excluded.basis
          WHERE k.unit_cost_centimes IS DISTINCT FROM excluded.unit_cost_centimes OR k.source <> 'typed' OR k.basis <> excluded.basis;
      END IF;

      UPDATE public.stock_count_lines x SET
        counted_qty_base = CASE WHEN e ? 'counted_qty_base' THEN v_counted::numeric(14,3) ELSE x.counted_qty_base END,
        reason = CASE WHEN e ? 'reason' THEN v_reason ELSE x.reason END,
        note = CASE WHEN e ? 'note' THEN v_note ELSE x.note END,
        -- A first-count line: flagged when its cost was never seen by a costs.view user, or when it has none.
        -- A typed cost (a costs.view user saw and set it) is never flagged again; an import cost is checked
        -- by whoever counts with costs.view, except on a 'ttc' company (HT figure: typed only).
        cost_flagged = CASE
          WHEN NOT v_first THEN false
          WHEN e ? 'unit_cost_centimes' THEN false
          WHEN EXISTS (SELECT 1 FROM public.stock_count_line_costs k WHERE k.company_id = c AND k.line_id = x.id AND k.source = 'typed' AND k.basis = v_basis) THEN false
          WHEN e ? 'counted_qty_base' AND NOT v_costs THEN true
          WHEN e ? 'counted_qty_base' THEN NOT EXISTS (SELECT 1 FROM public.stock_count_line_costs k WHERE k.company_id = c AND k.line_id = x.id)
                                           OR v_basis = 'ttc'
          ELSE x.cost_flagged END
       WHERE x.id = ln.id;
      -- N6: counted quantity x unit cost must stay a storable amount.
      IF v_first AND EXISTS (SELECT 1 FROM public.stock_count_lines x
                               JOIN public.stock_count_line_costs k ON k.company_id = x.company_id AND k.line_id = x.id
                              WHERE x.id = ln.id AND x.counted_qty_base * k.unit_cost_centimes > 1000000000000000) THEN
        RAISE EXCEPTION 'first_count_value_too_large';
      END IF;
    END LOOP;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Post (0591 body + first-count openings)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.stock_count_post_once(p_event uuid, p_count_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    s public.stock_counts;
    ln public.stock_count_lines;
    v_stale uuid[];
    v_first jsonb;
    v_year integer;
    v_number integer;
    v_level numeric;
    v_diff numeric(14,3);
    v_move uuid;
    v_cost bigint;
    v_reason text;
  BEGIN
    PERFORM app.require_permission('stock.correct');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_count_id)::text);
    v := app._event_begin(p_event, 'stock_count_post', h);
    IF v IS NOT NULL THEN
      RETURN app._stock_count_posted_answer(v);
    END IF;
    s := app._stock_count_lock(p_count_id);
    IF s.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._stock_count_location(s.location_id);
    IF NOT EXISTS (SELECT 1 FROM public.stock_count_lines x WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL) THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    -- A difference needs a reason ('other' a note), except on a first-count line (its stock is opened: a count).
    IF EXISTS (SELECT 1 FROM public.stock_count_lines x
                WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL AND x.counted_qty_base <> x.expected_qty_base
                  AND (x.reason IS NULL OR (x.reason = 'other' AND x.note IS NULL))
                  AND EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = c AND m.item_id = x.item_id)) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    -- S1: costs still to check on counted first-count lines: only someone who may see costs validates them.
    IF NOT app.has_permission('costs.view')
       AND EXISTS (SELECT 1 FROM public.stock_count_lines x
                    WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL AND x.cost_flagged
                      AND NOT EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = c AND m.item_id = x.item_id)) THEN
      RAISE EXCEPTION 'first_count_costs_unchecked';
    END IF;
    -- N6: an opening value that cannot be stored is refused before anything moves.
    IF EXISTS (SELECT 1 FROM public.stock_count_lines x
                 JOIN public.stock_count_line_costs k ON k.company_id = x.company_id AND k.line_id = x.id
                WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL
                  AND (x.counted_qty_base - x.expected_qty_base) * k.unit_cost_centimes > 1000000000000000) THEN
      RAISE EXCEPTION 'first_count_value_too_large';
    END IF;

    -- The stock moved since the start (unlocked read): nothing posted, the lines are flagged.
    SELECT coalesce(array_agg(x.id ORDER BY x.item_id, x.batch_id NULLS FIRST), '{}') INTO v_stale
      FROM public.stock_count_lines x
     WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL
       AND app._stock_level_now(c, x.item_id, s.location_id, x.batch_id) <> x.expected_qty_base;
    IF cardinality(v_stale) > 0 THEN
      UPDATE public.stock_count_lines x SET stale = (x.id = ANY (v_stale))
       WHERE x.count_id = s.id AND x.stale IS DISTINCT FROM (x.id = ANY (v_stale));
      RETURN jsonb_build_object('staleLines', to_jsonb(v_stale));
    END IF;

    -- Number first (documents -> counters -> item_costs), then every lock, then the movements.
    v_year := extract(year FROM app.today())::integer;
    v_number := app.next_document_number(c, 'stock_count', v_year);
    PERFORM 1 FROM public.companies x WHERE x.id = c FOR SHARE;
    -- Fable #72: a cost put in under the other basis (HT/TTC switched mid-count) is never posted, whoever validates:
    -- under the company row lock the basis cannot change until the post commits.
    IF EXISTS (SELECT 1 FROM public.stock_count_lines x
                 JOIN public.stock_count_line_costs k ON k.company_id = x.company_id AND k.line_id = x.id
                WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL
                  AND k.basis <> (SELECT co.cost_basis FROM public.companies co WHERE co.id = c)
                  AND NOT EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = c AND m.item_id = x.item_id)) THEN
      RAISE EXCEPTION 'first_count_costs_basis_changed';
    END IF;
    PERFORM app._lock_stock_rows_nowait(c, s.location_id,
      ARRAY(SELECT x.item_id FROM public.stock_count_lines x WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL
             ORDER BY x.item_id, x.batch_id NULLS FIRST),
      ARRAY(SELECT x.batch_id FROM public.stock_count_lines x WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL
             ORDER BY x.item_id, x.batch_id NULLS FIRST));
    FOR ln IN SELECT * FROM public.stock_count_lines x
               WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL
               ORDER BY x.item_id, x.batch_id NULLS FIRST LOOP
      PERFORM app._lock_item_costs(c, ln.item_id);
      v_level := app._lock_level(c, ln.item_id, s.location_id, ln.batch_id);
      IF v_level <> ln.expected_qty_base THEN
        RAISE EXCEPTION 'stale';
      END IF;
    END LOOP;
    -- Under the item_costs locks no movement can land for these items: the first-count set is final. Read once,
    -- before the first opening, so every lot line of a first-count item opens (not only the first one).
    SELECT coalesce(jsonb_object_agg(f.item_id::text, true), '{}'::jsonb) INTO v_first
      FROM (SELECT DISTINCT x.item_id FROM public.stock_count_lines x
             WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = c AND m.item_id = x.item_id)) f;
    FOR ln IN SELECT * FROM public.stock_count_lines x
               WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL
               ORDER BY x.item_id, x.batch_id NULLS FIRST LOOP
      v_diff := (ln.counted_qty_base - ln.expected_qty_base)::numeric(14,3);
      v_move := NULL;
      v_reason := ln.reason;
      IF v_first ? ln.item_id::text THEN
        v_reason := coalesce(ln.reason, 'count');
        IF v_diff > 0 THEN
          SELECT k.unit_cost_centimes INTO v_cost FROM public.stock_count_line_costs k WHERE k.company_id = c AND k.line_id = ln.id;
          v_move := app._post_stock_movement(ln.item_id, s.location_id, ln.batch_id, 'opening', v_diff,
                                             round(v_diff * coalesce(v_cost, 0))::bigint,
                                             'stock_count_line', ln.id, NULL, now(), 0);
        END IF;
      ELSIF v_diff <> 0 THEN
        -- Only an item that got its first movement elsewhere between the check and the locks can come here
        -- without a reason (it was a first-count line at the check): it is a count.
        v_reason := coalesce(ln.reason, 'count');
        v_move := app._post_stock_movement(ln.item_id, s.location_id, ln.batch_id, 'adjustment', v_diff, NULL,
                                           'stock_count_line', ln.id, NULL, now(), 0);
      END IF;
      UPDATE public.stock_count_lines x SET movement_id = v_move, stale = false, reason = v_reason WHERE x.id = ln.id;
    END LOOP;
    UPDATE public.stock_count_lines x SET stale = false WHERE x.count_id = s.id AND x.stale;
    UPDATE public.stock_counts x
       SET status = 'posted', number = v_number, year = v_year, posted_by = app.current_user_id(), posted_at = now()
     WHERE x.id = s.id;
    PERFORM app._event_end(p_event, 'stock_count_post', h, s.id);
    RETURN app._stock_count_posted_answer(s.id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Reads
-- ---------------------------------------------------------------------------------------------

-- Every line of a sheet as the screen reads it, with its sort position and filter flags. Internal: the callers
-- check the right, the company and the location. Values with p_value (stock_value.view), costs with p_costs.
CREATE FUNCTION app._stock_count_line_rows(p_company uuid, p_count_id uuid, p_status text, p_value boolean, p_costs boolean)
  RETURNS TABLE (id uuid, pos bigint, item_id uuid, item_code text, item_name text, batch_number text,
                 counted boolean, differs boolean, first_count boolean, flagged boolean, missing_reason boolean,
                 no_cost boolean, search_text text, j jsonb)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT y.id, y.pos, y.item_id, y.code, y.name, y.batch_number, y.counted, y.differs, y.first_count, y.flagged,
           y.counted AND y.differs AND NOT y.first_count AND (y.reason IS NULL OR (y.reason = 'other' AND y.note IS NULL)),
           y.first_count AND y.unit_cost IS NULL,
           y.search_name || ' ' || y.search_code || ' ' || app.search_fold(coalesce(y.batch_number, '')),
           jsonb_build_object(
             'id', y.id, 'itemId', y.item_id, 'itemCode', y.code, 'itemName', y.name, 'unitCode', y.unit_code,
             'tracksBatches', y.tracks_batches,
             'batchId', y.batch_id, 'batchNumber', y.batch_number, 'expiryDate', y.expiry_date,
             'expectedQtyBase', y.expected_qty_base::text,
             'countedQtyBase', y.counted_qty_base::text,
             'differenceQtyBase', CASE WHEN y.counted_qty_base IS NULL THEN NULL
                                       ELSE (y.counted_qty_base - y.expected_qty_base)::numeric(14,3)::text END,
             'reason', y.reason, 'note', y.note, 'added', y.added, 'stale', y.stale,
             'movementId', y.movement_id,
             'valueCentimes', CASE WHEN p_value THEN y.value_centimes END,
             'firstCount', y.first_count,
             'unitCostCentimes', CASE WHEN p_costs AND y.first_count THEN y.unit_cost END,
             'costFlagged', y.first_count AND y.flagged)
      FROM (SELECT l.id, l.item_id, i.code, i.name, i.search_code, i.search_name, u.code AS unit_code, i.tracks_batches, l.batch_id, b.batch_number, b.expiry_date,
                   l.expected_qty_base, l.counted_qty_base, l.reason, l.note, l.added, l.stale, l.movement_id,
                   -- flagged too: a draft line whose cost was put in under the other basis (retype it)
                   (l.cost_flagged OR (p_status <> 'posted' AND coalesce(k.basis <> (SELECT co.cost_basis FROM public.companies co WHERE co.id = p_company), false))) AS flagged,
                   m.value_centimes, k.unit_cost_centimes AS unit_cost,
                   l.counted_qty_base IS NOT NULL AS counted,
                   l.counted_qty_base IS NOT NULL AND l.counted_qty_base <> l.expected_qty_base AS differs,
                   CASE WHEN p_status = 'posted' THEN coalesce(m.movement_type = 'opening', false)
                        ELSE NOT EXISTS (SELECT 1 FROM public.stock_movements mv WHERE mv.company_id = p_company AND mv.item_id = l.item_id) END AS first_count,
                   row_number() OVER (ORDER BY lower(i.name), i.code, b.expiry_date NULLS LAST, b.batch_number, l.id) AS pos
              FROM public.stock_count_lines l
              JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
              JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
              LEFT JOIN public.batches b ON b.company_id = l.company_id AND b.id = l.batch_id
              LEFT JOIN public.stock_movements m ON m.id = l.movement_id
              LEFT JOIN public.stock_count_line_costs k ON k.company_id = l.company_id AND k.line_id = l.id
             WHERE l.company_id = p_company AND l.count_id = p_count_id) y
  $$;

CREATE FUNCTION app.stock_count_sheet(p_count_id uuid, p_with_lines boolean) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    s public.stock_counts;
    v_value boolean;
    v_costs boolean;
    v_lines jsonb;
    v_summary jsonb;
  BEGIN
    PERFORM app.require_permission('stock.view_movements');
    c := app.current_company_id();
    v_value := app.has_permission('stock_value.view');
    v_costs := app.has_permission('costs.view');
    SELECT * INTO s FROM public.stock_counts x WHERE x.company_id = c AND x.id = p_count_id;
    IF NOT FOUND OR NOT app.can_see_stock_location(s.location_id) THEN
      RETURN NULL;
    END IF;
    SELECT jsonb_build_object(
             'total', count(*)::int,
             'counted', count(*) FILTER (WHERE r.counted)::int,
             'differences', count(*) FILTER (WHERE r.differs)::int,
             'left', count(*) FILTER (WHERE NOT r.counted)::int,
             'missingReason', count(*) FILTER (WHERE r.missing_reason)::int,
             'firstCount', count(*) FILTER (WHERE r.first_count)::int,
             'flagged', count(*) FILTER (WHERE r.first_count AND r.flagged)::int,
             -- counted lines the validation looks at: still to check (S1), and opened at 0 DH (no cost at all)
             'flaggedCounted', count(*) FILTER (WHERE r.counted AND r.first_count AND r.flagged)::int,
             'zeroCostCounted', count(*) FILTER (WHERE r.counted AND r.no_cost)::int),
           CASE WHEN coalesce(p_with_lines, true) THEN coalesce(jsonb_agg(r.j ORDER BY r.pos), '[]'::jsonb) ELSE '[]'::jsonb END
      INTO v_summary, v_lines
      FROM app._stock_count_line_rows(c, s.id, s.status, v_value, v_costs) r;
    RETURN (
      SELECT jsonb_build_object(
               'id', s.id, 'number', s.number, 'year', s.year, 'displayNumber', app._sc_display_number(s.year, s.number),
               'status', s.status, 'locationId', s.location_id, 'locationName', lo.name, 'scope', s.scope, 'note', s.note,
               'area', s.area,
               'costBasis', (SELECT co.cost_basis::text FROM public.companies co WHERE co.id = s.company_id),
               'startedAt', s.started_at, 'startedByName', (SELECT u.display_name FROM public.users u WHERE u.id = s.started_by),
               'postedAt', s.posted_at, 'postedByName', (SELECT u.display_name FROM public.users u WHERE u.id = s.posted_by),
               'cancelledAt', s.cancelled_at,
               'summary', v_summary,
               'lines', v_lines)
        FROM public.locations lo WHERE lo.company_id = s.company_id AND lo.id = s.location_id);
  END
  $$;

CREATE OR REPLACE FUNCTION app.stock_count_get(p_count_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RETURN app.stock_count_sheet(p_count_id, true);
  END
  $$;

CREATE FUNCTION app.stock_count_lines_page(p_count_id uuid, p_search text, p_filter text, p_offset integer, p_limit integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    s public.stock_counts;
    v_search text := nullif(btrim(coalesce(p_search, '')), '');
    v_filter text := coalesce(p_filter, 'all');
  BEGIN
    PERFORM app.require_permission('stock.view_movements');
    c := app.current_company_id();
    IF v_filter NOT IN ('all', 'todo', 'counted', 'differences', 'flagged')
       OR p_offset IS NULL OR p_offset < 0 OR p_limit IS NULL OR p_limit < 1 OR p_limit > 200
       OR length(v_search) > 100 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO s FROM public.stock_counts x WHERE x.company_id = c AND x.id = p_count_id;
    IF NOT FOUND OR NOT app.can_see_stock_location(s.location_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN (
      WITH hits AS (
        SELECT r.* FROM app._stock_count_line_rows(c, s.id, s.status, app.has_permission('stock_value.view'), app.has_permission('costs.view')) r
         WHERE (v_filter = 'all'
                OR (v_filter = 'todo' AND NOT r.counted)
                OR (v_filter = 'counted' AND r.counted)
                OR (v_filter = 'differences' AND r.differs)
                OR (v_filter = 'flagged' AND r.first_count AND r.flagged))
           AND (v_search IS NULL
                OR r.search_text LIKE ALL (app.search_patterns(v_search))
                OR EXISTS (SELECT 1 FROM public.item_barcodes bc
                            WHERE bc.company_id = c AND bc.item_id = r.item_id AND lower(bc.code) = lower(v_search)))
      )
      SELECT jsonb_build_object(
               'total', (SELECT count(*)::int FROM hits),
               'rows', coalesce((SELECT jsonb_agg(p.j ORDER BY p.pos)
                                   FROM (SELECT h.j, h.pos FROM hits h ORDER BY h.pos OFFSET p_offset LIMIT p_limit) p), '[]'::jsonb)));
  END
  $$;

CREATE FUNCTION app.first_count_progress() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
  BEGIN
    PERFORM app.require_permission('stock.view_movements');
    c := app.current_company_id();
    RETURN jsonb_build_object(
      'totalItems', (SELECT count(*)::int FROM public.items i
                      WHERE i.company_id = c AND i.active AND i.item_type IS DISTINCT FROM 'service'),
      'countedItems', (SELECT count(*)::int FROM public.items i
                        WHERE i.company_id = c AND i.active AND i.item_type IS DISTINCT FROM 'service'
                          AND EXISTS (SELECT 1 FROM public.stock_count_lines l
                                        JOIN public.stock_counts s ON s.company_id = l.company_id AND s.id = l.count_id
                                       WHERE l.company_id = c AND l.item_id = i.id AND l.counted_qty_base IS NOT NULL
                                         AND s.status = 'posted')),
      'valueCentimes', CASE WHEN app.has_permission('stock_value.view')
                            THEN (SELECT coalesce(sum(ic.total_value_centimes), 0)::bigint FROM public.item_costs ic WHERE ic.company_id = c) END);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Owners and grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._item_import_cost(uuid,uuid)',
    'app._item_first_count(uuid,uuid)',
    'app._stock_count_area(jsonb)',
    'app._count_area_items(uuid,jsonb)',
    'app._stock_count_prefill_costs(uuid,uuid,uuid)',
    'app._stock_count_line_rows(uuid,uuid,text,boolean,boolean)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.stock_count_area_options(jsonb)',
    'app.stock_count_start_area_once(uuid,uuid,uuid[],text,jsonb)',
    'app.stock_count_start_once(uuid,uuid,uuid[],text)',
    'app.stock_count_save_lines(uuid,jsonb)',
    'app.stock_count_post_once(uuid,uuid)',
    'app.stock_count_sheet(uuid,boolean)',
    'app.stock_count_get(uuid)',
    'app.stock_count_lines_page(uuid,text,text,integer,integer)',
    'app.first_count_progress()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;

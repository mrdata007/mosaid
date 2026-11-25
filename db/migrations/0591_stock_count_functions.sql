-- 0591: L3 Stock, the count sheet functions (docs/specs/2026-11-25/L3-stock.md part A). REVIEW STOP: stock moves.
--
--   app.stock_count_start_once(event, location, item_ids[] | NULL, note) -> sheet id      stock.post
--       Location: a depot of the company the caller may see (else not_found), active and not a site store
--       (else invalid_movement). Scope NULL = every (item, batch) with stock there; an array = those items
--       (their batches with stock there; an untracked item with none gets one line expected 0). Each line
--       stores the level read at that moment as expected_qty_base. A second open sheet on the location ->
--       invalid_transition (also when two starts race: the partial unique index is the backstop).
--       client_events kind 'stock_count_start'.
--   app.stock_count_save_lines(sheet, lines jsonb)                                         stock.post
--       Draft only (else already_decided). Each element: {line_id} to change a line, or {item_id, batch_id |
--       batch_number (+ expiry_date)} to count an item / lot found but not expected (a new line, expected =
--       the level now, added = true; the same (item, batch) again = that line). Keys counted_qty_base
--       (null = not counted), reason, note; {line_id, remove: true} removes an ADDED line only. A lot-tracked
--       item needs a lot (batch_required); an untracked item takes none (invalid_movement). A new lot number
--       is created for the item (as a receipt does).
--   app.stock_count_refresh_line(sheet, line) -> new expected                              stock.post
--       Re-reads the expected quantity from the level now, clears the count and the stale flag.
--   app.stock_count_cancel(sheet)                                                          stock.post
--       draft -> cancelled; posted -> invalid_transition (a posted sheet is corrected by a new sheet).
--   app.stock_count_post_once(event, sheet) -> jsonb                                       stock.correct (PIN: API)
--       All or nothing. Counted lines only (none -> empty_document); a line whose count differs needs a
--       reason, 'other' a note (invalid_input). If the level of any counted line is no longer its expected
--       quantity, NOTHING is posted, those lines get stale = true and the answer is {"staleLines": [ids]}
--       (no number taken, no event recorded). Else, under the locks: number (series 'stock_count'), one
--       'adjustment' per line with a difference (counted - expected, through app._post_stock_movement, source
--       'stock_count_line' = the line), zero difference -> no movement; the sheet becomes posted.
--       Answer {"posted": {countId, number, year, movements}}; a replay of the same event -> the same answer.
--       Lock order: sheet row -> counter -> company (share) -> every item_costs then every level of the counted
--       lines, in (item, batch) order, all with NOWAIT and retried as a whole (app._lock_stock_rows_nowait): the
--       post never waits while holding an item lock, so it cannot deadlock with a delivery or a receipt. A level that moved between the unlocked check and the locks -> 'stale'
--       (409, the whole transaction rolls back, the number is given back; the next post lists the lines).
--   Reads (SECURITY INVOKER, RLS + permission): app.stock_counts_list, app.stock_count_get.

-- ---------------------------------------------------------------------------------------------
-- 1. Helpers
-- ---------------------------------------------------------------------------------------------

-- A depot the caller may count: own company and visible (else not_found), active and not a site store
-- (else invalid_movement).
CREATE FUNCTION app._stock_count_location(p_location_id uuid) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_kind app.location_kind;
    v_active boolean;
  BEGIN
    SELECT l.kind, l.active INTO v_kind, v_active FROM public.locations l
     WHERE l.company_id = app.current_company_id() AND l.id = p_location_id;
    IF v_kind IS NULL OR NOT app.can_see_stock_location(p_location_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_kind = 'site' OR NOT v_active THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
  END
  $$;

-- The level of one (item, location, batch) now, without a lock (0 when there is no row).
CREATE FUNCTION app._stock_level_now(p_company uuid, p_item uuid, p_location uuid, p_batch uuid) RETURNS numeric
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce((SELECT l.qty_base FROM public.stock_levels l
                      WHERE l.company_id = p_company AND l.item_id = p_item AND l.location_id = p_location
                        AND l.batch_id IS NOT DISTINCT FROM p_batch), 0)::numeric(14,3)
  $$;

-- The sheet row for a write: own company, visible location (else not_found), locked.
CREATE FUNCTION app._stock_count_lock(p_count_id uuid) RETURNS public.stock_counts
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s public.stock_counts;
  BEGIN
    SELECT * INTO s FROM public.stock_counts x WHERE x.company_id = app.current_company_id() AND x.id = p_count_id FOR UPDATE;
    IF NOT FOUND OR NOT app.can_see_stock_location(s.location_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN s;
  END
  $$;

-- The posted answer of a sheet (post and its replay).
CREATE FUNCTION app._stock_count_posted_answer(p_count_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_build_object('posted', jsonb_build_object(
             'countId', s.id, 'number', s.number, 'year', s.year,
             'movements', (SELECT count(*)::int FROM public.stock_count_lines l WHERE l.count_id = s.id AND l.movement_id IS NOT NULL)))
      FROM public.stock_counts s WHERE s.id = p_count_id
  $$;

-- Takes the item_costs and level locks of (item, location, batch) pairs, all or none, in (item, batch) order,
-- with NOWAIT: when one row is busy every lock taken in the attempt is released (sub-transaction) and the attempt
-- starts again a little later. So the caller never holds an item lock while waiting for another one, and never
-- closes a deadlock cycle with a document that locks its items in its own line order (a delivery, a receipt).
-- After 100 attempts the last lock_not_available is raised (API: 409 busy, nothing written). The company row
-- (share) is the caller's first lock, as in the engine. Rows are created first when missing.
CREATE FUNCTION app._lock_stock_rows_nowait(p_company uuid, p_location uuid, p_items uuid[], p_batches uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_try integer := 0;
    i integer;
  BEGIN
    IF cardinality(p_items) IS DISTINCT FROM cardinality(p_batches) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    FOR i IN 1 .. coalesce(cardinality(p_items), 0) LOOP
      INSERT INTO public.item_costs (company_id, item_id) VALUES (p_company, p_items[i]) ON CONFLICT (item_id) DO NOTHING;
      INSERT INTO public.stock_levels (company_id, item_id, location_id, batch_id) VALUES (p_company, p_items[i], p_location, p_batches[i])
        ON CONFLICT ON CONSTRAINT stock_levels_key DO NOTHING;
    END LOOP;
    LOOP
      BEGIN
        PERFORM 1 FROM public.item_costs ic
         WHERE ic.company_id = p_company AND ic.item_id = ANY (p_items)
         ORDER BY ic.item_id FOR UPDATE NOWAIT;
        PERFORM 1 FROM public.stock_levels l
         WHERE l.company_id = p_company AND l.location_id = p_location
           AND EXISTS (SELECT 1 FROM unnest(p_items, p_batches) AS k(item, batch)
                        WHERE k.item = l.item_id AND k.batch IS NOT DISTINCT FROM l.batch_id)
         ORDER BY l.item_id, l.batch_id NULLS FIRST FOR UPDATE NOWAIT;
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
-- 2. Start
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.stock_count_start_once(p_event uuid, p_location_id uuid, p_item_ids uuid[], p_note text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    v_items uuid[];
    v_note text := nullif(btrim(coalesce(p_note, '')), '');
  BEGIN
    PERFORM app.require_permission('stock.post');
    c := app.current_company_id();
    IF p_item_ids IS NOT NULL THEN
      SELECT coalesce(array_agg(DISTINCT x ORDER BY x), '{}') INTO v_items FROM unnest(p_item_ids) x WHERE x IS NOT NULL;
    END IF;
    h := md5(jsonb_build_array(p_location_id, to_jsonb(v_items), v_note)::text);
    v := app._event_begin(p_event, 'stock_count_start', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app._stock_count_location(p_location_id);
    IF v_items IS NOT NULL THEN
      IF cardinality(v_items) = 0 THEN
        RAISE EXCEPTION 'empty_document';
      END IF;
      IF cardinality(v_items) > 5000 THEN
        RAISE EXCEPTION 'too_many';
      END IF;
      IF (SELECT count(*) FROM public.items i WHERE i.company_id = c AND i.id = ANY (v_items)) <> cardinality(v_items) THEN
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
      INSERT INTO public.stock_counts (company_id, location_id, scope, note, client_event_id, started_by)
      VALUES (c, p_location_id, CASE WHEN v_items IS NULL THEN 'all' ELSE 'chosen' END, v_note, p_event, app.current_user_id())
      RETURNING id INTO v;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'invalid_transition';
    END;
    INSERT INTO public.stock_count_lines (company_id, count_id, item_id, batch_id, expected_qty_base)
    SELECT c, v, l.item_id, l.batch_id, l.qty_base
      FROM public.stock_levels l
     WHERE l.company_id = c AND l.location_id = p_location_id AND l.qty_base > 0
       AND (v_items IS NULL OR l.item_id = ANY (v_items));
    IF v_items IS NOT NULL THEN
      -- A chosen untracked item with nothing there: one line expected 0 (a lot-tracked one gets its lots as found).
      INSERT INTO public.stock_count_lines (company_id, count_id, item_id, batch_id, expected_qty_base)
      SELECT c, v, i.id, NULL, 0
        FROM public.items i
       WHERE i.company_id = c AND i.id = ANY (v_items) AND NOT i.tracks_batches
         AND NOT EXISTS (SELECT 1 FROM public.stock_count_lines x WHERE x.count_id = v AND x.item_id = i.id);
    END IF;
    RETURN app._event_end(p_event, 'stock_count_start', h, v);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Save lines, refresh one, cancel
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.stock_count_save_lines(p_count_id uuid, p_lines jsonb) RETURNS void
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
  BEGIN
    PERFORM app.require_permission('stock.post');
    c := app.current_company_id();
    s := app._stock_count_lock(p_count_id);
    IF s.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._json_array(p_lines);
    IF jsonb_array_length(p_lines) > 5000 THEN
      RAISE EXCEPTION 'too_many';
    END IF;
    FOR e IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
      PERFORM app._json_keys(e, ARRAY['line_id', 'item_id', 'batch_id', 'batch_number', 'expiry_date', 'counted_qty_base', 'reason', 'note', 'remove']);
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
      v_line := app._j_uuid(e, 'line_id');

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

      UPDATE public.stock_count_lines x SET
        counted_qty_base = CASE WHEN e ? 'counted_qty_base' THEN v_counted::numeric(14,3) ELSE x.counted_qty_base END,
        reason = CASE WHEN e ? 'reason' THEN v_reason ELSE x.reason END,
        note = CASE WHEN e ? 'note' THEN v_note ELSE x.note END
       WHERE x.id = ln.id;
    END LOOP;
  END
  $$;

CREATE FUNCTION app.stock_count_refresh_line(p_count_id uuid, p_line_id uuid) RETURNS numeric
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    s public.stock_counts;
    ln public.stock_count_lines;
    v_expected numeric(14,3);
  BEGIN
    PERFORM app.require_permission('stock.post');
    c := app.current_company_id();
    s := app._stock_count_lock(p_count_id);
    IF s.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    SELECT * INTO ln FROM public.stock_count_lines x WHERE x.count_id = s.id AND x.id = p_line_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_expected := app._stock_level_now(c, ln.item_id, s.location_id, ln.batch_id);
    UPDATE public.stock_count_lines x SET expected_qty_base = v_expected, counted_qty_base = NULL, stale = false WHERE x.id = ln.id;
    RETURN v_expected;
  END
  $$;

CREATE FUNCTION app.stock_count_cancel(p_count_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s public.stock_counts;
  BEGIN
    PERFORM app.require_permission('stock.post');
    s := app._stock_count_lock(p_count_id);
    IF s.status = 'posted' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF s.status = 'cancelled' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    UPDATE public.stock_counts x SET status = 'cancelled', cancelled_by = app.current_user_id(), cancelled_at = now() WHERE x.id = s.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Post (validate)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.stock_count_post_once(p_event uuid, p_count_id uuid) RETURNS jsonb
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
    v_year integer;
    v_number integer;
    v_level numeric;
    v_diff numeric(14,3);
    v_move uuid;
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
    IF EXISTS (SELECT 1 FROM public.stock_count_lines x
                WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL AND x.counted_qty_base <> x.expected_qty_base
                  AND (x.reason IS NULL OR (x.reason = 'other' AND x.note IS NULL))) THEN
      RAISE EXCEPTION 'invalid_input';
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
    FOR ln IN SELECT * FROM public.stock_count_lines x
               WHERE x.count_id = s.id AND x.counted_qty_base IS NOT NULL
               ORDER BY x.item_id, x.batch_id NULLS FIRST LOOP
      v_diff := (ln.counted_qty_base - ln.expected_qty_base)::numeric(14,3);
      v_move := NULL;
      IF v_diff <> 0 THEN
        v_move := app._post_stock_movement(ln.item_id, s.location_id, ln.batch_id, 'adjustment', v_diff, NULL,
                                           'stock_count_line', ln.id, NULL, now(), 0);
      END IF;
      UPDATE public.stock_count_lines x SET movement_id = v_move, stale = false WHERE x.id = ln.id;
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
-- 5. Reads (the list INVOKER under the tables' RLS; the sheet DEFINER for its values, stock_value.view only)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._sc_display_number(p_year integer, p_number integer) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN p_year IS NULL OR p_number IS NULL THEN NULL
                ELSE 'INV-' || p_year::text || '-' || lpad(p_number::text, greatest(4, length(p_number::text)), '0') END
  $$;

-- One page of sheets. Filters (OR-ed status values): draft, posted, cancelled. Search: location, number.
-- groupBy: location | status. Sort: date (started), number, location, status.
CREATE FUNCTION app.stock_counts_list(p_filters text[], p_group_by text, p_search_field text, p_search text,
                                      p_sort text, p_dir text, p_offset integer, p_limit integer,
                                      p_has_group boolean, p_group_value text)
  RETURNS TABLE (total integer, totals json, list json, groups json)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('stock.view_movements');
    RETURN QUERY
    WITH base AS (
      SELECT s.id, s.number, s.year, s.status, s.location_id, lo.name AS location_name, s.scope, s.note,
             s.started_at, s.posted_at,
             (SELECT count(*)::int FROM public.stock_count_lines l WHERE l.count_id = s.id) AS line_count,
             (SELECT count(*)::int FROM public.stock_count_lines l WHERE l.count_id = s.id AND l.counted_qty_base IS NOT NULL) AS counted_count,
             (SELECT count(*)::int FROM public.stock_count_lines l
               WHERE l.count_id = s.id AND l.counted_qty_base IS NOT NULL AND l.counted_qty_base <> l.expected_qty_base) AS diff_count
        FROM public.stock_counts s
        JOIN public.locations lo ON lo.company_id = s.company_id AND lo.id = s.location_id
       WHERE s.company_id = app.current_company_id()
         AND (cardinality(coalesce(p_filters, '{}')) = 0 OR s.status = ANY (p_filters))
         AND (p_search_field IS NULL
              OR (p_search_field = 'location' AND strpos(lower(lo.name), lower(p_search)) > 0)
              OR (p_search_field = 'number' AND (
                    (p_search ~ '^[0-9]{1,9}$' AND s.number = p_search::integer)
                    OR upper(btrim(p_search)) = app._sc_display_number(s.year, s.number)
                    OR btrim(p_search) = s.year::text || '-' || s.number::text)))
         AND (NOT p_has_group
              OR (p_group_by = 'location' AND s.location_id::text IS NOT DISTINCT FROM p_group_value)
              OR (p_group_by = 'status' AND s.status IS NOT DISTINCT FROM p_group_value))
    ),
    ranked AS (
      SELECT b.*, row_number() OVER (ORDER BY
               CASE WHEN p_sort = 'date' AND p_dir = 'asc' THEN b.started_at END ASC,
               CASE WHEN p_sort = 'date' AND p_dir = 'desc' THEN b.started_at END DESC,
               CASE WHEN p_sort = 'number' AND p_dir = 'asc' THEN b.year * 1000000000::bigint + b.number END ASC NULLS LAST,
               CASE WHEN p_sort = 'number' AND p_dir = 'desc' THEN b.year * 1000000000::bigint + b.number END DESC NULLS LAST,
               CASE WHEN p_sort = 'location' AND p_dir = 'asc' THEN lower(b.location_name) END ASC,
               CASE WHEN p_sort = 'location' AND p_dir = 'desc' THEN lower(b.location_name) END DESC,
               CASE WHEN p_sort = 'status' AND p_dir = 'asc' THEN b.status END ASC,
               CASE WHEN p_sort = 'status' AND p_dir = 'desc' THEN b.status END DESC,
               b.started_at DESC, b.id) AS rn
        FROM base b
    )
    SELECT (SELECT count(*)::int FROM base),
           (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM base),
           (SELECT json_agg(json_build_object(
                     'id', r.id, 'number', r.number, 'year', r.year, 'displayNumber', app._sc_display_number(r.year, r.number),
                     'status', r.status, 'locationId', r.location_id, 'locationName', r.location_name, 'scope', r.scope,
                     'note', r.note, 'startedAt', r.started_at, 'postedAt', r.posted_at,
                     'lineCount', r.line_count, 'countedCount', r.counted_count, 'differenceCount', r.diff_count) ORDER BY r.rn)
              FROM ranked r WHERE r.rn > p_offset AND r.rn <= p_offset + p_limit),
           (SELECT json_agg(json_build_object('key', g.key, 'label', g.label, 'count', g.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                            ORDER BY g.label, g.key)
              FROM (SELECT CASE p_group_by WHEN 'location' THEN b.location_id::text ELSE b.status END AS key,
                           CASE p_group_by WHEN 'location' THEN b.location_name ELSE b.status END AS label,
                           count(*)::int AS n
                      FROM base b WHERE p_group_by IS NOT NULL AND NOT p_has_group GROUP BY 1, 2) g);
  END
  $$;

-- One sheet with its lines (null: not found / not visible). Values of posted lines with stock_value.view only.
-- DEFINER (app_user may not read movement values): the company, the right and the location are checked here.
CREATE FUNCTION app.stock_count_get(p_count_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_value boolean;
  BEGIN
    PERFORM app.require_permission('stock.view_movements');
    v_value := app.has_permission('stock_value.view');
    RETURN (
      SELECT jsonb_build_object(
               'id', s.id, 'number', s.number, 'year', s.year, 'displayNumber', app._sc_display_number(s.year, s.number),
               'status', s.status, 'locationId', s.location_id, 'locationName', lo.name, 'scope', s.scope, 'note', s.note,
               'startedAt', s.started_at, 'startedByName', (SELECT u.display_name FROM public.users u WHERE u.id = s.started_by),
               'postedAt', s.posted_at, 'postedByName', (SELECT u.display_name FROM public.users u WHERE u.id = s.posted_by),
               'cancelledAt', s.cancelled_at,
               'lines', coalesce((
                 SELECT jsonb_agg(jsonb_build_object(
                          'id', l.id, 'itemId', l.item_id, 'itemCode', i.code, 'itemName', i.name, 'unitCode', u.code,
                          'tracksBatches', i.tracks_batches,
                          'batchId', l.batch_id, 'batchNumber', b.batch_number, 'expiryDate', b.expiry_date,
                          'expectedQtyBase', l.expected_qty_base::text,
                          'countedQtyBase', l.counted_qty_base::text,
                          'differenceQtyBase', CASE WHEN l.counted_qty_base IS NULL THEN NULL
                                                    ELSE (l.counted_qty_base - l.expected_qty_base)::numeric(14,3)::text END,
                          'reason', l.reason, 'note', l.note, 'added', l.added, 'stale', l.stale,
                          'movementId', l.movement_id,
                          'valueCentimes', CASE WHEN v_value THEN m.value_centimes END)
                        ORDER BY lower(i.name), i.code, b.expiry_date NULLS LAST, b.batch_number, l.id)
                   FROM public.stock_count_lines l
                   JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
                   JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
                   LEFT JOIN public.batches b ON b.company_id = l.company_id AND b.id = l.batch_id
                   LEFT JOIN public.stock_movements m ON m.id = l.movement_id
                  WHERE l.company_id = s.company_id AND l.count_id = s.id), '[]'::jsonb))
        FROM public.stock_counts s
        JOIN public.locations lo ON lo.company_id = s.company_id AND lo.id = s.location_id
       WHERE s.company_id = app.current_company_id() AND s.id = p_count_id AND app.can_see_stock_location(s.location_id)
    );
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
    'app._stock_count_location(uuid)',
    'app._stock_level_now(uuid,uuid,uuid,uuid)',
    'app._stock_count_lock(uuid)',
    'app._stock_count_posted_answer(uuid)',
    'app._lock_stock_rows_nowait(uuid,uuid,uuid[],uuid[])'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app._sc_display_number(integer,integer)',
    'app.stock_count_start_once(uuid,uuid,uuid[],text)',
    'app.stock_count_save_lines(uuid,jsonb)',
    'app.stock_count_refresh_line(uuid,uuid)',
    'app.stock_count_cancel(uuid)',
    'app.stock_count_post_once(uuid,uuid)',
    'app.stock_counts_list(text[],text,text,text,text,text,integer,integer,boolean,text)',
    'app.stock_count_get(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;

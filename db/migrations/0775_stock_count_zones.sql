-- 0775: Block C1 — zone counts on the same depot may stay open together when their items do not overlap.
-- Source definitions copied from db/migrations/0741_first_count_functions.sql (stock_count_start_area_once,
-- stock_count_save_lines); replaces stock_counts_one_open (0590_stock_counts.sql:59).
--
-- Rules:
--   - Whole-store count (scope = 'all') still blocks everything in that depot and is blocked by any open
--     draft count in that depot (invalid_transition).
--   - Zone / chosen-item counts (scope = 'chosen') may be open at the same time in one depot as long as no
--     item belongs to two open draft counts. Overlap raises stock_count_overlap with DETAIL naming the other
--     open count.
--   - Concurrency: companies row (FOR SHARE) first, then a per-(company, location) transaction advisory lock
--     serialising starts and added lines on that depot; partial unique index stock_counts_one_open_all backs
--     whole-store exclusivity.
--   - Lock order differs from stock_count_post_once (0741: sheet row, then companies FOR SHARE). Safe: FOR SHARE
--     never blocks FOR SHARE, and post uses NOWAIT row locks and never takes the advisory lock. Only a third
--     session queuing FOR UPDATE on the companies row (e.g. a cost-basis switch) could close a cycle; Postgres
--     then aborts one side (deadlock_detected, retryable) rather than hanging.

DROP INDEX public.stock_counts_one_open;
CREATE UNIQUE INDEX stock_counts_one_open_all ON public.stock_counts (company_id, location_id)
  WHERE status = 'draft' AND scope = 'all';

-- Short human-readable label for an open draft count sheet (no INV number yet): area, note, or starter + time.
CREATE FUNCTION app._stock_count_label(p_count public.stock_counts) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(
      CASE WHEN p_count.area IS NOT NULL THEN
        nullif(concat_ws(' · ',
          p_count.area ->> 'category',
          CASE WHEN p_count.area ->> 'codePrefix' IS NOT NULL THEN (p_count.area ->> 'codePrefix') || '…' END,
          p_count.area ->> 'search'), '')
      END,
      CASE WHEN p_count.note IS NOT NULL THEN left(p_count.note, 100) END,
      concat_ws(' · ',
        (SELECT nullif(btrim(u.display_name), '') FROM public.users u WHERE u.id = p_count.started_by),
        to_char(p_count.started_at AT TIME ZONE 'Africa/Casablanca', 'DD/MM/YYYY HH24:MI')))
  $$;

-- Copied from 0741_first_count_functions.sql:236-313; changed only the lock + open-count overlap check.
CREATE OR REPLACE FUNCTION app.stock_count_start_area_once(p_event uuid, p_location_id uuid, p_item_ids uuid[], p_note text, p_area jsonb)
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
    v_conflict text;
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
    -- Lock order: companies row first, then per-(company, location) advisory lock.
    PERFORM 1 FROM public.companies x WHERE x.id = c FOR SHARE;
    PERFORM pg_advisory_xact_lock(hashtext('stock_count_location'), hashtext(c::text || ':' || p_location_id::text));
    IF v_items IS NULL THEN
      -- Whole-store count: blocked by any open count in this store.
      IF EXISTS (SELECT 1 FROM public.stock_counts s WHERE s.company_id = c AND s.location_id = p_location_id AND s.status = 'draft') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    ELSE
      -- Zone / chosen-item count: blocked by an open whole-store count, or by any open count sharing an item.
      IF EXISTS (SELECT 1 FROM public.stock_counts s
                  WHERE s.company_id = c AND s.location_id = p_location_id AND s.status = 'draft' AND s.scope = 'all') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      SELECT app._stock_count_label(s) INTO v_conflict
        FROM public.stock_counts s
       WHERE s.company_id = c AND s.location_id = p_location_id AND s.status = 'draft'
         AND (EXISTS (SELECT 1 FROM public.stock_count_lines l
                       WHERE l.company_id = c AND l.count_id = s.id AND l.item_id = ANY (v_items))
              OR (s.area IS NOT NULL AND EXISTS (SELECT 1 FROM app._count_area_items(c, s.area) a
                                                  WHERE a.item_id = ANY (v_items))))
       ORDER BY s.started_at, s.id
       LIMIT 1;
      IF v_conflict IS NOT NULL THEN
        RAISE EXCEPTION 'stock_count_overlap' USING DETAIL = v_conflict;
      END IF;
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

-- Copied from 0741_first_count_functions.sql:328-481; changed only to prevent adding a found item that is
-- already in another open count on the same store (under the same companies -> location advisory lock order).
CREATE OR REPLACE FUNCTION app.stock_count_save_lines(p_count_id uuid, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    s public.stock_counts;
    e jsonb;
    ln public.stock_count_lines;
    v_loc uuid;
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
    v_conflict text;
  BEGIN
    PERFORM app.require_permission('stock.post');
    c := app.current_company_id();
    v_costs := app.has_permission('costs.view');
    SELECT x.cost_basis INTO v_basis FROM public.companies x WHERE x.id = c;
    -- Lock order: companies row first, then per-(company, location) advisory lock, then the sheet row.
    PERFORM 1 FROM public.companies x WHERE x.id = c FOR SHARE;
    SELECT x.location_id INTO v_loc FROM public.stock_counts x WHERE x.company_id = c AND x.id = p_count_id;
    IF v_loc IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtext('stock_count_location'), hashtext(c::text || ':' || v_loc::text));
    END IF;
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
          SELECT app._stock_count_label(o) INTO v_conflict
            FROM public.stock_counts o
           WHERE o.company_id = c AND o.location_id = s.location_id AND o.status = 'draft' AND o.id <> s.id
             AND (o.scope = 'all'
                  OR EXISTS (SELECT 1 FROM public.stock_count_lines l
                              WHERE l.company_id = c AND l.count_id = o.id AND l.item_id = v_item)
                  OR (o.area IS NOT NULL AND EXISTS (SELECT 1 FROM app._count_area_items(c, o.area) a
                                                      WHERE a.item_id = v_item)))
           ORDER BY o.started_at, o.id
           LIMIT 1;
          IF v_conflict IS NOT NULL THEN
            RAISE EXCEPTION 'stock_count_overlap' USING DETAIL = v_conflict;
          END IF;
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

ALTER FUNCTION app._stock_count_label(public.stock_counts) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._stock_count_label(public.stock_counts) FROM PUBLIC;

ALTER FUNCTION app.stock_count_start_area_once(uuid, uuid, uuid[], text, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.stock_count_start_area_once(uuid, uuid, uuid[], text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.stock_count_start_area_once(uuid, uuid, uuid[], text, jsonb) TO app_user;

ALTER FUNCTION app.stock_count_save_lines(uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.stock_count_save_lines(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.stock_count_save_lines(uuid, jsonb) TO app_user;

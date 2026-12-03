-- 1240 (WIRING_AUDIT P1-1, stock): a lot received again, or counted, with a DIFFERENT expiry is refused with
-- batch_expiry_conflict instead of silently keeping the old expiry.
--
-- Defect: app._post_receipt (0756) and app.stock_count_save_lines (0775) created the lot with
-- INSERT ... ON CONFLICT DO NOTHING, so an existing lot kept its stored expiry and the new date on the line was
-- dropped without a word; FEFO and the expired-lot block then used a date the user never confirmed.
--
-- Fix: the run-close pattern of 0931_run_close_no_zero_cost.sql:228-247. Read the existing lot first; if none,
-- INSERT ... ON CONFLICT DO NOTHING RETURNING id, and when that lost a race read it back. In both "existing lot"
-- branches a line expiry that IS NOT NULL and IS DISTINCT FROM the stored expiry raises batch_expiry_conflict;
-- a NULL expiry keeps the stored one. The whole receipt / count save rolls back (nothing posted).

-- Restated from 0756_stable_stock_lock_order.sql:102; only the batch block is new.
CREATE OR REPLACE FUNCTION app._post_receipt(p_receipt_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    r public.receipts%ROWTYPE;
    l public.receipt_lines%ROWTYPE;
    pl public.purchase_order_lines%ROWTYPE;
    v_po_status app.po_status;
    v_tracks boolean;
    v_qty_base numeric(14,3);
    v_total bigint;
    v_vat bigint;
    v_year integer;
    v_number integer;
    v_batch uuid;
    v_expiry date;
    v_move uuid;
    v_n integer := 0;
    v_item uuid;
  BEGIN
    SELECT * INTO r FROM public.receipts rc WHERE rc.company_id = v_company AND rc.id = p_receipt_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF r.supplier_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF r.location_id IS NULL THEN
      SELECT loc.id INTO r.location_id FROM public.locations loc WHERE loc.company_id = v_company AND loc.is_default AND loc.active;
      IF r.location_id IS NULL THEN
        RAISE EXCEPTION 'no_default_location';
      END IF;
      UPDATE public.receipts SET location_id = r.location_id WHERE id = r.id;
    END IF;
    IF r.receipt_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF r.purchase_order_id IS NOT NULL THEN
      SELECT p.status INTO v_po_status FROM public.purchase_orders p WHERE p.company_id = v_company AND p.id = r.purchase_order_id;
      IF v_po_status NOT IN ('sent', 'closed') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    END IF;

    -- Pass 1: check every line, fill in its base quantity and its price.
    FOR l IN SELECT * FROM public.receipt_lines x WHERE x.company_id = v_company AND x.receipt_id = r.id ORDER BY x.position LOOP
      v_n := v_n + 1;
      IF l.item_id IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF l.qty IS NULL OR l.qty <= 0 OR l.unit_id IS NULL THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_qty_base := app.to_base_qty(l.item_id, l.unit_id, l.qty);
      IF v_qty_base <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_total := l.line_total_centimes;
      v_vat := l.vat_centimes;
      IF v_total IS NULL THEN
        IF l.po_line_id IS NULL THEN
          RAISE EXCEPTION 'price_required';
        END IF;
        SELECT * INTO pl FROM public.purchase_order_lines x WHERE x.company_id = v_company AND x.id = l.po_line_id;
        IF pl.purchase_order_id IS DISTINCT FROM r.purchase_order_id OR pl.item_id <> l.item_id THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        v_total := round(pl.line_total_centimes * v_qty_base / pl.qty_base)::bigint;
        v_vat := round(pl.vat_centimes * v_qty_base / pl.qty_base)::bigint;
      END IF;
      SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = l.item_id;
      IF v_tracks AND l.batch_number IS NULL THEN
        RAISE EXCEPTION 'batch_required';
      END IF;
      IF NOT v_tracks AND l.batch_number IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      UPDATE public.receipt_lines
         SET qty_base = v_qty_base, line_total_centimes = v_total, vat_centimes = v_vat
       WHERE id = l.id;
    END LOOP;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;

    -- Number (lock order: document row -> counter -> item_costs).
    v_year := extract(year FROM r.receipt_date)::integer;
    v_number := app.next_document_number(v_company, 'receipt', v_year);

    -- 0756: lock the item_costs rows of every line item in item_id order before posting (see
    -- app._post_delivery_note); same order as app.transfer_stock_batch_once.
    FOR v_item IN
      SELECT DISTINCT x.item_id AS id FROM public.receipt_lines x
       WHERE x.company_id = v_company AND x.receipt_id = r.id
       ORDER BY 1
    LOOP
      PERFORM app._lock_item_costs(v_company, v_item);
    END LOOP;

    -- Pass 2: post.
    FOR l IN SELECT * FROM public.receipt_lines x WHERE x.company_id = v_company AND x.receipt_id = r.id ORDER BY x.position LOOP
      v_batch := NULL;
      IF l.batch_number IS NOT NULL THEN
        -- 1240 (P1-1): an existing lot keeps its expiry; another expiry on the line is refused, as run close
        -- (0931). A NULL expiry on the line keeps the stored one.
        SELECT b.id, b.expiry_date INTO v_batch, v_expiry FROM public.batches b
         WHERE b.company_id = v_company AND b.item_id = l.item_id AND b.batch_number = l.batch_number;
        IF v_batch IS NULL THEN
          INSERT INTO public.batches (company_id, item_id, batch_number, expiry_date)
          VALUES (v_company, l.item_id, l.batch_number, l.expiry_date)
          ON CONFLICT (company_id, item_id, batch_number) DO NOTHING
          RETURNING id INTO v_batch;
          IF v_batch IS NULL THEN
            SELECT b.id, b.expiry_date INTO v_batch, v_expiry FROM public.batches b
             WHERE b.company_id = v_company AND b.item_id = l.item_id AND b.batch_number = l.batch_number;
            IF l.expiry_date IS NOT NULL AND l.expiry_date IS DISTINCT FROM v_expiry THEN
              RAISE EXCEPTION 'batch_expiry_conflict';
            END IF;
          END IF;
        ELSIF l.expiry_date IS NOT NULL AND l.expiry_date IS DISTINCT FROM v_expiry THEN
          RAISE EXCEPTION 'batch_expiry_conflict';
        END IF;
      END IF;
      v_move := app._post_stock_movement(
        l.item_id, r.location_id, v_batch, 'receipt', l.qty_base, l.line_total_centimes,
        'receipt_line', l.id, NULL, now(), l.vat_centimes);
      UPDATE public.receipt_lines SET batch_id = v_batch, stock_movement_id = v_move WHERE id = l.id;
    END LOOP;

    UPDATE public.receipts
       SET status = 'posted', number = v_number, year = v_year, posted_by = app.current_user_id(), posted_at = now(),
           needs_check = false, check_reason = NULL
     WHERE id = r.id;
    IF r.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = r.ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN v_number;
  END
  $$;

ALTER FUNCTION app._post_receipt(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._post_receipt(uuid) FROM PUBLIC;

-- Restated from 0775_stock_count_zones.sql:148; only the batch block is new.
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
    v_expiry date;
    v_expiry_in date;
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
          -- 1240 (P1-1): an existing lot keeps its expiry; another expiry is refused, as run close (0931).
          -- A NULL / missing expiry keeps the stored one.
          v_expiry_in := app._j_date(e, 'expiry_date');
          SELECT b.id, b.expiry_date INTO v_batch, v_expiry FROM public.batches b
           WHERE b.company_id = c AND b.item_id = v_item AND b.batch_number = v_batch_no;
          IF v_batch IS NULL THEN
            INSERT INTO public.batches (company_id, item_id, batch_number, expiry_date)
            VALUES (c, v_item, v_batch_no, v_expiry_in)
            ON CONFLICT (company_id, item_id, batch_number) DO NOTHING
            RETURNING id INTO v_batch;
            IF v_batch IS NULL THEN
              SELECT b.id, b.expiry_date INTO v_batch, v_expiry FROM public.batches b
               WHERE b.company_id = c AND b.item_id = v_item AND b.batch_number = v_batch_no;
              IF v_expiry_in IS NOT NULL AND v_expiry_in IS DISTINCT FROM v_expiry THEN
                RAISE EXCEPTION 'batch_expiry_conflict';
              END IF;
            END IF;
          ELSIF v_expiry_in IS NOT NULL AND v_expiry_in IS DISTINCT FROM v_expiry THEN
            RAISE EXCEPTION 'batch_expiry_conflict';
          END IF;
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

ALTER FUNCTION app.stock_count_save_lines(uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.stock_count_save_lines(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.stock_count_save_lines(uuid, jsonb) TO app_user;

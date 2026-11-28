-- 0755: server-side FEFO fallback on stock transfers and scrap (review follow-up of PR #79).
--
-- A line for a lot-tracked item that arrives without a lot used to be refused (batch_required).
-- Now the server picks lots first-expiry-first (same order as app.suggest_batches, 0027) and splits
-- across lots when one is not enough. It refuses (insufficient_stock) only when the stock of the
-- source store is short. A line that names a lot, and every untracked item, behave as before.
--   * transfers: expired lots are left out (as for deliveries); an explicit lot still moves expired stock.
--   * scrap: expired lots are included (scrapping expired stock is the point), earliest expiry first.
--   * app.transfer_stock_once: one lot -> the plain single transfer; several lots -> one document
--     (stock_transfers + a stock_transfer_lines row per lot) whose id is returned and shown in full by
--     transfers.get. app.transfer_stock_batch_once writes one stock_transfer_lines row per lot.
--   * app.scrap_stock_once returns the id of the FIRST lot's movement when a scrap splits (transfers.get
--     shows that lot only; the other lots are in stock_movements with the same reason). Replays return the stored id.
--   * the destruction PV scrap (0323, 10 arguments) is not changed: a PV names one lot.
-- Replay hashes are unchanged (they hash the input, where the lot is NULL).

-- Internal. Locks the item_costs row first (every stock write takes it before the level rows, so the
-- read below is stable), then returns the lots to take: (batch_id, qty_base) rows summing to p_qty_base.
CREATE FUNCTION app._fefo_pick(p_item_id uuid, p_location_id uuid, p_qty_base numeric, p_include_expired boolean)
  RETURNS TABLE (batch_id uuid, qty_base numeric)
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_qty numeric(14,3) := p_qty_base::numeric(14,3);
    v_rows jsonb;
    v_sum numeric := 0;
  BEGIN
    IF v_qty IS NULL OR v_qty <= 0 OR p_location_id IS NULL THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    PERFORM app._lock_item_costs(v_company, p_item_id);
    IF p_include_expired THEN
      SELECT jsonb_agg(jsonb_build_object('b', a.b_id, 'q', least(a.b_qty, v_qty - (a.running - a.b_qty))) ORDER BY a.running)
        INTO v_rows
        FROM (
          SELECT l.batch_id AS b_id, l.qty_base AS b_qty,
                 sum(l.qty_base) OVER (ORDER BY b.expiry_date ASC NULLS LAST, b.batch_number, l.batch_id ROWS UNBOUNDED PRECEDING) AS running
            FROM public.stock_levels l
            JOIN public.batches b ON b.company_id = l.company_id AND b.id = l.batch_id
           WHERE l.company_id = v_company AND l.item_id = p_item_id AND l.location_id = p_location_id AND l.qty_base > 0
        ) a
       WHERE a.running - a.b_qty < v_qty;
    ELSE
      SELECT jsonb_agg(jsonb_build_object('b', s.batch_id, 'q', s.qty_base))
        INTO v_rows
        FROM app.suggest_batches(p_item_id, p_location_id, v_qty) s;
    END IF;
    SELECT coalesce(sum((x->>'q')::numeric), 0) INTO v_sum FROM jsonb_array_elements(coalesce(v_rows, '[]'::jsonb)) x;
    IF v_sum < v_qty THEN
      RAISE EXCEPTION 'insufficient_stock';
    END IF;
    RETURN QUERY
      SELECT (x->>'b')::uuid, (x->>'q')::numeric(14,3)
        FROM jsonb_array_elements(v_rows) WITH ORDINALITY AS t(x, ord)
       ORDER BY ord;
  END
  $$;
ALTER FUNCTION app._fefo_pick(uuid, uuid, numeric, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._fefo_pick(uuid, uuid, numeric, boolean) FROM PUBLIC;

-- 0102 body + FEFO fallback. One lot taken: the plain single transfer (returns its movement transfer id).
-- Several lots: ONE document (stock_transfers + one stock_transfer_lines row per lot, as in
-- app.transfer_stock_batch_once) and its id is returned, so transfers.get shows every lot.
CREATE OR REPLACE FUNCTION app.transfer_stock_once(p_event uuid, p_item_id uuid, p_from_location_id uuid, p_to_location_id uuid,
                                                   p_batch_id uuid, p_qty_base numeric) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    v_company uuid := app.current_company_id();
    v_picks jsonb;
    v_to_kind app.location_kind;
    v_to_project uuid;
    v_doc uuid;
    v_mov uuid;
    v_pos integer := 0;
    p jsonb;
  BEGIN
    PERFORM app.require_permission('stock.post');
    h := md5(jsonb_build_array(p_item_id, p_from_location_id, p_to_location_id, p_batch_id, p_qty_base::numeric(14,3))::text);
    v := app._event_begin(p_event, 'stock_transfer', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_batch_id IS NULL AND EXISTS (
         SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = p_item_id AND i.tracks_batches) THEN
      -- Source store first (inactive or hidden -> invalid_movement), before any lot is picked.
      IF p_from_location_id IS NULL OR p_to_location_id IS NULL OR p_from_location_id = p_to_location_id OR NOT EXISTS (
           SELECT 1 FROM public.locations l
            WHERE l.company_id = v_company AND l.id = p_from_location_id AND l.active
              AND app.can_see_stock_location(l.id)) THEN
        RAISE EXCEPTION 'invalid_movement';
      END IF;
      SELECT jsonb_agg(jsonb_build_object('b', x.batch_id, 'q', x.qty_base))
        INTO v_picks
        FROM app._fefo_pick(p_item_id, p_from_location_id, p_qty_base, false) x;
      IF jsonb_array_length(v_picks) = 1 THEN
        v := app._transfer_stock(p_item_id, p_from_location_id, p_to_location_id,
                                 (v_picks->0->>'b')::uuid, (v_picks->0->>'q')::numeric, NULL);
      ELSE
        SELECT l.kind, l.project_id INTO v_to_kind, v_to_project
          FROM public.locations l
         WHERE l.company_id = v_company AND l.id = p_to_location_id AND l.active;
        IF v_to_kind IS NULL OR v_to_kind = 'damaged' THEN
          RAISE EXCEPTION 'invalid_movement';
        END IF;
        IF v_to_kind = 'site' AND NOT app.can_see_site(v_to_project) THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        INSERT INTO public.stock_transfers (company_id, from_location_id, to_location_id, created_by)
        VALUES (v_company, p_from_location_id, p_to_location_id, app.current_user_id())
        RETURNING id INTO v_doc;
        FOR p IN SELECT e FROM jsonb_array_elements(v_picks) AS e LOOP
          v_mov := app._transfer_stock(p_item_id, p_from_location_id, p_to_location_id,
                                       (p->>'b')::uuid, (p->>'q')::numeric, NULL);
          v_pos := v_pos + 1;
          INSERT INTO public.stock_transfer_lines (
            company_id, transfer_id, position, item_id, batch_id, qty_base, movement_transfer_id
          ) VALUES (
            v_company, v_doc, v_pos, p_item_id, (p->>'b')::uuid, (p->>'q')::numeric, v_mov
          );
        END LOOP;
        v := v_doc;
      END IF;
    ELSE
      v := app.transfer_stock(p_item_id, p_from_location_id, p_to_location_id, p_batch_id, p_qty_base);
    END IF;
    RETURN app._event_end(p_event, 'stock_transfer', h, v);
  END
  $$;

-- 0236 body + FEFO fallback (expired lots included, earliest expiry first).
CREATE OR REPLACE FUNCTION app.scrap_stock_once(p_event uuid, p_item_id uuid, p_from_location_id uuid, p_batch_id uuid, p_qty_base numeric,
                                                p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    v_first uuid;
    h text;
    v_damaged uuid;
    p record;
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
    IF p_batch_id IS NULL AND EXISTS (
         SELECT 1 FROM public.items i WHERE i.company_id = app.current_company_id() AND i.id = p_item_id AND i.tracks_batches) THEN
      IF p_from_location_id IS NULL OR NOT EXISTS (
           SELECT 1 FROM public.locations l
            WHERE l.company_id = app.current_company_id() AND l.id = p_from_location_id AND l.active) THEN
        RAISE EXCEPTION 'invalid_movement';
      END IF;
      FOR p IN SELECT x.batch_id, x.qty_base FROM app._fefo_pick(p_item_id, p_from_location_id, p_qty_base, true) x LOOP
        v := app._transfer_stock(p_item_id, p_from_location_id, v_damaged, p.batch_id, p.qty_base, p_reason);
        v_first := coalesce(v_first, v);
      END LOOP;
      v := v_first;
    ELSE
      v := app._transfer_stock(p_item_id, p_from_location_id, v_damaged, p_batch_id, p_qty_base, p_reason);
    END IF;
    RETURN app._event_end(p_event, 'stock_scrap', h, v);
  END
  $$;

-- 0746 body + FEFO fallback per line (one stock_transfer_lines row per lot taken).
CREATE OR REPLACE FUNCTION app.transfer_stock_batch_once(
  p_event uuid,
  p_from_location_id uuid,
  p_to_location_id uuid,
  p_lines jsonb,
  p_note text DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_note text := nullif(btrim(p_note), '');
    v_norm jsonb;
    v_hash text;
    v_existing uuid;
    v_from_kind app.location_kind;
    v_from_project uuid;
    v_to_kind app.location_kind;
    v_to_project uuid;
    v_doc_id uuid;
    v_mov_tid uuid;
    v_item uuid;
    v_line record;
    v_pick record;
    v_pos integer := 0;
  BEGIN
    PERFORM app.require_permission('stock.post');
    IF p_event IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array'
       OR jsonb_array_length(p_lines) = 0 OR jsonb_array_length(p_lines) > 200 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    -- Parse and normalize every line once for deterministic idempotency hashing.
    BEGIN
      SELECT jsonb_agg(
               jsonb_build_object(
                 'item_id', (elem->>'item_id')::uuid,
                 'batch_id', nullif(elem->>'batch_id', '')::uuid,
                 'qty_base', ((elem->>'qty_base')::numeric)::numeric(14,3)
               ) ORDER BY ord
             )
        INTO v_norm
        FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS t(elem, ord);
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'invalid_event';
    END;

    IF v_norm IS NULL OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_norm) x
       WHERE (x->>'item_id') IS NULL
          OR (x->>'qty_base') IS NULL
          OR (x->>'qty_base')::numeric <= 0
    ) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;

    v_hash := md5(jsonb_build_array(p_from_location_id, p_to_location_id, v_note, v_norm)::text);
    v_existing := app._event_begin(p_event, 'stock_transfer_batch', v_hash);
    IF v_existing IS NOT NULL THEN
      RETURN v_existing;
    END IF;

    IF p_from_location_id IS NULL OR p_to_location_id IS NULL OR p_from_location_id = p_to_location_id THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;

    SELECT l.kind, l.project_id INTO v_from_kind, v_from_project
      FROM public.locations l
     WHERE l.company_id = v_company AND l.id = p_from_location_id AND l.active;
    IF v_from_kind IS NULL THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF v_from_kind = 'site' AND NOT app.can_see_site(v_from_project) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    SELECT l.kind, l.project_id INTO v_to_kind, v_to_project
      FROM public.locations l
     WHERE l.company_id = v_company AND l.id = p_to_location_id AND l.active;
    IF v_to_kind IS NULL OR v_to_kind = 'damaged' THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF v_to_kind = 'site' AND NOT app.can_see_site(v_to_project) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    -- Lock item_costs in deterministic item_id order to prevent deadlocks across concurrent batches
    -- (app._post_delivery_note and app._post_receipt take the same order since 0756).
    FOR v_item IN
      SELECT DISTINCT (x->>'item_id')::uuid AS id
        FROM jsonb_array_elements(v_norm) x
       ORDER BY 1
    LOOP
      IF NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = v_item) THEN
        RAISE EXCEPTION 'invalid_movement';
      END IF;
      PERFORM app._lock_item_costs(v_company, v_item);
    END LOOP;

    INSERT INTO public.stock_transfers (company_id, from_location_id, to_location_id, note, created_by)
    VALUES (v_company, p_from_location_id, p_to_location_id, v_note, app.current_user_id())
    RETURNING id INTO v_doc_id;

    FOR v_line IN
      SELECT ord::integer AS pos,
             (x->>'item_id')::uuid AS item_id,
             nullif(x->>'batch_id', '')::uuid AS batch_id,
             (x->>'qty_base')::numeric(14,3) AS qty_base
        FROM jsonb_array_elements(v_norm) WITH ORDINALITY AS t(x, ord)
       ORDER BY ord
    LOOP
      IF v_line.batch_id IS NULL AND EXISTS (
           SELECT 1 FROM public.items i
            WHERE i.company_id = v_company AND i.id = v_line.item_id AND i.tracks_batches) THEN
        -- 0755: no lot on a lot-tracked item: first expiry first, split over lots when needed
        -- (insufficient_stock if the good stock of the source store is short).
        FOR v_pick IN
          SELECT p.batch_id, p.qty_base
            FROM app._fefo_pick(v_line.item_id, p_from_location_id, v_line.qty_base, false) p
        LOOP
          v_mov_tid := app._transfer_stock(
            v_line.item_id, p_from_location_id, p_to_location_id, v_pick.batch_id, v_pick.qty_base, NULL
          );
          v_pos := v_pos + 1;
          INSERT INTO public.stock_transfer_lines (
            company_id, transfer_id, position, item_id, batch_id, qty_base, movement_transfer_id
          ) VALUES (
            v_company, v_doc_id, v_pos, v_line.item_id, v_pick.batch_id, v_pick.qty_base, v_mov_tid
          );
        END LOOP;
      ELSE
        v_mov_tid := app._transfer_stock(
          v_line.item_id, p_from_location_id, p_to_location_id, v_line.batch_id, v_line.qty_base, NULL
        );
        v_pos := v_pos + 1;
        INSERT INTO public.stock_transfer_lines (
          company_id, transfer_id, position, item_id, batch_id, qty_base, movement_transfer_id
        ) VALUES (
          v_company, v_doc_id, v_pos, v_line.item_id, v_line.batch_id, v_line.qty_base, v_mov_tid
        );
      END IF;
    END LOOP;

    RETURN app._event_end(p_event, 'stock_transfer_batch', v_hash, v_doc_id);
  END
  $$;

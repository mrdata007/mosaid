-- 0756: stable lock order for the delivery post and the receipt post (review follow-up of PR #79).
--
-- A 200-line transfer batch (0746) locks item_costs in item_id order; app._post_delivery_note (0028)
-- and app._post_receipt (0561) locked them in line order, so a transfer racing a delivery or a
-- receipt on overlapping items could abort one with 40P01. Both now take every line item's
-- item_costs row in item_id order first (all stock writes take item_costs before the level rows,
-- so level rows cannot form a cycle either). Bodies are otherwise the 0028 / 0561 ones, unchanged.
-- The invoice posts that call app._post_delivery_note get the same order through it.

CREATE OR REPLACE FUNCTION app._post_delivery_note(p_delivery_note_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    d public.delivery_notes%ROWTYPE;
    l public.delivery_note_lines%ROWTYPE;
    v_order_status app.sales_order_status;
    v_tracks boolean;
    v_project uuid;
    v_posted numeric(14,3);
    v_year integer;
    v_number integer;
    b record;
    v_item uuid;
  BEGIN
    SELECT * INTO d FROM public.delivery_notes x WHERE x.company_id = v_company AND x.id = p_delivery_note_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF d.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.delivery_note_lines x WHERE x.company_id = v_company AND x.delivery_note_id = d.id) THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF d.delivery_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF d.sales_order_id IS NOT NULL THEN
      -- Lock order: document row -> its order (serialises two notes on one order).
      SELECT o.status INTO v_order_status FROM public.sales_orders o
       WHERE o.company_id = v_company AND o.id = d.sales_order_id FOR UPDATE;
      IF v_order_status <> 'open' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      IF EXISTS (
           SELECT 1
             FROM (SELECT x.sales_order_line_id AS ol, sum(x.qty_base) AS q
                     FROM public.delivery_note_lines x
                    WHERE x.company_id = v_company AND x.delivery_note_id = d.id AND x.sales_order_line_id IS NOT NULL
                    GROUP BY x.sales_order_line_id) t
             JOIN public.sales_order_lines s ON s.id = t.ol
            WHERE t.q + app._order_line_delivered(t.ol) > s.qty_base) THEN
        RAISE EXCEPTION 'over_delivered';
      END IF;
    END IF;
    PERFORM app._require_open_project(d.project_id);

    v_year := extract(year FROM d.delivery_date)::integer;
    v_number := app.next_document_number(v_company, 'delivery_note', v_year);

    -- 0756: take the item_costs rows of every item on the note in item_id order, before any stock
    -- row is touched, so a delivery, a receipt and a transfer batch on overlapping items all lock
    -- in the same order (no 40P01). Every stock write takes item_costs first, then its levels.
    FOR v_item IN
      SELECT DISTINCT x.item_id AS id FROM public.delivery_note_lines x
       WHERE x.company_id = v_company AND x.delivery_note_id = d.id
       ORDER BY 1
    LOOP
      PERFORM app._lock_item_costs(v_company, v_item);
    END LOOP;

    FOR l IN SELECT * FROM public.delivery_note_lines x WHERE x.company_id = v_company AND x.delivery_note_id = d.id ORDER BY x.position LOOP
      v_project := CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE d.project_id END;
      SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = l.item_id;
      IF v_tracks THEN
        v_posted := 0;
        FOR b IN SELECT s.batch_id, s.qty_base FROM app.suggest_batches(l.item_id, d.location_id, l.qty_base) s LOOP
          PERFORM app._post_stock_movement(
            l.item_id, d.location_id, b.batch_id, 'delivery', b.qty_base, NULL,
            'delivery_note_line', l.id, v_project, now(), 0);
          v_posted := v_posted + b.qty_base;
        END LOOP;
        IF v_posted < l.qty_base THEN
          RAISE EXCEPTION 'insufficient_stock';
        END IF;
      ELSE
        PERFORM app._post_stock_movement(
          l.item_id, d.location_id, NULL, 'delivery', l.qty_base, NULL,
          'delivery_note_line', l.id, v_project, now(), 0);
      END IF;
    END LOOP;

    UPDATE public.delivery_notes
       SET status = 'posted', number = v_number, year = v_year, posted_by = app.current_user_id(), posted_at = now()
     WHERE id = d.id;
    RETURN v_number;
  END
  $$;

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
        INSERT INTO public.batches (company_id, item_id, batch_number, expiry_date)
        VALUES (v_company, l.item_id, l.batch_number, l.expiry_date)
        ON CONFLICT (company_id, item_id, batch_number) DO NOTHING;
        SELECT b.id INTO v_batch FROM public.batches b
         WHERE b.company_id = v_company AND b.item_id = l.item_id AND b.batch_number = l.batch_number;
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

ALTER FUNCTION app._post_delivery_note(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._post_delivery_note(uuid) FROM PUBLIC;
ALTER FUNCTION app._post_receipt(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._post_receipt(uuid) FROM PUBLIC;

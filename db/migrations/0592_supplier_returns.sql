-- 0592: L3 Stock, supplier returns from a posted receipt (docs/specs/2026-11-25/L3-stock.md part B). REVIEW STOP: stock moves.
--
--   app.supplier_return_create_once(event, receipt, location | NULL, lines jsonb, note) -> id        purchases.post
--   app.supplier_return_update(return, location | NULL, lines jsonb, note)                           purchases.post
--       Draft only (already_decided). The receipt must be POSTED (invalid_transition), own company and visible
--       (not_found). Location NULL = the receipt's; it must be active and not a site store (invalid_movement).
--       Lines [{receipt_line_id, qty_base, batch_id?}]: a line of THAT receipt with an item; qty > 0 with at most
--       3 decimals (invalid_quantity); batch absent = the receipt line's lot; a lot-tracked item needs one
--       (batch_required), an untracked one takes none (invalid_movement). Per receipt line: this return +
--       already returned (posted returns + confirmed credit-note returns, app._receipt_line_returned) <=
--       received (over_returned). Lines are fully replaced by update.
--   app.supplier_return_post_once(event, return) -> number                                          purchases.post
--       No PIN (same right as posting a receipt, 0561). Under the receipt lines' locks (FOR UPDATE, id order:
--       two posts on one receipt line serialise) the cap is checked again; number (series 'supplier_return',
--       year of the return date); every item lock at once (app._lock_stock_rows_nowait, 0591); one 'supplier_return' movement per line out of the return's location,
--       through app._post_stock_movement (source 'supplier_return_line'; a lot short -> insufficient_stock).
--   app.supplier_return_cancel_once(event, return, reason) -> id                                     purchases.post
--       draft -> cancelled; posted -> every movement mirrored (app._reverse_stock_movement, source
--       'supplier_return_line'), refused once a CONFIRMED credit note is linked to one of its lines
--       (document_linked).
--   app.supplier_return_link_credit_note(bill, links jsonb)                                          purchases.manage
--       Links lines of a DRAFT supplier credit note (proposed / needs_check) to posted return lines
--       [{line_id, supplier_return_line_id | null}]: same supplier, same item, the credit line returns at most
--       the return line's quantity (supplier_return_link_invalid). At confirmation (0593) a linked line posts
--       no stock movement.
--   app._receipt_line_returned(receipt line, except return) -> base quantity already returned.
--   Reads: app.supplier_returns_list, app.supplier_return_get (INVOKER, RLS), app.supplier_return_remaining
--   (DEFINER, purchases.view, per receipt line: received, returned, remaining).
--   A receipt with a posted return cannot be cancelled: app._receipt_linked (0026 body, restated) also
--   answers true for it -> document_linked from app.cancel_receipt.
-- New client_events kinds: supplier_return_create, supplier_return_post, supplier_return_cancel.

-- ---------------------------------------------------------------------------------------------
-- 1. Returned so far, received
-- ---------------------------------------------------------------------------------------------

-- The original invoice line of a credit-note line by the 0316 rule; ambiguous or invalid -> NULL (never raises).
-- Own copy of 0331's reader so this file needs nothing after 0316.
CREATE FUNCTION app._sr_original_line(p_bill uuid, p_line uuid) RETURNS uuid
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_bill IS NULL THEN
      RETURN NULL;
    END IF;
    RETURN app._supplier_return_original_line(p_bill, p_line);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM IN ('supplier_return_link_invalid', 'supplier_return_link_required') THEN
      RETURN NULL;
    END IF;
    RAISE;
  END
  $$;

-- Base quantity of a return line credited by linked credit-note lines: confirmed notes other than p_bill, plus
-- every linked line of p_bill itself (the note being confirmed).
CREATE FUNCTION app._sr_line_credited(p_return_line uuid, p_bill uuid) RETURNS numeric
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(sum(app.to_base_qty(o.item_id, o.unit_id, o.return_qty)), 0)::numeric(14,3)
      FROM public.supplier_invoice_lines o
      JOIN public.supplier_invoices d ON d.company_id = o.company_id AND d.id = o.supplier_invoice_id
     WHERE o.company_id = app.current_company_id() AND o.supplier_return_line_id = p_return_line
       AND o.return_qty IS NOT NULL AND o.unit_id IS NOT NULL
       AND ((d.status = 'confirmed' AND d.id IS DISTINCT FROM p_bill) OR d.id = p_bill)
  $$;

-- Base quantity of a receipt line already sent back: posted supplier returns (but p_except) + confirmed
-- credit-note lines that moved stock out themselves (not linked to a return), attributed to the receipt line
-- through their original invoice line (explicit link, else the 0316 rule; ambiguous -> not attributed).
CREATE FUNCTION app._receipt_line_returned(p_receipt_line_id uuid, p_except uuid) RETURNS numeric
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT (
      coalesce((SELECT sum(rl.qty_base)
                  FROM public.supplier_return_lines rl
                  JOIN public.supplier_returns r ON r.company_id = rl.company_id AND r.id = rl.supplier_return_id
                 WHERE rl.company_id = app.current_company_id() AND rl.receipt_line_id = p_receipt_line_id
                   AND r.status = 'posted' AND r.id IS DISTINCT FROM p_except), 0)
      + coalesce((SELECT sum(-m.qty_base)
                    FROM public.supplier_invoice_lines cl
                    JOIN public.supplier_invoices cn ON cn.company_id = cl.company_id AND cn.id = cl.supplier_invoice_id
                    JOIN public.stock_movements m ON m.id = cl.stock_movement_id AND m.movement_type = 'supplier_return'
                    JOIN public.supplier_invoice_lines ol
                      ON ol.company_id = cl.company_id
                     AND ol.id = coalesce(cl.original_line_id, app._sr_original_line(cn.corrects_id, cl.id))
                   WHERE cl.company_id = app.current_company_id() AND cn.kind = 'credit_note' AND cn.status = 'confirmed'
                     AND cl.return_qty IS NOT NULL AND cl.supplier_return_line_id IS NULL
                     AND ol.receipt_line_id = p_receipt_line_id
                     AND cn.corrects_id IN (SELECT x.supplier_invoice_id FROM public.supplier_invoice_lines x
                                             WHERE x.company_id = app.current_company_id() AND x.receipt_line_id = p_receipt_line_id)), 0)
    )::numeric(14,3)
  $$;

-- Received base quantity of a posted receipt line (its receipt movement), else NULL.
CREATE FUNCTION app._receipt_line_received(p_receipt_line_id uuid) RETURNS numeric
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT m.qty_base
      FROM public.receipt_lines rl
      JOIN public.receipts r ON r.company_id = rl.company_id AND r.id = rl.receipt_id AND r.status = 'posted'
      JOIN public.stock_movements m ON m.id = rl.stock_movement_id
     WHERE rl.company_id = app.current_company_id() AND rl.id = p_receipt_line_id
  $$;

-- Restated from 0026 (the latest body): a receipt is also linked when a POSTED supplier return takes from it.
CREATE OR REPLACE FUNCTION app._receipt_linked(p_receipt_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1
        FROM public.supplier_invoice_lines il
        JOIN public.supplier_invoices si ON si.id = il.supplier_invoice_id
        JOIN public.receipt_lines rl ON rl.id = il.receipt_line_id
       WHERE rl.company_id = app.current_company_id() AND rl.receipt_id = p_receipt_id AND si.status = 'confirmed')
    OR EXISTS (
      SELECT 1 FROM public.supplier_returns r
       WHERE r.company_id = app.current_company_id() AND r.receipt_id = p_receipt_id AND r.status = 'posted')
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Draft writes
-- ---------------------------------------------------------------------------------------------

-- The posted, visible receipt of the company (locked FOR SHARE).
CREATE FUNCTION app._sr_receipt(p_receipt_id uuid) RETURNS public.receipts
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.receipts;
  BEGIN
    SELECT * INTO r FROM public.receipts x WHERE x.company_id = app.current_company_id() AND x.id = p_receipt_id FOR SHARE;
    IF NOT FOUND OR NOT app.can_see_stock_location(r.location_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'posted' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    RETURN r;
  END
  $$;

-- The location goods leave from: own company and visible (not_found), active and not a site store (invalid_movement).
CREATE FUNCTION app._sr_location(p_location_id uuid) RETURNS uuid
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
    RETURN p_location_id;
  END
  $$;

-- Writes the lines of a draft return (replaces them) and checks the cap per receipt line.
CREATE FUNCTION app._sr_write_lines(p_return_id uuid, p_receipt_id uuid, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    e jsonb;
    rl public.receipt_lines;
    v_rl uuid;
    v_qty numeric;
    v_batch uuid;
    v_pos integer := 0;
    v_received numeric;
    r record;
  BEGIN
    PERFORM app._json_array(p_lines);
    IF jsonb_array_length(p_lines) = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF jsonb_array_length(p_lines) > 500 THEN
      RAISE EXCEPTION 'too_many';
    END IF;
    DELETE FROM public.supplier_return_lines x WHERE x.supplier_return_id = p_return_id;
    FOR e IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
      PERFORM app._json_keys(e, ARRAY['receipt_line_id', 'qty_base', 'batch_id']);
      v_rl := app._j_uuid(e, 'receipt_line_id');
      SELECT * INTO rl FROM public.receipt_lines x WHERE x.company_id = c AND x.id = v_rl AND x.receipt_id = p_receipt_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF rl.item_id IS NULL OR rl.stock_movement_id IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_qty := app._j_num(e, 'qty_base');
      IF v_qty IS NULL OR v_qty <= 0 OR v_qty <> round(v_qty, 3) OR v_qty >= 100000000000 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_batch := CASE WHEN e ? 'batch_id' THEN app._j_uuid(e, 'batch_id') ELSE rl.batch_id END;
      PERFORM app._require_batch_if_tracked(rl.item_id, v_batch);
      PERFORM app._check_item_batch(c, rl.item_id, v_batch);
      v_pos := v_pos + 1;
      BEGIN
        INSERT INTO public.supplier_return_lines (company_id, supplier_return_id, position, receipt_line_id, item_id, batch_id, qty_base)
        VALUES (c, p_return_id, v_pos, rl.id, rl.item_id, v_batch, v_qty);
      EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION 'invalid_event';
      END;
    END LOOP;
    FOR r IN SELECT x.receipt_line_id, sum(x.qty_base) AS q FROM public.supplier_return_lines x
              WHERE x.supplier_return_id = p_return_id GROUP BY x.receipt_line_id LOOP
      v_received := app._receipt_line_received(r.receipt_line_id);
      IF v_received IS NULL OR app._receipt_line_returned(r.receipt_line_id, p_return_id) + r.q > v_received THEN
        RAISE EXCEPTION 'over_returned';
      END IF;
    END LOOP;
  END
  $$;

CREATE FUNCTION app.supplier_return_create_once(p_event uuid, p_receipt_id uuid, p_location_id uuid, p_lines jsonb, p_note text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    r public.receipts;
    v_note text := nullif(btrim(coalesce(p_note, '')), '');
  BEGIN
    PERFORM app.require_permission('purchases.post');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_receipt_id, p_location_id, p_lines, v_note)::text);
    v := app._event_begin(p_event, 'supplier_return_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    r := app._sr_receipt(p_receipt_id);
    IF v_note IS NOT NULL AND length(v_note) > 500 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    INSERT INTO public.supplier_returns (company_id, receipt_id, supplier_id, location_id, return_date, note, client_event_id, created_by)
    VALUES (c, r.id, r.supplier_id, app._sr_location(coalesce(p_location_id, r.location_id)), app.today(), v_note, p_event,
            app.current_user_id())
    RETURNING id INTO v;
    PERFORM app._sr_write_lines(v, r.id, p_lines);
    RETURN app._event_end(p_event, 'supplier_return_create', h, v);
  END
  $$;

CREATE FUNCTION app.supplier_return_update(p_return_id uuid, p_location_id uuid, p_lines jsonb, p_note text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s public.supplier_returns;
    r public.receipts;
    v_note text := nullif(btrim(coalesce(p_note, '')), '');
  BEGIN
    PERFORM app.require_permission('purchases.post');
    SELECT * INTO s FROM public.supplier_returns x WHERE x.company_id = app.current_company_id() AND x.id = p_return_id FOR UPDATE;
    IF NOT FOUND OR NOT app.can_see_stock_location(s.location_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    r := app._sr_receipt(s.receipt_id);
    IF v_note IS NOT NULL AND length(v_note) > 500 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE public.supplier_returns x
       SET location_id = app._sr_location(coalesce(p_location_id, r.location_id)), note = v_note
     WHERE x.id = s.id;
    PERFORM app._sr_write_lines(s.id, r.id, p_lines);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Post and cancel
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.supplier_return_post_once(p_event uuid, p_return_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    s public.supplier_returns;
    ln public.supplier_return_lines;
    r record;
    v_received numeric;
    v_number integer;
    v_year integer;
    v_move uuid;
  BEGIN
    PERFORM app.require_permission('purchases.post');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_return_id)::text);
    v := app._event_begin(p_event, 'supplier_return_post', h);
    IF v IS NOT NULL THEN
      RETURN (SELECT x.number FROM public.supplier_returns x WHERE x.company_id = c AND x.id = v);
    END IF;
    SELECT * INTO s FROM public.supplier_returns x WHERE x.company_id = c AND x.id = p_return_id FOR UPDATE;
    IF NOT FOUND OR NOT app.can_see_stock_location(s.location_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._sr_receipt(s.receipt_id);
    PERFORM app._sr_location(s.location_id);
    IF NOT EXISTS (SELECT 1 FROM public.supplier_return_lines x WHERE x.supplier_return_id = s.id) THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    -- Serialises every return / credit note on these receipt lines; then the cap, under the lock.
    PERFORM 1 FROM public.receipt_lines x
     WHERE x.company_id = c AND x.id IN (SELECT l.receipt_line_id FROM public.supplier_return_lines l WHERE l.supplier_return_id = s.id)
     ORDER BY x.id FOR UPDATE;
    FOR r IN SELECT x.receipt_line_id, sum(x.qty_base) AS q FROM public.supplier_return_lines x
              WHERE x.supplier_return_id = s.id GROUP BY x.receipt_line_id LOOP
      v_received := app._receipt_line_received(r.receipt_line_id);
      IF v_received IS NULL OR app._receipt_line_returned(r.receipt_line_id, s.id) + r.q > v_received THEN
        RAISE EXCEPTION 'over_returned';
      END IF;
    END LOOP;
    v_year := extract(year FROM s.return_date)::integer;
    v_number := app.next_document_number(c, 'supplier_return', v_year);
    -- Every item lock at once, NOWAIT and retried (0591): never waits while holding an item lock.
    PERFORM 1 FROM public.companies x WHERE x.id = c FOR SHARE;
    PERFORM app._lock_stock_rows_nowait(c, s.location_id,
      ARRAY(SELECT x.item_id FROM public.supplier_return_lines x WHERE x.supplier_return_id = s.id ORDER BY x.item_id, x.batch_id NULLS FIRST, x.position),
      ARRAY(SELECT x.batch_id FROM public.supplier_return_lines x WHERE x.supplier_return_id = s.id ORDER BY x.item_id, x.batch_id NULLS FIRST, x.position));
    FOR ln IN SELECT * FROM public.supplier_return_lines x WHERE x.supplier_return_id = s.id
               ORDER BY x.item_id, x.batch_id NULLS FIRST, x.position LOOP
      v_move := app._post_stock_movement(ln.item_id, s.location_id, ln.batch_id, 'supplier_return', ln.qty_base, NULL,
                                         'supplier_return_line', ln.id, NULL, now(), 0);
      UPDATE public.supplier_return_lines x SET movement_id = v_move WHERE x.id = ln.id;
    END LOOP;
    UPDATE public.supplier_returns x
       SET status = 'posted', number = v_number, year = v_year, posted_by = app.current_user_id(), posted_at = now()
     WHERE x.id = s.id;
    PERFORM app._event_end(p_event, 'supplier_return_post', h, s.id);
    RETURN v_number;
  END
  $$;

CREATE FUNCTION app.supplier_return_cancel_once(p_event uuid, p_return_id uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    s public.supplier_returns;
    ln public.supplier_return_lines;
    v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  BEGIN
    PERFORM app.require_permission('purchases.post');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_return_id, v_reason)::text);
    v := app._event_begin(p_event, 'supplier_return_cancel', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF v_reason IS NULL OR length(v_reason) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO s FROM public.supplier_returns x WHERE x.company_id = c AND x.id = p_return_id FOR UPDATE;
    IF NOT FOUND OR NOT app.can_see_stock_location(s.location_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status = 'cancelled' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF s.status = 'posted' THEN
      -- Lock the lines first: a credit note confirming a link takes the same lock (0593).
      PERFORM 1 FROM public.supplier_return_lines x WHERE x.supplier_return_id = s.id ORDER BY x.id FOR UPDATE;
      IF EXISTS (SELECT 1 FROM public.supplier_invoice_lines il
                   JOIN public.supplier_invoices si ON si.company_id = il.company_id AND si.id = il.supplier_invoice_id
                  WHERE il.company_id = c AND si.status = 'confirmed'
                    AND il.supplier_return_line_id IN (SELECT x.id FROM public.supplier_return_lines x WHERE x.supplier_return_id = s.id)) THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
      FOR ln IN SELECT * FROM public.supplier_return_lines x WHERE x.supplier_return_id = s.id
                 ORDER BY x.item_id, x.batch_id NULLS FIRST, x.position LOOP
        PERFORM app._reverse_stock_movement(ln.movement_id, v_reason, 'supplier_return_line', ln.id);
      END LOOP;
    END IF;
    UPDATE public.supplier_returns x
       SET status = 'cancelled', cancel_reason = v_reason, cancelled_by = app.current_user_id(), cancelled_at = now()
     WHERE x.id = s.id;
    RETURN app._event_end(p_event, 'supplier_return_cancel', h, s.id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Link a draft credit note's lines to posted return lines
-- ---------------------------------------------------------------------------------------------

-- The return line a credit-note line may name: posted, same supplier and item, enough quantity. Else
-- supplier_return_link_invalid. Returns the return line's base quantity.
CREATE FUNCTION app._sr_link_check(p_bill public.supplier_invoices, p_line public.supplier_invoice_lines, p_return_line uuid)
  RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_qty numeric;
    v_ok boolean;
  BEGIN
    IF p_bill.kind <> 'credit_note' OR p_line.item_id IS NULL OR p_line.return_qty IS NULL OR p_line.unit_id IS NULL THEN
      RAISE EXCEPTION 'supplier_return_link_invalid';
    END IF;
    BEGIN
      v_qty := app.to_base_qty(p_line.item_id, p_line.unit_id, p_line.return_qty);
    EXCEPTION WHEN raise_exception THEN
      RAISE EXCEPTION 'supplier_return_link_invalid';
    END;
    SELECT true INTO v_ok
      FROM public.supplier_return_lines rl
      JOIN public.supplier_returns r ON r.company_id = rl.company_id AND r.id = rl.supplier_return_id
     WHERE rl.company_id = p_bill.company_id AND rl.id = p_return_line AND r.status = 'posted'
       AND r.supplier_id IS NOT DISTINCT FROM p_bill.supplier_id AND rl.item_id = p_line.item_id
       AND v_qty <= rl.qty_base;
    IF v_ok IS NULL THEN
      RAISE EXCEPTION 'supplier_return_link_invalid';
    END IF;
  END
  $$;

CREATE FUNCTION app.supplier_return_link_credit_note(p_bill_id uuid, p_links jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s public.supplier_invoices;
    l public.supplier_invoice_lines;
    e jsonb;
    v_line uuid;
    v_rl uuid;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = app.current_company_id() AND x.id = p_bill_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status NOT IN ('proposed', 'needs_check') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._json_array(p_links);
    FOR e IN SELECT value FROM jsonb_array_elements(p_links) LOOP
      PERFORM app._json_keys(e, ARRAY['line_id', 'supplier_return_line_id']);
      v_line := app._j_uuid(e, 'line_id');
      v_rl := app._j_uuid(e, 'supplier_return_line_id');
      SELECT * INTO l FROM public.supplier_invoice_lines x WHERE x.company_id = s.company_id AND x.supplier_invoice_id = s.id AND x.id = v_line;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_rl IS NOT NULL THEN
        PERFORM app._sr_link_check(s, l, v_rl);
      END IF;
      UPDATE public.supplier_invoice_lines x SET supplier_return_line_id = v_rl WHERE x.id = l.id;
    END LOOP;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Reads
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._sr_display_number(p_year integer, p_number integer) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN p_year IS NULL OR p_number IS NULL THEN NULL
                ELSE 'RTF-' || p_year::text || '-' || lpad(p_number::text, greatest(4, length(p_number::text)), '0') END
  $$;

-- One page of returns. Filters (OR-ed): draft, posted, cancelled. Search: supplier, number, receipt.
-- groupBy: supplier | status. Sort: date, number, supplier, status. receiptId: that receipt's returns only.
CREATE FUNCTION app.supplier_returns_list(p_filters text[], p_group_by text, p_search_field text, p_search text,
                                          p_sort text, p_dir text, p_offset integer, p_limit integer,
                                          p_has_group boolean, p_group_value text, p_receipt_id uuid)
  RETURNS TABLE (total integer, totals json, list json, groups json)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('purchases.view');
    RETURN QUERY
    WITH base AS (
      SELECT r.id, r.number, r.year, r.status, r.return_date, r.receipt_id, rc.year AS rc_year, rc.number AS rc_number,
             r.supplier_id, sp.name AS supplier_name, r.location_id, lo.name AS location_name, r.created_at,
             (SELECT count(*)::int FROM public.supplier_return_lines l WHERE l.supplier_return_id = r.id) AS line_count
        FROM public.supplier_returns r
        JOIN public.receipts rc ON rc.company_id = r.company_id AND rc.id = r.receipt_id
        JOIN public.suppliers sp ON sp.company_id = r.company_id AND sp.id = r.supplier_id
        JOIN public.locations lo ON lo.company_id = r.company_id AND lo.id = r.location_id
       WHERE r.company_id = app.current_company_id()
         AND (p_receipt_id IS NULL OR r.receipt_id = p_receipt_id)
         AND (cardinality(coalesce(p_filters, '{}')) = 0 OR r.status = ANY (p_filters))
         AND (p_search_field IS NULL
              OR (p_search_field = 'supplier' AND strpos(lower(sp.name), lower(p_search)) > 0)
              OR (p_search_field = 'number' AND (
                    (p_search ~ '^[0-9]{1,9}$' AND r.number = p_search::integer)
                    OR upper(btrim(p_search)) = app._sr_display_number(r.year, r.number)
                    OR btrim(p_search) = r.year::text || '-' || r.number::text))
              OR (p_search_field = 'receipt' AND (
                    (p_search ~ '^[0-9]{1,9}$' AND rc.number = p_search::integer)
                    OR upper(btrim(p_search)) = app._doc_display_number('receipt', rc.year, rc.number))))
         AND (NOT p_has_group
              OR (p_group_by = 'supplier' AND r.supplier_id::text IS NOT DISTINCT FROM p_group_value)
              OR (p_group_by = 'status' AND r.status IS NOT DISTINCT FROM p_group_value))
    ),
    ranked AS (
      SELECT b.*, row_number() OVER (ORDER BY
               CASE WHEN p_sort = 'date' AND p_dir = 'asc' THEN b.return_date END ASC,
               CASE WHEN p_sort = 'date' AND p_dir = 'desc' THEN b.return_date END DESC,
               CASE WHEN p_sort = 'number' AND p_dir = 'asc' THEN b.year * 1000000000::bigint + b.number END ASC NULLS LAST,
               CASE WHEN p_sort = 'number' AND p_dir = 'desc' THEN b.year * 1000000000::bigint + b.number END DESC NULLS LAST,
               CASE WHEN p_sort = 'supplier' AND p_dir = 'asc' THEN lower(b.supplier_name) END ASC,
               CASE WHEN p_sort = 'supplier' AND p_dir = 'desc' THEN lower(b.supplier_name) END DESC,
               CASE WHEN p_sort = 'status' AND p_dir = 'asc' THEN b.status END ASC,
               CASE WHEN p_sort = 'status' AND p_dir = 'desc' THEN b.status END DESC,
               b.created_at DESC, b.id) AS rn
        FROM base b
    )
    SELECT (SELECT count(*)::int FROM base),
           (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM base),
           (SELECT json_agg(json_build_object(
                     'id', r.id, 'number', r.number, 'year', r.year, 'displayNumber', app._sr_display_number(r.year, r.number),
                     'status', r.status, 'returnDate', r.return_date, 'receiptId', r.receipt_id,
                     'receiptDisplayNumber', app._doc_display_number('receipt', r.rc_year, r.rc_number),
                     'supplierId', r.supplier_id, 'supplierName', r.supplier_name,
                     'locationId', r.location_id, 'locationName', r.location_name, 'lineCount', r.line_count) ORDER BY r.rn)
              FROM ranked r WHERE r.rn > p_offset AND r.rn <= p_offset + p_limit),
           (SELECT json_agg(json_build_object('key', g.key, 'label', g.label, 'count', g.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                            ORDER BY g.label, g.key)
              FROM (SELECT CASE p_group_by WHEN 'supplier' THEN b.supplier_id::text ELSE b.status END AS key,
                           CASE p_group_by WHEN 'supplier' THEN b.supplier_name ELSE b.status END AS label,
                           count(*)::int AS n
                      FROM base b WHERE p_group_by IS NOT NULL AND NOT p_has_group GROUP BY 1, 2) g);
  END
  $$;

-- What is left to send back on each item line of a posted receipt (null: not found / not visible / not posted).
CREATE FUNCTION app.supplier_return_remaining(p_receipt_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    r public.receipts;
  BEGIN
    PERFORM app.require_permission('purchases.view');
    c := app.current_company_id();
    SELECT * INTO r FROM public.receipts x WHERE x.company_id = c AND x.id = p_receipt_id;
    IF NOT FOUND OR NOT app.can_see_stock_location(r.location_id) OR r.status <> 'posted' THEN
      RETURN NULL;
    END IF;
    RETURN coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'receiptLineId', q.id, 'position', q.position, 'itemId', q.item_id, 'itemCode', q.code, 'itemName', q.name,
               'unitCode', q.unit_code, 'tracksBatches', q.tracks_batches,
               'batchId', q.batch_id, 'batchNumber', q.batch_number, 'expiryDate', q.expiry_date,
               'receivedQtyBase', q.received::text, 'returnedQtyBase', q.returned::text,
               'remainingQtyBase', greatest(q.received - q.returned, 0)::numeric(14,3)::text) ORDER BY q.position)
        FROM (SELECT rl.id, rl.position, rl.item_id, i.code, i.name, u.code AS unit_code, i.tracks_batches,
                     rl.batch_id, b.batch_number, b.expiry_date,
                     m.qty_base AS received, app._receipt_line_returned(rl.id, NULL) AS returned
                FROM public.receipt_lines rl
                JOIN public.stock_movements m ON m.id = rl.stock_movement_id
                JOIN public.items i ON i.company_id = rl.company_id AND i.id = rl.item_id
                JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
                LEFT JOIN public.batches b ON b.company_id = rl.company_id AND b.id = rl.batch_id
               WHERE rl.company_id = c AND rl.receipt_id = r.id) q), '[]'::jsonb);
  END
  $$;

-- One return with its lines (null: not found / not visible).
CREATE FUNCTION app.supplier_return_get(p_return_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('purchases.view');
    RETURN (
      SELECT jsonb_build_object(
               'id', r.id, 'number', r.number, 'year', r.year, 'displayNumber', app._sr_display_number(r.year, r.number),
               'status', r.status, 'returnDate', r.return_date, 'note', r.note,
               'receiptId', r.receipt_id, 'receiptDisplayNumber', app._doc_display_number('receipt', rc.year, rc.number),
               'supplierId', r.supplier_id, 'supplierName', sp.name, 'locationId', r.location_id, 'locationName', lo.name,
               'createdAt', r.created_at, 'postedAt', r.posted_at, 'cancelledAt', r.cancelled_at, 'cancelReason', r.cancel_reason,
               'creditNoteLinked', EXISTS (SELECT 1 FROM public.supplier_invoice_lines il
                                             JOIN public.supplier_return_lines x ON x.company_id = il.company_id AND x.id = il.supplier_return_line_id
                                            WHERE x.supplier_return_id = r.id),
               'lines', coalesce((
                 SELECT jsonb_agg(jsonb_build_object(
                          'id', l.id, 'position', l.position, 'receiptLineId', l.receipt_line_id,
                          'itemId', l.item_id, 'itemCode', i.code, 'itemName', i.name, 'unitCode', u.code,
                          'batchId', l.batch_id, 'batchNumber', b.batch_number, 'expiryDate', b.expiry_date,
                          'qtyBase', l.qty_base::text, 'movementId', l.movement_id) ORDER BY l.position)
                   FROM public.supplier_return_lines l
                   JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
                   JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
                   LEFT JOIN public.batches b ON b.company_id = l.company_id AND b.id = l.batch_id
                  WHERE l.company_id = r.company_id AND l.supplier_return_id = r.id), '[]'::jsonb))
        FROM public.supplier_returns r
        JOIN public.receipts rc ON rc.company_id = r.company_id AND rc.id = r.receipt_id
        JOIN public.suppliers sp ON sp.company_id = r.company_id AND sp.id = r.supplier_id
        JOIN public.locations lo ON lo.company_id = r.company_id AND lo.id = r.location_id
       WHERE r.company_id = app.current_company_id() AND r.id = p_return_id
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
    'app._sr_original_line(uuid,uuid)',
    'app._sr_line_credited(uuid,uuid)',
    'app._receipt_line_returned(uuid,uuid)',
    'app._receipt_line_received(uuid)',
    'app._sr_receipt(uuid)',
    'app._sr_location(uuid)',
    'app._sr_write_lines(uuid,uuid,jsonb)',
    'app._sr_link_check(public.supplier_invoices,public.supplier_invoice_lines,uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app._sr_display_number(integer,integer)',
    'app.supplier_return_create_once(uuid,uuid,uuid,jsonb,text)',
    'app.supplier_return_update(uuid,uuid,jsonb,text)',
    'app.supplier_return_post_once(uuid,uuid)',
    'app.supplier_return_cancel_once(uuid,uuid,text)',
    'app.supplier_return_link_credit_note(uuid,jsonb)',
    'app.supplier_returns_list(text[],text,text,text,text,text,integer,integer,boolean,text,uuid)',
    'app.supplier_return_remaining(uuid)',
    'app.supplier_return_get(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;

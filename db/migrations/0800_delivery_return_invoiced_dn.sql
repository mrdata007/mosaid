-- 0800 (Issue #93): Refuse posting a bon de retour against any delivery note line already on a live invoice.
--
-- Cause: app.post_delivery_return (0168_delivery_returns.sql:626) only called app._dn_line_invoiced(dl.id)
-- when dl.sales_order_line_id IS NULL. When a sales order line had multiple posted delivery notes (e.g.
-- DN-1 already invoiced, DN-2 un-invoiced), the order-line total check allowed posting a return on DN-1,
-- which deadlocked invoicing DN-2 (over_invoiced) and allowed double stock return if a credit note was
-- also posted against DN-1's invoice.
--
-- Fix: Restate app.post_delivery_return verbatim from 0168_delivery_returns.sql:626, removing the
-- `AND dl.sales_order_line_id IS NULL` filter so app._dn_line_invoiced(dl.id) is checked unconditionally
-- for every return line (keeping the order-line invoice/delivered check for manually partially-invoiced
-- order lines where invoice_lines.delivery_note_line_id IS NULL).

CREATE OR REPLACE FUNCTION app.post_delivery_return(p_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    r public.delivery_returns%ROWTYPE;
    d public.delivery_notes%ROWTYPE;
    l record;
    b record;
    v_damaged uuid;
    v_loc uuid;
    v_project uuid;
    v_left numeric(14,3);
    v_take numeric(14,3);
    v_avail numeric(14,3);
    v_year integer;
    v_number integer;
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    SELECT * INTO r FROM public.delivery_returns x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    SELECT * INTO d FROM public.delivery_notes x WHERE x.company_id = v_company AND x.id = r.delivery_note_id FOR NO KEY UPDATE;
    IF d.status <> 'posted' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.delivery_return_lines x WHERE x.company_id = v_company AND x.delivery_return_id = r.id) THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF r.return_date > app.today() OR r.return_date < d.delivery_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    PERFORM 1 FROM public.sales_order_lines ol
     WHERE ol.company_id = v_company
       AND ol.id IN (SELECT dl.sales_order_line_id
                       FROM public.delivery_return_lines rl
                       JOIN public.delivery_note_lines dl ON dl.company_id = rl.company_id AND dl.id = rl.delivery_note_line_id
                      WHERE rl.company_id = v_company AND rl.delivery_return_id = r.id)
     ORDER BY ol.id FOR NO KEY UPDATE;

    IF EXISTS (SELECT 1
                 FROM (SELECT rl.delivery_note_line_id AS dnl, sum(rl.qty_base) AS q
                         FROM public.delivery_return_lines rl
                        WHERE rl.company_id = v_company AND rl.delivery_return_id = r.id
                        GROUP BY rl.delivery_note_line_id) t
                 JOIN public.delivery_note_lines dl ON dl.company_id = v_company AND dl.id = t.dnl
                WHERE t.q + app._dn_line_returned(dl.id) > dl.qty_base) THEN
      RAISE EXCEPTION 'over_returned';
    END IF;
    FOR l IN
      SELECT dl.sales_order_line_id AS ol, sum(rl.qty_base) AS q
        FROM public.delivery_return_lines rl
        JOIN public.delivery_note_lines dl ON dl.company_id = rl.company_id AND dl.id = rl.delivery_note_line_id
       WHERE rl.company_id = v_company AND rl.delivery_return_id = r.id AND dl.sales_order_line_id IS NOT NULL
       GROUP BY dl.sales_order_line_id
    LOOP
      IF l.q + app._order_line_returned(l.ol) + app._order_line_on_documents(l.ol, 'credit_note', false)
         > app._order_line_delivered(l.ol) THEN
        RAISE EXCEPTION 'over_returned';
      END IF;
      IF app._order_line_on_documents(l.ol, 'invoice', false) > app._order_line_delivered(l.ol) - app._order_line_returned(l.ol) - l.q THEN
        RAISE EXCEPTION 'return_invoiced';
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1
                 FROM public.delivery_return_lines rl
                 JOIN public.delivery_note_lines dl ON dl.company_id = rl.company_id AND dl.id = rl.delivery_note_line_id
                WHERE rl.company_id = v_company AND rl.delivery_return_id = r.id
                  AND app._dn_line_invoiced(dl.id)) THEN
      RAISE EXCEPTION 'return_invoiced';
    END IF;

    IF EXISTS (SELECT 1 FROM public.delivery_return_lines x
                WHERE x.company_id = v_company AND x.delivery_return_id = r.id AND x.return_to = 'damaged') THEN
      SELECT x.id INTO v_damaged FROM public.locations x WHERE x.company_id = v_company AND x.kind = 'damaged' AND x.active
       ORDER BY x.created_at LIMIT 1;
      IF v_damaged IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;

    v_year := extract(year FROM r.return_date)::integer;
    v_number := app.next_document_number(v_company, 'delivery_return', v_year);

    FOR l IN
      SELECT rl.*, it.tracks_batches
        FROM public.delivery_return_lines rl
        JOIN public.items it ON it.company_id = rl.company_id AND it.id = rl.item_id
       WHERE rl.company_id = v_company AND rl.delivery_return_id = r.id
       ORDER BY rl.position
    LOOP
      v_loc := CASE l.return_to WHEN 'stock' THEN r.location_id ELSE v_damaged END;
      v_project := CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE d.project_id END;
      IF NOT l.tracks_batches THEN
        PERFORM app._post_stock_movement(l.item_id, v_loc, NULL, 'customer_return', l.qty_base, NULL,
                                         'delivery_return_line', l.id, v_project, now(), 0);
        CONTINUE;
      END IF;
      v_left := l.qty_base;
      FOR b IN
        SELECT m.batch_id, -sum(m.qty_base) AS out_q
          FROM public.stock_movements m
         WHERE m.company_id = v_company AND m.source_type = 'delivery_note_line' AND m.source_id = l.delivery_note_line_id
           AND m.movement_type = 'delivery' AND (l.batch_id IS NULL OR m.batch_id = l.batch_id)
         GROUP BY m.batch_id
         ORDER BY min(m.seq)
      LOOP
        EXIT WHEN v_left <= 0;
        SELECT b.out_q - coalesce(sum(m.qty_base), 0) INTO v_avail
          FROM public.stock_movements m
          JOIN public.delivery_return_lines x ON x.company_id = m.company_id AND x.id = m.source_id
         WHERE m.company_id = v_company AND m.source_type = 'delivery_return_line' AND m.movement_type = 'customer_return'
           AND x.delivery_note_line_id = l.delivery_note_line_id AND m.batch_id = b.batch_id;
        v_take := least(v_left, v_avail);
        IF v_take > 0 THEN
          PERFORM app._post_stock_movement(l.item_id, v_loc, b.batch_id, 'customer_return', v_take, NULL,
                                           'delivery_return_line', l.id, v_project, now(), 0);
          v_left := v_left - v_take;
        END IF;
      END LOOP;
      IF v_left > 0 THEN
        RAISE EXCEPTION 'over_returned';
      END IF;
    END LOOP;

    UPDATE public.delivery_returns
       SET status = 'posted', number = v_number, year = v_year, posted_by = app.current_user_id(), posted_at = now()
     WHERE id = r.id;
    RETURN v_number;
  END
  $$;

ALTER FUNCTION app.post_delivery_return(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.post_delivery_return(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_delivery_return(uuid) TO app_user;

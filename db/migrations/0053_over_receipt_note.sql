-- 0053: receiving more than ordered is allowed, never silent (Fable ruling 2026-11-18, Sonnet M1, option b).
-- No refusal and no price change: the extra quantity enters at the order line's own unit price
-- (0025 pro rata: round(line total x qty_base / ordered qty_base)), so the average cost is not distorted.
--
-- app.receipt_over_qty(receipt line) -> numeric or NULL: for a line tied to an order line,
--   (quantity on POSTED receipts of that order line, this receipt left out) + this line - ordered,
--   when above zero; 0 when not; NULL when the line has no order line or no quantity. Figures from
--   app.po_remaining (purchases.view, which also guards this function).
-- app.post_receipt_once (0052) now also writes ONE note in the receipt's history when a posted line is
--   over: "Reçu au-delà de la commande : <code> +<excess> (commandé <ordered>)", one line per item,
--   authored by the poster (written by the function: no chatter.post needed). Replays write nothing
--   (the event returns first). Receipts posted through a vendor bill (app.confirm_supplier_invoice)
--   do not get the note: that path has no screen yet.

CREATE FUNCTION app.receipt_over_qty(p_receipt_line_id uuid) RETURNS numeric
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    l record;
    v_received numeric;
    v_ordered numeric;
  BEGIN
    PERFORM app.require_permission('purchases.view');
    c := app.current_company_id();
    SELECT rl.qty_base, rl.po_line_id, r.status, pl.purchase_order_id INTO l
      FROM public.receipt_lines rl
      JOIN public.receipts r ON r.company_id = rl.company_id AND r.id = rl.receipt_id
      LEFT JOIN public.purchase_order_lines pl ON pl.company_id = rl.company_id AND pl.id = rl.po_line_id
     WHERE rl.company_id = c AND rl.id = p_receipt_line_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF l.po_line_id IS NULL OR l.qty_base IS NULL OR l.purchase_order_id IS NULL THEN
      RETURN NULL;
    END IF;
    SELECT x.received_qty_base, x.ordered_qty_base INTO v_received, v_ordered
      FROM app.po_remaining(l.purchase_order_id) x WHERE x.po_line_id = l.po_line_id;
    -- po_remaining counts posted receipts: take this line out when its receipt is posted.
    IF l.status = 'posted' THEN
      v_received := v_received - l.qty_base;
    END IF;
    RETURN greatest(v_received + l.qty_base - v_ordered, 0)::numeric(14,3);
  END
  $$;

CREATE OR REPLACE FUNCTION app.post_receipt_once(p_event uuid, p_receipt_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    n integer;
    v_body text;
  BEGIN
    PERFORM app.require_permission('purchases.post');
    h := md5(jsonb_build_array(p_receipt_id)::text);
    v := app._event_begin(p_event, 'receipt_post', h);
    IF v IS NOT NULL THEN
      SELECT r.number INTO n FROM public.receipts r WHERE r.company_id = app.current_company_id() AND r.id = v;
      RETURN n;
    END IF;
    n := app.post_receipt(p_receipt_id);
    SELECT string_agg(format('%s +%s (commandé %s)', i.code, rtrim(rtrim(o.over::text, '0'), '.'),
                             rtrim(rtrim(pl.qty_base::text, '0'), '.')), ', ' ORDER BY rl.position)
      INTO v_body
      FROM public.receipt_lines rl
      JOIN public.items i ON i.company_id = rl.company_id AND i.id = rl.item_id
      JOIN public.purchase_order_lines pl ON pl.company_id = rl.company_id AND pl.id = rl.po_line_id
      CROSS JOIN LATERAL (SELECT app.receipt_over_qty(rl.id) AS over) o
     WHERE rl.company_id = app.current_company_id() AND rl.receipt_id = p_receipt_id AND o.over > 0;
    IF v_body IS NOT NULL THEN
      INSERT INTO public.record_notes (company_id, record_type, record_id, kind, author_user_id, body)
      VALUES (app.current_company_id(), 'receipt', p_receipt_id, 'note', app.current_user_id(),
              left('Reçu au-delà de la commande : ' || v_body, 4000));
    END IF;
    PERFORM app._event_end(p_event, 'receipt_post', h, p_receipt_id);
    RETURN n;
  END
  $$;

ALTER FUNCTION app.receipt_over_qty(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.receipt_over_qty(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.receipt_over_qty(uuid) TO app_user;

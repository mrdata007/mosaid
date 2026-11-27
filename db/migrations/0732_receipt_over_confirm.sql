-- 0732: GA-03 (trade swarm 2026-11-26, Grossiste Atlas: 999 received on 60 ordered was accepted silently, the order
-- showed -939 left). Spec specs/w3a-money-2026-11-27.md section 2 + addendum (numbers 0732-0734).
-- Rule (lead): no hard block, no tolerance setting. Any quantity above what is still open on the order line
-- (ordered - receipts already POSTED, in base units) needs an explicit yes. Enforced here, asked on the screen.
--
-- app.post_receipt_once(event, receipt, p_confirm_over boolean) (new overload) = the 0053 body (latest, no later
--   redefinition) plus ONE check, after app._event_begin returned NULL (not a replay) and before app.post_receipt:
--   while the receipt is a draft and p_confirm_over is not true, an order line whose quantity on this receipt
--   (all its lines on that order line, base units) + the quantity on posted receipts of that order line (this
--   receipt left out) is above the ordered quantity -> RAISE 'over_receipt_unconfirmed' (HTTP 409). A raise rolls
--   the whole call back (event row included): nothing posted, no stock, no event; the retry with the yes is the
--   one event. The event hash stays md5([receipt id]) (the yes is not part of the content: the same id may come
--   back with it). A line without an order line never needs the yes. Same right as before (purchases.post); the
--   0053 history note "Reçu au-delà de la commande" is still written after posting; a replay writes nothing.
--   The order lines involved are locked (FOR NO KEY UPDATE, ids in order) before the check, so two receipts posted
--   at the same moment on the same order line are judged one after the other (the second sees the first posted);
--   NO KEY UPDATE leaves the draft lines' foreign-key checks (KEY SHARE) free.
--   A receipt that is not a draft skips the check: app._post_receipt answers already_decided as before.
-- app.post_receipt_once(event, receipt) (0053) restated as a call of the new one with false: an older client is
--   refused cleanly (over_receipt_unconfirmed) and can never over-receive silently.
-- Not touched: app._post_receipt (0561), app.post_receipt (0025), app.receipt_over_qty (0053), app.po_remaining
--   (0025: the clamp at 0 is the registry's read). app.confirm_supplier_invoice (0593, latest): the receipt it
--   writes for a bill has no purchase_order_id and its lines no po_line_id (checked), so nothing to note there.

CREATE FUNCTION app.post_receipt_once(p_event uuid, p_receipt_id uuid, p_confirm_over boolean) RETURNS integer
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
    -- 0732 (GA-03): more than what is still open on an order line needs the yes.
    IF NOT coalesce(p_confirm_over, false)
       AND EXISTS (SELECT 1 FROM public.receipts r
                    WHERE r.company_id = app.current_company_id() AND r.id = p_receipt_id AND r.status = 'draft') THEN
      PERFORM 1 FROM public.purchase_order_lines pl
       WHERE pl.company_id = app.current_company_id()
         AND pl.id IN (SELECT rl.po_line_id FROM public.receipt_lines rl
                        WHERE rl.company_id = app.current_company_id() AND rl.receipt_id = p_receipt_id AND rl.po_line_id IS NOT NULL)
       ORDER BY pl.id FOR NO KEY UPDATE;
      IF EXISTS (
        SELECT 1
          FROM public.receipt_lines rl
          JOIN public.purchase_order_lines pl ON pl.company_id = rl.company_id AND pl.id = rl.po_line_id
         WHERE rl.company_id = app.current_company_id() AND rl.receipt_id = p_receipt_id AND rl.qty_base IS NOT NULL
         GROUP BY pl.id, pl.qty_base
        HAVING sum(rl.qty_base)
               + coalesce((SELECT sum(x.qty_base)
                             FROM public.receipt_lines x
                             JOIN public.receipts xr ON xr.company_id = x.company_id AND xr.id = x.receipt_id
                            WHERE x.company_id = app.current_company_id() AND x.po_line_id = pl.id
                              AND xr.status = 'posted' AND xr.id <> p_receipt_id), 0)
               > pl.qty_base) THEN
        RAISE EXCEPTION 'over_receipt_unconfirmed';
      END IF;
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

CREATE OR REPLACE FUNCTION app.post_receipt_once(p_event uuid, p_receipt_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('purchases.post');
    -- 0732: no yes given: an over-receipt is refused (over_receipt_unconfirmed).
    RETURN app.post_receipt_once(p_event, p_receipt_id, false);
  END
  $$;

ALTER FUNCTION app.post_receipt_once(uuid, uuid, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.post_receipt_once(uuid, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_receipt_once(uuid, uuid, boolean) TO app_user;

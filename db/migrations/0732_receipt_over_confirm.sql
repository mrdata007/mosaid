-- 0732: GA-03 (trade swarm 2026-11-26, Grossiste Atlas: 999 received on 60 ordered was accepted silently, the order
-- showed -939 left). Spec specs/w3a-money-2026-11-27.md section 2 + addendum (numbers 0732-0734).
-- Rule (lead): no hard block, no tolerance setting. Any quantity above what is still open on the order line
-- (ordered - receipts already POSTED, in base units) needs an explicit yes. Enforced here, asked on the screen.
-- (Lead: the extra quantity is billable at the order line's price, as 0053 decided: intended.)
--
-- app._receipt_line_base_qty(item, unit, qty) (internal): the line's base quantity computed with app.to_base_qty, never
--   read from receipt_lines.qty_base (NULL on a draft typed before its unit had a conversion, stale if a conversion
--   changed since). NULL when it cannot be computed (no item / unit / quantity, no conversion): app._post_receipt
--   refuses such a line itself (its pass 1 calls app.to_base_qty).
-- app._receipt_po_lines(receipt) (internal): one row per ORDER LINE of the receipt: ordered, already received on the
--   other POSTED receipts of that order line, on this receipt (all its lines on that order line: two lots of 40 =
--   80), over = max(this + other posted - ordered, 0), and the first position. A posted receipt counts what it posted
--   (qty_base); a draft, the computed base quantity. The one sum used by the check, the history note and receipts.get.
-- app.receipt_po_lines(receipt): the same rows for receipts.get (purchases.view).
-- app.post_receipt_once(event, receipt, p_confirm_over boolean) (new overload) = the 0053 body (latest, no later
--   redefinition) plus, after app._event_begin returned NULL (not a replay) and before app.post_receipt:
--   1. the receipt row FOR UPDATE, then its order lines FOR NO KEY UPDATE (ids in order), on every post: lock order
--      receipt -> order lines -> what app._post_receipt takes next. A second post of the same draft waits, then
--      finds it posted (already_decided); two receipts on one order line are judged one after the other.
--      NO KEY UPDATE leaves the draft lines' foreign-key checks (KEY SHARE) free.
--   2. a draft without the yes with an order line over (app._receipt_po_lines) -> RAISE 'over_receipt_unconfirmed'
--      (HTTP 409). The raise rolls the whole call back (event row included): nothing posted, no stock, no event;
--      the retry with the yes is the one event (hash stays md5([receipt id]): the yes is not part of the content).
--   The history note "Reçu au-delà de la commande" (0053) is now one entry per order line ("WOOD +20 (commandé 60)",
--   two lots of 40 on 60 = +20 once). A replay writes nothing. A line without an order line never needs the yes.
-- app.post_receipt_once(event, receipt) (0053) restated as a call of the new one with false: an older client is
--   refused cleanly (over_receipt_unconfirmed) and can never over-receive silently.
-- Not touched: app._post_receipt (0561), app.post_receipt (0025), app.receipt_over_qty (0053, no longer read by the
--   API), app.po_remaining (0025: the clamp at 0 is the registry's read). app.confirm_supplier_invoice (0593, latest):
--   the receipt it writes for a bill has no purchase_order_id and its lines no po_line_id (checked): nothing to note.

CREATE FUNCTION app._receipt_line_base_qty(p_item_id uuid, p_unit_id uuid, p_qty numeric) RETURNS numeric
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_item_id IS NULL OR p_unit_id IS NULL OR p_qty IS NULL OR p_qty <= 0 THEN
      RETURN NULL;
    END IF;
    RETURN app.to_base_qty(p_item_id, p_unit_id, p_qty);
  EXCEPTION WHEN raise_exception THEN
    -- no_conversion: the line cannot be posted as it is (app._post_receipt says so)
    RETURN NULL;
  END
  $$;

CREATE FUNCTION app._receipt_po_lines(p_receipt_id uuid)
  RETURNS TABLE (po_line_id uuid, item_id uuid, first_position integer, ordered_qty_base numeric, received_qty_base numeric,
                 receipt_qty_base numeric, over_qty_base numeric)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH mine AS (
      SELECT rl.po_line_id, rl.position,
             CASE WHEN r.status = 'posted' THEN rl.qty_base
                  ELSE app._receipt_line_base_qty(rl.item_id, rl.unit_id, rl.qty) END AS base
        FROM public.receipt_lines rl
        JOIN public.receipts r ON r.company_id = rl.company_id AND r.id = rl.receipt_id
       WHERE rl.company_id = app.current_company_id() AND rl.receipt_id = p_receipt_id AND rl.po_line_id IS NOT NULL
    ),
    g AS (
      SELECT m.po_line_id, min(m.position)::integer AS first_position, coalesce(sum(m.base), 0) AS here
        FROM mine m GROUP BY m.po_line_id
    )
    SELECT pl.id, pl.item_id, g.first_position, pl.qty_base::numeric, o.qty::numeric(14,3)::numeric, g.here::numeric(14,3)::numeric,
           greatest(g.here + o.qty - pl.qty_base, 0)::numeric(14,3)::numeric
      FROM g
      JOIN public.purchase_order_lines pl ON pl.company_id = app.current_company_id() AND pl.id = g.po_line_id
      CROSS JOIN LATERAL (
        SELECT coalesce(sum(x.qty_base), 0) AS qty
          FROM public.receipt_lines x
          JOIN public.receipts xr ON xr.company_id = x.company_id AND xr.id = x.receipt_id
         WHERE x.company_id = app.current_company_id() AND x.po_line_id = pl.id
           AND xr.status = 'posted' AND xr.id <> p_receipt_id
      ) o
  $$;

CREATE FUNCTION app.receipt_po_lines(p_receipt_id uuid)
  RETURNS TABLE (po_line_id uuid, item_id uuid, first_position integer, ordered_qty_base numeric, received_qty_base numeric,
                 receipt_qty_base numeric, over_qty_base numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('purchases.view');
    RETURN QUERY SELECT * FROM app._receipt_po_lines(p_receipt_id);
  END
  $$;

CREATE FUNCTION app.post_receipt_once(p_event uuid, p_receipt_id uuid, p_confirm_over boolean) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    n integer;
    v_body text;
    v_status app.receipt_status;
  BEGIN
    PERFORM app.require_permission('purchases.post');
    h := md5(jsonb_build_array(p_receipt_id)::text);
    v := app._event_begin(p_event, 'receipt_post', h);
    IF v IS NOT NULL THEN
      SELECT r.number INTO n FROM public.receipts r WHERE r.company_id = app.current_company_id() AND r.id = v;
      RETURN n;
    END IF;
    -- 0732 (GA-03): locks (receipt -> its order lines), then more than what is still open needs the yes.
    SELECT r.status INTO v_status FROM public.receipts r
     WHERE r.company_id = app.current_company_id() AND r.id = p_receipt_id FOR UPDATE;
    IF FOUND THEN
      PERFORM 1 FROM public.purchase_order_lines pl
       WHERE pl.company_id = app.current_company_id()
         AND pl.id IN (SELECT rl.po_line_id FROM public.receipt_lines rl
                        WHERE rl.company_id = app.current_company_id() AND rl.receipt_id = p_receipt_id AND rl.po_line_id IS NOT NULL)
       ORDER BY pl.id FOR NO KEY UPDATE;
      IF v_status = 'draft' AND NOT coalesce(p_confirm_over, false)
         AND EXISTS (SELECT 1 FROM app._receipt_po_lines(p_receipt_id) o WHERE o.over_qty_base > 0) THEN
        RAISE EXCEPTION 'over_receipt_unconfirmed';
      END IF;
    END IF;
    n := app.post_receipt(p_receipt_id);
    SELECT string_agg(format('%s +%s (commandé %s)', i.code, rtrim(rtrim(o.over_qty_base::text, '0'), '.'),
                             rtrim(rtrim(o.ordered_qty_base::text, '0'), '.')), ', ' ORDER BY o.first_position)
      INTO v_body
      FROM app._receipt_po_lines(p_receipt_id) o
      JOIN public.items i ON i.company_id = app.current_company_id() AND i.id = o.item_id
     WHERE o.over_qty_base > 0;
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

ALTER FUNCTION app._receipt_line_base_qty(uuid, uuid, numeric) OWNER TO app_owner;
ALTER FUNCTION app._receipt_po_lines(uuid) OWNER TO app_owner;
ALTER FUNCTION app.receipt_po_lines(uuid) OWNER TO app_owner;
ALTER FUNCTION app.post_receipt_once(uuid, uuid, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._receipt_line_base_qty(uuid, uuid, numeric) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._receipt_po_lines(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.receipt_po_lines(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.post_receipt_once(uuid, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.receipt_po_lines(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.post_receipt_once(uuid, uuid, boolean) TO app_user;

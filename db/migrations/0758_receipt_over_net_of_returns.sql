-- 0758 (N2): a replacement receipt after a supplier return must not ask the over-receipt question (0732).
-- Cause: app._receipt_po_lines counted every POSTED receipt line of the order line as received, so 60 ordered,
-- 60 received, 20 sent back (supplier return, 0592) and 20 re-received looked like 80 on 60 ordered: +20 over.
-- Rule (lead): open = ordered - (received - returned). Per posted receipt line of that order line the received
-- quantity is its qty_base minus app._receipt_line_returned (posted supplier returns + confirmed credit-note
-- returns, 0592), never below 0. Same signature, same columns: CREATE OR REPLACE keeps owner and grants; the
-- check in app.post_receipt_once, the history note and app.receipt_po_lines (receipts.get) all read this one body.
-- A genuine over-receipt (more than ordered after netting) still needs the yes.

CREATE OR REPLACE FUNCTION app._receipt_po_lines(p_receipt_id uuid)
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
        -- 0758: received on the other posted receipts, net of what was sent back (per receipt line, never below 0)
        SELECT coalesce(sum(greatest(x.qty_base - app._receipt_line_returned(x.id, NULL), 0)), 0) AS qty
          FROM public.receipt_lines x
          JOIN public.receipts xr ON xr.company_id = x.company_id AND xr.id = x.receipt_id
         WHERE x.company_id = app.current_company_id() AND x.po_line_id = pl.id
           AND xr.status = 'posted' AND xr.id <> p_receipt_id
      ) o
  $$;

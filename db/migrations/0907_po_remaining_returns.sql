-- 0907 (#96): a supplier return reopens the order line for a replacement receipt.
-- Policy (the only distinction the data has): a posted supplier return (0592) that no confirmed supplier credit
-- note credits back (app._receipt_line_credited, 0676) is goods owed again by the supplier: the quantity is
-- reopened. A return that a confirmed credit note covers stays closed (money, not goods).
--   reopened(receipt line) = max(returned - credited, 0)   (app._receipt_line_returned 0592, _receipt_line_credited 0676)
--   po_remaining.received_qty_base = received (posted receipts) - reopened;  remaining = ordered - that.
-- Intended anomaly (lead decision): ordered 60, billed 60, 20 returned (credit pending) -> 20 reopened; the replacement of
-- 20 is received; THEN a credit note for those 20 is confirmed -> the line shows 20 over ("Reçu en trop"): the user holds
-- 60 but pays for 40, the supplier both replaced and credited. Kept on purpose.
-- Also restated from 0758 (its highest body): app._receipt_po_lines, the over-receipt gate, with the same rule: what
-- the other posted receipts count as received is qty - max(returned - credited, 0) per receipt line (0758 netted all returns).
-- Restated from 0025 (its only definition): app.po_remaining. Same signature, columns, owner and grants.
-- Registry reads (receipt status / remainingQtyBase) apply the same rule in api/src/registry/purchasing.ts.

CREATE OR REPLACE FUNCTION app.po_remaining(p_po_id uuid)
  RETURNS TABLE (po_line_id uuid, item_id uuid, ordered_qty_base numeric, received_qty_base numeric, remaining_qty_base numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('purchases.view');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.purchase_orders p WHERE p.company_id = v_company AND p.id = p_po_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY
      SELECT pl.id, pl.item_id, pl.qty_base::numeric, (coalesce(r.qty, 0) - coalesce(r.reopened, 0))::numeric(14,3)::numeric,
             (pl.qty_base - (coalesce(r.qty, 0) - coalesce(r.reopened, 0)))::numeric(14,3)::numeric
        FROM public.purchase_order_lines pl
        LEFT JOIN LATERAL (
          SELECT sum(rl.qty_base) AS qty,
                 sum(greatest(app._receipt_line_returned(rl.id, NULL) - app._receipt_line_credited(rl.id), 0)) AS reopened
            FROM public.receipt_lines rl
            JOIN public.receipts rc ON rc.id = rl.receipt_id
           WHERE rl.company_id = v_company AND rl.po_line_id = pl.id AND rc.status = 'posted'
        ) r ON true
       WHERE pl.company_id = v_company AND pl.purchase_order_id = p_po_id
       ORDER BY pl.position;
  END
  $$;
ALTER FUNCTION app.po_remaining(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.po_remaining(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.po_remaining(uuid) TO app_user;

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
        -- 0907: received on the other posted receipts, minus what a return reopened (max(returned - credited, 0))
        SELECT coalesce(sum(x.qty_base - greatest(app._receipt_line_returned(x.id, NULL) - app._receipt_line_credited(x.id), 0)), 0) AS qty
          FROM public.receipt_lines x
          JOIN public.receipts xr ON xr.company_id = x.company_id AND xr.id = x.receipt_id
         WHERE x.company_id = app.current_company_id() AND x.po_line_id = pl.id
           AND xr.status = 'posted' AND xr.id <> p_receipt_id
      ) o
  $$;
ALTER FUNCTION app._receipt_po_lines(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._receipt_po_lines(uuid) FROM PUBLIC;

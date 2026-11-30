-- 0907 (#96): a supplier return reopens the order line for a replacement receipt.
-- Policy (the only distinction the data has): a posted supplier return (0592) that no confirmed supplier credit
-- note credits back (app._receipt_line_credited, 0676) is goods owed again by the supplier: the quantity is
-- reopened. A return that a confirmed credit note covers stays closed (money, not goods).
--   reopened(receipt line) = max(returned - credited, 0)   (app._receipt_line_returned 0592, _receipt_line_credited 0676)
--   po_remaining.received_qty_base = received (posted receipts) - reopened;  remaining = ordered - that.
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

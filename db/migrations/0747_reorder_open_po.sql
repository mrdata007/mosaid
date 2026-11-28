-- 0747: W3-D (GA-08) — Open confirmed purchase order quantities for Réassort (stock.reorder).
--
-- Counts remaining base quantities on confirmed open purchase orders (status = 'sent'):
--   per PO line: greatest(ordered_qty_base - posted_received_qty_base, 0)
--   summed per item_id.
-- Draft, closed, and cancelled POs are excluded; unposted draft receipts are not deducted;
-- over-received PO lines floor at 0 so they never reduce another open PO's incoming quantity.
-- SECURITY DEFINER so stock readers without purchases.view still see incoming quantities (no prices,
-- no suppliers), guarded by the same STOCK_READ_PERMS set as stock.reorder.

CREATE FUNCTION app.po_open_on_order()
  RETURNS TABLE (item_id uuid, on_order_qty_base numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    PERFORM app.require_any_permission(ARRAY[
      'stock.view_movements',
      'stock.post',
      'stock.correct',
      'catalog.edit',
      'sales.view',
      'sales.own',
      'purchases.view',
      'production.manage',
      'production.confirm',
      'sites.manage',
      'site_requests.draft'
    ]);
    RETURN QUERY
      SELECT pl.item_id,
             sum(greatest(pl.qty_base - coalesce(r.qty, 0), 0))::numeric(14,3)::numeric AS on_order_qty_base
        FROM public.purchase_order_lines pl
        JOIN public.purchase_orders po
          ON po.company_id = pl.company_id AND po.id = pl.purchase_order_id
        LEFT JOIN LATERAL (
          SELECT sum(rl.qty_base) AS qty
            FROM public.receipt_lines rl
            JOIN public.receipts rc ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id
           WHERE rl.company_id = pl.company_id
             AND rl.po_line_id = pl.id
             AND rc.status = 'posted'
        ) r ON true
       WHERE pl.company_id = v_company
         AND po.status = 'sent'
       GROUP BY pl.item_id
      HAVING sum(greatest(pl.qty_base - coalesce(r.qty, 0), 0)) > 0;
  END
  $$;

ALTER FUNCTION app.po_open_on_order() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.po_open_on_order() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.po_open_on_order() TO app_user;

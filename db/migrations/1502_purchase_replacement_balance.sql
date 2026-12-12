-- Shared net receipts for remaining, over-receipt and reorder. Floor the
-- replacement balance per receipt line, not across unrelated deliveries.
CREATE FUNCTION app._po_received_base(p_line uuid, p_except uuid) RETURNS numeric
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(sum(x.qty_base - greatest(app._receipt_line_returned(x.id, NULL)
                                              - app._receipt_line_credited(x.id), 0)), 0)
      FROM public.receipt_lines x JOIN public.receipts r ON r.company_id = x.company_id AND r.id = x.receipt_id
     WHERE x.company_id = app.current_company_id() AND x.po_line_id = p_line
       AND r.status = 'posted' AND r.id IS DISTINCT FROM p_except
  $$;
ALTER FUNCTION app._po_received_base(uuid,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._po_received_base(uuid,uuid) FROM PUBLIC, app_user;

CREATE OR REPLACE FUNCTION app.po_open_on_order()
 RETURNS TABLE(item_id uuid, on_order_qty_base numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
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
        CROSS JOIN LATERAL (SELECT app._po_received_base(pl.id, NULL) AS qty) r
       WHERE pl.company_id = v_company
         AND po.status = 'sent' AND pl.item_id IS NOT NULL
       GROUP BY pl.item_id
      HAVING sum(greatest(pl.qty_base - coalesce(r.qty, 0), 0)) > 0;
  END
  $$;

CREATE OR REPLACE FUNCTION app.po_remaining(p_po_id uuid)
 RETURNS TABLE(po_line_id uuid, item_id uuid, ordered_qty_base numeric, received_qty_base numeric, remaining_qty_base numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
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
      SELECT pl.id, pl.item_id, pl.qty_base::numeric, r.qty::numeric(14,3)::numeric,
             (pl.qty_base - r.qty)::numeric(14,3)::numeric
        FROM public.purchase_order_lines pl
        CROSS JOIN LATERAL (SELECT app._po_received_base(pl.id, NULL) AS qty) r
       WHERE pl.company_id = v_company AND pl.purchase_order_id = p_po_id AND pl.item_id IS NOT NULL
       ORDER BY pl.position;
  END
  $$;

CREATE OR REPLACE FUNCTION app._receipt_po_lines(p_receipt_id uuid)
 RETURNS TABLE(po_line_id uuid, item_id uuid, first_position integer, ordered_qty_base numeric, received_qty_base numeric, receipt_qty_base numeric, over_qty_base numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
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
      CROSS JOIN LATERAL (SELECT app._po_received_base(pl.id, p_receipt_id) AS qty) o
  $$;

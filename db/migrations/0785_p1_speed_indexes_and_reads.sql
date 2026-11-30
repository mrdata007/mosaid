-- 0785: P1 speed pass — targeted read indexes and equivalent set-based rewrites for
-- app.low_stock_items(), app.po_open_on_order(), and app._document_open_rows().
-- No permissions, RLS policies, or business logic changed.

-- Serves app.low_stock_items() and stock.reorder: active items with a minimum stock threshold ordered by code.
CREATE INDEX items_company_active_min_qty_idx
  ON public.items (company_id, code, id) INCLUDE (min_qty_base)
  WHERE active AND min_qty_base IS NOT NULL;

-- Serves accounting.dashboard (drafts) and app._document_open_rows('in', ...): invoices filtered by kind, status, date.
CREATE INDEX invoices_company_kind_status_date_idx
  ON public.invoices (company_id, kind, status, invoice_date);

-- Serves accounting.dashboard (toValidate) and app._document_open_rows('out', ...): supplier invoices by status, kind, date.
CREATE INDEX supplier_invoices_company_status_kind_date_idx
  ON public.supplier_invoices (company_id, status, kind, invoice_date);

-- Serves app.po_open_on_order(), purchase_orders.list, and purchase_orders.kpis: purchase orders by status and order date.
CREATE INDEX purchase_orders_company_status_date_idx
  ON public.purchase_orders (company_id, status, order_date);

-- Serves app.po_open_on_order(), purchase_orders.list, and purchase_orders.kpis: purchase order lines per company and order.
CREATE INDEX purchase_order_lines_company_po_idx
  ON public.purchase_order_lines (company_id, purchase_order_id);

-- Serves app.po_open_on_order(), purchase_orders.list, and purchase_orders.kpis: receipts filtered by company and status.
CREATE INDEX receipts_company_status_idx
  ON public.receipts (company_id, status);

-- Serves app._document_open_rows(): payments filtered by company, direction, and payment date.
CREATE INDEX payments_company_direction_paid_on_idx
  ON public.payments (company_id, direction, paid_on);

-- Restated from 0006_stock.sql: look up stock_levels per active-with-min item instead of scanning all stock_levels.
-- SECURITY INVOKER so items / stock_levels / locations RLS (including site-scoping) applies identically.
CREATE OR REPLACE FUNCTION app.low_stock_items() RETURNS TABLE (item_id uuid, qty_base numeric, min_qty_base numeric)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT i.id,
           s.qty_base,
           i.min_qty_base
      FROM public.items i
      CROSS JOIN LATERAL (
        SELECT coalesce(sum(l.qty_base) FILTER (WHERE loc.kind <> 'damaged'), 0)::numeric(14,3) AS qty_base
          FROM public.stock_levels l
          LEFT JOIN public.locations loc
            ON loc.company_id = l.company_id AND loc.id = l.location_id
         WHERE l.company_id = i.company_id
           AND l.item_id = i.id
      ) s
     WHERE i.company_id = app.current_company_id()
       AND i.active
       AND i.min_qty_base IS NOT NULL
       AND s.qty_base < i.min_qty_base
     ORDER BY i.code
  $$;
ALTER FUNCTION app.low_stock_items() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.low_stock_items() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.low_stock_items() TO app_user;

-- Restated from 0747_reorder_open_po.sql: materialize open sent PO lines first and aggregate posted receipts once.
CREATE OR REPLACE FUNCTION app.po_open_on_order()
  RETURNS TABLE (item_id uuid, on_order_qty_base numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    PERFORM app.require_any_permission(ARRAY[
      'stock.view_movements', 'stock.post', 'stock.correct', 'catalog.edit',
      'sales.view', 'sales.own', 'purchases.view', 'production.manage',
      'production.confirm', 'sites.manage', 'site_requests.draft'
    ]);
    RETURN QUERY
      WITH open_lines AS MATERIALIZED (
        SELECT pl.id, pl.item_id, pl.qty_base
          FROM public.purchase_orders po
          JOIN public.purchase_order_lines pl
            ON pl.company_id = po.company_id AND pl.purchase_order_id = po.id
         WHERE po.company_id = v_company
           AND po.status = 'sent'
      ),
      rcv AS (
        SELECT rl.po_line_id, sum(rl.qty_base) AS qty
          FROM public.receipt_lines rl
          JOIN public.receipts rc
            ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id
         WHERE rl.company_id = v_company
           AND rl.po_line_id IN (SELECT ol.id FROM open_lines ol)
           AND rc.status = 'posted'
         GROUP BY rl.po_line_id
      )
      SELECT ol.item_id,
             sum(greatest(ol.qty_base - coalesce(r.qty, 0), 0))::numeric(14,3)::numeric AS on_order_qty_base
        FROM open_lines ol
        LEFT JOIN rcv r ON r.po_line_id = ol.id
       GROUP BY ol.item_id
      HAVING sum(greatest(ol.qty_base - coalesce(r.qty, 0), 0)) > 0;
  END
  $$;
ALTER FUNCTION app.po_open_on_order() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.po_open_on_order() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.po_open_on_order() TO app_user;

-- Restated from 0328_locked_payment_settlement.sql: split al join by direction so payment_allocations_invoice_idx
-- and payment_allocations_sinv_idx are used instead of coalesce(a.invoice_id, a.supplier_invoice_id).
CREATE OR REPLACE FUNCTION app._document_open_rows(p_direction text, p_ids uuid[], p_as_of date)
  RETURNS TABLE (document_id uuid, partner_id uuid, due_date date, total_centimes bigint, credited_centimes bigint,
                 paid_centimes bigint, pending_centimes bigint, open_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH co AS (SELECT app.current_company_id() AS id),
    docs AS MATERIALIZED (
      SELECT i.id, i.customer_id AS partner, i.ttc_centimes AS ttc, coalesce(i.due_date, i.invoice_date) AS due
        FROM public.invoices i, co
       WHERE p_direction = 'in' AND i.company_id = co.id AND i.kind IN ('invoice', 'opening') AND i.status = 'posted'
         AND i.invoice_date <= p_as_of AND (p_ids IS NULL OR i.id IN (SELECT unnest(p_ids)))
      UNION ALL
      SELECT s.id, s.supplier_id, s.total_centimes, coalesce(s.due_date, s.invoice_date)
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind IN ('invoice', 'opening') AND s.status = 'confirmed'
         AND s.invoice_date <= p_as_of AND (p_ids IS NULL OR s.id IN (SELECT unnest(p_ids)))
    ),
    credits AS (
      SELECT i.corrects_invoice_id AS doc, sum(i.ttc_centimes) AS amt
        FROM public.invoices i, co
       WHERE p_direction = 'in' AND i.company_id = co.id AND i.kind = 'credit_note' AND i.status = 'posted'
         AND i.invoice_date <= p_as_of AND i.corrects_invoice_id IS NOT NULL
       GROUP BY 1
      UNION ALL
      SELECT s.corrects_id, sum(s.total_centimes)
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind = 'credit_note' AND s.status = 'confirmed'
         AND s.corrects_id IS NOT NULL AND s.invoice_date <= p_as_of
       GROUP BY 1
    ),
    -- Allocations live on p_as_of, on the documents above only.
    al AS MATERIALIZED (
      SELECT d.id AS doc, a.payment_id, coalesce((a.fiscal_evidence->>'gross')::bigint,a.amount_centimes) AS amount_centimes, a.amount_centimes AS net
        FROM docs d
        CROSS JOIN co
        JOIN public.payment_allocations a
          ON a.company_id = co.id AND a.invoice_id = d.id
       WHERE p_direction = 'in'
         AND (a.released_at IS NULL OR a.released_on > p_as_of)
      UNION ALL
      SELECT d.id AS doc, a.payment_id, coalesce((a.fiscal_evidence->>'gross')::bigint,a.amount_centimes) AS amount_centimes, a.amount_centimes AS net
        FROM docs d
        CROSS JOIN co
        JOIN public.payment_allocations a
          ON a.company_id = co.id AND a.supplier_invoice_id = d.id AND a.invoice_id IS NULL
       WHERE p_direction = 'out'
         AND (a.released_at IS NULL OR a.released_on > p_as_of)
    ),
    -- The status of each of those payments on p_as_of: its latest history row that day.
    st AS (
      SELECT DISTINCT ON (x.payment_id) x.payment_id, x.status
        FROM public.payment_status_history x, co
       WHERE x.company_id = co.id AND x.on_day <= p_as_of AND x.payment_id IN (SELECT al.payment_id FROM al)
       ORDER BY x.payment_id, x.on_day DESC, x.seq DESC
    ),
    pays AS (
      SELECT p.id, st.status
        FROM public.payments p
        CROSS JOIN co
        JOIN st ON st.payment_id = p.id
       WHERE p.company_id = co.id AND p.direction = p_direction AND p.paid_on <= p_as_of
         AND st.status NOT IN ('bounced', 'cancelled')
    ),
    sums AS (
      SELECT al.doc, sum(al.amount_centimes) AS paid,
             coalesce(sum(al.net) FILTER (WHERE p.status IN ('recorded', 'deposited')), 0) AS pending
        FROM al JOIN pays p ON p.id = al.payment_id
       GROUP BY al.doc
    )
    SELECT d.id, d.partner, d.due, d.ttc,
           coalesce(c.amt, 0)::bigint,
           coalesce(s.paid, 0)::bigint,
           coalesce(s.pending, 0)::bigint,
           (d.ttc - coalesce(c.amt, 0) - coalesce(s.paid, 0))::bigint
      FROM docs d
      LEFT JOIN credits c ON c.doc = d.id
      LEFT JOIN sums s ON s.doc = d.id
  $$;
ALTER FUNCTION app._document_open_rows(text, uuid[], date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._document_open_rows(text, uuid[], date) FROM PUBLIC;

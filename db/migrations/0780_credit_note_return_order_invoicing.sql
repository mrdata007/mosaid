-- 0780 (Block D / D3): one credit-note rule for "left to invoice".
--
-- Restates app.order_line_invoicing(uuid[]) copied from 0168_delivery_returns.sql (lines 208-265,
-- the highest-numbered migration defining it; no later migration or pg_get_functiondef rewrite
-- touches it).
--
-- Rule:
--   * A posted credit-note line WITH return to stock (return_to IS NOT NULL, i.e. 'stock' or
--     'damaged') means the goods came back: it lowers BOTH delivered and invoiced (and therefore
--     basis under both 'delivery' and 'order' policies) by that quantity, so the order is not
--     re-opened for invoicing.
--   * A posted credit-note line WITHOUT return (return_to IS NULL: price / amount correction)
--     lowers invoiced only, so the order can be invoiced again up to basis.
--
-- Same signature, volatility, search_path, owner and grants as 0168 (CREATE OR REPLACE preserves them).

CREATE OR REPLACE FUNCTION app.order_line_invoicing(p_line_ids uuid[])
  RETURNS TABLE (order_line_id uuid, sales_order_id uuid, invoice_policy text, ordered numeric, delivered numeric,
                 invoiced numeric, basis numeric, to_invoice numeric)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH co AS (SELECT app.current_company_id() AS id),
    ol AS MATERIALIZED (
      SELECT l.id, l.sales_order_id, l.item_id, coalesce(l.qty_base, l.qty) AS ordered, it.invoice_policy,
             o.status = 'closed' AS closed
        FROM public.sales_order_lines l
        JOIN co ON l.company_id = co.id
        JOIN public.sales_orders o ON o.company_id = l.company_id AND o.id = l.sales_order_id
        LEFT JOIN public.items it ON it.company_id = l.company_id AND it.id = l.item_id
       WHERE l.id = ANY (p_line_ids)
    ),
    dl AS (
      SELECT x.sales_order_line_id AS id, sum(x.qty_base) AS q
        FROM public.delivery_note_lines x
        JOIN co ON x.company_id = co.id
        JOIN public.delivery_notes d ON d.company_id = x.company_id AND d.id = x.delivery_note_id
       WHERE x.sales_order_line_id IN (SELECT ol.id FROM ol) AND d.status = 'posted'
       GROUP BY x.sales_order_line_id
    ),
    rt AS (
      SELECT x.sales_order_line_id AS id, sum(rl.qty_base) AS q
        FROM public.delivery_return_lines rl
        JOIN co ON rl.company_id = co.id
        JOIN public.delivery_returns r ON r.company_id = rl.company_id AND r.id = rl.delivery_return_id
        JOIN public.delivery_note_lines x ON x.company_id = rl.company_id AND x.id = rl.delivery_note_line_id
       WHERE x.sales_order_line_id IN (SELECT ol.id FROM ol) AND r.status = 'posted'
       GROUP BY x.sales_order_line_id
    ),
    cn_ret AS (
      SELECT x.sales_order_line_id AS id, sum(coalesce(x.qty_base, x.qty)) AS q
        FROM public.invoice_lines x
        JOIN co ON x.company_id = co.id
        JOIN public.invoices i ON i.company_id = x.company_id AND i.id = x.invoice_id
       WHERE x.sales_order_line_id IN (SELECT ol.id FROM ol)
         AND i.kind = 'credit_note' AND i.status = 'posted'
         AND x.return_to IS NOT NULL
       GROUP BY x.sales_order_line_id
    ),
    il AS (
      SELECT x.sales_order_line_id AS id,
             sum(CASE WHEN i.kind = 'invoice' THEN 1 ELSE -1 END * coalesce(x.qty_base, x.qty)) AS q
        FROM public.invoice_lines x
        JOIN co ON x.company_id = co.id
        JOIN public.invoices i ON i.company_id = x.company_id AND i.id = x.invoice_id
       WHERE x.sales_order_line_id IN (SELECT ol.id FROM ol)
         AND ((i.kind = 'invoice' AND i.status <> 'cancelled') OR (i.kind = 'credit_note' AND i.status = 'posted'))
       GROUP BY x.sales_order_line_id
    ),
    f AS (
      SELECT ol.id, ol.sales_order_id, ol.invoice_policy, ol.ordered,
             CASE WHEN ol.item_id IS NOT NULL
                  THEN greatest(coalesce(dl.q, 0) - coalesce(rt.q, 0) - coalesce(cn_ret.q, 0), 0) END AS delivered,
             coalesce(il.q, 0) AS invoiced,
             CASE WHEN ol.item_id IS NOT NULL AND (ol.invoice_policy = 'delivery' OR ol.closed)
                  THEN greatest(coalesce(dl.q, 0) - coalesce(rt.q, 0) - coalesce(cn_ret.q, 0), 0)
                  ELSE greatest(ol.ordered - coalesce(rt.q, 0) - coalesce(cn_ret.q, 0), 0) END AS basis
        FROM ol
        LEFT JOIN dl ON dl.id = ol.id
        LEFT JOIN rt ON rt.id = ol.id
        LEFT JOIN cn_ret ON cn_ret.id = ol.id
        LEFT JOIN il ON il.id = ol.id
    )
    SELECT f.id, f.sales_order_id, f.invoice_policy, f.ordered, f.delivered, f.invoiced, f.basis,
           greatest(f.basis - f.invoiced, 0)
      FROM f
  $$;

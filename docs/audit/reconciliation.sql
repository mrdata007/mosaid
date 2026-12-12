-- MOSAID. Candidate lists only. Run in a dedicated, already scoped read session
-- with permission to see the relevant records. No output when no company is selected.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '60s';
SELECT app.current_company_id() AS selected_company;

-- 1. Split or partially matched receipts. These require replay on the movement's
-- historical cost basis. Price differences are signed. Old matches may lack qty.
SELECT s.company_id, l.receipt_line_id, count(*) AS allocations,
       count(DISTINCT s.id) AS bills, max(r.qty_base) AS received,
       sum(l.matched_qty_base) AS matched, count(*) FILTER (WHERE l.matched_qty_base IS NULL) AS missing_qty,
       sum(l.price_diff_centimes) AS difference, sum(coalesce(m.value_centimes,0)) AS posted,
       sum(coalesce(l.price_diff_unposted_centimes,0)) AS unposted
  FROM public.supplier_invoices s
  JOIN public.supplier_invoice_lines l ON l.company_id=s.company_id AND l.supplier_invoice_id=s.id
  JOIN public.receipt_lines r ON r.company_id=s.company_id AND r.id=l.receipt_line_id
  LEFT JOIN public.stock_movements m ON m.company_id=s.company_id AND m.id=l.stock_movement_id
   AND m.movement_type='revaluation'
 WHERE s.company_id=app.current_company_id() AND s.kind='invoice' AND s.status='confirmed'
 GROUP BY s.company_id,l.receipt_line_id
HAVING count(*)>1 OR bool_or(l.matched_qty_base IS NULL)
    OR sum(l.matched_qty_base)<>max(r.qty_base)
    OR sum(coalesce(l.price_diff_centimes,0))<>sum(coalesce(m.value_centimes,0)+coalesce(l.price_diff_unposted_centimes,0));

-- 2. Mixed selling and delivery units. Compare complete order coverage with net
-- deliveries, approved returns, discounts and the VAT method of each document.
SELECT i.company_id, o.id AS order_line, o.qty_base AS ordered,
       sum(x.qty_base) AS billed, count(DISTINCT i.id) AS bills,
       o.ttc_centimes AS order_ttc, sum(x.ttc_centimes) AS billed_ttc,
       o.ht_centimes AS order_ht, sum(x.ht_centimes) AS billed_ht,
       sum(x.vat_centimes) AS billed_vat
  FROM public.invoice_lines x
  JOIN public.invoices i ON i.company_id=x.company_id AND i.id=x.invoice_id
  JOIN public.sales_order_lines o ON o.company_id=x.company_id AND o.id=x.sales_order_line_id
  LEFT JOIN public.delivery_note_lines d ON d.company_id=x.company_id AND d.id=x.delivery_note_line_id
 WHERE i.company_id=app.current_company_id() AND i.kind='invoice' AND i.status='posted'
 GROUP BY i.company_id,o.id
HAVING bool_or(d.unit_id<>o.unit_id);

-- 3. A delivery claimed by independent live invoices.
SELECT x.company_id, x.delivery_note_line_id, array_agg(DISTINCT i.id ORDER BY i.id) AS invoices
  FROM public.invoice_lines x JOIN public.invoices i ON i.company_id=x.company_id AND i.id=x.invoice_id
 WHERE i.company_id=app.current_company_id() AND i.kind='invoice' AND i.status IN ('draft','posted')
   AND x.delivery_note_line_id IS NOT NULL
 GROUP BY x.company_id,x.delivery_note_line_id HAVING count(DISTINCT i.id)>1;

-- 4. Receipt, purchase order and supplier disagreement. Include unposted drafts.
SELECT DISTINCT r.company_id, r.id AS receipt, r.status, r.purchase_order_id, s.id AS matched_invoice
  FROM public.receipts r
  LEFT JOIN public.purchase_orders p ON p.company_id=r.company_id AND p.id=r.purchase_order_id
  LEFT JOIN public.receipt_lines l ON l.company_id=r.company_id AND l.receipt_id=r.id
  LEFT JOIN public.purchase_order_lines o ON o.company_id=l.company_id AND o.id=l.po_line_id
  LEFT JOIN public.supplier_invoice_lines b ON b.company_id=l.company_id AND b.receipt_line_id=l.id
  LEFT JOIN public.supplier_invoices s ON s.company_id=b.company_id AND s.id=b.supplier_invoice_id AND s.kind='invoice'
 WHERE r.company_id=app.current_company_id()
   AND ((r.purchase_order_id IS NOT NULL AND p.supplier_id IS DISTINCT FROM r.supplier_id)
     OR (l.po_line_id IS NOT NULL AND (o.purchase_order_id IS DISTINCT FROM r.purchase_order_id OR o.item_id IS DISTINCT FROM l.item_id))
     OR (s.id IS NOT NULL AND s.supplier_id IS DISTINCT FROM r.supplier_id));

-- 5. Quantity mismatch at today's factor. A changed factor alone can explain it.
WITH lines AS (
  SELECT 'order' AS source, company_id, id, item_id, unit_id, qty, qty_base
    FROM public.purchase_order_lines WHERE company_id=app.current_company_id()
  UNION ALL
  SELECT 'receipt', company_id, id, item_id, unit_id, qty, qty_base
    FROM public.receipt_lines WHERE company_id=app.current_company_id()
)
SELECT l.company_id, l.source, l.id, l.qty, l.qty_base, c.factor_to_base
  FROM lines l JOIN public.items i ON i.company_id=l.company_id AND i.id=l.item_id
  LEFT JOIN public.item_unit_conversions c ON c.company_id=l.company_id AND c.item_id=l.item_id AND c.unit_id=l.unit_id
 WHERE l.qty_base IS DISTINCT FROM round(l.qty * CASE WHEN l.unit_id=i.base_unit_id THEN 1 ELSE c.factor_to_base END,3);

-- 6. A competing start visible at close. Later approvals, rejections and pauses
-- require manual as-of replay, so these are candidates only.
SELECT DISTINCT r.company_id, r.id AS closed_run, b.run_id AS overlapping_run
  FROM public.production_runs r
  JOIN public.step_events a ON a.company_id=r.company_id AND a.run_id=r.id AND a.kind='start'
  JOIN public.step_events b ON b.company_id=r.company_id AND b.run_id<>r.id
   AND b.employee_id=a.employee_id AND b.kind='start' AND b.server_at<=r.closed_at
 WHERE r.company_id=app.current_company_id() AND r.closed_at IS NOT NULL AND a.server_at<=r.closed_at
   AND b.device_at<r.closed_at AND a.device_at<r.closed_at
   AND NOT EXISTS (SELECT 1 FROM public.step_events e
                    WHERE e.company_id=b.company_id AND e.run_id=b.run_id AND e.employee_id=b.employee_id
                      AND e.step_id=b.step_id AND e.kind IN ('finish','auto_pause') AND e.device_at>b.device_at
                      AND e.server_at<=r.closed_at)
   AND EXISTS (SELECT 1 FROM public.step_events f
                WHERE f.company_id=a.company_id AND f.run_id=a.run_id AND f.employee_id=a.employee_id
                  AND f.step_id=a.step_id AND f.kind IN ('finish','auto_pause')
                  AND f.device_at>greatest(a.device_at,b.device_at) AND f.server_at<=r.closed_at);

-- 7. Unassigned services and outstanding review work, without names, notes or photos.
SELECT l.company_id, l.supplier_invoice_id, l.id AS service_line
  FROM public.supplier_invoice_lines l JOIN public.supplier_invoices s ON s.company_id=l.company_id AND s.id=l.supplier_invoice_id
 WHERE s.company_id=app.current_company_id() AND s.kind='invoice' AND s.status='confirmed'
   AND l.item_id IS NULL AND l.project_id IS NULL;
SELECT company_id, run_id, check_reason, count(*) AS unresolved
  FROM public.step_events WHERE company_id=app.current_company_id() AND needs_check AND decision IS NULL
 GROUP BY company_id,run_id,check_reason;
ROLLBACK;

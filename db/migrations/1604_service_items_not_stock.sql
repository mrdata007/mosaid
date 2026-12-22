-- 1604 A product of type "Service" is not stocked goods (F18; REVIEW STOP: stock and money).
--
-- Before. Every quantity rule asked "does the line have an item?", never items.item_type (only the stock count did). So a
-- service product (installation, transport):
--   - refused the WHOLE delivery (insufficient_stock on the service), and without it the order stayed "to deliver" for ever;
--   - with the policy "invoice what is delivered" could never be invoiced from its order (delivered stays 0);
--   - refused a direct invoice (delivery_required) and a credit note "back to stock" (over_credit);
--   - entered stock, with a value, when it was bought.
--
-- Now a service is an item whose item_type is 'service' (NULL, older items, and 'consumable' stay goods):
--   Sales. It behaves like a free line without an item (0077: "a service line is always invoiced up to the ordered
--     quantity"). "Delivered" does not apply to it: app.order_line_invoicing answers delivered = NULL and no policy, so it is
--     never "to deliver" and never keeps an order open for delivery; it can be invoiced from its order as soon as the order
--     exists, up to the ordered quantity, whatever its policy, on a closed order too. The customer exposure
--     (app._credit_rows) counts it the same way: ordered and not invoiced.
--     A note that still lists a service (an older draft, another caller) posts: the goods leave, the service moves nothing
--     and is not checked against stock or against the ordered quantity.
--   Undoing. A cancelled note mirrors the movements it made (none for a service). A return note or a credit note never puts
--     a service into stock; the return place asked for a service on a credit note is left out, not refused.
--   Purchases. A service is received like the rest (quantity, amounts, progress of the order, billing, price check at the
--     bill), without a stock movement and without a lot. The supplier's credit note takes nothing out of the stock for it.
--     A supplier return (bon de retour) only lists receipt lines that entered stock, so not these.
--     A minimum stock typed on a service asks for nothing any more: no receipt could ever fill it (app.low_stock_items).
--   Project cost (the one exception). A bill line with an item cannot carry a project (supplier_invoice_lines_check1): the
--     cost of such a service reaches a project through stock movements only. So a service received in a site store, or on a
--     purchase order that has a project, is written in and out at the same moment (the existing 0079 pair, movement
--     'receipt' + 'issue_production' of source 'site_direct'): the stock ends unchanged and the project takes the cost.
--     Before, only a direct site store did this; elsewhere the service sat in stock until someone issued it. Cancelling the
--     receipt undoes both, whatever the type of the item is by then. A closed project takes no new cost and does not hold
--     the receipt back. A service still marked "with lots" is asked for its lot in this case only (the movement carries it).
--     Same condition, older fault: a site that was direct when goods were received and is followed now. Cancelling that
--     receipt took other goods out of the store and left the cost on the project; now the use is undone with it.
--   Books. The bill still debits the purchase account of the item (nature, 0230 rules unchanged); there is no stock
--     variation any more, so the service is a charge of the period. The year-end accrual (factures non parvenues) and its
--     information line count received services that are not billed yet, from the amounts of the receipt line at the cost
--     basis of the receipt day (as the value of a movement: a later switch from TTC to HT does not change it).
--     The last purchase price of a service comes from its last posted receipt (quote calculator, item sheet).
--
-- Data: none is changed. Stock that services got before this migration stays as it is, to be reviewed by a person:
--   SELECT i.company_id, i.code, i.name, c.total_qty_base, c.total_value_centimes
--     FROM public.item_costs c JOIN public.items i ON i.company_id = c.company_id AND i.id = c.item_id
--    WHERE i.item_type = 'service' AND (c.total_qty_base <> 0 OR c.total_value_centimes <> 0);
--
-- Every restated function is copied from its installed definition (pg_get_functiondef after all migrations of main up to
-- 1601), with the lines marked "1604" changed:
--   - app.order_line_invoicing      0780_credit_note_return_order_invoicing.sql
--   - app._credit_rows              1570_deposit_invoices.sql, with the edits of 1601_customer_refunds.sql (its lines are kept)
--   - app._post_delivery_note       0756 (stock lock order)
--   - app.post_delivery_return      0901_multi_line_stock_lock_order.sql
--   - app.create_credit_note        1571_deposit_tryout_fixes.sql
--   - app.post_credit_note          1570_deposit_invoices.sql
--   - app.post_invoice(uuid, uuid)  1570_deposit_invoices.sql
--   - app.tg_site_direct_use        0079
--   - app._post_receipt             1498_purchase_quantity_and_supplier.sql
--   - app.cancel_receipt            0901_multi_line_stock_lock_order.sql
--   - app._receipt_line_received, app._receipt_line_returned   0592
--   - app.receipt_line_open_qty     0030
--   - app._po_bill_lines            1433
--   - app.confirm_supplier_invoice  1496
--   - app._ledger_unbilled_lines, app._ledger_checks_stock     0308
--   - app._last_purchase_price      0728
--   - app.low_stock_items           0006
-- Rollback: a new migration that restates them without the 1604 lines (receipt lines of services posted meanwhile have no
-- movement: the purchase functions must keep reading them).

-- ---------------------------------------------------------------------------------------------
-- 1. What is a service, and which project a received service is for
-- ---------------------------------------------------------------------------------------------

-- The item is a service (items.item_type). NULL (older items) and 'consumable' are goods.
CREATE FUNCTION app._is_service_item(p_item_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.items i
                    WHERE i.company_id = app.current_company_id() AND i.id = p_item_id AND i.item_type = 'service')
  $$;
ALTER FUNCTION app._is_service_item(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._is_service_item(uuid) FROM PUBLIC;

-- The project that takes the cost of the services of a receipt: the project of its store (a site), else the project of
-- its purchase order; NULL = none. A closed, cancelled or removed project takes no new cost and does not hold the
-- receipt back; only a direct site store answers its project whatever its state (the trigger below then refuses the
-- receipt with project_closed, as it does for goods).
CREATE FUNCTION app._service_receipt_project(p_receipt_id uuid) RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT p.id
      FROM public.receipts r
      JOIN public.locations l ON l.company_id = r.company_id AND l.id = r.location_id
      LEFT JOIN public.purchase_orders o ON o.company_id = r.company_id AND o.id = r.purchase_order_id
      JOIN public.projects p ON p.company_id = r.company_id AND p.id = coalesce(l.project_id, o.project_id)
     WHERE r.company_id = app.current_company_id() AND r.id = p_receipt_id
       AND (coalesce(l.site_mode, '') = 'direct'
            OR (p.status NOT IN ('closed', 'cancelled') AND p.filing_state IS DISTINCT FROM 'removed'))
  $$;
ALTER FUNCTION app._service_receipt_project(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._service_receipt_project(uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 2. Sales: a service is never "to deliver" and stays invoiceable up to the ordered quantity
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.order_line_invoicing(p_line_ids uuid[])
 RETURNS TABLE(order_line_id uuid, sales_order_id uuid, invoice_policy text, ordered numeric, delivered numeric, invoiced numeric, basis numeric, to_invoice numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
    WITH co AS (SELECT app.current_company_id() AS id),
    ol AS MATERIALIZED (
      -- 1604: a service is never delivered. Its line counts like a line without an item: delivered = NULL, no policy,
      -- invoiced up to the ordered quantity (minus what a posted return or credit note took back).
      SELECT l.id, l.sales_order_id, CASE WHEN it.item_type = 'service' THEN NULL ELSE l.item_id END AS item_id,
             coalesce(l.qty_base, l.qty) AS ordered,
             CASE WHEN it.item_type = 'service' THEN NULL ELSE it.invoice_policy END AS invoice_policy,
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
  $function$;
ALTER FUNCTION app.order_line_invoicing(uuid[]) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.order_line_invoicing(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.order_line_invoicing(uuid[]) TO app_user;

CREATE OR REPLACE FUNCTION app._credit_rows(p_customers uuid[], p_exclude_order uuid)
 RETURNS TABLE(customer_id uuid, credit_limit_centimes bigint, max_overdue_days integer, warn_pct integer, invoices_open_centimes bigint, pending_instruments_centimes bigint, on_account_centimes bigint, receivable_centimes bigint, delivered_not_invoiced_centimes bigint, open_orders_centimes bigint, exposure_centimes bigint, oldest_overdue_days integer, bounced_count integer, bounced_centimes bigint, bounced_unsettled boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
    WITH co AS (SELECT app.current_company_id() AS id, app.today() AS d),
    cu AS MATERIALIZED (
      SELECT c.id, c.credit_limit_centimes, c.max_overdue_days FROM public.customers c, co
       WHERE c.company_id = co.id AND c.id = ANY (p_customers)
    ),
    -- Posted invoices / openings of these customers with their open amount today (0074 / 0076).
    docs AS MATERIALIZED (
      SELECT r.document_id, r.partner_id, r.open_centimes, (SELECT co.d FROM co) - r.due_date AS late
        FROM app._document_open_rows('in',
               ARRAY(SELECT i.id FROM public.invoices i, co
                      WHERE i.company_id = co.id AND i.customer_id IN (SELECT cu.id FROM cu)
                        AND i.kind IN ('invoice', 'opening') AND i.status = 'posted'),
               (SELECT co.d FROM co)) r
    ),
    inv AS (
      SELECT docs.partner_id AS cid, sum(greatest(docs.open_centimes, 0)) AS open_amt,
             sum(greatest(-docs.open_centimes, 0)) AS credit_amt,
             max(docs.late) FILTER (WHERE docs.open_centimes > 0 AND docs.late > 0) AS oldest
        FROM docs GROUP BY docs.partner_id
    ),
    pay AS MATERIALIZED (
      SELECT p.id, p.customer_id AS cid, p.amount_centimes, p.status FROM public.payments p, co
       WHERE p.company_id = co.id AND p.direction = 'in' AND p.customer_id IN (SELECT cu.id FROM cu) AND p.paid_on <= co.d
    ),
    -- Live allocations of those payments on the documents above (as app._aging).
    al AS (
      SELECT a.payment_id, sum(a.amount_centimes) AS amt FROM public.payment_allocations a, co
       WHERE a.company_id = co.id AND a.released_at IS NULL AND a.payment_id IN (SELECT pay.id FROM pay)
         AND a.invoice_id IN (SELECT docs.document_id FROM docs)
       GROUP BY a.payment_id
    ),
    -- A bounced instrument and whether it is settled: an invoice it was ever allocated to is still open.
    bo AS (
      SELECT pay.id, pay.cid,
             EXISTS (SELECT 1 FROM public.payment_allocations a WHERE a.company_id = (SELECT co.id FROM co) AND a.payment_id = pay.id) AS was_allocated,
             EXISTS (SELECT 1 FROM public.payment_allocations a JOIN docs ON docs.document_id = a.invoice_id
                      WHERE a.company_id = (SELECT co.id FROM co) AND a.payment_id = pay.id AND docs.open_centimes > 0) AS invoice_open
        FROM pay WHERE pay.status = 'bounced'
    ),
    bt AS (
      SELECT bo.cid, bool_or(bo.invoice_open) AS any_open, bool_or(NOT bo.was_allocated) AS any_free
        FROM bo GROUP BY bo.cid
    ),
    pt AS (
      SELECT pay.cid,
             coalesce(sum(pay.amount_centimes) FILTER (WHERE pay.status IN ('recorded', 'deposited')), 0) AS pending,
             coalesce(sum(pay.amount_centimes - coalesce(al.amt, 0)) FILTER (WHERE pay.status NOT IN ('bounced', 'cancelled')), 0)
               - coalesce(sum(rf.amt), 0) AS unalloc,  -- 1601: on a returned payment too, the money is owed again
             count(*) FILTER (WHERE pay.status = 'bounced') AS bounced_n,
             coalesce(sum(pay.amount_centimes) FILTER (WHERE pay.status = 'bounced'), 0) AS bounced_amt
        FROM pay LEFT JOIN al ON al.payment_id = pay.id
        LEFT JOIN (SELECT f.payment_id, sum(f.amount_centimes) AS amt FROM co CROSS JOIN LATERAL app._refund_lines_on(co.id, co.d) f
                    WHERE f.payment_id IS NOT NULL GROUP BY f.payment_id) rf ON rf.payment_id = pay.id
       GROUP BY pay.cid
    ),
    ol AS MATERIALIZED (
      SELECT o.customer_id AS cid, o.id AS oid /* 1570 */, o.status = 'closed' AS closed, l.id,
             -- 1604: a service counts like a line without an item (app.order_line_invoicing)
             CASE WHEN it.item_type = 'service' THEN NULL ELSE l.item_id END AS item_id,
             coalesce(l.qty_base, l.qty) AS ordered, l.ttc_centimes
        FROM public.sales_orders o CROSS JOIN co
        JOIN public.sales_order_lines l ON l.company_id = o.company_id AND l.sales_order_id = o.id
        LEFT JOIN public.items it ON it.company_id = l.company_id AND it.id = l.item_id
       WHERE o.company_id = co.id AND o.customer_id IN (SELECT cu.id FROM cu) AND o.status <> 'cancelled'
         AND o.id IS DISTINCT FROM p_exclude_order
    ),
    dl AS (
      SELECT x.sales_order_line_id AS id, sum(x.qty_base) AS q FROM public.delivery_note_lines x CROSS JOIN co
        JOIN public.delivery_notes d ON d.company_id = x.company_id AND d.id = x.delivery_note_id
       WHERE x.company_id = co.id AND x.sales_order_line_id IN (SELECT ol.id FROM ol) AND d.status = 'posted'
       GROUP BY x.sales_order_line_id
    ),
    -- 0169: posted bons de retour per order line (the rt of app.order_line_invoicing, 0168).
    rt AS (
      SELECT x.sales_order_line_id AS id, sum(rl.qty_base) AS q FROM public.delivery_return_lines rl CROSS JOIN co
        JOIN public.delivery_returns r ON r.company_id = rl.company_id AND r.id = rl.delivery_return_id
        JOIN public.delivery_note_lines x ON x.company_id = rl.company_id AND x.id = rl.delivery_note_line_id
       WHERE rl.company_id = co.id AND x.sales_order_line_id IN (SELECT ol.id FROM ol) AND r.status = 'posted'
       GROUP BY x.sales_order_line_id
    ),
    il AS (
      SELECT x.sales_order_line_id AS id, sum(coalesce(x.qty_base, x.qty)) AS q FROM public.invoice_lines x CROSS JOIN co
        JOIN public.invoices i ON i.company_id = x.company_id AND i.id = x.invoice_id
       WHERE x.company_id = co.id AND x.sales_order_line_id IN (SELECT ol.id FROM ol) AND i.kind = 'invoice' AND i.status = 'posted'
       GROUP BY x.sales_order_line_id
    ),
    lq AS (
      SELECT ol.cid, ol.oid /* 1570 */, ol.ordered, ol.ttc_centimes,
             CASE WHEN ol.item_id IS NULL THEN 0
                  ELSE greatest(coalesce(dl.q, 0) - coalesce(rt.q, 0) - coalesce(il.q, 0), 0) END AS dni_q,
             CASE WHEN ol.item_id IS NULL THEN greatest(ol.ordered - coalesce(rt.q, 0) /* 1604 */ - coalesce(il.q, 0), 0)
                  WHEN ol.closed THEN 0
                  ELSE greatest(ol.ordered - coalesce(rt.q, 0)
                                - greatest(coalesce(dl.q, 0) - coalesce(rt.q, 0), coalesce(il.q, 0)), 0) END AS open_q
        FROM ol LEFT JOIN dl ON dl.id = ol.id LEFT JOIN rt ON rt.id = ol.id LEFT JOIN il ON il.id = ol.id
    ),
    -- 1570: per order first, then the order's posted deposits not yet taken by a posted invoice come off its open
    -- amount, then its delivered-not-invoiced amount (they are already in the receivable above).
    oa_o AS (
      SELECT lq.cid, lq.oid, sum(round(lq.ttc_centimes::numeric * least(lq.dni_q, lq.ordered) / lq.ordered)) AS dni,
             sum(round(lq.ttc_centimes::numeric * least(lq.open_q, lq.ordered) / lq.ordered)) AS oo
        FROM lq GROUP BY lq.cid, lq.oid
    ),
    dep_rows AS (
      SELECT d.id, d.sales_order_id AS oid FROM public.invoices d CROSS JOIN co
       WHERE d.company_id = co.id AND d.is_deposit AND d.status = 'posted' AND d.sales_order_id IN (SELECT oa_o.oid FROM oa_o)
    ),
    dep AS (
      SELECT z.oid, greatest(sum(z.t), 0) AS left_ttc
        FROM (SELECT r.oid, k.ttc_centimes AS t FROM dep_rows r JOIN public.invoices k ON k.id = r.id
              UNION ALL
              SELECT r.oid, -k.ttc_centimes FROM dep_rows r CROSS JOIN co
                JOIN public.invoices k ON k.company_id = co.id AND k.corrects_invoice_id = r.id
               WHERE k.kind = 'credit_note' AND k.status = 'posted'
              UNION ALL
              SELECT r.oid, CASE WHEN k.kind = 'credit_note' THEN -x.ttc_centimes ELSE x.ttc_centimes END
                FROM dep_rows r CROSS JOIN co
                JOIN public.invoice_lines x ON x.company_id = co.id AND x.deducts_invoice_id = r.id
                JOIN public.invoices k ON k.company_id = x.company_id AND k.id = x.invoice_id
               WHERE k.status = 'posted') z
       GROUP BY z.oid
    ),
    oa AS (
      SELECT o.cid,
             sum(o.dni - least(greatest(coalesce(dep.left_ttc, 0) - o.oo, 0), o.dni)) AS dni,
             sum(o.oo - least(coalesce(dep.left_ttc, 0), o.oo)) AS oo
        FROM oa_o o LEFT JOIN dep ON dep.oid = o.oid
       GROUP BY o.cid
    ),
    f AS (
      SELECT cu.id, cu.credit_limit_centimes, cu.max_overdue_days,
             coalesce(inv.open_amt, 0)::bigint AS open_amt, coalesce(pt.pending, 0)::bigint AS pending,
             (coalesce(pt.unalloc, 0) + coalesce(inv.credit_amt, 0))::bigint AS on_account,
             coalesce(oa.dni, 0)::bigint AS dni, coalesce(oa.oo, 0)::bigint AS oo, inv.oldest::integer AS oldest,
             coalesce(pt.bounced_n, 0)::integer AS bounced_n, coalesce(pt.bounced_amt, 0)::bigint AS bounced_amt,
             coalesce(bt.any_open, false) AS bounced_open, coalesce(bt.any_free, false) AS bounced_free
        FROM cu LEFT JOIN inv ON inv.cid = cu.id LEFT JOIN pt ON pt.cid = cu.id LEFT JOIN oa ON oa.cid = cu.id
        LEFT JOIN bt ON bt.cid = cu.id
    )
    SELECT f.id, f.credit_limit_centimes, f.max_overdue_days,
           (SELECT c.credit_warn_pct FROM public.companies c, co WHERE c.id = co.id),
           f.open_amt, f.pending, f.on_account, (f.open_amt + f.pending - f.on_account)::bigint, f.dni, f.oo,
           (f.open_amt + f.pending - f.on_account + f.dni + f.oo)::bigint,
           f.oldest, f.bounced_n, f.bounced_amt,
           f.bounced_open OR (f.bounced_free AND f.open_amt + f.pending - f.on_account > 0)
      FROM f
  $function$;
ALTER FUNCTION app._credit_rows(uuid[], uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._credit_rows(uuid[], uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 3. Deliveries, returns, credit notes, direct invoices: a service moves no stock and needs none
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._post_delivery_note(p_delivery_note_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_company uuid := app.current_company_id();
    d public.delivery_notes%ROWTYPE;
    l public.delivery_note_lines%ROWTYPE;
    v_order_status app.sales_order_status;
    v_tracks boolean;
    v_project uuid;
    v_posted numeric(14,3);
    v_year integer;
    v_number integer;
    b record;
    v_item uuid;
  BEGIN
    SELECT * INTO d FROM public.delivery_notes x WHERE x.company_id = v_company AND x.id = p_delivery_note_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF d.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.delivery_note_lines x WHERE x.company_id = v_company AND x.delivery_note_id = d.id) THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF d.delivery_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF d.sales_order_id IS NOT NULL THEN
      -- Lock order: document row -> its order (serialises two notes on one order).
      SELECT o.status INTO v_order_status FROM public.sales_orders o
       WHERE o.company_id = v_company AND o.id = d.sales_order_id FOR UPDATE;
      IF v_order_status <> 'open' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      IF EXISTS (
           SELECT 1
             FROM (SELECT x.sales_order_line_id AS ol, sum(x.qty_base) AS q
                     FROM public.delivery_note_lines x
                    WHERE x.company_id = v_company AND x.delivery_note_id = d.id AND x.sales_order_line_id IS NOT NULL
                    GROUP BY x.sales_order_line_id) t
             JOIN public.sales_order_lines s ON s.id = t.ol
            WHERE NOT app._is_service_item(s.item_id) -- 1604: a service never holds the goods back
              AND t.q + app._order_line_delivered(t.ol) > s.qty_base) THEN
        RAISE EXCEPTION 'over_delivered';
      END IF;
    END IF;
    PERFORM app._require_open_project(d.project_id);

    v_year := extract(year FROM d.delivery_date)::integer;
    v_number := app.next_document_number(v_company, 'delivery_note', v_year);

    -- 0756: take the item_costs rows of every item on the note in item_id order, before any stock
    -- row is touched, so a delivery, a receipt and a transfer batch on overlapping items all lock
    -- in the same order (no 40P01). Every stock write takes item_costs first, then its levels.
    FOR v_item IN
      SELECT DISTINCT x.item_id AS id FROM public.delivery_note_lines x
       WHERE x.company_id = v_company AND x.delivery_note_id = d.id
         AND NOT app._is_service_item(x.item_id) -- 1604
       ORDER BY 1
    LOOP
      PERFORM app._lock_item_costs(v_company, v_item);
    END LOOP;

    FOR l IN SELECT * FROM public.delivery_note_lines x WHERE x.company_id = v_company AND x.delivery_note_id = d.id ORDER BY x.position LOOP
      CONTINUE WHEN app._is_service_item(l.item_id); -- 1604: listed on the note, nothing leaves the stock
      v_project := CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE d.project_id END;
      SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = l.item_id;
      IF v_tracks THEN
        v_posted := 0;
        FOR b IN SELECT s.batch_id, s.qty_base FROM app.suggest_batches(l.item_id, d.location_id, l.qty_base) s LOOP
          PERFORM app._post_stock_movement(
            l.item_id, d.location_id, b.batch_id, 'delivery', b.qty_base, NULL,
            'delivery_note_line', l.id, v_project, now(), 0);
          v_posted := v_posted + b.qty_base;
        END LOOP;
        IF v_posted < l.qty_base THEN
          RAISE EXCEPTION 'insufficient_stock';
        END IF;
      ELSE
        PERFORM app._post_stock_movement(
          l.item_id, d.location_id, NULL, 'delivery', l.qty_base, NULL,
          'delivery_note_line', l.id, v_project, now(), 0);
      END IF;
    END LOOP;

    UPDATE public.delivery_notes
       SET status = 'posted', number = v_number, year = v_year, posted_by = app.current_user_id(), posted_at = now()
     WHERE id = d.id;
    RETURN v_number;
  END
  $function$;
ALTER FUNCTION app._post_delivery_note(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._post_delivery_note(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.post_delivery_return(p_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_company uuid;
    r public.delivery_returns%ROWTYPE;
    d public.delivery_notes%ROWTYPE;
    l record;
    b record;
    v_damaged uuid;
    v_loc uuid;
    v_project uuid;
    v_left numeric(14,3);
    v_take numeric(14,3);
    v_avail numeric(14,3);
    v_year integer;
    v_number integer;
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    SELECT * INTO r FROM public.delivery_returns x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    SELECT * INTO d FROM public.delivery_notes x WHERE x.company_id = v_company AND x.id = r.delivery_note_id FOR NO KEY UPDATE;
    IF d.status <> 'posted' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.delivery_return_lines x WHERE x.company_id = v_company AND x.delivery_return_id = r.id) THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF r.return_date > app.today() OR r.return_date < d.delivery_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    PERFORM 1 FROM public.sales_order_lines ol
     WHERE ol.company_id = v_company
       AND ol.id IN (SELECT dl.sales_order_line_id
                       FROM public.delivery_return_lines rl
                       JOIN public.delivery_note_lines dl ON dl.company_id = rl.company_id AND dl.id = rl.delivery_note_line_id
                      WHERE rl.company_id = v_company AND rl.delivery_return_id = r.id)
     ORDER BY ol.id FOR NO KEY UPDATE;

    IF EXISTS (SELECT 1
                 FROM (SELECT rl.delivery_note_line_id AS dnl, sum(rl.qty_base) AS q
                         FROM public.delivery_return_lines rl
                        WHERE rl.company_id = v_company AND rl.delivery_return_id = r.id
                        GROUP BY rl.delivery_note_line_id) t
                 JOIN public.delivery_note_lines dl ON dl.company_id = v_company AND dl.id = t.dnl
                WHERE t.q + app._dn_line_returned(dl.id) > dl.qty_base) THEN
      RAISE EXCEPTION 'over_returned';
    END IF;
    FOR l IN
      SELECT dl.sales_order_line_id AS ol, sum(rl.qty_base) AS q
        FROM public.delivery_return_lines rl
        JOIN public.delivery_note_lines dl ON dl.company_id = rl.company_id AND dl.id = rl.delivery_note_line_id
       WHERE rl.company_id = v_company AND rl.delivery_return_id = r.id AND dl.sales_order_line_id IS NOT NULL
       GROUP BY dl.sales_order_line_id
    LOOP
      IF l.q + app._order_line_returned(l.ol) + app._order_line_on_documents(l.ol, 'credit_note', false)
         > app._order_line_delivered(l.ol) THEN
        RAISE EXCEPTION 'over_returned';
      END IF;
      IF app._order_line_on_documents(l.ol, 'invoice', false) > app._order_line_delivered(l.ol) - app._order_line_returned(l.ol) - l.q THEN
        RAISE EXCEPTION 'return_invoiced';
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1
                 FROM public.delivery_return_lines rl
                 JOIN public.delivery_note_lines dl ON dl.company_id = rl.company_id AND dl.id = rl.delivery_note_line_id
                WHERE rl.company_id = v_company AND rl.delivery_return_id = r.id
                  AND app._dn_line_invoiced(dl.id)) THEN
      RAISE EXCEPTION 'return_invoiced';
    END IF;

    IF EXISTS (SELECT 1 FROM public.delivery_return_lines x
                WHERE x.company_id = v_company AND x.delivery_return_id = r.id AND x.return_to = 'damaged'
                  AND NOT app._is_service_item(x.item_id)) THEN -- 1604
      SELECT x.id INTO v_damaged FROM public.locations x WHERE x.company_id = v_company AND x.kind = 'damaged' AND x.active
       ORDER BY x.created_at LIMIT 1;
      IF v_damaged IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;

    v_year := extract(year FROM r.return_date)::integer;
    v_number := app.next_document_number(v_company, 'delivery_return', v_year);

    -- 0901: company row (share), then the item_costs row of every returned item in item_id order, before any
    -- stock write (the 0756 order of app._post_delivery_note / app.transfer_stock_batch_once).
    PERFORM app._lock_stock_items(v_company, ARRAY(
      SELECT x.item_id FROM public.delivery_return_lines x
       WHERE x.company_id = v_company AND x.delivery_return_id = r.id
         AND NOT app._is_service_item(x.item_id))); -- 1604

    FOR l IN
      SELECT rl.*, it.tracks_batches
        FROM public.delivery_return_lines rl
        JOIN public.items it ON it.company_id = rl.company_id AND it.id = rl.item_id
       WHERE rl.company_id = v_company AND rl.delivery_return_id = r.id
       ORDER BY rl.position
    LOOP
      CONTINUE WHEN app._is_service_item(l.item_id); -- 1604: nothing left the stock, nothing comes back
      v_loc := CASE l.return_to WHEN 'stock' THEN r.location_id ELSE v_damaged END;
      v_project := CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE d.project_id END;
      IF NOT l.tracks_batches THEN
        PERFORM app._post_stock_movement(l.item_id, v_loc, NULL, 'customer_return', l.qty_base, NULL,
                                         'delivery_return_line', l.id, v_project, now(), 0);
        CONTINUE;
      END IF;
      v_left := l.qty_base;
      FOR b IN
        SELECT m.batch_id, -sum(m.qty_base) AS out_q
          FROM public.stock_movements m
         WHERE m.company_id = v_company AND m.source_type = 'delivery_note_line' AND m.source_id = l.delivery_note_line_id
           AND m.movement_type = 'delivery' AND (l.batch_id IS NULL OR m.batch_id = l.batch_id)
         GROUP BY m.batch_id
         ORDER BY min(m.seq)
      LOOP
        EXIT WHEN v_left <= 0;
        SELECT b.out_q - coalesce(sum(m.qty_base), 0) INTO v_avail
          FROM public.stock_movements m
          JOIN public.delivery_return_lines x ON x.company_id = m.company_id AND x.id = m.source_id
         WHERE m.company_id = v_company AND m.source_type = 'delivery_return_line' AND m.movement_type = 'customer_return'
           AND x.delivery_note_line_id = l.delivery_note_line_id AND m.batch_id = b.batch_id;
        v_take := least(v_left, v_avail);
        IF v_take > 0 THEN
          PERFORM app._post_stock_movement(l.item_id, v_loc, b.batch_id, 'customer_return', v_take, NULL,
                                           'delivery_return_line', l.id, v_project, now(), 0);
          v_left := v_left - v_take;
        END IF;
      END LOOP;
      IF v_left > 0 THEN
        RAISE EXCEPTION 'over_returned';
      END IF;
    END LOOP;

    UPDATE public.delivery_returns
       SET status = 'posted', number = v_number, year = v_year, posted_by = app.current_user_id(), posted_at = now()
     WHERE id = r.id;
    RETURN v_number;
  END
  $function$;
ALTER FUNCTION app.post_delivery_return(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.post_delivery_return(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_delivery_return(uuid) TO app_user;

CREATE OR REPLACE FUNCTION app.create_credit_note(p_invoice_id uuid, p_lines jsonb, p_date date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    il public.invoice_lines%ROWTYPE;
    l jsonb;
    pos integer := 0;
    v_line uuid;
    v_qty numeric;
    v_ret text;
    v_seen uuid[] := '{}';
    cr record;
    a record;
    v_ht bigint;
    v_vat bigint;
    v_ttc bigint;
    v_id uuid;
    lf record; -- 1570
    v_lo bigint; -- 1570
    v_hi bigint; -- 1570
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF i.kind <> 'invoice' OR i.status <> 'posted' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    -- 1570: a deposit, or an invoice with deduction lines: the orders of those deposits, locked (deposit lock).
    PERFORM app._lock_deposit_orders(ARRAY(
      SELECT d.sales_order_id FROM public.invoices d
       WHERE d.company_id = v_company AND d.is_deposit
         AND (d.id = i.id OR d.id IN (SELECT x.deducts_invoice_id FROM public.invoice_lines x
                                       WHERE x.company_id = v_company AND x.invoice_id = i.id))));
    PERFORM app._json_array(p_lines);
    IF jsonb_array_length(p_lines) = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    INSERT INTO public.invoices (company_id, kind, customer_id, project_id, sales_order_id, corrects_invoice_id, invoice_date,
                                 prices_include_vat, vat_rounding, created_by)
    VALUES (v_company, 'credit_note', i.customer_id, i.project_id, i.sales_order_id, i.id, p_date, i.prices_include_vat,
            i.vat_rounding, app.current_user_id()) -- 0737: follow the corrected invoice's vat_rounding
    RETURNING id INTO v_id;

    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      PERFORM app._json_keys(l, ARRAY['invoice_line_id', 'qty', 'return_to']);
      v_line := app._j_uuid(l, 'invoice_line_id');
      v_qty := app._j_num(l, 'qty');
      v_ret := app._j_text(l, 'return_to');
      SELECT * INTO il FROM public.invoice_lines x WHERE x.company_id = v_company AND x.id = v_line AND x.invoice_id = i.id;
      IF NOT FOUND OR v_line = ANY (v_seen) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_seen := v_seen || v_line;
      IF v_ret IS NOT NULL AND (v_ret NOT IN ('stock', 'damaged') OR il.item_id IS NULL) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      -- 1604: a service has nothing to put back: its line is credited, its return place is left out (a whole credit
      -- note "back to stock" is not refused because of it).
      IF v_ret IS NOT NULL AND app._is_service_item(il.item_id) THEN
        v_ret := NULL;
      END IF;
      IF v_qty IS NULL OR v_qty <= 0 OR v_qty::numeric(14,3) <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_qty := v_qty::numeric(14,3);
      SELECT * INTO cr FROM app._credited(il.id, ARRAY['draft', 'posted']::app.invoice_status[]);
      IF NOT i.is_deposit AND cr.qty + v_qty > il.qty THEN -- 1570: deposit lines: by money, below
        RAISE EXCEPTION 'over_credit';
      END IF;
      IF il.deducts_invoice_id IS NOT NULL THEN
        -- 1570: a deduction line is credited whole, at its own (negative) figures; posted, the deposit opens again.
        IF v_qty <> il.qty THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        v_ht := il.ht_centimes;
        v_vat := il.vat_centimes;
        v_ttc := il.ttc_centimes;
      ELSIF i.is_deposit THEN
        -- 1570: a deposit line is credited by money, within what is left of it (not credited, not deducted), never by
        -- the quantity already credited (a deduction credited back opens the deposit again). qty = the share of the
        -- line: the whole line quantity = all that is left, exactly; a part = round(line TTC x qty / line qty), VAT
        -- re-split inside what is left (equal to what is left = its exact HT / VAT).
        IF v_qty > il.qty THEN
          RAISE EXCEPTION 'over_credit';
        END IF;
        SELECT * INTO lf FROM app._deposit_line_left(v_company, il.id, NULL);
        v_ttc := CASE WHEN v_qty = il.qty THEN lf.ttc ELSE round(il.ttc_centimes::numeric * v_qty / il.qty)::bigint END;
        IF v_ttc IS NULL OR v_ttc <= 0 OR v_ttc > lf.ttc THEN
          RAISE EXCEPTION 'over_credit';
        END IF;
        IF v_ttc = lf.ttc THEN
          v_ht := lf.ht;
          v_vat := lf.vat;
        ELSE
          v_lo := greatest(0, v_ttc - lf.ht);
          v_hi := least(v_ttc, lf.vat);
          v_vat := greatest(v_lo, least(v_hi, round(v_ttc::numeric * il.vat_rate_bp / (10000 + il.vat_rate_bp))::bigint));
          v_ht := v_ttc - v_vat;
        END IF;
        IF v_ht < 0 OR v_vat < 0 OR v_ht > lf.ht OR v_vat > lf.vat THEN
          RAISE EXCEPTION 'over_credit';
        END IF;
      ELSIF i.vat_rounding = 'rate' THEN
        -- 0737: cumulative primary amount per line; per-rate VAT is allocated right after the loop.
        IF cr.qty + v_qty = il.qty THEN
          IF i.prices_include_vat THEN
            v_ttc := il.ttc_centimes - cr.ttc;
            v_vat := round(v_ttc::numeric * il.vat_rate_bp / (10000 + il.vat_rate_bp))::bigint;
            v_ht := v_ttc - v_vat;
          ELSE
            v_ht := il.ht_centimes - cr.ht;
            v_vat := round(v_ht::numeric * il.vat_rate_bp / 10000)::bigint;
            v_ttc := v_ht + v_vat;
          END IF;
        ELSE
          SELECT * INTO a FROM app._line_amounts(cr.qty + v_qty, il.unit_price_centimes, il.vat_rate_bp, i.prices_include_vat,
                                                 il.list_price_centimes, il.discount_bp);
          IF i.prices_include_vat THEN
            v_ttc := a.ttc - cr.ttc;
            v_vat := round(v_ttc::numeric * il.vat_rate_bp / (10000 + il.vat_rate_bp))::bigint;
            v_ht := v_ttc - v_vat;
          ELSE
            v_ht := a.ht - cr.ht;
            v_vat := round(v_ht::numeric * il.vat_rate_bp / 10000)::bigint;
            v_ttc := v_ht + v_vat;
          END IF;
        END IF;
      ELSE
        IF cr.qty + v_qty = il.qty THEN
          v_ht := il.ht_centimes - cr.ht;
          v_vat := il.vat_centimes - cr.vat;
          v_ttc := il.ttc_centimes - cr.ttc;
        ELSE
          -- Cumulative: what (credited + this) is worth, minus what was already credited.
          -- 0717: with the corrected line's own list price / discount (NULL on an old line = the old rule).
          SELECT * INTO a FROM app._line_amounts(cr.qty + v_qty, il.unit_price_centimes, il.vat_rate_bp, i.prices_include_vat,
                                                 il.list_price_centimes, il.discount_bp);
          v_ht := a.ht - cr.ht;
          v_vat := a.vat - cr.vat;
          v_ttc := a.ttc - cr.ttc;
        END IF;
      END IF;
      IF il.deducts_invoice_id IS NULL AND (v_ht < 0 OR v_vat < 0 OR v_ttc < 0) THEN -- 1570: deduction lines are negative
        RAISE EXCEPTION 'over_credit';
      END IF;
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        sales_order_line_id, corrects_line_id, return_to, vat_exemption_note,
                                        list_price_centimes, discount_bp, deducts_invoice_id)
      VALUES (v_company, v_id, pos, il.item_id, il.description, il.unit_id,
              CASE WHEN i.is_deposit AND il.deducts_invoice_id IS NULL THEN 1 ELSE v_qty END, -- 1571
              CASE WHEN il.item_id IS NOT NULL THEN app.to_base_qty(il.item_id, il.unit_id, v_qty) END,
              -- 1571: a deposit line is credited by money: the note line reads 1 x the amount credited (TTC, as the
              -- deposit is priced), so qty x unit price = the line amount; before, it kept the deposit line's price.
              CASE WHEN i.is_deposit AND il.deducts_invoice_id IS NULL
                   THEN CASE WHEN i.prices_include_vat THEN v_ttc ELSE v_ht END
                   ELSE il.unit_price_centimes END,
              il.vat_rate_bp, v_ht, v_vat, v_ttc,
              il.sales_order_line_id, il.id, v_ret, il.vat_exemption_note,
              il.list_price_centimes, il.discount_bp, il.deducts_invoice_id); -- 0717, 1570
    END LOOP;
    IF i.vat_rounding = 'rate' THEN
      PERFORM app._credit_note_vat_allocate(v_company, v_id, i.id, i.prices_include_vat, NULL, NULL);
    END IF;
    -- 1570: on an invoice with deduction lines, the note stays >= 0 at every rate, and all its notes (draft and posted,
    -- this one included) stay within the invoice's net HT, VAT and TTC at every rate.
    IF EXISTS (SELECT 1 FROM public.invoice_lines x
                WHERE x.company_id = v_company AND x.invoice_id = i.id AND x.deducts_invoice_id IS NOT NULL) THEN
      IF EXISTS (SELECT 1 FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = v_id
                  GROUP BY x.vat_rate_bp
                 HAVING sum(x.ht_centimes) < 0 OR sum(x.vat_centimes) < 0 OR sum(x.ttc_centimes) < 0)
         OR app._credit_notes_over_rate(v_company, i.id, v_id, true) THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
    END IF;
    UPDATE public.invoices x
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
      FROM (SELECT sum(l2.ht_centimes)::bigint AS ht, sum(l2.vat_centimes)::bigint AS vat, sum(l2.ttc_centimes)::bigint AS ttc
              FROM public.invoice_lines l2 WHERE l2.invoice_id = v_id) s
     WHERE x.id = v_id;
    RETURN v_id;
  END
  $function$;
ALTER FUNCTION app.create_credit_note(uuid, jsonb, date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.create_credit_note(uuid, jsonb, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_credit_note(uuid, jsonb, date) TO app_user;

CREATE OR REPLACE FUNCTION app.post_credit_note(p_credit_note_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_company uuid;
    cn public.invoices%ROWTYPE;
    inv public.invoices%ROWTYPE;
    l public.invoice_lines%ROWTYPE;
    il public.invoice_lines%ROWTYPE;
    cr record;
    ol_ret record;
    v_posted_ret numeric;
    v_n integer;
    v_date date;
    v_seller jsonb;
    v_buyer jsonb;
    v_stock uuid;
    v_damaged uuid;
    v_loc uuid;
    v_year integer;
    v_number integer;
    v_tracks boolean;
    v_left numeric(14,3);
    v_take numeric(14,3);
    db record;
    v_ded boolean; -- 1570
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    SELECT * INTO cn FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_credit_note_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF cn.kind <> 'credit_note' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF cn.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._require_invoicing_live();
    SELECT count(*) INTO v_n FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF EXISTS (
         SELECT 1 FROM (SELECT sum(x.ht_centimes) AS ht, sum(x.vat_centimes) AS vat, sum(x.ttc_centimes) AS ttc
                          FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id) s
          WHERE (s.ht, s.vat, s.ttc) IS DISTINCT FROM (cn.ht_centimes::numeric, cn.vat_centimes::numeric, cn.ttc_centimes::numeric)) THEN
      RAISE EXCEPTION 'totals_mismatch';
    END IF;

    -- The corrected invoice, locked: credit notes on one invoice post one at a time.
    SELECT * INTO inv FROM public.invoices x WHERE x.company_id = v_company AND x.id = cn.corrects_invoice_id FOR UPDATE;
    -- 1570: a deposit, or an invoice with deduction lines: the orders of those deposits, locked (deposit lock; same
    -- order as app.create_credit_note: document rows, then order rows).
    v_ded := EXISTS (SELECT 1 FROM public.invoice_lines x
                      WHERE x.company_id = v_company AND x.invoice_id = inv.id AND x.deducts_invoice_id IS NOT NULL);
    IF inv.is_deposit OR v_ded THEN
      PERFORM app._lock_deposit_orders(ARRAY(
        SELECT d.sales_order_id FROM public.invoices d
         WHERE d.company_id = v_company AND d.is_deposit
           AND (d.id = inv.id OR d.id IN (SELECT x.deducts_invoice_id FROM public.invoice_lines x
                                           WHERE x.company_id = v_company AND x.invoice_id = inv.id))));
    END IF;
    IF inv.vat_rounding = 'rate' THEN
      -- 0737: per-line qty + primary amount (HT in HT mode, TTC in TTC mode).
      FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id ORDER BY x.position LOOP
        SELECT * INTO il FROM public.invoice_lines x WHERE x.id = l.corrects_line_id;
        SELECT * INTO cr FROM app._credited(il.id, ARRAY['posted']::app.invoice_status[]);
        IF (NOT inv.is_deposit AND cr.qty + l.qty > il.qty) -- 1570: deposit lines: by money, below
           OR (NOT inv.prices_include_vat AND cr.ht + l.ht_centimes > il.ht_centimes)
           OR (inv.prices_include_vat AND cr.ttc + l.ttc_centimes > il.ttc_centimes) THEN
          RAISE EXCEPTION 'over_credit';
        END IF;
      END LOOP;
      -- 0737: per-rate ceiling across all posted credit notes + this note against the invoice.
      IF EXISTS (
           SELECT 1
             FROM (SELECT x.vat_rate_bp, sum(x.ht_centimes)::bigint AS ht, sum(x.vat_centimes)::bigint AS vat,
                          sum(x.ttc_centimes)::bigint AS ttc
                     FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id
                    GROUP BY x.vat_rate_bp) c
             JOIN (SELECT x.vat_rate_bp, sum(x.ht_centimes)::bigint AS ht, sum(x.vat_centimes)::bigint AS vat,
                          sum(x.ttc_centimes)::bigint AS ttc
                     FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = inv.id
                    GROUP BY x.vat_rate_bp) iv ON iv.vat_rate_bp = c.vat_rate_bp
             LEFT JOIN (SELECT x.vat_rate_bp, sum(x.ht_centimes)::bigint AS ht, sum(x.vat_centimes)::bigint AS vat,
                               sum(x.ttc_centimes)::bigint AS ttc
                          FROM public.invoice_lines x
                          JOIN public.invoices p ON p.company_id = x.company_id AND p.id = x.invoice_id
                         WHERE x.company_id = v_company AND p.corrects_invoice_id = inv.id
                           AND p.kind = 'credit_note' AND p.status = 'posted'
                         GROUP BY x.vat_rate_bp) pr ON pr.vat_rate_bp = c.vat_rate_bp
            WHERE coalesce(pr.ht, 0) + c.ht > iv.ht
               OR coalesce(pr.vat, 0) + c.vat > iv.vat
               OR coalesce(pr.ttc, 0) + c.ttc > iv.ttc) THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
    ELSE
      FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id ORDER BY x.position LOOP
        SELECT * INTO il FROM public.invoice_lines x WHERE x.id = l.corrects_line_id;
        SELECT * INTO cr FROM app._credited(il.id, ARRAY['posted']::app.invoice_status[]);
        IF (NOT inv.is_deposit AND cr.qty + l.qty > il.qty) OR cr.ht -- 1570: deposit lines: by money, below
            + l.ht_centimes > il.ht_centimes OR cr.vat + l.vat_centimes > il.vat_centimes
           OR cr.ttc + l.ttc_centimes > il.ttc_centimes THEN
          RAISE EXCEPTION 'over_credit';
        END IF;
      END LOOP;
    END IF;

    -- 1570: a deposit: nothing of a line credited beyond what is left of it (this draft counted in). An invoice with
    -- deduction lines: this note >= 0 at every rate, and the posted notes + this one within the net at every rate (both
    -- rounding modes).
    IF inv.is_deposit AND EXISTS (
         SELECT 1 FROM public.invoice_lines x CROSS JOIN LATERAL app._deposit_line_left(v_company, x.id, NULL) lf
          WHERE x.company_id = v_company AND x.invoice_id = inv.id AND (lf.ht < 0 OR lf.vat < 0 OR lf.ttc < 0)) THEN
      RAISE EXCEPTION 'over_credit';
    END IF;
    IF v_ded AND (
         EXISTS (SELECT 1 FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id
                  GROUP BY x.vat_rate_bp
                 HAVING sum(x.ht_centimes) < 0 OR sum(x.vat_centimes) < 0 OR sum(x.ttc_centimes) < 0)
         OR app._credit_notes_over_rate(v_company, inv.id, cn.id, false)) THEN
      RAISE EXCEPTION 'over_credit';
    END IF;

    -- Lock order lines touched by stock-returning lines and enforce delivered ceiling at post time.
    PERFORM 1 FROM public.sales_order_lines ol
     WHERE ol.company_id = v_company
       AND ol.id IN (SELECT x.sales_order_line_id
                       FROM public.invoice_lines x
                      WHERE x.company_id = v_company AND x.invoice_id = cn.id
                        AND x.sales_order_line_id IS NOT NULL AND x.return_to IN ('stock', 'damaged'))
     ORDER BY ol.id FOR NO KEY UPDATE;
    FOR ol_ret IN
      SELECT x.sales_order_line_id AS ol_id, sum(coalesce(x.qty_base, x.qty)) AS q
        FROM public.invoice_lines x
       WHERE x.company_id = v_company AND x.invoice_id = cn.id
         AND x.sales_order_line_id IS NOT NULL AND x.return_to IN ('stock', 'damaged')
         AND NOT app._is_service_item(x.item_id) -- 1604
       GROUP BY x.sales_order_line_id
       ORDER BY x.sales_order_line_id
    LOOP
      SELECT coalesce(sum(coalesce(x.qty_base, x.qty)), 0) INTO v_posted_ret
        FROM public.invoice_lines x
        JOIN public.invoices i ON i.company_id = x.company_id AND i.id = x.invoice_id
       WHERE x.company_id = v_company AND x.sales_order_line_id = ol_ret.ol_id
         AND i.kind = 'credit_note' AND i.status = 'posted' AND x.return_to IN ('stock', 'damaged');
      IF app._order_line_returned(ol_ret.ol_id) + v_posted_ret + ol_ret.q
         > app._order_line_delivered(ol_ret.ol_id) THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
    END LOOP;

    v_date := coalesce(cn.invoice_date, app.today());
    IF v_date > app.today() OR v_date < inv.invoice_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    v_seller := app._seller_legal();
    v_buyer := app._buyer_legal(cn.customer_id);
    IF cardinality(app._missing_mentions('credit_note', v_seller, v_buyer, '{}'::jsonb)) > 0 THEN
      RAISE EXCEPTION 'missing_mentions';
    END IF;
    PERFORM app._require_legal_approved(cn.customer_id);

    -- 1604: here and below, a service line (a draft made before 1604 may name a return place) moves no stock.
    IF EXISTS (SELECT 1 FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL
                  AND NOT app._is_service_item(x.item_id)) THEN
      SELECT x.id INTO v_stock FROM public.locations x WHERE x.company_id = v_company AND x.is_default;
      SELECT x.id INTO v_damaged FROM public.locations x WHERE x.company_id = v_company AND x.kind = 'damaged' AND x.active
       ORDER BY x.created_at LIMIT 1;
      IF EXISTS (SELECT 1 FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id
                    AND NOT app._is_service_item(x.item_id) -- 1604
                    AND ((x.return_to = 'stock'
                          AND coalesce(app._credit_return_location(v_company, x.corrects_line_id, x.sales_order_line_id, x.item_id, x.return_batch_id),
                                       app._credit_return_location(v_company, x.corrects_line_id, x.sales_order_line_id, x.item_id, NULL),
                                       v_stock) IS NULL)
                         OR (x.return_to = 'damaged' AND v_damaged IS NULL))) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      -- 0666: a lot-tracked line goes back into its chosen lot (return_batch_id), else into the lots this
      -- invoice line delivered (what is left of them after earlier returns); nothing to cover it -> batch_required.
      IF EXISTS (SELECT 1 FROM public.invoice_lines x JOIN public.items it ON it.company_id = x.company_id AND it.id = x.item_id
                  WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL AND it.tracks_batches
                    AND it.item_type IS DISTINCT FROM 'service' -- 1604
                    AND x.return_batch_id IS NULL
                    AND coalesce((SELECT sum(d.qty_base) FROM app._credit_delivered_batches(x.corrects_line_id) d), 0) < x.qty_base) THEN
        RAISE EXCEPTION 'batch_required';
      END IF;
    END IF;

    PERFORM app._date_guard('sales_credit_note', v_date);
    v_year := extract(year FROM v_date)::integer;
    v_number := app.next_document_number(v_company, 'sales_credit_note', v_year);

    -- 0901: company row (share), then the item_costs row of every returned item in item_id order, before any
    -- stock write (the 0756 order of app._post_delivery_note / app.transfer_stock_batch_once).
    PERFORM app._lock_stock_items(v_company, ARRAY(
      SELECT x.item_id FROM public.invoice_lines x
       WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL
         AND NOT app._is_service_item(x.item_id))); -- 1604

    FOR l IN SELECT * FROM public.invoice_lines x
              WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL ORDER BY x.position LOOP
      CONTINUE WHEN app._is_service_item(l.item_id); -- 1604
      v_loc := CASE l.return_to
        WHEN 'stock' THEN coalesce(
          app._credit_return_location(v_company, l.corrects_line_id, l.sales_order_line_id, l.item_id, l.return_batch_id),
          app._credit_return_location(v_company, l.corrects_line_id, l.sales_order_line_id, l.item_id, NULL),
          v_stock)
        ELSE v_damaged END;
      SELECT it.tracks_batches INTO v_tracks FROM public.items it WHERE it.company_id = v_company AND it.id = l.item_id;
      IF NOT v_tracks THEN
        PERFORM app._post_stock_movement(
          l.item_id, v_loc, NULL, 'customer_return', l.qty_base, NULL, 'invoice_line', l.id,
          CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE cn.project_id END, now(), 0);
      ELSIF l.return_batch_id IS NOT NULL THEN
        PERFORM app._post_stock_movement(
          l.item_id, v_loc, l.return_batch_id, 'customer_return', l.qty_base, NULL, 'invoice_line', l.id,
          CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE cn.project_id END, now(), 0);
      ELSE
        v_left := l.qty_base;
        FOR db IN SELECT * FROM app._credit_delivered_batches(l.corrects_line_id) d
                   ORDER BY d.expiry_date DESC NULLS FIRST, d.batch_number, d.batch_id LOOP
          EXIT WHEN v_left <= 0;
          v_take := least(v_left, db.qty_base);
          v_loc := CASE l.return_to
            WHEN 'stock' THEN coalesce(
              app._credit_return_location(v_company, l.corrects_line_id, l.sales_order_line_id, l.item_id, db.batch_id),
              app._credit_return_location(v_company, l.corrects_line_id, l.sales_order_line_id, l.item_id, NULL),
              v_stock)
            ELSE v_damaged END;
          PERFORM app._post_stock_movement(
            l.item_id, v_loc, db.batch_id, 'customer_return', v_take, NULL, 'invoice_line', l.id,
            CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE cn.project_id END, now(), 0);
          v_left := v_left - v_take;
        END LOOP;
        IF v_left > 0 THEN
          RAISE EXCEPTION 'batch_required';
        END IF;
      END IF;
    END LOOP;

    UPDATE public.invoices
       SET status = 'posted', number = v_number, year = v_year,
           display_number = app._company_display_number('credit_note', v_year, v_number), invoice_date = v_date,
           seller_legal = v_seller, buyer_legal = v_buyer, posted_by = app.current_user_id(), posted_at = now()
     WHERE id = cn.id;
    RETURN v_number;
  END
  $function$;
ALTER FUNCTION app.post_credit_note(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.post_credit_note(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.post_invoice(p_invoice_id uuid, p_deliver_location_id uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    l public.invoice_lines%ROWTYPE;
    a record;
    v_dec_rates jsonb;
    v_line_vat bigint;
    v_n integer;
    v_date date;
    v_due date;
    v_seller jsonb;
    v_buyer jsonb;
    v_rev integer;
    v_missing_checks text[] := '{}';
    v_location uuid;
    v_spot jsonb := '[]'::jsonb;
    v_spot_ids uuid[] := '{}';
    v_dn uuid;
    v_year integer;
    v_number integer;
    v_delivery date;
    k integer;
    v_deposits boolean; -- 1570
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF i.kind <> 'invoice' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF i.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._require_invoicing_live();
    -- 1570: the invoice's orders that have a deposit, locked before their lines (app._invoice_over_order below).
    v_deposits := app._lock_deposit_orders(app._invoice_orders(i.id));

    -- Lines and arithmetic.
    SELECT app._decompte_compute(d.id, 'buyer') -> 'period' -> 'rates' INTO v_dec_rates
      FROM public.decomptes d WHERE d.company_id = v_company AND d.invoice_id = i.id;
    SELECT count(*) INTO v_n FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;

    IF i.vat_rounding = 'rate' AND v_dec_rates IS NULL THEN
      -- 0736: per-rate VAT rounding. Each line keeps its primary amount (HT or TTC) and a VAT
      -- allocation within 1 centime of its own rounded VAT; per rate, line VATs sum to the rule.
      FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id
                  AND x.deducts_invoice_id IS NULL ORDER BY x.position LOOP -- 1570: ordinary lines
        IF l.delivery_offset_base IS NOT NULL THEN
          SELECT * INTO a FROM app._delivery_amounts(l.sales_order_line_id, l.delivery_offset_base, l.qty_base, i.prices_include_vat, l.delivery_prior_centimes);
        ELSE
          SELECT * INTO a FROM app._line_amounts(l.qty, l.unit_price_centimes, l.vat_rate_bp, i.prices_include_vat,
                                               l.list_price_centimes, l.discount_bp);
        END IF;
        IF l.ht_centimes + l.vat_centimes IS DISTINCT FROM l.ttc_centimes
           OR abs(l.vat_centimes - a.vat) > 1
           OR (NOT i.prices_include_vat AND l.ht_centimes IS DISTINCT FROM a.ht)
           OR (i.prices_include_vat AND l.ttc_centimes IS DISTINCT FROM a.ttc) THEN
          RAISE EXCEPTION 'totals_mismatch';
        END IF;
      END LOOP;
      IF EXISTS (
           SELECT 1
             FROM (SELECT x.vat_rate_bp,
                          sum(x.ht_centimes)::bigint AS ht,
                          sum(x.vat_centimes)::bigint AS vat,
                          sum(x.ttc_centimes)::bigint AS ttc
                     FROM public.invoice_lines x
                    WHERE x.company_id = v_company AND x.invoice_id = i.id AND x.deducts_invoice_id IS NULL -- 1570
                    GROUP BY x.vat_rate_bp) r
            WHERE r.vat IS DISTINCT FROM (
              CASE WHEN i.prices_include_vat
                   THEN round(r.ttc::numeric * r.vat_rate_bp / (10000 + r.vat_rate_bp))::bigint
                   ELSE round(r.ht::numeric * r.vat_rate_bp / 10000)::bigint END)) THEN
        RAISE EXCEPTION 'totals_mismatch';
      END IF;
    ELSE
      FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id
                  AND x.deducts_invoice_id IS NULL ORDER BY x.position LOOP -- 1570: ordinary lines
        -- 0717: a discounted line is checked on the 0716 rule (its own list price / discount; NULL = the old rule).
        IF l.delivery_offset_base IS NOT NULL THEN
          SELECT * INTO a FROM app._delivery_amounts(l.sales_order_line_id, l.delivery_offset_base, l.qty_base, i.prices_include_vat, l.delivery_prior_centimes);
        ELSE
          SELECT * INTO a FROM app._line_amounts(l.qty, l.unit_price_centimes, l.vat_rate_bp, i.prices_include_vat,
                                               l.list_price_centimes, l.discount_bp);
        END IF;
        -- MP3 (0133): a line of an invoice made from a décompte carries the décompte's period VAT of its
        -- rate (VAT on the running total), which may differ by a centime from round(HT x rate).
        v_line_vat := a.vat;
        IF v_dec_rates IS NOT NULL THEN
          v_line_vat := coalesce((SELECT (e ->> 'vat')::bigint FROM jsonb_array_elements(v_dec_rates) e
                                   WHERE (e ->> 'rate_bp')::int = l.vat_rate_bp), a.vat);
        END IF;
        IF (a.ht, v_line_vat, a.ht + v_line_vat) IS DISTINCT FROM (l.ht_centimes, l.vat_centimes, l.ttc_centimes)
           OR (v_dec_rates IS NULL AND a.ttc IS DISTINCT FROM l.ttc_centimes) THEN
          RAISE EXCEPTION 'totals_mismatch';
        END IF;
      END LOOP;
    END IF;
    IF EXISTS (
         SELECT 1 FROM (SELECT sum(x.ht_centimes) AS ht, sum(x.vat_centimes) AS vat, sum(x.ttc_centimes) AS ttc
                          FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id) s
          WHERE (s.ht, s.vat, s.ttc) IS DISTINCT FROM (i.ht_centimes::numeric, i.vat_centimes::numeric, i.ttc_centimes::numeric)) THEN
      RAISE EXCEPTION 'totals_mismatch';
    END IF;
    -- 1570: the deduction lines must be exactly what the order's posted deposits give now (save the draft again).
    IF (v_deposits OR EXISTS (SELECT 1 FROM public.invoice_lines x
                               WHERE x.company_id = v_company AND x.invoice_id = i.id AND x.deducts_invoice_id IS NOT NULL))
       AND NOT app._invoice_deposits_match(i.id) THEN
      RAISE EXCEPTION 'deposit_changed';
    END IF;
    IF EXISTS (SELECT 1 FROM public.invoice_lines x
                WHERE x.company_id = v_company AND x.invoice_id = i.id AND NOT app._rate_active(x.vat_rate_bp)) THEN
      RAISE EXCEPTION 'invalid_rate';
    END IF;

    -- Date, project, mentions, Checker.
    v_date := coalesce(i.invoice_date, app.today());
    IF v_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    v_due := app._resolved_due(i.due_date, v_date, i.customer_id);
    IF v_due IS NOT NULL AND v_due < v_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    PERFORM app._require_open_project(i.project_id);
    v_seller := app._seller_legal();
    v_buyer := app._buyer_legal(i.customer_id);
    IF cardinality(app._missing_mentions('invoice', v_seller, v_buyer, jsonb_build_object('due_date', v_due))) > 0 THEN
      RAISE EXCEPTION 'missing_mentions';
    END IF;

    -- 0773: collect all missing checks (company_legal, customer, first invoice) and report them in DETAIL.
    SELECT d.legal_rev INTO v_rev FROM public.company_legal_details d WHERE d.company_id = v_company;
    IF v_rev IS NULL OR v_rev < 1 OR NOT app._text_approved('company_legal', v_company, v_rev) THEN
      v_missing_checks := array_append(v_missing_checks, 'company_legal');
    END IF;
    SELECT c.legal_rev INTO v_rev FROM public.customers c WHERE c.company_id = v_company AND c.id = i.customer_id;
    IF v_rev IS NULL OR NOT app._text_approved('customer', i.customer_id, v_rev) THEN
      v_missing_checks := array_append(v_missing_checks, 'customer');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.invoices x
                    WHERE x.company_id = v_company AND x.customer_id = i.customer_id AND x.kind = 'invoice'
                      AND x.status = 'posted') THEN
      IF NOT app._text_approved('invoice', i.id, i.text_rev) THEN
        v_missing_checks := array_append(v_missing_checks, 'invoice');
      END IF;
    END IF;
    IF cardinality(v_missing_checks) > 0 THEN
      RAISE EXCEPTION 'check_required' USING DETAIL = array_to_string(v_missing_checks, ',');
    END IF;

    -- 0077: the order lines' ceiling (by item invoice policy), lines locked.
    PERFORM app._invoice_over_order(i.id);

    -- Stock: lines already delivered must still be on posted notes and on no other live invoice;
    -- item lines not delivered yet need a location. 0077 (Verdict 0077, FIX FIRST 1): only a counter
    -- sale line (item, no delivery note line AND no order line) is delivered with the invoice; a line
    -- that names an order line never moves stock here (order goods leave by a delivery note only).
    IF EXISTS (
         SELECT 1 FROM public.invoice_lines x
           JOIN public.delivery_note_lines dl ON dl.id = x.delivery_note_line_id
           JOIN public.delivery_notes d ON d.id = dl.delivery_note_id
          WHERE x.company_id = v_company AND x.invoice_id = i.id
            AND (d.status <> 'posted' OR app._dn_line_invoiced(dl.id, i.id))) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    FOR l IN SELECT * FROM public.invoice_lines x
              WHERE x.company_id = v_company AND x.invoice_id = i.id AND x.item_id IS NOT NULL AND x.delivery_note_line_id IS NULL
                AND x.sales_order_line_id IS NULL
                AND NOT app._is_service_item(x.item_id) -- 1604: a service is invoiced without a delivery
              ORDER BY x.position LOOP
      v_spot := v_spot || jsonb_build_array(jsonb_build_object(
        'item_id', l.item_id, 'description', l.description, 'unit_id', l.unit_id, 'qty', l.qty,
        'sales_order_line_id', l.sales_order_line_id));
      v_spot_ids := v_spot_ids || l.id;
    END LOOP;
    IF cardinality(v_spot_ids) > 0 THEN
      IF p_deliver_location_id IS NULL THEN
        RAISE EXCEPTION 'delivery_required';
      END IF;
      SELECT x.id INTO v_location FROM public.locations x WHERE x.company_id = v_company AND x.id = p_deliver_location_id;
      IF v_location IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;

    -- Date guard, then the number (year of the invoice date).
    PERFORM app._date_guard('sales_invoice', v_date);
    v_year := extract(year FROM v_date)::integer;
    v_number := app.next_document_number(v_company, 'sales_invoice', v_year);

    -- Goods delivered with the invoice: a delivery note, posted now (stock locks come last).
    IF cardinality(v_spot_ids) > 0 THEN
      v_dn := app._create_delivery_note(i.customer_id, v_spot, i.sales_order_id, i.project_id, v_location);
      PERFORM app._post_delivery_note(v_dn);
      FOR k IN 1 .. cardinality(v_spot_ids) LOOP
        UPDATE public.invoice_lines x
           SET delivery_note_line_id = (SELECT dl.id FROM public.delivery_note_lines dl
                                         WHERE dl.delivery_note_id = v_dn AND dl.position = k)
         WHERE x.id = v_spot_ids[k];
      END LOOP;
    END IF;
    SELECT max(d.delivery_date) INTO v_delivery
      FROM public.invoice_lines x
      JOIN public.delivery_note_lines dl ON dl.id = x.delivery_note_line_id
      JOIN public.delivery_notes d ON d.id = dl.delivery_note_id
     WHERE x.company_id = v_company AND x.invoice_id = i.id;

    UPDATE public.invoices
       SET status = 'posted', number = v_number, year = v_year,
           display_number = app._company_display_number('invoice', v_year, v_number), invoice_date = v_date, due_date = v_due,
           delivery_date = coalesce(v_delivery, delivery_date), seller_legal = v_seller, buyer_legal = v_buyer,
           posted_by = app.current_user_id(), posted_at = now()
     WHERE id = i.id;
    RETURN v_number;
  END
  $function$;
ALTER FUNCTION app.post_invoice(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.post_invoice(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_invoice(uuid, uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. Purchases: a service is received (quantity, amounts) without entering stock, and is billed like the rest
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.tg_site_direct_use()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_project uuid;
  BEGIN
    SELECT l.project_id INTO v_project
      FROM public.locations l
     WHERE l.company_id = NEW.company_id AND l.id = NEW.location_id AND l.kind = 'site' AND l.site_mode = 'direct';
    -- 1604: a received service is written only when it is for a project (app._post_receipt): used at once, in any store.
    IF v_project IS NULL AND NEW.source_type = 'receipt_line' AND app._is_service_item(NEW.item_id) THEN
      SELECT app._service_receipt_project(rl.receipt_id) INTO v_project
        FROM public.receipt_lines rl WHERE rl.company_id = NEW.company_id AND rl.id = NEW.source_id;
    END IF;
    IF v_project IS NULL THEN
      RETURN NULL;
    END IF;
    PERFORM app._require_open_project(v_project);
    UPDATE public.stock_levels
       SET qty_base = qty_base - NEW.qty_base
     WHERE company_id = NEW.company_id AND item_id = NEW.item_id AND location_id = NEW.location_id
       AND batch_id IS NOT DISTINCT FROM NEW.batch_id;
    UPDATE public.item_costs
       SET total_qty_base = total_qty_base - NEW.qty_base,
           total_value_centimes = total_value_centimes - NEW.value_centimes
     WHERE company_id = NEW.company_id AND item_id = NEW.item_id;
    INSERT INTO public.stock_movements (
      company_id, item_id, location_id, batch_id, movement_type, qty_base, value_centimes, vat_centimes,
      source_type, source_id, project_id, occurred_at, created_by
    ) VALUES (
      NEW.company_id, NEW.item_id, NEW.location_id, NEW.batch_id, 'issue_production', -NEW.qty_base, -NEW.value_centimes, 0,
      'site_direct', NEW.id, v_project, NEW.occurred_at, NEW.created_by
    );
    RETURN NULL;
  END
  $function$;
ALTER FUNCTION app.tg_site_direct_use() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_site_direct_use() FROM PUBLIC;

CREATE OR REPLACE FUNCTION app._post_receipt(p_receipt_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_company uuid := app.current_company_id();
    r public.receipts%ROWTYPE;
    l public.receipt_lines%ROWTYPE;
    pl public.purchase_order_lines%ROWTYPE;
    v_po_status app.po_status;
    v_tracks boolean;
    v_qty_base numeric(14,3);
    v_total bigint;
    v_vat bigint;
    v_year integer;
    v_number integer;
    v_batch uuid;
    v_expiry date;
    v_move uuid;
    v_n integer := 0;
    v_item uuid;
    v_service boolean; -- 1604
    v_use uuid; -- 1604: the project that takes the cost of this receipt's services (NULL = none)
  BEGIN
    SELECT * INTO r FROM public.receipts rc WHERE rc.company_id = v_company AND rc.id = p_receipt_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF r.supplier_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF r.location_id IS NULL THEN
      SELECT loc.id INTO r.location_id FROM public.locations loc WHERE loc.company_id = v_company AND loc.is_default AND loc.active;
      IF r.location_id IS NULL THEN
        RAISE EXCEPTION 'no_default_location';
      END IF;
      UPDATE public.receipts SET location_id = r.location_id WHERE id = r.id;
    END IF;
    IF r.receipt_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF r.purchase_order_id IS NOT NULL THEN
      SELECT p.status INTO v_po_status FROM public.purchase_orders p WHERE p.company_id = v_company AND p.id = r.purchase_order_id
        AND p.supplier_id = r.supplier_id FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'partner_mismatch'; END IF;
      IF v_po_status NOT IN ('sent', 'closed') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    END IF;

    v_use := app._service_receipt_project(r.id); -- 1604

    -- Pass 1: check every line, fill in its base quantity and its price.
    FOR l IN SELECT * FROM public.receipt_lines x WHERE x.company_id = v_company AND x.receipt_id = r.id ORDER BY x.position LOOP
      v_n := v_n + 1;
      IF l.item_id IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF l.qty IS NULL OR l.qty <= 0 OR l.unit_id IS NULL THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_qty_base := app.to_base_qty(l.item_id, l.unit_id, l.qty);
      IF v_qty_base <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_total := l.line_total_centimes;
      v_vat := l.vat_centimes;
      IF v_total IS NULL THEN
        IF l.po_line_id IS NULL THEN
          RAISE EXCEPTION 'price_required';
        END IF;
        SELECT * INTO pl FROM public.purchase_order_lines x WHERE x.company_id = v_company AND x.id = l.po_line_id;
        IF pl.purchase_order_id IS DISTINCT FROM r.purchase_order_id OR pl.item_id <> l.item_id THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        v_total := round(pl.line_total_centimes * v_qty_base / pl.qty_base)::bigint;
        v_vat := round(pl.vat_centimes * v_qty_base / pl.qty_base)::bigint;
      END IF;
      SELECT i.tracks_batches, i.item_type IS NOT DISTINCT FROM 'service' INTO v_tracks, v_service
        FROM public.items i WHERE i.company_id = v_company AND i.id = l.item_id;
      -- 1604: a service without a movement needs no lot; for a project its movement carries one (app._check_item_batch), as goods.
      IF v_tracks AND l.batch_number IS NULL AND (NOT v_service OR v_use IS NOT NULL) THEN
        RAISE EXCEPTION 'batch_required';
      END IF;
      IF NOT v_tracks AND l.batch_number IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      UPDATE public.receipt_lines
         SET qty_base = v_qty_base, line_total_centimes = v_total, vat_centimes = v_vat
       WHERE id = l.id;
    END LOOP;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;

    -- Number (lock order: document row -> counter -> item_costs).
    v_year := extract(year FROM r.receipt_date)::integer;
    v_number := app.next_document_number(v_company, 'receipt', v_year);

    -- 0756: lock the item_costs rows of every line item in item_id order before posting (see
    -- app._post_delivery_note); same order as app.transfer_stock_batch_once.
    FOR v_item IN
      SELECT DISTINCT x.item_id AS id FROM public.receipt_lines x
       WHERE x.company_id = v_company AND x.receipt_id = r.id
         AND (v_use IS NOT NULL OR NOT app._is_service_item(x.item_id)) -- 1604
       ORDER BY 1
    LOOP
      PERFORM app._lock_item_costs(v_company, v_item);
    END LOOP;

    -- Pass 2: post.
    FOR l IN SELECT * FROM public.receipt_lines x WHERE x.company_id = v_company AND x.receipt_id = r.id ORDER BY x.position LOOP
      -- 1604: a service does not enter stock: its line is received (quantity and amounts above) without a movement.
      -- For a project it is written in and out at once (app.tg_site_direct_use), so that the project takes its cost.
      CONTINUE WHEN v_use IS NULL AND app._is_service_item(l.item_id);
      v_batch := NULL;
      IF l.batch_number IS NOT NULL THEN
        -- 1240 (P1-1): an existing lot keeps its expiry; another expiry on the line is refused, as run close
        -- (0931). A NULL expiry on the line keeps the stored one.
        SELECT b.id, b.expiry_date INTO v_batch, v_expiry FROM public.batches b
         WHERE b.company_id = v_company AND b.item_id = l.item_id AND b.batch_number = l.batch_number;
        IF v_batch IS NULL THEN
          INSERT INTO public.batches (company_id, item_id, batch_number, expiry_date)
          VALUES (v_company, l.item_id, l.batch_number, l.expiry_date)
          ON CONFLICT (company_id, item_id, batch_number) DO NOTHING
          RETURNING id INTO v_batch;
          IF v_batch IS NULL THEN
            SELECT b.id, b.expiry_date INTO v_batch, v_expiry FROM public.batches b
             WHERE b.company_id = v_company AND b.item_id = l.item_id AND b.batch_number = l.batch_number;
            IF l.expiry_date IS NOT NULL AND l.expiry_date IS DISTINCT FROM v_expiry THEN
              RAISE EXCEPTION 'batch_expiry_conflict';
            END IF;
          END IF;
        ELSIF l.expiry_date IS NOT NULL AND l.expiry_date IS DISTINCT FROM v_expiry THEN
          RAISE EXCEPTION 'batch_expiry_conflict';
        END IF;
      END IF;
      v_move := app._post_stock_movement(
        l.item_id, r.location_id, v_batch, 'receipt', l.qty_base, l.line_total_centimes,
        'receipt_line', l.id, NULL, now(), l.vat_centimes);
      UPDATE public.receipt_lines SET batch_id = v_batch, stock_movement_id = v_move WHERE id = l.id;
    END LOOP;

    UPDATE public.receipts
       SET status = 'posted', number = v_number, year = v_year, posted_by = app.current_user_id(), posted_at = now(),
           needs_check = false, check_reason = NULL
     WHERE id = r.id;
    IF r.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = r.ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN v_number;
  END
  $function$;
ALTER FUNCTION app._post_receipt(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._post_receipt(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.cancel_receipt(p_receipt_id uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_company uuid;
    r public.receipts%ROWTYPE;
    l record;
  BEGIN
    PERFORM app.require_permission('purchases.post');
    v_company := app.current_company_id();
    SELECT * INTO r FROM public.receipts rc WHERE rc.company_id = v_company AND rc.id = p_receipt_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_reason IS NULL OR btrim(p_reason) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF r.status = 'cancelled' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF r.status = 'posted' THEN
      IF app._receipt_linked(r.id) THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
      -- 0901: company row (share), then the item_costs row of every item to mirror in item_id order, before the
      -- first reversal (the 0756 order of app._post_receipt / app.transfer_stock_batch_once).
      PERFORM app._lock_stock_items(v_company, ARRAY(
        SELECT sm.item_id
          FROM public.receipt_lines x
          JOIN public.stock_movements sm ON sm.company_id = x.company_id AND sm.id = x.stock_movement_id
         WHERE x.company_id = v_company AND x.receipt_id = r.id));
      FOR l IN
        SELECT x.id, x.stock_movement_id, u.id AS use_id, u.project_id AS use_project
          FROM public.receipt_lines x
          -- 1604: what this receipt wrote out at once (app.tg_site_direct_use) and is not undone yet: a service received for a
          -- project, whatever the type of the item is today; also goods of a site that was direct then and is not any more
          -- (else other goods of the store would leave and the project would keep the cost). Goods of a site that is direct
          -- today keep their own cancellation (app.cancel_direct_receipt_once).
          LEFT JOIN public.stock_movements u ON u.company_id = x.company_id AND u.source_type = 'site_direct'
                AND u.source_id = x.stock_movement_id
                AND (app._is_service_item(x.item_id)
                     OR NOT EXISTS (SELECT 1 FROM public.locations lo WHERE lo.company_id = u.company_id AND lo.id = u.location_id
                                       AND lo.kind = 'site' AND lo.site_mode = 'direct'))
                AND NOT EXISTS (SELECT 1 FROM public.stock_movements rv WHERE rv.reverses_id = u.id)
         WHERE x.company_id = v_company AND x.receipt_id = r.id AND x.stock_movement_id IS NOT NULL
         ORDER BY x.position
      LOOP
        IF l.use_id IS NOT NULL THEN -- 1604: that use first; the costs of a closed project do not change
          PERFORM app._require_open_project(l.use_project);
          PERFORM app._reverse_stock_movement(l.use_id, p_reason, 'receipt_line', l.id);
        END IF;
        PERFORM app._reverse_stock_movement(l.stock_movement_id, p_reason, 'receipt_line', l.id);
      END LOOP;
    ELSIF r.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'rejected', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = r.ai_proposal_id AND status = 'proposed';
    END IF;
    UPDATE public.receipts
       SET status = 'cancelled', cancel_reason = btrim(p_reason), cancelled_by = app.current_user_id(), cancelled_at = now()
     WHERE id = r.id;
  END
  $function$;
ALTER FUNCTION app.cancel_receipt(uuid, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.cancel_receipt(uuid, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app._receipt_line_received(p_receipt_line_id uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
    SELECT coalesce(m.qty_base, rl.qty_base) -- 1604: a received service has no movement
      FROM public.receipt_lines rl
      JOIN public.receipts r ON r.company_id = rl.company_id AND r.id = rl.receipt_id AND r.status = 'posted'
      LEFT JOIN public.stock_movements m ON m.id = rl.stock_movement_id
     WHERE rl.company_id = app.current_company_id() AND rl.id = p_receipt_line_id
  $function$;
ALTER FUNCTION app._receipt_line_received(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._receipt_line_received(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app._receipt_line_returned(p_receipt_line_id uuid, p_except uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
    SELECT (
      coalesce((SELECT sum(rl.qty_base)
                  FROM public.supplier_return_lines rl
                  JOIN public.supplier_returns r ON r.company_id = rl.company_id AND r.id = rl.supplier_return_id
                 WHERE rl.company_id = app.current_company_id() AND rl.receipt_line_id = p_receipt_line_id
                   AND r.status = 'posted' AND r.id IS DISTINCT FROM p_except), 0)
      -- 1604: a credit note taking back a service has no movement: its quantity
      + coalesce((SELECT sum(coalesce(-m.qty_base, app.to_base_qty(cl.item_id, cl.unit_id, cl.return_qty)))
                    FROM public.supplier_invoice_lines cl
                    JOIN public.supplier_invoices cn ON cn.company_id = cl.company_id AND cn.id = cl.supplier_invoice_id
                    LEFT JOIN public.stock_movements m ON m.id = cl.stock_movement_id AND m.movement_type = 'supplier_return'
                    JOIN public.supplier_invoice_lines ol
                      ON ol.company_id = cl.company_id
                     AND ol.id = coalesce(cl.original_line_id, app._sr_original_line(cn.corrects_id, cl.id))
                   WHERE cl.company_id = app.current_company_id() AND cn.kind = 'credit_note' AND cn.status = 'confirmed'
                     AND cl.return_qty IS NOT NULL AND cl.unit_id IS NOT NULL AND cl.supplier_return_line_id IS NULL
                     AND ol.receipt_line_id = p_receipt_line_id
                     AND cn.corrects_id IN (SELECT x.supplier_invoice_id FROM public.supplier_invoice_lines x
                                             WHERE x.company_id = app.current_company_id() AND x.receipt_line_id = p_receipt_line_id)), 0)
    )::numeric(14,3)
  $function$;
ALTER FUNCTION app._receipt_line_returned(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._receipt_line_returned(uuid, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.receipt_line_open_qty(p_receipt_line_id uuid)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_company uuid;
    v_received numeric;
  BEGIN
    PERFORM app.require_permission('purchases.view');
    v_company := app.current_company_id();
    PERFORM 1 FROM public.receipt_lines rl WHERE rl.company_id = v_company AND rl.id = p_receipt_line_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT coalesce(m.qty_base, CASE WHEN r.status = 'posted' THEN rl.qty_base END) -- 1604: a service has no movement
      INTO v_received
      FROM public.receipt_lines rl
      JOIN public.receipts r ON r.company_id = rl.company_id AND r.id = rl.receipt_id
      LEFT JOIN public.stock_movements m ON m.id = rl.stock_movement_id
     WHERE rl.company_id = v_company AND rl.id = p_receipt_line_id;
    IF v_received IS NULL THEN
      RETURN NULL;
    END IF;
    RETURN v_received - app._receipt_line_invoiced_qty(p_receipt_line_id);
  END
  $function$;
ALTER FUNCTION app.receipt_line_open_qty(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.receipt_line_open_qty(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.receipt_line_open_qty(uuid) TO app_user;

CREATE OR REPLACE FUNCTION app._po_bill_lines(p_po_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    c uuid := app.current_company_id();
    v_incl boolean;
    pl record;
    a record;
    i integer;
    v_ids uuid[];
    v_qtys numeric[];
    v_out jsonb := '[]'::jsonb;
    v_left numeric;
    v_billed_qty numeric;
    v_billed_ttc bigint;
    v_billed_vat bigint;
    v_total_qty numeric;
    v_target_ttc bigint;
    v_target_vat bigint;
    v_ttc bigint;
    v_vat bigint;
    v_cum numeric;
    v_prev_ttc bigint;
    v_prev_vat bigint;
    v_cum_ttc bigint;
    v_cum_vat bigint;
    v_price numeric;
    v_rate integer;
    v_unver boolean;
  BEGIN
    SELECT o.prices_include_vat INTO v_incl FROM public.purchase_orders o WHERE o.company_id = c AND o.id = p_po_id;
    FOR pl IN
      SELECT l.id, l.item_id, l.qty, l.qty_base, l.unit_price_centimes, l.vat_rate_bp, l.price_source,
             l.line_total_centimes, l.vat_centimes, i.base_unit_id, i.name AS item_name
        FROM public.purchase_order_lines l
        JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
       WHERE l.company_id = c AND l.purchase_order_id = p_po_id
       ORDER BY l.position
    LOOP
      SELECT coalesce(array_agg(x.id ORDER BY x.receipt_date, x.number, x.position, x.id) FILTER (WHERE x.received - (x.billed - x.credited) > 0), '{}'),
             coalesce(array_agg(x.received - (x.billed - x.credited) ORDER BY x.receipt_date, x.number, x.position, x.id) FILTER (WHERE x.received - (x.billed - x.credited) > 0), '{}'),
             coalesce(sum(x.received - (x.billed - x.credited)) FILTER (WHERE x.received - (x.billed - x.credited) > 0), 0),
             coalesce(sum(x.billed), 0),
             coalesce(sum(x.billed_ttc), 0)::bigint,
             coalesce(sum(x.billed_vat), 0)::bigint
        INTO v_ids, v_qtys, v_left, v_billed_qty, v_billed_ttc, v_billed_vat
        FROM (
          -- STK-04.3: what was received and NOT sent back (posted supplier returns, stock-moving credit notes)
          SELECT rl.id, rc.receipt_date, rc.number, rl.position,
                 coalesce(m.qty_base, rl.qty_base) /* 1604 */ - app._receipt_line_returned(rl.id, NULL) AS received,
                 coalesce(b.qty, 0) AS billed,
                 app._receipt_line_credited(rl.id) AS credited,
                 coalesce(b.ttc, 0) AS billed_ttc,
                 coalesce(b.vat, 0) AS billed_vat
            FROM public.receipt_lines rl
            JOIN public.receipts rc ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id
            LEFT JOIN public.stock_movements m ON m.id = rl.stock_movement_id -- 1604: none for a received service
            LEFT JOIN LATERAL (
              SELECT sum(q.qty) AS qty,
                     sum(coalesce(q.line_total_centimes,
                                  round(pl.line_total_centimes::numeric * q.qty / pl.qty_base)::bigint)) AS ttc,
                     sum(coalesce(q.vat_centimes,
                                  least(coalesce(q.line_total_centimes, pl.line_total_centimes),
                                        round(pl.vat_centimes::numeric * q.qty / pl.qty_base)::bigint))) AS vat
                FROM (
                  SELECT CASE WHEN si.status = 'confirmed' THEN coalesce(il.matched_qty_base, m.qty_base, rl.qty_base)
                              ELSE app.to_base_qty(il.item_id, coalesce(il.unit_id, pl.base_unit_id), il.qty) END AS qty,
                         il.line_total_centimes, il.vat_centimes
                    FROM public.supplier_invoice_lines il
                    JOIN public.supplier_invoices si ON si.company_id = il.company_id AND si.id = il.supplier_invoice_id
                   WHERE il.company_id = c AND il.receipt_line_id = rl.id AND si.kind = 'invoice'
                     AND (si.status = 'confirmed' OR (si.status IN ('proposed', 'needs_check') AND il.qty IS NOT NULL))
                ) q
            ) b ON true
           WHERE rl.company_id = c AND rl.po_line_id = pl.id AND rc.status = 'posted'
        ) x;
      CONTINUE WHEN v_left <= 0;

      v_total_qty := v_billed_qty + v_left;
      IF v_total_qty = pl.qty_base THEN
        v_target_ttc := pl.line_total_centimes;
        v_target_vat := pl.vat_centimes;
      ELSIF pl.price_source = 'unit_price' THEN
        SELECT * INTO a FROM app._line_amounts(v_total_qty * pl.qty / pl.qty_base, pl.unit_price_centimes, pl.vat_rate_bp, v_incl);
        v_target_ttc := a.ttc;
        v_target_vat := a.vat;
      ELSE
        v_target_ttc := round(pl.line_total_centimes::numeric * v_total_qty / pl.qty_base)::bigint;
        v_target_vat := round(pl.vat_centimes::numeric * v_total_qty / pl.qty_base)::bigint;
      END IF;

      v_ttc := greatest(0::bigint, v_target_ttc - v_billed_ttc);
      v_vat := least(v_ttc, greatest(0::bigint, v_target_vat - v_billed_vat));

      -- Reuse the exact reconstruction from 0099 on the whole typed line.
      -- Receipt slices may distribute rounding cents differently from the source.
      v_rate := pl.vat_rate_bp;
      v_unver := false;
      IF pl.price_source = 'typed_total' AND pl.vat_centimes > 0 THEN
        v_unver := true;
        v_price := round((CASE WHEN v_incl THEN pl.line_total_centimes
                               ELSE pl.line_total_centimes - pl.vat_centimes END)::numeric / pl.qty);
        -- Legacy typed amounts are bigint. Check the priced-line bounds before casting.
        IF v_price <= 1000000000000 AND v_price * pl.qty <= 1000000000000 THEN
          SELECT CASE WHEN count(*) = 1 THEN min(r.rate_bp) END INTO v_rate
            FROM public.vat_rates r
            CROSS JOIN LATERAL app._line_amounts(pl.qty, v_price::bigint, r.rate_bp, v_incl) fit
           WHERE r.company_id = c AND fit.ttc = pl.line_total_centimes AND fit.vat = pl.vat_centimes;
        END IF;
        -- P1-16 residual: a rate that is not found (none or several fit, or the line is out of bounds) marks the line "to check".
        -- The VAT stays as typed.
        v_unver := v_rate IS NULL;
      END IF;

      v_cum := 0;
      v_prev_ttc := 0;
      v_prev_vat := 0;
      FOR i IN 1 .. cardinality(v_ids) LOOP
        v_cum := v_cum + v_qtys[i];
        v_cum_ttc := round(v_ttc::numeric * v_cum / v_left)::bigint;
        v_cum_vat := round(v_vat::numeric * v_cum / v_left)::bigint;
        v_out := v_out || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
          'item_id', pl.item_id, 'description', pl.item_name, 'unit_id', pl.base_unit_id, 'qty', v_qtys[i],
          'line_total_centimes', v_cum_ttc - v_prev_ttc, 'vat_centimes', v_cum_vat - v_prev_vat,
          'vat_rate_bp', v_rate, 'receipt_line_id', v_ids[i],
          'vat_unverified', CASE WHEN v_unver THEN true END)));
        v_prev_ttc := v_cum_ttc;
        v_prev_vat := v_cum_vat;
      END LOOP;
    END LOOP;
    -- A proposed or confirmed bill covers the service. A refusal releases it.
    SELECT v_out || coalesce(jsonb_agg(jsonb_build_object(
             'description', svc.service_label, 'qty', svc.qty, 'line_total_centimes', svc.line_total_centimes,
             'vat_centimes', svc.vat_centimes, 'vat_rate_bp', svc.vat_rate_bp, 'project_id', o.project_id,
             'po_service_line_id', svc.id) ORDER BY svc.position),'[]'::jsonb)
      INTO v_out FROM public.purchase_order_lines svc JOIN public.purchase_orders o ON o.company_id=svc.company_id AND o.id=svc.purchase_order_id
     WHERE svc.company_id=c AND svc.purchase_order_id=p_po_id AND svc.service_label IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.supplier_invoice_lines il JOIN public.supplier_invoices si ON si.id=il.supplier_invoice_id
        WHERE il.company_id=c AND il.po_service_line_id=svc.id AND si.status IN ('proposed','needs_check','confirmed'));
    RETURN v_out;
  END
  $function$;
ALTER FUNCTION app._po_bill_lines(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._po_bill_lines(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.confirm_supplier_invoice(p_id uuid, p_receive_location_id uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_company uuid;
    v_basis app.cost_basis;
    v_now_basis app.cost_basis;
    s public.supplier_invoices%ROWTYPE;
    l public.supplier_invoice_lines%ROWTYPE;
    rl public.receipt_lines%ROWTYPE;
    v_location uuid;
    v_sum bigint;
    v_vat bigint;
    v_nulls integer;
    v_n integer;
    v_corrected_total bigint;
    v_credited bigint;
    v_rc_status app.receipt_status;
    v_rc_supplier uuid;
    v_tracks boolean;
    v_qty_base numeric(14,3);
    v_received numeric;
    v_this numeric;
    v_year integer;
    v_number integer;
    v_receipt uuid;
    v_rline uuid;
    v_rpos integer := 0;
    v_rvalue bigint;
    v_rvat bigint;
    v_rmove_seq bigint;
    v_rmove_at timestamptz;
    v_receipt_value bigint;
    v_invoice_value bigint;
    v_diff bigint;
    v_posted bigint;
    v_unposted bigint;
    v_unposted_reason text;
    v_onhand numeric;
    v_item_value bigint;
    v_move uuid;
    v_allocations jsonb;
    v_part jsonb;
    v_prior numeric;
    v_eligible numeric;
    v_rline_returned numeric;
    v_rline_received numeric;
    v_orig_rl uuid;
    v_cands uuid[];
    v_link record;
    v_service boolean; -- 1604
  BEGIN
    PERFORM app.require_permission('purchases.post');
    v_company := app.current_company_id();
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status NOT IN ('proposed', 'needs_check') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    -- 0099: the orders behind its receipt lines, the lock app._po_bill_lines' callers take (ids in order).
    PERFORM app._lock_bill_orders(s.id, NULL);
    IF p_receive_location_id IS NOT NULL THEN
      SELECT x.id INTO v_location FROM public.locations x WHERE x.company_id = v_company AND x.id = p_receive_location_id;
      IF v_location IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    ELSE
      SELECT x.id INTO v_location FROM public.locations x WHERE x.company_id = v_company AND x.is_default;
    END IF;

    -- Header checks.
    IF s.supplier_id IS NULL OR s.supplier_ref IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF s.invoice_date IS NULL OR s.invoice_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT count(*), sum(x.line_total_centimes), sum(x.vat_centimes),
           count(*) FILTER (WHERE x.line_total_centimes IS NULL OR x.vat_centimes IS NULL)
      INTO v_n, v_sum, v_vat, v_nulls
      FROM public.supplier_invoice_lines x WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF s.total_centimes IS NULL OR s.vat_centimes IS NULL OR v_nulls > 0
       OR v_sum <> s.total_centimes OR v_vat <> s.vat_centimes THEN
      RAISE EXCEPTION 'totals_mismatch';
    END IF;
    IF EXISTS (
         SELECT 1 FROM public.supplier_invoices d
          WHERE d.company_id = v_company AND d.supplier_id = s.supplier_id AND d.kind = s.kind AND d.status = 'confirmed'
            AND d.id <> s.id AND lower(btrim(d.supplier_ref)) = lower(btrim(s.supplier_ref))) THEN
      RAISE EXCEPTION 'duplicate_document';
    END IF;
    IF s.corrects_id IS NOT NULL THEN
      SELECT x.total_centimes INTO v_corrected_total FROM public.supplier_invoices x
       WHERE x.company_id = v_company AND x.id = s.corrects_id AND x.kind = 'invoice' AND x.status = 'confirmed'
         AND x.supplier_id = s.supplier_id
         FOR UPDATE;
      IF v_corrected_total IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT coalesce(sum(x.total_centimes), 0) INTO v_credited FROM public.supplier_invoices x
       WHERE x.company_id = v_company AND x.corrects_id = s.corrects_id AND x.status = 'confirmed';
      IF v_credited + s.total_centimes > v_corrected_total THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
    END IF;

    -- 0593 (review fix): no double exit. A credit-note return line not linked to a supplier return is linked
    -- here when exactly ONE posted return line of the same supplier and item (on the original invoice line's
    -- receipt line when there is one) still has quantity no confirmed credit note covers; several -> refused with
    -- supplier_return_link_required (the user picks); none -> the line moves stock as before. Then per return line:
    -- what confirmed notes and this note's linked lines credit <= what the return took (partial credits allowed;
    -- else supplier_return_link_invalid). Locks: the receipt lines of the original bill, then the candidate return
    -- lines, each set in id order (as app.supplier_return_post_once and app.supplier_return_cancel_once).
    IF s.kind = 'credit_note' THEN
      PERFORM 1 FROM public.receipt_lines x
       WHERE x.company_id = v_company AND x.id IN (SELECT o.receipt_line_id FROM public.supplier_invoice_lines o
                                                    WHERE o.company_id = v_company AND o.supplier_invoice_id = s.corrects_id)
       ORDER BY x.id FOR UPDATE;
      PERFORM 1 FROM public.supplier_return_lines x
        JOIN public.supplier_returns r ON r.company_id = x.company_id AND r.id = x.supplier_return_id
       WHERE x.company_id = v_company AND r.status = 'posted' AND r.supplier_id = s.supplier_id
         AND x.item_id IN (SELECT o.item_id FROM public.supplier_invoice_lines o
                            WHERE o.company_id = v_company AND o.supplier_invoice_id = s.id AND o.return_qty IS NOT NULL)
       ORDER BY x.id FOR UPDATE OF x;
      FOR l IN SELECT * FROM public.supplier_invoice_lines x
                WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.item_id IS NOT NULL
                  AND x.return_qty IS NOT NULL AND x.supplier_return_line_id IS NULL
                ORDER BY x.position LOOP
        v_orig_rl := NULL;
        IF s.corrects_id IS NOT NULL THEN
          SELECT o.receipt_line_id INTO v_orig_rl FROM public.supplier_invoice_lines o
           WHERE o.company_id = v_company AND o.supplier_invoice_id = s.corrects_id
             AND o.id = coalesce(l.original_line_id, app._sr_original_line(s.corrects_id, l.id));
        END IF;
        SELECT coalesce(array_agg(x.id ORDER BY x.id), '{}') INTO v_cands
          FROM public.supplier_return_lines x
          JOIN public.supplier_returns r ON r.company_id = x.company_id AND r.id = x.supplier_return_id
         WHERE x.company_id = v_company AND r.status = 'posted' AND r.supplier_id = s.supplier_id AND x.item_id = l.item_id
           AND (v_orig_rl IS NULL OR x.receipt_line_id = v_orig_rl)
           AND x.qty_base > app._sr_line_credited(x.id, s.id);
        IF cardinality(v_cands) > 1 THEN
          RAISE EXCEPTION 'supplier_return_link_required' USING DETAIL = format('Line %s', l.position);
        ELSIF cardinality(v_cands) = 1 THEN
          UPDATE public.supplier_invoice_lines x SET supplier_return_line_id = v_cands[1] WHERE x.id = l.id;
        END IF;
      END LOOP;
      v_orig_rl := NULL;
      FOR v_link IN SELECT DISTINCT o.supplier_return_line_id AS id FROM public.supplier_invoice_lines o
                     WHERE o.company_id = v_company AND o.supplier_invoice_id = s.id AND o.supplier_return_line_id IS NOT NULL LOOP
        IF app._sr_line_credited(v_link.id, s.id) >
           (SELECT x.qty_base FROM public.supplier_return_lines x WHERE x.company_id = v_company AND x.id = v_link.id) THEN
          RAISE EXCEPTION 'supplier_return_link_invalid';
        END IF;
      END LOOP;
    END IF;

    -- 0901: the receipts (share) and receipt lines (update) this bill matches, each set in id order, before the
    -- line checks below re-take them one line at a time (two bills matching [rlB, rlA] and [rlA, rlB] no longer
    -- deadlock). Receipt before receipt line, as in those checks.
    IF s.kind = 'invoice' THEN
      PERFORM 1 FROM public.receipts rc
       WHERE rc.company_id = v_company
         AND rc.id IN (SELECT x.receipt_id FROM public.receipt_lines x
                        JOIN public.supplier_invoice_lines o ON o.company_id = x.company_id AND o.receipt_line_id = x.id
                       WHERE x.company_id = v_company AND o.supplier_invoice_id = s.id AND o.item_id IS NOT NULL)
       ORDER BY rc.id FOR SHARE;
      PERFORM 1 FROM public.receipt_lines x
       WHERE x.company_id = v_company
         AND x.id IN (SELECT o.receipt_line_id FROM public.supplier_invoice_lines o
                       WHERE o.company_id = v_company AND o.supplier_invoice_id = s.id AND o.item_id IS NOT NULL)
       ORDER BY x.id FOR UPDATE;
    END IF;

    -- Convert once, after the sorted receipt locks. The window assigns each line a
    -- disjoint interval on its receipt. Previously confirmed quantities occupy the prefix.
    WITH converted AS MATERIALIZED (
      SELECT x.id, x.position, x.item_id, x.receipt_line_id AS receipt,
             CASE WHEN s.kind = 'credit_note' AND s.corrects_id IS NOT NULL THEN
               (SELECT o.receipt_line_id FROM public.supplier_invoice_lines o
                 WHERE o.company_id = v_company AND o.supplier_invoice_id = s.corrects_id
                   AND o.id = coalesce(x.original_line_id, app._sr_original_line(s.corrects_id, x.id))) END AS original,
             CASE WHEN x.unit_id IS NOT NULL AND coalesce(x.return_qty,x.qty) IS NOT NULL THEN
               app.to_base_qty(x.item_id, x.unit_id, coalesce(x.return_qty,x.qty)) END AS qty
        FROM public.supplier_invoice_lines x
       WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.item_id IS NOT NULL
         AND (s.kind = 'invoice' OR (x.return_qty IS NOT NULL AND x.supplier_return_line_id IS NULL))
    ), receipts AS MATERIALIZED (
      SELECT k.receipt, app._receipt_line_invoiced_qty(k.receipt) AS billed
        FROM (SELECT DISTINCT receipt FROM converted WHERE receipt IS NOT NULL) k
    ), parts AS (
      SELECT x.*, coalesce(r.billed, 0) AS billed,
             sum(x.qty) OVER (PARTITION BY x.receipt ORDER BY x.position) - x.qty AS earlier,
             sum(x.qty) OVER (PARTITION BY x.receipt, x.original) AS total,
             coalesce(sum(x.qty) FILTER (WHERE x.receipt IS NOT NULL)
               OVER (PARTITION BY x.item_id ORDER BY x.position ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS used
        FROM converted x LEFT JOIN receipts r USING (receipt)
    )
    SELECT jsonb_object_agg(p.id, to_jsonb(p)) INTO v_allocations FROM parts p;

    -- Line checks (no write yet).
    FOR l IN SELECT * FROM public.supplier_invoice_lines x WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id ORDER BY x.position LOOP
      v_part := v_allocations -> l.id::text;
      PERFORM app._require_open_project(l.project_id);
      IF s.kind = 'invoice' AND l.return_qty IS NOT NULL OR s.kind = 'credit_note' AND l.receipt_line_id IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF l.item_id IS NULL THEN
        IF l.receipt_line_id IS NOT NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
        IF l.supplier_return_line_id IS NOT NULL THEN
          RAISE EXCEPTION 'supplier_return_link_invalid';
        END IF;
        CONTINUE;
      END IF;
      -- 0593: a credit-note line linked to a posted supplier return (its goods already left): checked again under
      -- the return line's lock (app.supplier_return_cancel_once takes the same lock), no second movement below.
      IF l.supplier_return_line_id IS NOT NULL THEN
        PERFORM 1 FROM public.supplier_return_lines x WHERE x.company_id = v_company AND x.id = l.supplier_return_line_id FOR UPDATE;
        PERFORM app._sr_link_check(s, l, l.supplier_return_line_id);
        CONTINUE;
      END IF;
      SELECT i.tracks_batches, i.item_type IS NOT DISTINCT FROM 'service' INTO v_tracks, v_service -- 1604
        FROM public.items i WHERE i.company_id = v_company AND i.id = l.item_id;
      IF s.kind = 'invoice' AND l.receipt_line_id IS NOT NULL THEN
        SELECT * INTO rl FROM public.receipt_lines x WHERE x.company_id = v_company AND x.id = l.receipt_line_id;
        SELECT rc.status, rc.supplier_id INTO v_rc_status, v_rc_supplier
          FROM public.receipts rc WHERE rc.company_id = v_company AND rc.id = rl.receipt_id
           AND (rc.purchase_order_id IS NULL OR EXISTS (
             SELECT 1 FROM public.purchase_orders po WHERE po.company_id = v_company
               AND po.id = rc.purchase_order_id AND po.supplier_id = s.supplier_id))
           AND (rl.po_line_id IS NULL OR EXISTS (
             SELECT 1 FROM public.purchase_order_lines pl WHERE pl.company_id = v_company
               AND pl.id = rl.po_line_id AND pl.item_id = rl.item_id AND pl.purchase_order_id = rc.purchase_order_id))
           FOR SHARE;
        -- 1604: a posted receipt line without a stock movement is a received service: billed like the others.
        IF v_rc_status IS DISTINCT FROM 'posted' OR v_rc_supplier IS DISTINCT FROM s.supplier_id OR rl.item_id IS DISTINCT FROM l.item_id THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        -- Serialises two invoices matching the same receipt line.
        PERFORM 1 FROM public.receipt_lines x WHERE x.id = rl.id FOR UPDATE;
        IF l.qty IS NULL OR l.unit_id IS NULL THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        v_qty_base := (v_part->>'qty')::numeric;
        IF v_qty_base <= 0 THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        v_received := coalesce((SELECT m.qty_base FROM public.stock_movements m WHERE m.id = rl.stock_movement_id), rl.qty_base); -- 1604
        IF (v_part->>'billed')::numeric + (v_part->>'total')::numeric > v_received THEN
          RAISE EXCEPTION 'over_invoiced';
        END IF;
      ELSIF s.kind = 'invoice' OR l.return_qty IS NOT NULL THEN
        -- Received now (invoice) or sent back (credit note): needs a quantity, a conversion, no batch.
        IF coalesce(l.return_qty, l.qty) IS NULL OR l.unit_id IS NULL THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        v_qty_base := (v_part->>'qty')::numeric;
        IF v_qty_base <= 0 THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        IF v_tracks AND NOT v_service THEN -- 1604
          RAISE EXCEPTION 'batch_required';
        END IF;
        IF v_location IS NULL AND NOT (v_service AND s.kind = 'credit_note') THEN -- 1604: a credited service leaves no store
          RAISE EXCEPTION 'invalid_event';
        END IF;
        -- 0593: a credit note sending back goods of a receipt line (through its original invoice line) never
        -- takes more than received minus what returns and other credit notes already took (over_returned),
        -- under the receipt line's lock (app.supplier_return_post_once takes the same lock).
        IF s.kind = 'credit_note' AND s.corrects_id IS NOT NULL THEN
          v_orig_rl := (v_part->>'original')::uuid;
          IF v_orig_rl IS NOT NULL THEN
            PERFORM 1 FROM public.receipt_lines x WHERE x.company_id = v_company AND x.id = v_orig_rl FOR UPDATE;
            v_rline_received := app._receipt_line_received(v_orig_rl);
            v_rline_returned := app._receipt_line_returned(v_orig_rl, NULL);
            v_this := (v_part->>'total')::numeric;
            IF v_rline_received IS NOT NULL AND v_rline_returned + v_this > v_rline_received THEN
              RAISE EXCEPTION 'over_returned';
            END IF;
          END IF;
          v_orig_rl := NULL;
        END IF;
      END IF;
    END LOOP;

    -- Our number (lock order: document rows -> counters -> item_costs).
    v_year := extract(year FROM app.today())::integer;
    v_number := app.next_document_number(v_company, 'supplier_invoice', v_year);

    -- 0901: one order for every stock row this bill touches. When it makes a receipt (goods received now), that
    -- receipt's 'receipt' counter row first (app._post_receipt takes counter -> item_costs and re-takes it below,
    -- already held), then the company row (share) and the item_costs rows in item_id order: the items received now,
    -- the matched items (price difference), the items sent back.
    IF s.kind = 'invoice' AND EXISTS (SELECT 1 FROM public.supplier_invoice_lines x
                                       WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id
                                         AND x.item_id IS NOT NULL AND x.receipt_line_id IS NULL) THEN
      PERFORM 1 FROM public.document_counters dc
       WHERE dc.company_id = v_company AND dc.doc_type = 'receipt'
         AND dc.year = extract(year FROM s.invoice_date)::integer
         FOR UPDATE;
    END IF;
    PERFORM app._lock_stock_items(v_company, ARRAY(
      SELECT x.item_id FROM public.supplier_invoice_lines x
       WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.item_id IS NOT NULL
         AND (s.kind = 'invoice' OR (x.return_qty IS NOT NULL AND x.supplier_return_line_id IS NULL))));

    -- Effects. First the goods received now (their receipt takes the 'receipt' counter before any
    -- item_costs lock), then the price differences and the returns.
    IF s.kind = 'invoice' THEN
      FOR l IN SELECT * FROM public.supplier_invoice_lines x
                WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.item_id IS NOT NULL
                  AND x.receipt_line_id IS NULL
                ORDER BY x.position LOOP
        IF v_receipt IS NULL THEN
          INSERT INTO public.receipts (company_id, supplier_id, receipt_date, supplier_ref, location_id, drafted_by)
          VALUES (v_company, s.supplier_id, s.invoice_date, s.supplier_ref, v_location, app.current_user_id())
          RETURNING id INTO v_receipt;
        END IF;
        v_rpos := v_rpos + 1;
        INSERT INTO public.receipt_lines (company_id, receipt_id, position, item_id, description, unit_id, qty,
                                          line_total_centimes, vat_centimes)
        VALUES (v_company, v_receipt, v_rpos, l.item_id, l.description, l.unit_id, l.qty, l.line_total_centimes, l.vat_centimes)
        RETURNING id INTO v_rline;
        UPDATE public.supplier_invoice_lines SET receipt_line_id = v_rline WHERE id = l.id;
      END LOOP;
      IF v_receipt IS NOT NULL THEN
        PERFORM app._post_receipt(v_receipt);
        UPDATE public.supplier_invoice_lines il
           SET stock_movement_id = x.stock_movement_id, matched_qty_base = coalesce(m.qty_base, x.qty_base) -- 1604
          FROM public.receipt_lines x LEFT JOIN public.stock_movements m ON m.id = x.stock_movement_id
         WHERE x.id = il.receipt_line_id AND x.receipt_id = v_receipt AND il.supplier_invoice_id = s.id;
      END IF;
    END IF;

    FOR l IN SELECT * FROM public.supplier_invoice_lines x
              WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.item_id IS NOT NULL
              ORDER BY x.position LOOP
      v_part := v_allocations -> l.id::text;
      IF s.kind = 'invoice' AND v_part->>'receipt' IS NOT NULL THEN
        v_qty_base := (v_part->>'qty')::numeric;
        -- 1604: a received service has no stock value to compare with or to correct: its billed quantity only.
        IF EXISTS (SELECT 1 FROM public.receipt_lines x
                    WHERE x.company_id = v_company AND x.id = l.receipt_line_id AND x.stock_movement_id IS NULL) THEN
          UPDATE public.supplier_invoice_lines SET matched_qty_base = v_qty_base WHERE id = l.id;
          CONTINUE;
        END IF;
        SELECT m.value_centimes, m.vat_centimes, m.qty_base, m.seq, m.created_at
          INTO v_rvalue, v_rvat, v_received, v_rmove_seq, v_rmove_at
          FROM public.receipt_lines x JOIN public.stock_movements m ON m.id = x.stock_movement_id
         WHERE x.company_id = v_company AND x.id = l.receipt_line_id;
        SELECT c.cost_basis INTO v_now_basis FROM public.companies c WHERE c.id = v_company;
        -- 0729 (W3-A5): compare on the cost basis in force when the matched receipt movement was written.
        v_basis := app._cost_basis_at_movement(v_company, v_rmove_seq, v_rmove_at);
        -- Carry fractional centimes forward. The last slice consumes the exact residual.
        v_prior := (v_part->>'billed')::numeric + (v_part->>'earlier')::numeric;
        v_receipt_value := div(v_rvalue::numeric * (v_prior + v_qty_base), v_received)
                         - div(v_rvalue::numeric * v_prior, v_received);
        v_invoice_value := CASE WHEN v_basis = 'ht' THEN l.line_total_centimes - l.vat_centimes ELSE l.line_total_centimes END;
        v_diff := v_invoice_value - v_receipt_value;
        -- 0729 (Fable fix #5): when the receipt was TTC before a switch and the company is now HT,
        -- scale a real price difference by HT/TTC (receipt 1200 TTC, bill 1320 TTC -> +100 HT, not +120 TTC).
        IF v_diff <> 0 AND v_basis = 'ttc' AND v_now_basis = 'ht' THEN
          IF l.line_total_centimes > 0 THEN
            v_diff := round(v_diff::numeric * (l.line_total_centimes - l.vat_centimes) / l.line_total_centimes)::bigint;
          ELSIF v_rvalue > 0 THEN
            v_diff := round(v_diff::numeric * (v_rvalue - v_rvat) / v_rvalue)::bigint;
          END IF;
        END IF;
        v_move := NULL;
        v_unposted := NULL;
        v_unposted_reason := NULL;
        IF v_diff <> 0 THEN
          -- Same order as app._post_revaluation: company row (share) -> item_costs.
          PERFORM 1 FROM public.companies c WHERE c.id = v_company FOR SHARE;
          SELECT o_qty, o_value INTO v_onhand, v_item_value FROM app._lock_item_costs(v_company, l.item_id);
          -- Even a zero-difference slice consumes its place in the on-hand budget.
          v_eligible := greatest(0, least(v_qty_base, v_onhand - v_prior,
                                          v_onhand - (v_part->>'used')::numeric));
          IF app._is_service_item(l.item_id) THEN -- 1604: used already; stock a service got before 1604 is not revalued
            v_eligible := 0;
          END IF;
          v_posted := round(v_diff::numeric * v_eligible / v_qty_base)::bigint;
          IF v_posted <> 0 THEN
            v_move := app._post_revaluation(l.item_id, v_posted, 'supplier_invoice_line', l.id, 'supplier_invoice');
          END IF;
          IF v_move IS NOT NULL THEN
            v_unposted := v_diff - v_posted;
            v_unposted_reason := CASE WHEN v_unposted <> 0 THEN 'consumed' END;
          ELSE
            v_unposted := v_diff;
            v_unposted_reason := CASE WHEN v_posted <> 0 THEN 'negative_value' ELSE 'consumed' END;
          END IF;
        END IF;
        UPDATE public.supplier_invoice_lines
           SET matched_qty_base = v_qty_base,
               price_diff_centimes = v_diff,
               price_diff_posted = CASE WHEN v_diff = 0 THEN NULL ELSE v_move IS NOT NULL END,
               price_diff_unposted_centimes = v_unposted,
               price_diff_unposted_reason = v_unposted_reason,
               stock_movement_id = v_move
         WHERE id = l.id;
      ELSIF s.kind = 'credit_note' AND l.return_qty IS NOT NULL AND l.supplier_return_line_id IS NULL
            AND NOT app._is_service_item(l.item_id) THEN -- 1604: a credited service takes nothing out of the stock
        v_qty_base := (v_part->>'qty')::numeric;
        v_move := app._post_stock_movement(
          l.item_id, v_location, NULL, 'supplier_return', v_qty_base, NULL,
          'supplier_invoice_line', l.id, NULL, now(), 0);
        UPDATE public.supplier_invoice_lines SET stock_movement_id = v_move WHERE id = l.id;
      END IF;
    END LOOP;

    UPDATE public.supplier_invoices
       SET status = 'confirmed', check_reason = NULL, number = v_number, year = v_year,
           decided_by = app.current_user_id(), decided_at = now()
     WHERE id = s.id;
    IF s.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = s.ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN v_number;
  END
  $function$;
ALTER FUNCTION app.confirm_supplier_invoice(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.confirm_supplier_invoice(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.confirm_supplier_invoice(uuid, uuid) TO app_user;

CREATE OR REPLACE FUNCTION app.low_stock_items()
 RETURNS TABLE(item_id uuid, qty_base numeric, min_qty_base numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
    SELECT i.id,
           coalesce(sum(l.qty_base) FILTER (WHERE loc.kind <> 'damaged'), 0)::numeric(14,3),
           i.min_qty_base
      FROM public.items i
      LEFT JOIN public.stock_levels l ON l.company_id = i.company_id AND l.item_id = i.id
      LEFT JOIN public.locations loc ON loc.company_id = l.company_id AND loc.id = l.location_id
     WHERE i.company_id = app.current_company_id()
       AND i.active
       AND i.min_qty_base IS NOT NULL
       AND i.item_type IS DISTINCT FROM 'service' -- 1604: no receipt fills it, so it is never to reorder
     GROUP BY i.id, i.code, i.min_qty_base
    HAVING coalesce(sum(l.qty_base) FILTER (WHERE loc.kind <> 'damaged'), 0) < i.min_qty_base
     ORDER BY i.code
  $function$;
ALTER FUNCTION app.low_stock_items() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.low_stock_items() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.low_stock_items() TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 5. Books and last price: received services without a movement
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._ledger_unbilled_lines(p_company uuid, p_as_of date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_set   public.ledger_settings;
    v_acc   uuid;
    v_lines jsonb;
  BEGIN
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = p_company;
    IF NOT FOUND THEN
      RETURN '[]'::jsonb;
    END IF;
    v_acc := (app._ledger_rule(p_company, 'supplier_accruals')).account_id;
    WITH nb AS (
      SELECT rc.supplier_id,
             coalesce(n.nature, CASE WHEN EXISTS (SELECT 1 FROM public.products p WHERE p.company_id = rl.company_id AND p.stock_item_id = rl.item_id)
                                     THEN 'finished' ELSE v_set.default_item_nature END) AS nature,
             coalesce(m.value_centimes, rl.line_total_centimes - CASE WHEN app._cost_basis_at(rl.company_id, rc.posted_at) = 'ht' THEN rl.vat_centimes ELSE 0 END) AS v -- 1604
        FROM public.receipt_lines rl
        JOIN public.receipts rc ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id AND rc.status = 'posted'
        -- 1604: a received service has no movement: its amounts are those of the receipt line, on the day it was posted and
        -- at the cost basis of that day (a later switch from TTC to HT does not change it), as the value of a movement
        LEFT JOIN public.stock_movements m ON m.id = rl.stock_movement_id
        LEFT JOIN public.ledger_item_natures n ON n.company_id = rl.company_id AND n.item_id = rl.item_id
       WHERE rl.company_id = p_company AND coalesce(m.value_centimes, rl.line_total_centimes - CASE WHEN app._cost_basis_at(rl.company_id, rc.posted_at) = 'ht' THEN rl.vat_centimes ELSE 0 END) > 0
         AND rc.supplier_id IS NOT NULL
         AND app._casablanca_day(coalesce(m.occurred_at, rc.posted_at)) <= p_as_of
         AND (v_set.books_start IS NULL OR app._casablanca_day(coalesce(m.occurred_at, rc.posted_at)) >= v_set.books_start)
         AND NOT EXISTS (SELECT 1 FROM public.supplier_invoice_lines sl
                           JOIN public.supplier_invoices si ON si.company_id = sl.company_id AND si.id = sl.supplier_invoice_id
                          WHERE sl.company_id = rl.company_id AND sl.receipt_line_id = rl.id AND si.status = 'confirmed'
                            AND (si.invoice_date IS NULL OR si.invoice_date <= p_as_of))
    ), dr AS (
      SELECT 1 AS ord, k.pkey AS k1, NULL::uuid AS k2,
             jsonb_build_object('account_id', (app._ledger_rule(p_company, k.pkey)).account_id, 'debit', sum(nb.v), 'label', 'Factures non parvenues') AS j
        FROM nb
        JOIN (VALUES ('goods', 'purchase_goods'), ('raw_material', 'purchase_raw'), ('consumable', 'purchase_consumable'),
                     ('packaging', 'purchase_packaging'), ('finished', 'purchase_goods')) AS k (nature, pkey) ON k.nature = nb.nature
       GROUP BY k.pkey
    ), cr AS (
      SELECT 2 AS ord, NULL AS k1, nb.supplier_id AS k2,
             jsonb_build_object('account_id', v_acc, 'credit', sum(nb.v), 'supplier_id', nb.supplier_id, 'label', 'Factures non parvenues') AS j
        FROM nb GROUP BY nb.supplier_id
    )
    SELECT coalesce(jsonb_agg(z.j ORDER BY z.ord, z.k1, z.k2), '[]'::jsonb) INTO v_lines
      FROM (SELECT d.ord, d.k1, d.k2, d.j FROM dr d UNION ALL SELECT c.ord, c.k1, c.k2, c.j FROM cr c) z;
    RETURN v_lines;
  END
  $function$;
ALTER FUNCTION app._ledger_unbilled_lines(uuid, date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_unbilled_lines(uuid, date) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app._ledger_checks_stock(p_as_of date DEFAULT NULL::date)
 RETURNS TABLE(code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_zero    uuid[] := app._ledger_zeroing_ids(app.current_company_id(), p_as_of);
    v_set     public.ledger_settings;
    v_cut     date;
    v_upto    date := coalesce(p_as_of, 'infinity'::date);
    r         record;
    v_val     bigint;
    v_tgt     jsonb;
    v_lock_seq bigint;
    v_exp     bigint;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR NOT v_set.live THEN
      RETURN;
    END IF;
    -- Date up to which the stock movements are compared. NULL = per_move without a date: item_costs, as stored.
    IF v_set.stock_posting = 'monthly' THEN
      SELECT greatest(coalesce(max(p.end_date) FILTER (WHERE p.status = 'locked' AND p.end_date <= v_upto), v_set.books_start - 1), v_set.books_start - 1)
        INTO v_cut FROM public.fiscal_periods p WHERE p.company_id = v_company;
    ELSE
      v_cut := p_as_of;
    END IF;
    -- 0238 (verdict F2 / C3, security read H1): a month locked by app.lock_period_once stores, per stock account, the target its
    -- entry brought the books to. The check expects exactly that (corrected for the item-nature reclass entries made after, and dated after, the lock), so
    -- a movement created later, committing during the lock, or edited afterwards (project_id) never changes the expected value;
    -- the next month entry takes it. A month locked any other way (no stored target) keeps the plain movement rule.
    IF v_set.stock_posting = 'monthly' THEN
      SELECT p.stock_target, p.lock_seq INTO v_tgt, v_lock_seq FROM public.fiscal_periods p
       WHERE p.company_id = v_company AND p.status = 'locked' AND p.end_date = v_cut;
    END IF;

    FOR r IN
      WITH nat AS (
        SELECT i.id AS item_id,
               coalesce(n.nature, CASE WHEN EXISTS (SELECT 1 FROM public.products p WHERE p.company_id = i.company_id AND p.stock_item_id = i.id)
                                       THEN 'finished' ELSE v_set.default_item_nature END) AS nature
          FROM public.items i
          LEFT JOIN public.ledger_item_natures n ON n.company_id = i.company_id AND n.item_id = i.id
         WHERE i.company_id = v_company
      ), map AS (
        SELECT n.nature, n.ord, (app._ledger_rule(v_company, n.skey)).account_id AS stock_acc
          FROM (VALUES ('goods', 1, 'stock_goods'), ('raw_material', 2, 'stock_raw'), ('consumable', 3, 'stock_consumable'),
                       ('packaging', 4, 'stock_packaging'), ('finished', 5, 'stock_finished')) AS n (nature, ord, skey)
      ), mv AS MATERIALIZED (
        -- Speed (Fix A): the Casablanca day of each movement is computed once here, not once per nature and per sum.
        SELECT m.item_id, m.value_centimes, app._casablanca_day(m.occurred_at) AS day
          FROM public.stock_movements m WHERE m.company_id = v_company
      ), val AS (
        SELECT nat.nature,
               CASE WHEN v_cut IS NULL
                    THEN coalesce((SELECT sum(c.total_value_centimes) FROM public.item_costs c
                                    JOIN nat x ON x.item_id = c.item_id WHERE c.company_id = v_company AND x.nature = nat.nature), 0)
                    ELSE coalesce((SELECT sum(m.value_centimes) FROM mv m
                                    JOIN nat x ON x.item_id = m.item_id WHERE x.nature = nat.nature
                                     AND m.day <= v_cut), 0)
               END::bigint AS expected,
               coalesce((SELECT sum(m.value_centimes) FROM mv m
                          JOIN nat x ON x.item_id = m.item_id WHERE x.nature = nat.nature
                           AND m.day <= v_upto), 0)::bigint AS today
          FROM (SELECT DISTINCT nature FROM nat) nat
      )
      SELECT a.id AS account_id, a.code AS account_code, sum(coalesce(val.expected, 0))::bigint AS expected,
             sum(coalesce(val.today, 0))::bigint AS today
        FROM map
        JOIN public.ledger_accounts a ON a.company_id = v_company AND a.id = map.stock_acc
        LEFT JOIN val ON val.nature = map.nature
       GROUP BY a.id, a.code
       ORDER BY a.code
    LOOP
      SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::bigint INTO v_val
        FROM public.ledger_lines l WHERE l.company_id = v_company AND l.account_id = r.account_id AND l.entry_date <= v_upto
           AND l.entry_id <> ALL (v_zero);
      v_exp := r.expected;
      IF v_tgt IS NOT NULL THEN
        -- The stored target is by the natures at the lock. A nature change made AFTER the lock (entry seq above the month's lock_seq)
        -- and dated up to the as-of day moved value the target does not hold: add it. One made BEFORE the lock but dated after the
        -- as-of day is in the target and not in the books at that day: take it out.
        SELECT coalesce((v_tgt ->> r.account_id::text)::bigint, 0)
               + coalesce((SELECT sum(l.debit_centimes - l.credit_centimes)
                             FROM public.ledger_lines l
                             JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
                            WHERE l.company_id = v_company AND l.account_id = r.account_id AND e.source_type = 'ledger_item_nature'
                              AND e.seq > coalesce(v_lock_seq, 0) AND l.entry_date <= v_upto), 0)
               - coalesce((SELECT sum(l.debit_centimes - l.credit_centimes)
                             FROM public.ledger_lines l
                             JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
                            WHERE l.company_id = v_company AND l.account_id = r.account_id AND e.source_type = 'ledger_item_nature'
                              AND e.seq <= coalesce(v_lock_seq, 0) AND l.entry_date > v_upto), 0)
          INTO v_exp;
      END IF;
      RETURN QUERY SELECT 'stock:' || r.account_code, 'Stock en comptabilité = valeur du stock (compte ' || r.account_code || ')',
                          v_exp, v_val, v_val - v_exp, true;
      IF v_set.stock_posting = 'monthly' THEN
        -- Information: today's value of this account's items, not yet in the books until the month is locked.
        RETURN QUERY SELECT 'stock_today:' || r.account_code, 'Valeur du stock aujourd''hui (compte ' || r.account_code || ', information)',
                            r.today, r.today, 0::bigint, false;
      END IF;
    END LOOP;

    -- Information rows (never blocking): expected = actual = the figure, difference 0.
    SELECT coalesce(sum(m.value_centimes), 0)::bigint INTO v_val
      FROM public.stock_movements m JOIN public.locations l ON l.company_id = m.company_id AND l.id = m.location_id
     WHERE m.company_id = v_company AND l.kind = 'damaged' AND app._casablanca_day(m.occurred_at) <= v_upto;
    RETURN QUERY SELECT 'damaged_stock_value'::text, 'Valeur du stock dans le magasin des abîmés'::text, v_val, v_val, 0::bigint, false;

    SELECT coalesce(-sum(m.value_centimes), 0)::bigint INTO v_val
      FROM public.material_usages u
      JOIN public.production_runs pr ON pr.company_id = u.company_id AND pr.id = u.run_id AND pr.status = 'open'
      JOIN public.stock_movements m ON m.id = u.stock_movement_id
     WHERE u.company_id = v_company AND u.status = 'confirmed' AND app._casablanca_day(m.occurred_at) <= v_upto;
    RETURN QUERY SELECT 'open_runs_value'::text, 'Matières sorties pour des fabrications ouvertes'::text, v_val, v_val, 0::bigint, false;

    -- 1604: a received service has no movement: the amounts of its receipt line (app._ledger_unbilled_lines).
    SELECT coalesce(sum(coalesce(m.value_centimes, rl.line_total_centimes - CASE WHEN app._cost_basis_at(rl.company_id, rc.posted_at) = 'ht' THEN rl.vat_centimes ELSE 0 END)), 0)::bigint INTO v_val
      FROM public.receipt_lines rl
      JOIN public.receipts rc ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id AND rc.status = 'posted'
      LEFT JOIN public.stock_movements m ON m.id = rl.stock_movement_id
     WHERE rl.company_id = v_company AND app._casablanca_day(coalesce(m.occurred_at, rc.posted_at)) <= v_upto
       AND NOT EXISTS (SELECT 1 FROM public.supplier_invoice_lines sl
                         JOIN public.supplier_invoices si ON si.company_id = sl.company_id AND si.id = sl.supplier_invoice_id
                        WHERE sl.company_id = rl.company_id AND sl.receipt_line_id = rl.id AND si.status = 'confirmed'
                          AND (si.invoice_date IS NULL OR si.invoice_date <= v_upto));
    RETURN QUERY SELECT 'received_not_billed'::text, 'Réceptions sans facture fournisseur'::text, v_val, v_val, 0::bigint, false;

    SELECT coalesce(sum(sl.line_total_centimes - sl.vat_centimes), 0)::bigint INTO v_val
      FROM public.supplier_invoice_lines sl
      JOIN public.supplier_invoices si ON si.company_id = sl.company_id AND si.id = sl.supplier_invoice_id
     WHERE sl.company_id = v_company AND si.status = 'confirmed' AND si.kind = 'invoice' AND sl.item_id IS NOT NULL
       AND (si.invoice_date IS NULL OR si.invoice_date <= v_upto)
       AND coalesce((SELECT n.nature FROM public.ledger_item_natures n WHERE n.company_id = sl.company_id AND n.item_id = sl.item_id),
                    CASE WHEN EXISTS (SELECT 1 FROM public.products p WHERE p.company_id = sl.company_id AND p.stock_item_id = sl.item_id)
                         THEN 'finished' ELSE v_set.default_item_nature END) = 'finished';
    RETURN QUERY SELECT 'bought_finished_items'::text, 'Achats d''articles marqués fabriqués'::text, v_val, v_val, 0::bigint, false;
  END
  $function$;
ALTER FUNCTION app._ledger_checks_stock(date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_checks_stock(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._ledger_checks_stock(date) TO app_user;

CREATE OR REPLACE FUNCTION app._last_purchase_price(p_company_id uuid, p_item_id uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
    -- 1604: a received service leaves no movement: its last price is the one of its last posted receipt, at the cost basis
    -- of today, as the goods below (their VAT comes off after a switch from TTC to HT).
    SELECT coalesce((
      SELECT (rl.line_total_centimes - CASE WHEN co.cost_basis = 'ht' THEN rl.vat_centimes ELSE 0 END)::numeric / rl.qty_base
        FROM public.items i
        JOIN public.companies co ON co.id = i.company_id
        JOIN public.receipt_lines rl ON rl.company_id = i.company_id AND rl.item_id = i.id
        JOIN public.receipts r ON r.company_id = rl.company_id AND r.id = rl.receipt_id
       WHERE i.company_id = p_company_id AND i.id = p_item_id AND i.item_type = 'service' AND r.status = 'posted'
       ORDER BY r.posted_at DESC, rl.position DESC
       LIMIT 1), (
    SELECT CASE
             WHEN c.cost_basis = 'ht'
                  AND app._cost_basis_at_movement(p_company_id, m.seq, m.created_at) = 'ttc'
               THEN greatest(
                      0::numeric,
                      m.value_centimes::numeric / m.qty_base
                      - coalesce(
                          (SELECT sum(l.vat_removed_centimes)::numeric / nullif(sum(l.qty_attributed), 0)
                             FROM public.cost_basis_switch_lines l
                            WHERE l.company_id = p_company_id
                              AND l.stock_movement_id = m.id),
                          m.vat_centimes::numeric / m.qty_base
                        )
                    )
             ELSE m.value_centimes::numeric / m.qty_base
           END
      FROM public.stock_movements m
      JOIN public.companies c ON c.id = m.company_id
     WHERE m.company_id = p_company_id
       AND m.item_id = p_item_id
       AND m.movement_type IN ('receipt', 'opening')
       AND NOT EXISTS (SELECT 1 FROM public.stock_movements r WHERE r.reverses_id = m.id)
     ORDER BY (m.movement_type = 'receipt') DESC, m.seq DESC
     LIMIT 1))
  $function$;
ALTER FUNCTION app._last_purchase_price(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._last_purchase_price(uuid, uuid) FROM PUBLIC;

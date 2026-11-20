-- 0169: fixes after the QA of wholesale G3-G6 (0165-0168). No new table, permission, error code or
-- client_events kind.
--
-- 1. Credit exposure net of bons de retour (QA finding 1). app._credit_rows (0165 body, the latest: no
--    later migration restates it) gains rt = posted return lines per order line (the same join as
--    app.order_line_invoicing in 0168):
--      delivered_not_invoiced = per item line greatest(delivered on posted notes - posted returns
--                               - invoiced on posted invoices, 0) x line TTC / ordered
--      open_orders (item line, order not closed) = greatest((ordered - returned)
--                               - greatest(delivered - returned, invoiced), 0) x line TTC / ordered
--    'order' policy: the basis ordered - returned of 0168; 'delivery' policy: (ordered - returned) -
--    (delivered - returned) = ordered - delivered, as before (a returned quantity is not delivered again
--    on the same line, 0168). Service lines and closed orders unchanged.
--    10 x 400.00 TTC delivered, BR of 3 posted -> 2 800.00; the 7 then invoiced -> 2 800.00 in total.
-- 2. Price lists for a limited rep (QA finding 2). app._rep_list_limited() = app._rep_limited() (0166:
--    sales.own, no sales.view, scope own) and no pricelists.manage. Such a caller reads, in price_lists
--    and price_list_rules (RLS) and through app.price_list_preview (0089 body, the latest, + one check:
--    not_found), only the default list and the lists set on his in-scope customers
--    (app._rep_price_list_ok, definer: the rep cannot read customers). Holders of sales.view /
--    pricelists.manage, and a rep with scope 'all', are unchanged. app.price_for (definer, 0166) is
--    unchanged: it already refuses an out-of-scope customer.
-- 3. A bon de retour to an INACTIVE location is refused (invalid_event): the BR's own location, or the
--    note's when none is given (QA note 6). app._dr_check_header (0168 body, the latest) + the check.

-- ---------------------------------------------------------------------------------------------
-- 1. Credit exposure net of bons de retour (0165 body + rt)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._credit_rows(p_customers uuid[], p_exclude_order uuid)
  RETURNS TABLE (customer_id uuid, credit_limit_centimes bigint, max_overdue_days integer, warn_pct integer,
                 invoices_open_centimes bigint, pending_instruments_centimes bigint, on_account_centimes bigint,
                 receivable_centimes bigint, delivered_not_invoiced_centimes bigint, open_orders_centimes bigint,
                 exposure_centimes bigint, oldest_overdue_days integer, bounced_count integer, bounced_centimes bigint,
                 bounced_unsettled boolean)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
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
             coalesce(sum(pay.amount_centimes - coalesce(al.amt, 0)) FILTER (WHERE pay.status NOT IN ('bounced', 'cancelled')), 0) AS unalloc,
             count(*) FILTER (WHERE pay.status = 'bounced') AS bounced_n,
             coalesce(sum(pay.amount_centimes) FILTER (WHERE pay.status = 'bounced'), 0) AS bounced_amt
        FROM pay LEFT JOIN al ON al.payment_id = pay.id
       GROUP BY pay.cid
    ),
    ol AS MATERIALIZED (
      SELECT o.customer_id AS cid, o.status = 'closed' AS closed, l.id, l.item_id, coalesce(l.qty_base, l.qty) AS ordered, l.ttc_centimes
        FROM public.sales_orders o CROSS JOIN co
        JOIN public.sales_order_lines l ON l.company_id = o.company_id AND l.sales_order_id = o.id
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
      SELECT ol.cid, ol.ordered, ol.ttc_centimes,
             CASE WHEN ol.item_id IS NULL THEN 0
                  ELSE greatest(coalesce(dl.q, 0) - coalesce(rt.q, 0) - coalesce(il.q, 0), 0) END AS dni_q,
             CASE WHEN ol.item_id IS NULL THEN greatest(ol.ordered - coalesce(il.q, 0), 0)
                  WHEN ol.closed THEN 0
                  ELSE greatest(ol.ordered - coalesce(rt.q, 0)
                                - greatest(coalesce(dl.q, 0) - coalesce(rt.q, 0), coalesce(il.q, 0)), 0) END AS open_q
        FROM ol LEFT JOIN dl ON dl.id = ol.id LEFT JOIN rt ON rt.id = ol.id LEFT JOIN il ON il.id = ol.id
    ),
    oa AS (
      SELECT lq.cid, sum(round(lq.ttc_centimes::numeric * least(lq.dni_q, lq.ordered) / lq.ordered)) AS dni,
             sum(round(lq.ttc_centimes::numeric * least(lq.open_q, lq.ordered) / lq.ordered)) AS oo
        FROM lq GROUP BY lq.cid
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
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Price lists for a limited rep
-- ---------------------------------------------------------------------------------------------

-- Internal: a limited rep (0166) without pricelists.manage.
CREATE FUNCTION app._rep_list_limited() RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app._rep_limited() AND NOT app.has_permission('pricelists.manage')
  $$;
-- Internal: the list is the default one or is set on one of the caller's in-scope customers. Definer:
-- the RLS policies below run it as app_user, who may not read customers.
CREATE FUNCTION app._rep_price_list_ok(p_list uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.price_lists l
                    WHERE l.company_id = app.current_company_id() AND l.id = p_list AND l.is_default)
        OR EXISTS (SELECT 1 FROM public.customers c
                    WHERE c.company_id = app.current_company_id() AND c.price_list_id = p_list
                      AND c.id = ANY (app._rep_customer_ids()))
  $$;
ALTER FUNCTION app._rep_list_limited() OWNER TO app_owner;
ALTER FUNCTION app._rep_price_list_ok(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._rep_list_limited() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._rep_price_list_ok(uuid) FROM PUBLIC;
-- The RLS policies below call them as app_user.
GRANT EXECUTE ON FUNCTION app._rep_list_limited() TO app_user;
GRANT EXECUTE ON FUNCTION app._rep_price_list_ok(uuid) TO app_user;

-- 0089 policies + the rep rule.
DROP POLICY price_lists_select ON public.price_lists;
CREATE POLICY price_lists_select ON public.price_lists FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('sale_prices.view'))
         AND (NOT (SELECT app._rep_list_limited()) OR app._rep_price_list_ok(id)));
DROP POLICY price_list_rules_select ON public.price_list_rules;
CREATE POLICY price_list_rules_select ON public.price_list_rules FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('sale_prices.view'))
         AND (NOT (SELECT app._rep_list_limited()) OR app._rep_price_list_ok(price_list_id)));

-- sale_prices.view. 0089 body + the rep check (header 2). Owner / grants of 0089 stay.
CREATE OR REPLACE FUNCTION app.price_list_preview(p_list uuid)
  RETURNS TABLE (rule_id uuid, item_id uuid, unit_id uuid, min_qty numeric, fixed_price_centimes bigint, discount_bp integer,
                 valid_from date, valid_to date, item_price_centimes bigint, price_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_incl boolean;
    v_list_incl boolean;
  BEGIN
    PERFORM app.require_permission('sale_prices.view');
    v_company := app.current_company_id();
    -- 0169: a limited rep previews only the default list and the lists of his in-scope customers.
    IF app._rep_list_limited() AND NOT app._rep_price_list_ok(p_list) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT l.prices_include_vat INTO v_list_incl FROM public.price_lists l WHERE l.company_id = v_company AND l.id = p_list;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_incl := app.company_prices_include_vat();
    RETURN QUERY
      SELECT x.id, x.item_id, x.unit_id, x.min_qty, x.fixed_price_centimes, x.discount_bp, x.valid_from, x.valid_to,
             app._price_in_mode(round(sp.price_centimes * f.factor)::bigint, sp.vat_rate_bp, sp.price_includes_vat, v_incl),
             CASE
               WHEN x.item_id IS NULL THEN NULL
               WHEN x.fixed_price_centimes IS NOT NULL
                 THEN app._price_in_mode(x.fixed_price_centimes, sp.vat_rate_bp, v_list_incl, v_incl)
               ELSE app._discounted(app._price_in_mode(round(sp.price_centimes * f.factor)::bigint, sp.vat_rate_bp,
                                                       sp.price_includes_vat, v_incl), x.discount_bp)
             END
        FROM public.price_list_rules x
        LEFT JOIN public.item_sale_prices sp ON sp.company_id = x.company_id AND sp.item_id = x.item_id
        LEFT JOIN LATERAL (
          SELECT coalesce((SELECT cv.factor_to_base FROM public.item_unit_conversions cv
                            WHERE cv.company_id = x.company_id AND cv.item_id = x.item_id AND cv.unit_id = x.unit_id), 1) AS factor
        ) f ON true
       WHERE x.company_id = v_company AND x.price_list_id = p_list AND x.deleted_at IS NULL
       ORDER BY (x.item_id IS NOT NULL) DESC, x.item_id, x.unit_id NULLS FIRST, x.min_qty, x.position, x.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Bon de retour: never to an inactive location (0168 body + the active check)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._dr_check_header(d public.delivery_notes, p_reason text, p_date date, p_location_id uuid) RETURNS uuid
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_kind app.location_kind;
    v_active boolean;
  BEGIN
    IF p_reason IS NULL OR p_reason NOT IN ('refus', 'erreur', 'abime', 'perime', 'autre') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_date IS NOT NULL AND (p_date > app.today() OR p_date < d.delivery_date) THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    -- 0169: the BR's location (given, else the note's) must be active.
    SELECT l.kind, l.active INTO v_kind, v_active FROM public.locations l
     WHERE l.company_id = d.company_id AND l.id = coalesce(p_location_id, d.location_id);
    IF v_kind IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT v_active OR (p_location_id IS NOT NULL AND v_kind = 'damaged') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN coalesce(p_location_id, d.location_id);
  END
  $$;

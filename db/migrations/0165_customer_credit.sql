-- 0165: customer credit, WARN ONLY (plan 2026-11-18-plan-wholesale.md §4 "0090_customer_credit", slice G3,
-- cut as 0165; Ali 2026-11-18 decision 9 replaces G-5 / G-6: over the limit the quote / order shows
-- Odoo's orange warning (V-46) and can still be confirmed). REVIEW STOP (money: the figures shown).
-- No blocked state, no release, no hold, no trigger on orders or delivery notes, no existing function
-- restated.
--
-- 1. Permission credit.manage (requires payments.view; not shop-safe, not connector-safe): write a
--    customer's credit limit and maximum days late, and the company's warning %. Templates admin +
--    finance; existing companies: owners only until the CEO ticks it (rule of 0012).
-- 2. customers.credit_limit_centimes (null = no limit = no check) and customers.max_overdue_days
--    (null = no check). Written ONLY by app.set_customer_credit (customers.update keys stay those of
--    app._partner_fields, which refuses any other key). Audited by the customers audit_row trigger.
--    companies.credit_warn_pct (default 80): orange from that share of the limit (app.set_credit_warn_pct).
-- 3. THE figures, app._credit_rows(customers, exclude_order) (internal), as of today, at TTC:
--      invoices_open   = sum greatest(open, 0) of posted invoices / openings (app._document_open_rows):
--                        a cheque / LCN ALLOCATED to an invoice lowers its open amount there.
--      pending         = every customer cheque / LCN still 'recorded' / 'deposited', allocated or not.
--      on_account      = unallocated part of live payments (as app._aging) + customer credit (greatest(-open, 0)).
--      => a pending instrument counts ONCE (allocated: it left invoices_open and sits in pending;
--         unallocated: it is in pending and in on_account, they cancel, the invoice stays open).
--      receivable      = invoices_open + pending - on_account
--      delivered_not_invoiced = per order line with an item: greatest(delivered on posted notes - invoiced
--                        on POSTED invoices, 0) x line TTC / ordered (base unit)
--      open_orders     = per order line, not cancelled order: item line greatest(ordered - greatest(delivered,
--                        invoiced), 0), 0 once the order is closed; service line greatest(ordered - invoiced, 0);
--                        x line TTC / ordered. Delivery notes without an order carry no price: not counted.
--      exposure        = receivable + delivered_not_invoiced + open_orders (Ali: open orders count too)
--      bounced         = shown apart (count + amount), NOT added: the bounce released its allocations,
--                        the invoice is open again and already in invoices_open.
--      bounced_unsettled = a bounced instrument whose invoice is still open, or a bounced instrument never
--                        allocated while the receivable is > 0.
--      oldest_overdue_days = the oldest open invoice past its due date (null = none).
-- 4. Colour: red = exposure > limit (EQUAL IS NOT OVER) or oldest late > max days or bounced_unsettled;
--    orange = limit set and exposure x 100 > limit x warn_pct; else green. No limit and no max days = green
--    unless a bounced instrument is unsettled.
-- 5. Reads: app.customer_exposure(customer) [payments.view]; app.credit_check(customer, extra, exclude_order)
--    [payments.view]: exposure without that order + extra = total_after; over_limit = total_after > limit;
--    over_days = oldest late > max days; warn = over_limit OR over_days (V-46 orange warning; confirming
--    stays allowed); extra < 0 -> invalid_amount; exclude_order not this customer's -> not_found.
--    app.customer_credit_colour(customer) [sales.view OR payments.view]: the colour only, no amount
--    (0166 does NOT open it to sales.own: a rep gets the colour of his own customers from app.rep_customers).
-- 6. Writes: app.set_customer_credit(customer, limit, days) [credit.manage] and its replay-safe wrapper
--    app.set_customer_credit_once (client_events kind 'customer_credit'); app.set_credit_warn_pct(1..100)
--    [credit.manage]. limit outside 0..1 000 000 000 000 -> invalid_amount; days outside 0..3650 ->
--    invalid_event; pct outside 1..100 -> invalid_event; unknown customer -> not_found.
--
-- New client_events kind (db/README.md): customer_credit. No new error code.

-- ---------------------------------------------------------------------------------------------
-- 1. Permission
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe) VALUES ('credit.manage', '{payments.view}', false);
INSERT INTO public.template_role_permissions (template_key, permission_code) VALUES
  ('admin', 'credit.manage'),
  ('finance', 'credit.manage');

-- ---------------------------------------------------------------------------------------------
-- 2. Columns
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.customers
  ADD COLUMN credit_limit_centimes bigint CONSTRAINT customers_credit_limit_check CHECK (credit_limit_centimes BETWEEN 0 AND 1000000000000),
  ADD COLUMN max_overdue_days integer CONSTRAINT customers_max_overdue_days_check CHECK (max_overdue_days BETWEEN 0 AND 3650);
ALTER TABLE public.companies
  ADD COLUMN credit_warn_pct integer NOT NULL DEFAULT 80 CONSTRAINT companies_credit_warn_pct_check CHECK (credit_warn_pct BETWEEN 1 AND 100);

-- ---------------------------------------------------------------------------------------------
-- 3. The figures (internal; callers check their permission)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._credit_rows(p_customers uuid[], p_exclude_order uuid)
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
    il AS (
      SELECT x.sales_order_line_id AS id, sum(coalesce(x.qty_base, x.qty)) AS q FROM public.invoice_lines x CROSS JOIN co
        JOIN public.invoices i ON i.company_id = x.company_id AND i.id = x.invoice_id
       WHERE x.company_id = co.id AND x.sales_order_line_id IN (SELECT ol.id FROM ol) AND i.kind = 'invoice' AND i.status = 'posted'
       GROUP BY x.sales_order_line_id
    ),
    lq AS (
      SELECT ol.cid, ol.ordered, ol.ttc_centimes,
             CASE WHEN ol.item_id IS NULL THEN 0 ELSE greatest(coalesce(dl.q, 0) - coalesce(il.q, 0), 0) END AS dni_q,
             CASE WHEN ol.item_id IS NULL THEN greatest(ol.ordered - coalesce(il.q, 0), 0)
                  WHEN ol.closed THEN 0
                  ELSE greatest(ol.ordered - greatest(coalesce(dl.q, 0), coalesce(il.q, 0)), 0) END AS open_q
        FROM ol LEFT JOIN dl ON dl.id = ol.id LEFT JOIN il ON il.id = ol.id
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
ALTER FUNCTION app._credit_rows(uuid[], uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._credit_rows(uuid[], uuid) FROM PUBLIC;

-- The colour rule (header 4). Equal to the limit is not over.
CREATE FUNCTION app._credit_colour(p_exposure bigint, p_limit bigint, p_max_days integer, p_oldest integer,
                                   p_bounced_unsettled boolean, p_warn_pct integer) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE
             WHEN (p_limit IS NOT NULL AND p_exposure > p_limit)
                  OR (p_max_days IS NOT NULL AND coalesce(p_oldest, 0) > p_max_days)
                  OR coalesce(p_bounced_unsettled, false) THEN 'red'
             WHEN p_limit IS NOT NULL AND p_exposure::numeric * 100 > p_limit::numeric * p_warn_pct THEN 'orange'
             ELSE 'green' END
  $$;
ALTER FUNCTION app._credit_colour(bigint, bigint, integer, integer, boolean, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._credit_colour(bigint, bigint, integer, integer, boolean, integer) FROM PUBLIC;

-- Internal: the colour of each customer asked (no amount).
CREATE FUNCTION app._credit_colours(p_customers uuid[]) RETURNS TABLE (customer_id uuid, colour text)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT r.customer_id, app._credit_colour(r.exposure_centimes, r.credit_limit_centimes, r.max_overdue_days,
                                             r.oldest_overdue_days, r.bounced_unsettled, r.warn_pct)
      FROM app._credit_rows(p_customers, NULL) r
  $$;
ALTER FUNCTION app._credit_colours(uuid[]) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._credit_colours(uuid[]) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 4. Reads
-- ---------------------------------------------------------------------------------------------

-- payments.view. One customer's figures and colour. Unknown / other company's customer -> not_found.
CREATE FUNCTION app.customer_exposure(p_customer uuid)
  RETURNS TABLE (customer_id uuid, credit_limit_centimes bigint, max_overdue_days integer, warn_pct integer,
                 invoices_open_centimes bigint, pending_instruments_centimes bigint, on_account_centimes bigint,
                 receivable_centimes bigint, delivered_not_invoiced_centimes bigint, open_orders_centimes bigint,
                 exposure_centimes bigint, oldest_overdue_days integer, bounced_count integer, bounced_centimes bigint,
                 bounced_unsettled boolean, colour text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('payments.view');
    IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.company_id = app.current_company_id() AND c.id = p_customer) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY
      SELECT r.*, app._credit_colour(r.exposure_centimes, r.credit_limit_centimes, r.max_overdue_days, r.oldest_overdue_days,
                                     r.bounced_unsettled, r.warn_pct)
        FROM app._credit_rows(ARRAY[p_customer], NULL) r;
  END
  $$;
ALTER FUNCTION app.customer_exposure(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.customer_exposure(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.customer_exposure(uuid) TO app_user;

-- payments.view. The V-46 warning for a quote / order of p_extra (TTC) for this customer. p_exclude_order:
-- the order being looked at, so it is not counted twice (its amount is p_extra). See the header (5).
CREATE FUNCTION app.credit_check(p_customer uuid, p_extra_centimes bigint, p_exclude_order uuid DEFAULT NULL)
  RETURNS TABLE (customer_id uuid, credit_limit_centimes bigint, max_overdue_days integer, exposure_centimes bigint,
                 extra_centimes bigint, total_after_centimes bigint, oldest_overdue_days integer, bounced_unsettled boolean,
                 over_limit boolean, over_days boolean, warn boolean, colour text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('payments.view');
    v_company := app.current_company_id();
    IF p_extra_centimes IS NULL OR p_extra_centimes < 0 OR p_extra_centimes > 1000000000000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_exclude_order IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.sales_orders o WHERE o.company_id = v_company AND o.id = p_exclude_order AND o.customer_id = p_customer) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY
      SELECT r.customer_id, r.credit_limit_centimes, r.max_overdue_days, r.exposure_centimes, p_extra_centimes,
             (r.exposure_centimes + p_extra_centimes)::bigint, r.oldest_overdue_days, r.bounced_unsettled,
             coalesce(r.credit_limit_centimes IS NOT NULL AND r.exposure_centimes + p_extra_centimes > r.credit_limit_centimes, false),
             coalesce(r.max_overdue_days IS NOT NULL AND coalesce(r.oldest_overdue_days, 0) > r.max_overdue_days, false),
             coalesce((r.credit_limit_centimes IS NOT NULL AND r.exposure_centimes + p_extra_centimes > r.credit_limit_centimes)
                      OR (r.max_overdue_days IS NOT NULL AND coalesce(r.oldest_overdue_days, 0) > r.max_overdue_days), false),
             app._credit_colour((r.exposure_centimes + p_extra_centimes)::bigint, r.credit_limit_centimes, r.max_overdue_days,
                                r.oldest_overdue_days, r.bounced_unsettled, r.warn_pct)
        FROM app._credit_rows(ARRAY[p_customer], p_exclude_order) r;
  END
  $$;
ALTER FUNCTION app.credit_check(uuid, bigint, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.credit_check(uuid, bigint, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.credit_check(uuid, bigint, uuid) TO app_user;

-- sales.view OR payments.view. The colour only (green / orange / red), no amount. Unknown -> not_found.
CREATE FUNCTION app.customer_credit_colour(p_customer uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    IF NOT (app.has_permission('sales.view') OR app.has_permission('payments.view')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.company_id = app.current_company_id() AND c.id = p_customer) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN (SELECT x.colour FROM app._credit_colours(ARRAY[p_customer]) x);
  END
  $$;
ALTER FUNCTION app.customer_credit_colour(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.customer_credit_colour(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.customer_credit_colour(uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 5. Writes (credit.manage)
-- ---------------------------------------------------------------------------------------------

-- p_limit null = no limit; p_days null = no check. Returns the customer id. See the header (6).
CREATE FUNCTION app.set_customer_credit(p_customer uuid, p_limit bigint, p_days integer) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('credit.manage');
    v_company := app.current_company_id();
    IF p_limit IS NOT NULL AND (p_limit < 0 OR p_limit > 1000000000000) THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_days IS NOT NULL AND (p_days < 0 OR p_days > 3650) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.customers c SET credit_limit_centimes = p_limit, max_overdue_days = p_days
     WHERE c.company_id = v_company AND c.id = p_customer
       AND (c.credit_limit_centimes, c.max_overdue_days) IS DISTINCT FROM (p_limit, p_days);
    RETURN p_customer;
  END
  $$;
ALTER FUNCTION app.set_customer_credit(uuid, bigint, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_customer_credit(uuid, bigint, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_customer_credit(uuid, bigint, integer) TO app_user;

-- Replay-safe (0047 pattern): same event + same content -> the customer id again, nothing re-run;
-- other content or another kind -> invalid_event.
CREATE FUNCTION app.set_customer_credit_once(p_event uuid, p_customer uuid, p_limit bigint, p_days integer) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('credit.manage');
    h := md5(jsonb_build_array(p_customer, p_limit, p_days)::text);
    v := app._event_begin(p_event, 'customer_credit', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.set_customer_credit(p_customer, p_limit, p_days);
    RETURN app._event_end(p_event, 'customer_credit', h, v);
  END
  $$;
ALTER FUNCTION app.set_customer_credit_once(uuid, uuid, bigint, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_customer_credit_once(uuid, uuid, bigint, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_customer_credit_once(uuid, uuid, bigint, integer) TO app_user;

-- The company's orange threshold, 1..100 % of the limit.
CREATE FUNCTION app.set_credit_warn_pct(p_pct integer) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('credit.manage');
    IF p_pct IS NULL OR p_pct < 1 OR p_pct > 100 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.companies c SET credit_warn_pct = p_pct
     WHERE c.id = app.current_company_id() AND c.credit_warn_pct <> p_pct;
  END
  $$;
ALTER FUNCTION app.set_credit_warn_pct(integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_credit_warn_pct(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_credit_warn_pct(integer) TO app_user;

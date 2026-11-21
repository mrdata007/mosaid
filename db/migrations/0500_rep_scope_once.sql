-- 0500: the rep reads ask for the rep scope once per call, not once per row (live bug on Postgres 16:
-- app.rep_quotes() ran 30 s for 109 customers / 111 quotes and hit the API's 15 s statement_timeout).
--
-- Why it was slow: app._rep_customer_ids() (0166) called the definer app.my_rep_scope() (about 2.4 ms)
-- for EVERY customer row, and rep_quotes / rep_orders / rep_customers called _rep_customer_ids() for
-- EVERY quote / order / customer row (a STABLE function in a WHERE is evaluated per row unless it
-- is an index key). 111 quotes x 109 customers = 12 000 scope look-ups.
--
-- 1. app._rep_customer_ids(): scope, user and company are scalar sub-selects (one InitPlan each, so
--    one evaluation per call). Same row rule (0166 header 3).
-- 2. app.rep_quotes(), app.rep_orders(), app.rep_customers() (0166): the id array is computed once
--    per call into v_ids. Bodies otherwise unchanged.
-- 3. app._rep_price_list_ok(uuid) (0169): plpgsql; the default list is checked first, then the id
--    array is computed once. Same answer as 0169.
-- Signatures, SECURITY DEFINER / INVOKER, search_path, owner and grants are those of 0166 / 0169 (no
-- later migration restates these functions); restated here so the grant set is explicit.
-- Not changed: app.rep_quote(uuid) (one row by primary key, so one call), app._rep_customer_ok(uuid)
-- (one scope look-up per call, by design of the RLS rule).

CREATE OR REPLACE FUNCTION app._rep_customer_ids() RETURNS uuid[]
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(c.id), '{}'::uuid[]) FROM public.customers c
     WHERE c.company_id = (SELECT app.current_company_id())
       AND ((SELECT app.my_rep_scope()) = 'all' OR c.salesperson_user_id = (SELECT app.current_user_id()))
  $$;
ALTER FUNCTION app._rep_customer_ids() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._rep_customer_ids() FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.rep_customers() RETURNS json
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_scope uuid[];
    v_ids uuid[];
  BEGIN
    PERFORM app.require_permission('sales.own');
    v_scope := app._rep_customer_ids();
    v_ids := ARRAY(SELECT c.id FROM public.customers c WHERE c.id = ANY (v_scope) AND c.active);
    RETURN coalesce((
      SELECT json_agg(json_build_object(
               'id', c.id, 'name', c.name, 'photoPath', c.photo_path, 'city', c.city, 'phone', c.phone,
               'zoneId', c.zone_id, 'zoneName', z.name, 'visitNote', c.visit_note, 'salespersonUserId', c.salesperson_user_id,
               'colour', app._credit_colour(r.exposure_centimes, r.credit_limit_centimes, r.max_overdue_days,
                                            r.oldest_overdue_days, r.bounced_unsettled, r.warn_pct),
               'openBalanceCentimes', r.invoices_open_centimes)
             ORDER BY lower(c.name), c.id)
        FROM public.customers c
        JOIN app._credit_rows(v_ids, NULL) r ON r.customer_id = c.id
        LEFT JOIN public.delivery_zones z ON z.company_id = c.company_id AND z.id = c.zone_id
       WHERE c.company_id = app.current_company_id()), '[]'::json);
  END
  $$;
ALTER FUNCTION app.rep_customers() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.rep_customers() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rep_customers() TO app_user;

CREATE OR REPLACE FUNCTION app.rep_quotes() RETURNS json
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_ids uuid[];
  BEGIN
    PERFORM app.require_permission('sales.own');
    v_ids := app._rep_customer_ids();
    RETURN coalesce((
      SELECT json_agg(x.j ORDER BY x.created_at DESC, x.id)
        FROM (SELECT q.created_at, q.id, json_build_object(
                       'id', q.id, 'displayNumber', app._doc_display_number('quote', q.year, q.number), 'status', q.status,
                       'customerId', q.customer_id, 'customerName', c.name, 'quoteDate', q.quote_date,
                       'ttcCentimes', q.ttc_centimes, 'source', q.source, 'createdAt', q.created_at,
                       'submittedAt', q.submitted_at) AS j
                FROM public.quotes q
                JOIN public.customers c ON c.company_id = q.company_id AND c.id = q.customer_id
               WHERE q.company_id = app.current_company_id() AND q.customer_id = ANY (v_ids)
               ORDER BY q.created_at DESC, q.id
               LIMIT 200) x), '[]'::json);
  END
  $$;
ALTER FUNCTION app.rep_quotes() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.rep_quotes() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rep_quotes() TO app_user;

CREATE OR REPLACE FUNCTION app.rep_orders() RETURNS json
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_ids uuid[];
  BEGIN
    PERFORM app.require_permission('sales.own');
    v_ids := app._rep_customer_ids();
    RETURN coalesce((
      SELECT json_agg(x.j ORDER BY x.created_at DESC, x.id)
        FROM (SELECT o.created_at, o.id, json_build_object(
                       'id', o.id, 'displayNumber', app._doc_display_number('sales_order', o.year, o.number), 'status', o.status,
                       'customerId', o.customer_id, 'customerName', c.name, 'orderDate', o.order_date,
                       'ttcCentimes', o.ttc_centimes, 'quoteId', o.quote_id) AS j
                FROM public.sales_orders o
                JOIN public.customers c ON c.company_id = o.company_id AND c.id = o.customer_id
               WHERE o.company_id = app.current_company_id() AND o.customer_id = ANY (v_ids)
               ORDER BY o.created_at DESC, o.id
               LIMIT 200) x), '[]'::json);
  END
  $$;
ALTER FUNCTION app.rep_orders() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.rep_orders() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rep_orders() TO app_user;

-- Changing LANGUAGE sql -> plpgsql keeps the function's identity (OID), so the 0169 RLS policies on
-- price_lists / price_list_rules keep pointing at it.
CREATE OR REPLACE FUNCTION app._rep_price_list_ok(p_list uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_ids uuid[];
  BEGIN
    IF EXISTS (SELECT 1 FROM public.price_lists l WHERE l.company_id = v_company AND l.id = p_list AND l.is_default) THEN
      RETURN true;
    END IF;
    v_ids := app._rep_customer_ids();
    RETURN EXISTS (SELECT 1 FROM public.customers c
                    WHERE c.company_id = v_company AND c.price_list_id = p_list AND c.id = ANY (v_ids));
  END
  $$;
ALTER FUNCTION app._rep_price_list_ok(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._rep_price_list_ok(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._rep_price_list_ok(uuid) TO app_user;

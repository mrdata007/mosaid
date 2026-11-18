-- 0057: list reads for the quote / order views (Plan 4b verdict W12-W14 §5, (a) (b) (c)). Read-only.
--
-- (a) app.record_activity_states(type, ids[]): the clock of a list page in ONE call. For each id of
--     the caller's company: the worst planned activity of anyone on that record ('overdue' | 'today' |
--     'planned', today = app.today() = Africa/Casablanca, the same rule as app._due_state), or 'none'.
--     An id that is not a record of that type in the caller's company gives no row. The type's See
--     code (the same as app.chatter_require) is checked once, before any row is read. No content
--     (no summary, no note, no person). app.record_activity_state (one id) stays revoked (0046 S2).
--     Types whose See code depends on the row (payment: direction) or that have none (product, item,
--     production_run) are not served yet -> invalid_event (db/gaps/list-activity-states.md).
-- (b) (c) the filter / search condition of quotes.list, quotes.calendar and quotes.aggregate (and of
--     orders.list / orders.aggregate) is written ONCE here, so the list, the calendar and the
--     aggregates cannot drift apart. The API passes the contract's enum values as parameters.
--     app._quote_list_match: 'mine' AND (any status filter, OR-ed) AND search (customer name contains,
--       case-insensitive | number as app._doc_number_matches). p_hide_cancelled: with no status
--       filter, leave cancelled quotes out (the aggregates' default since 0049; the list and the
--       calendar show every status).
--     app._order_list_match: 'mine' AND (any status filter, OR-ed) AND 'to_invoice' AND search.
--       p_any_left = the order still has something to invoice (registry rule); NULL = not computed
--       yet (the lines pre-filter): 'to_invoice' is then not applied there.
--     Both are plain invoker functions: they read only their arguments and the session's user id.

CREATE FUNCTION app._quote_list_match(p_status text, p_created_by uuid, p_year integer, p_number integer, p_customer_name text,
                                      p_filters text[], p_search_field text, p_search_text text, p_hide_cancelled boolean)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(
             (NOT ('mine' = ANY (p_filters)) OR p_created_by = app.current_user_id())
         AND (CASE WHEN p_filters && ARRAY['draft', 'sent', 'accepted', 'refused', 'expired', 'cancelled']
                   THEN p_status = ANY (p_filters)
                   ELSE NOT (coalesce(p_hide_cancelled, false) AND p_status = 'cancelled') END)
         AND (p_search_field IS NULL
              OR (p_search_field = 'customer' AND strpos(lower(p_customer_name), lower(p_search_text)) > 0)
              OR (p_search_field = 'number' AND app._doc_number_matches('quote', p_year, p_number, p_search_text))),
           false)
  $$;

CREATE FUNCTION app._order_list_match(p_status text, p_created_by uuid, p_year integer, p_number integer, p_customer_name text,
                                      p_any_left boolean, p_filters text[], p_search_field text, p_search_text text)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(
             (NOT ('mine' = ANY (p_filters)) OR p_created_by = app.current_user_id())
         AND (NOT (p_filters && ARRAY['open', 'closed', 'cancelled']) OR p_status = ANY (p_filters))
         AND (NOT ('to_invoice' = ANY (p_filters)) OR p_any_left IS NULL OR (p_status <> 'cancelled' AND p_any_left))
         AND (p_search_field IS NULL
              OR (p_search_field = 'customer' AND strpos(lower(p_customer_name), lower(p_search_text)) > 0)
              OR (p_search_field = 'number' AND app._doc_number_matches('sales_order', p_year, p_number, p_search_text))),
           false)
  $$;

CREATE FUNCTION app.record_activity_states(p_type app.chatter_record_type, p_ids uuid[])
  RETURNS TABLE (record_id uuid, activity_state text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app.current_company_id();
    v_code text;
  BEGIN
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF p_type IS NULL OR p_ids IS NULL OR cardinality(p_ids) > 1000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_code := CASE p_type
                WHEN 'quote' THEN 'sales.view' WHEN 'sales_order' THEN 'sales.view'
                WHEN 'delivery_note' THEN 'sales.view' WHEN 'invoice' THEN 'sales.view'
                WHEN 'customer' THEN 'partners.view' WHEN 'supplier' THEN 'partners.view'
                WHEN 'purchase_order' THEN 'purchases.view' WHEN 'receipt' THEN 'purchases.view'
                WHEN 'supplier_invoice' THEN 'purchases.view'
                WHEN 'expense' THEN 'expenses.view' WHEN 'project' THEN 'projects.manage' WHEN 'employee' THEN 'employees.view'
              END;
    IF v_code IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- Once for the whole page (forbidden_role without it).
    PERFORM app.require_permission(v_code);
    RETURN QUERY
      WITH ids AS (
        SELECT DISTINCT u.id FROM unnest(p_ids) AS u(id) WHERE u.id IS NOT NULL
      ),
      known AS (
        SELECT i.id FROM ids i
         WHERE CASE p_type
                 WHEN 'quote' THEN EXISTS (SELECT 1 FROM public.quotes x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'sales_order' THEN EXISTS (SELECT 1 FROM public.sales_orders x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'delivery_note' THEN EXISTS (SELECT 1 FROM public.delivery_notes x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'invoice' THEN EXISTS (SELECT 1 FROM public.invoices x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'customer' THEN EXISTS (SELECT 1 FROM public.customers x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'supplier' THEN EXISTS (SELECT 1 FROM public.suppliers x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'purchase_order' THEN EXISTS (SELECT 1 FROM public.purchase_orders x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'receipt' THEN EXISTS (SELECT 1 FROM public.receipts x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'supplier_invoice' THEN EXISTS (SELECT 1 FROM public.supplier_invoices x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'expense' THEN EXISTS (SELECT 1 FROM public.expenses x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'project' THEN EXISTS (SELECT 1 FROM public.projects x WHERE x.company_id = c AND x.id = i.id)
                 WHEN 'employee' THEN EXISTS (SELECT 1 FROM public.employees x WHERE x.company_id = c AND x.id = i.id)
                 ELSE false
               END
      ),
      worst AS (
        SELECT a.record_id AS rid,
               min(CASE app._due_state(a.due_date) WHEN 'overdue' THEN 1 WHEN 'today' THEN 2 ELSE 3 END) AS w
          FROM public.record_activities a
         WHERE a.company_id = c AND a.record_type = p_type AND a.record_id = ANY (p_ids) AND a.state = 'planned'
         GROUP BY a.record_id
      )
      SELECT k.id, CASE w.w WHEN 1 THEN 'overdue' WHEN 2 THEN 'today' WHEN 3 THEN 'planned' ELSE 'none' END
        FROM known k LEFT JOIN worst w ON w.rid = k.id;
  END
  $$;

ALTER FUNCTION app._quote_list_match(text, uuid, integer, integer, text, text[], text, text, boolean) OWNER TO app_owner;
ALTER FUNCTION app._order_list_match(text, uuid, integer, integer, text, boolean, text[], text, text) OWNER TO app_owner;
ALTER FUNCTION app.record_activity_states(app.chatter_record_type, uuid[]) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._quote_list_match(text, uuid, integer, integer, text, text[], text, text, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._order_list_match(text, uuid, integer, integer, text, boolean, text[], text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.record_activity_states(app.chatter_record_type, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._quote_list_match(text, uuid, integer, integer, text, text[], text, text, boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app._order_list_match(text, uuid, integer, integer, text, boolean, text[], text, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.record_activity_states(app.chatter_record_type, uuid[]) TO app_user;

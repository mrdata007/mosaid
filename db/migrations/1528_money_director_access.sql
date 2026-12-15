-- Navigation only. Each read still enforces its own rights. No amounts, settings or tenant identifiers.
CREATE OR REPLACE FUNCTION app.money_director_access() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    denied constant jsonb := '{"enabled":false,"owner":false,"weekly":false,"receivables":false,"exposure":false,"cash":false}';
    owner_access boolean;
    incoming boolean;
    outgoing boolean;
    sales boolean;
    portfolio boolean;
    finance boolean;
    weekly boolean;
    receivables boolean;
    exposure boolean;
  BEGIN
    PERFORM app.require_member();
    IF app._payroll_ai_channel()
       OR EXISTS (SELECT 1 FROM public.enrolled_devices e WHERE e.id = app.current_device_id() AND e.kind = 'shop')
       OR EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;

    owner_access := app.is_owner();
    incoming := app.has_permission('payments.view');
    outgoing := app.has_permission('supplier_payments.view');
    -- 1527. Forecast disabled is a state of the cash panel, not an access restriction.
    finance := incoming AND outgoing AND app.has_permission('cash.view');
    IF NOT (owner_access OR finance) THEN RETURN denied; END IF;
    SELECT co.plan_tier IN ('pro','marches') INTO portfolio
      FROM public.companies co WHERE co.id = c AND co.weekly_money_brief;
    IF NOT FOUND THEN RETURN denied; END IF;

    sales := incoming AND app.has_permission('sales.view');
    -- Match the brief’s underlying source checks for either authorized audience.
    weekly := sales OR (outgoing AND app.has_permission('purchases.view'))
                    OR (portfolio AND (incoming OR outgoing));
    -- 1525 and 1526. collection.send is only needed for an actual follow-up.
    receivables := sales AND app.has_permission('collection.view');
    exposure := sales AND portfolio;
    RETURN jsonb_build_object(
      'enabled', weekly OR receivables OR exposure OR finance,
      'owner', owner_access AND (weekly OR receivables OR exposure OR finance),
      'weekly', weekly, 'receivables', receivables, 'exposure', exposure, 'cash', finance);
  END
  $$;
ALTER FUNCTION app.money_director_access() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.money_director_access() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.money_director_access() TO app_user;

-- 1253 subtracts all posted/confirmed credits through d. A credit can have a
-- different project or stock location. Hide the complete balance in that case.
CREATE OR REPLACE FUNCTION app._finance_document_visible(c uuid, d date, invoice uuid, bill uuid, hidden uuid[])
  RETURNS boolean LANGUAGE sql STABLE
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
    SELECT app._weekly_document_visible(c, invoice, bill, hidden)
      AND NOT EXISTS (
        SELECT 1 FROM public.invoices cr
         WHERE cr.company_id = c AND cr.corrects_invoice_id = invoice
           AND cr.kind = 'credit_note' AND cr.status = 'posted' AND cr.invoice_date <= d
           AND NOT app._weekly_document_visible(c, cr.id, NULL, hidden)
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.supplier_invoices cr
         WHERE cr.company_id = c AND cr.corrects_id = bill
           AND cr.kind = 'credit_note' AND cr.status = 'confirmed' AND cr.invoice_date <= d
           AND NOT app._weekly_document_visible(c, NULL, cr.id, hidden)
      )
  $$;

-- Include released links too. Bounced instruments may otherwise open the history gate.
CREATE OR REPLACE FUNCTION app._finance_payment_visible(c uuid, d date, payment uuid, hidden uuid[])
  RETURNS boolean LANGUAGE sql STABLE
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
    SELECT NOT EXISTS (
      SELECT 1 FROM public.payment_allocations a
       WHERE a.company_id = c AND a.payment_id = payment
         AND NOT app._finance_document_visible(c, d, a.invoice_id, a.supplier_invoice_id, hidden)
    )
  $$;

ALTER FUNCTION app._finance_document_visible(uuid, date, uuid, uuid, uuid[]) OWNER TO app_owner;
ALTER FUNCTION app._finance_payment_visible(uuid, date, uuid, uuid[]) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._finance_document_visible(uuid, date, uuid, uuid, uuid[]),
  app._finance_payment_visible(uuid, date, uuid, uuid[]) FROM PUBLIC, app_user;

-- Mosaid Finance only. Keep the 1524 owner reads and email gates isolated.
-- Finance mirrors the 1524 proof with additional visibility checks on instrument links.
CREATE OR REPLACE FUNCTION app._money_finance_weekly(p_key text, p_revision text, p_cursor text)
  RETURNS jsonb LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    u uuid := app.current_user_id();
    d date := app.today();
    mon date := d - (extract(isodow FROM d)::int - 1);
    hidden uuid[];
    enabled boolean;
    portfolio boolean;
    can_in boolean;
    can_out boolean;
    allowed text[];
    history boolean;
    summary jsonb := jsonb_build_object('today', d, 'monday', mon, 'state', 'off', 'facts', '[]'::jsonb);
    stale jsonb := '{"stale":true,"nextCursor":null,"rows":[]}'::jsonb;
    result jsonb;
  BEGIN
    PERFORM app.require_member();
    IF app._payroll_ai_channel()
       OR EXISTS (SELECT 1 FROM public.enrolled_devices e WHERE e.id = app.current_device_id() AND e.kind = 'shop')
       OR EXISTS (SELECT 1 FROM public.users usr WHERE usr.id = u AND usr.is_shop_account) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF app.is_owner() THEN RETURN app._money_weekly(p_key, p_revision, p_cursor); END IF;
    IF NOT (app.has_permission('cash.view') AND app.has_permission('payments.view')
            AND app.has_permission('supplier_payments.view')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    SELECT co.weekly_money_brief, co.plan_tier IN ('pro', 'marches')
      INTO enabled, portfolio FROM public.companies co WHERE co.id = c;
    IF enabled IS NOT TRUE THEN
      RETURN CASE WHEN p_key IS NULL THEN summary ELSE stale END;
    END IF;

    -- accounting.dashboard permissions and the instruments.* portfolio tier.
    can_in := app.has_permission('payments.view');
    can_out := app.has_permission('supplier_payments.view');
    allowed := array_remove(ARRAY[
      CASE WHEN can_in AND app.has_permission('sales.view') THEN 'late' END,
      CASE WHEN can_out AND app.has_permission('purchases.view') THEN 'bills' END,
      CASE WHEN can_in AND portfolio THEN 'incoming' END,
      CASE WHEN can_out AND portfolio THEN 'outgoing' END
    ], NULL);
    IF p_key IS NOT NULL AND NOT (p_key = ANY(allowed)) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF cardinality(allowed) = 0 THEN RETURN summary; END IF;
    hidden := app.hidden_stock_locations();

    -- One row per primary key. Stop at the threshold, even on large paid histories.
    SELECT ('late' = ANY(allowed) AND EXISTS (
      SELECT 1 FROM public.invoices i
       WHERE i.company_id = c AND i.kind = 'invoice' AND i.status = 'posted' AND i.invoice_date <= d
         AND app._finance_document_visible(c, d, i.id, NULL, hidden)
       OFFSET 4
    )) OR (portfolio AND EXISTS (
      SELECT 1 FROM public.payments p
       WHERE p.company_id = c AND p.method IN ('cheque','lcn') AND p.status <> 'cancelled' AND p.paid_on <= d
         AND ((p.direction = 'in' AND can_in) OR (p.direction = 'out' AND can_out))
         AND app._finance_payment_visible(c, d, p.id, hidden)
       OFFSET 1
    )) INTO history;
    IF NOT history THEN
      RETURN CASE WHEN p_key IS NULL THEN summary || '{"state":"learning"}'::jsonb ELSE stale END;
    END IF;

    -- document_open already subtracts linked credits and gross allocations (including
    -- pending instruments). Use the actual due date, never its invoice_date fallback.
    WITH proof(k, source, id, partner, ref, party, due, status, amount) AS (
      SELECT 'late', 'invoice', i.id, o.partner_id, coalesce(i.display_number, i.opening_ref, ''),
             cu.name, i.due_date, i.status::text, o.open_centimes
        FROM app.document_open('in', NULL, d) o
        JOIN public.invoices i ON i.company_id = c AND i.id = o.document_id
        JOIN public.customers cu ON cu.company_id = c AND cu.id = i.customer_id
       WHERE 'late' = ANY(allowed) AND (p_key IS NULL OR p_key = 'late')
         AND o.open_centimes > 0 AND i.due_date < d - 45
         AND app._finance_document_visible(c, d, i.id, NULL, hidden)
      UNION ALL
      SELECT 'bills', 'bill', b.id, o.partner_id, coalesce(b.supplier_ref, b.opening_ref, ''),
             s.name, b.due_date, b.status::text, o.open_centimes
        FROM app.document_open('out', NULL, d) o
        JOIN public.supplier_invoices b ON b.company_id = c AND b.id = o.document_id
        JOIN public.suppliers s ON s.company_id = c AND s.id = b.supplier_id
       WHERE 'bills' = ANY(allowed) AND (p_key IS NULL OR p_key = 'bills')
         AND o.open_centimes > 0 AND b.due_date BETWEEN mon AND mon + 6
         AND app._finance_document_visible(c, d, NULL, b.id, hidden)
      UNION ALL
      SELECT 'incoming', 'payment', p.id, p.customer_id, p.instrument_number,
             cu.name, p.due_date, p.status::text, p.amount_centimes
        FROM public.payments p
        JOIN public.customers cu ON cu.company_id = c AND cu.id = p.customer_id
       WHERE 'incoming' = ANY(allowed) AND (p_key IS NULL OR p_key = 'incoming')
         AND p.company_id = c AND p.direction = 'in' AND p.method IN ('cheque','lcn')
         AND p.status IN ('recorded','deposited') AND p.due_date BETWEEN mon AND mon + 6
         AND app._finance_payment_visible(c, d, p.id, hidden)
      UNION ALL
      SELECT 'outgoing', 'payment', p.id, p.supplier_id, p.instrument_number,
             s.name, p.due_date, p.status::text, p.amount_centimes
        FROM public.payments p
        JOIN public.suppliers s ON s.company_id = c AND s.id = p.supplier_id
       WHERE 'outgoing' = ANY(allowed) AND (p_key IS NULL OR p_key = 'outgoing')
         AND p.company_id = c AND p.direction = 'out' AND p.method = 'lcn'
         AND p.status IN ('recorded','deposited') AND p.due_date BETWEEN mon AND mon + 6
         AND app._finance_payment_visible(c, d, p.id, hidden)
      UNION ALL
      SELECT 'outgoing', 'issued', x.id, x.supplier_id, coalesce(l.number, ''),
             x.payee_name, x.due_date, x.state, x.amount_centimes
        FROM public.issued_instruments x
        LEFT JOIN public.instrument_leaves l ON l.company_id = c AND l.id = x.leaf_id
        LEFT JOIN public.expenses e ON e.company_id = c AND e.id = x.expense_id
       WHERE 'outgoing' = ANY(allowed) AND (p_key IS NULL OR p_key = 'outgoing')
         AND x.company_id = c AND x.kind = 'lcn' AND x.state = 'given'
         AND x.payment_id IS NULL AND x.outcome IS NULL AND x.due_date BETWEEN mon AND mon + 6
         AND app._cheque_payroll_allowed(x.non_supplier_category, false)
         AND (e.project_id IS NULL OR app.can_see_project(e.project_id))
         AND NOT EXISTS (
           SELECT 1 FROM public.issued_instrument_allocations a
            WHERE a.company_id = c AND a.issued_instrument_id = x.id AND NOT a.released
              AND NOT app._finance_document_visible(c, d, NULL, a.document_id, hidden)
         )
    ), numbered AS MATERIALIZED (
      SELECT p.*, row_number() OVER (PARTITION BY k ORDER BY due, source, id) AS n FROM proof p
    ), facts AS MATERIALIZED (
      SELECT k, count(*) AS size,
             CASE WHEN k = 'late' THEN count(DISTINCT partner) ELSE count(*) END AS units,
             sum(amount)::text AS total,
             encode(sha256(convert_to(jsonb_build_array(c, u, d, allowed, k,
               jsonb_agg(jsonb_build_array(source, id, partner, ref, party, due, status, amount) ORDER BY n)
             )::text, 'UTF8')), 'hex') AS revision
        FROM numbered GROUP BY k
    ), pages AS (
      -- Only actual page boundaries have tokens. The revision binds each to the
      -- company, caller, day, allowed keys and complete ordered list above.
      SELECT pos, CASE WHEN pos > 0 THEN
               encode(sha256(convert_to(f.revision || ':' || pos::text, 'UTF8')), 'hex') END AS token
        FROM facts f CROSS JOIN LATERAL generate_series(0::bigint, f.size - 1, 50) pos
       WHERE f.k = p_key AND f.revision = p_revision
    )
    SELECT CASE WHEN p_key IS NULL THEN
      (SELECT summary || jsonb_build_object(
        'state', CASE WHEN count(*) > 0 THEN 'ready' ELSE 'quiet' END,
        'facts', coalesce(jsonb_agg(jsonb_build_object('key', k, 'count', units, 'centimes', total,
                             'revision', revision) ORDER BY array_position(allowed, k)), '[]'::jsonb))
       FROM facts)
    ELSE
      (SELECT jsonb_build_object('stale', false, 'nextCursor', nxt.token,
                'rows', (SELECT jsonb_agg(jsonb_build_object('id', id, 'source', source, 'reference', ref,
                  'party', party, 'dueDate', due, 'status', status, 'centimes', amount::text) ORDER BY n)
                  FROM numbered WHERE n > cur.pos AND n <= cur.pos + 50))
         FROM pages cur LEFT JOIN pages nxt ON nxt.pos = cur.pos + 50
        WHERE cur.token IS NOT DISTINCT FROM p_cursor)
    END INTO result;
    RETURN coalesce(result, stale);
  END
  $$;

CREATE OR REPLACE FUNCTION app.money_finance_weekly() RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$ SELECT app._money_finance_weekly(NULL, NULL, NULL) $$;

CREATE OR REPLACE FUNCTION app.money_finance_weekly_rows(p_key text, p_revision text, p_cursor text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  BEGIN
    IF p_key IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
    RETURN app._money_finance_weekly(p_key, p_revision, p_cursor);
  END
  $$;

ALTER FUNCTION app._money_finance_weekly(text, text, text) OWNER TO app_owner;
ALTER FUNCTION app.money_finance_weekly() OWNER TO app_owner;
ALTER FUNCTION app.money_finance_weekly_rows(text, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._money_finance_weekly(text, text, text),
  app.money_finance_weekly(), app.money_finance_weekly_rows(text, text, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.money_finance_weekly(), app.money_finance_weekly_rows(text, text, text) TO app_user;

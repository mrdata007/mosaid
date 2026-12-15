-- 1524. Owner's live weekly money brief. Pilot rollout by company, no new end-user writes.
ALTER TABLE public.companies ADD COLUMN weekly_money_brief boolean NOT NULL DEFAULT false;

-- Like 1450, exclude the whole subject when any line is hidden. Also check the
-- locations of linked deliveries, receipts and movements. Called only inside
-- the owner's read with c = app.current_company_id() and the caller's hidden sites.
CREATE FUNCTION app._weekly_document_visible(c uuid, invoice uuid, bill uuid, hidden uuid[])
  RETURNS boolean LANGUAGE sql STABLE
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
    SELECT CASE WHEN invoice IS NOT NULL THEN
      EXISTS (SELECT 1 FROM public.invoices i
               WHERE i.company_id = c AND i.id = invoice
                 AND (i.project_id IS NULL OR app.can_see_project(i.project_id)))
      AND NOT EXISTS (
        SELECT 1 FROM public.invoice_lines l
        JOIN public.delivery_note_lines dl ON dl.company_id = c AND dl.id = l.delivery_note_line_id
        JOIN public.delivery_notes dn ON dn.company_id = c AND dn.id = dl.delivery_note_id
        WHERE l.company_id = c AND l.invoice_id = invoice
          AND (dn.location_id = ANY(hidden) OR
               (dn.project_id IS NOT NULL AND NOT app.can_see_project(dn.project_id)))
      )
    ELSE
      EXISTS (SELECT 1 FROM public.supplier_invoices b WHERE b.company_id = c AND b.id = bill)
      AND NOT EXISTS (
        SELECT 1 FROM public.supplier_invoice_lines l
        LEFT JOIN public.receipt_lines rl ON rl.company_id = c AND rl.id = l.receipt_line_id
        LEFT JOIN public.receipts r ON r.company_id = c AND r.id = rl.receipt_id
        LEFT JOIN public.stock_movements m ON m.company_id = c AND m.id = l.stock_movement_id
        WHERE l.company_id = c AND l.supplier_invoice_id = bill
          AND ((l.project_id IS NOT NULL AND NOT app.can_see_project(l.project_id))
               OR r.location_id = ANY(hidden) OR m.location_id = ANY(hidden)
               OR (m.project_id IS NOT NULL AND NOT app.can_see_project(m.project_id)))
      )
    END
  $$;

CREATE FUNCTION app._weekly_payment_visible(c uuid, payment uuid, hidden uuid[])
  RETURNS boolean LANGUAGE sql STABLE
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
    SELECT NOT EXISTS (
      SELECT 1 FROM public.payment_allocations a
       WHERE a.company_id = c AND a.payment_id = payment AND a.released_at IS NULL
         AND NOT app._weekly_document_visible(c, a.invoice_id, a.supplier_invoice_id, hidden)
    )
  $$;

-- Both reads use the same snapshot, permissions, gate and proof predicates per call.
-- NULL key is private to the summary. Detail rechecks the selected list, including
-- the revision of every row, before returning any page.
CREATE FUNCTION app._money_weekly(p_key text, p_revision text, p_cursor text)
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
    IF NOT app.is_owner() THEN
      IF p_key IS NOT NULL THEN RAISE EXCEPTION 'forbidden_role'; END IF;
      RETURN summary;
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
         AND app._weekly_document_visible(c, i.id, NULL, hidden)
       OFFSET 4
    )) OR (portfolio AND EXISTS (
      SELECT 1 FROM public.payments p
       WHERE p.company_id = c AND p.method IN ('cheque','lcn') AND p.status <> 'cancelled' AND p.paid_on <= d
         AND ((p.direction = 'in' AND can_in) OR (p.direction = 'out' AND can_out))
         AND app._weekly_payment_visible(c, p.id, hidden)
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
         AND app._weekly_document_visible(c, i.id, NULL, hidden)
      UNION ALL
      SELECT 'bills', 'bill', b.id, o.partner_id, coalesce(b.supplier_ref, b.opening_ref, ''),
             s.name, b.due_date, b.status::text, o.open_centimes
        FROM app.document_open('out', NULL, d) o
        JOIN public.supplier_invoices b ON b.company_id = c AND b.id = o.document_id
        JOIN public.suppliers s ON s.company_id = c AND s.id = b.supplier_id
       WHERE 'bills' = ANY(allowed) AND (p_key IS NULL OR p_key = 'bills')
         AND o.open_centimes > 0 AND b.due_date BETWEEN mon AND mon + 6
         AND app._weekly_document_visible(c, NULL, b.id, hidden)
      UNION ALL
      SELECT 'incoming', 'payment', p.id, p.customer_id, p.instrument_number,
             cu.name, p.due_date, p.status::text, p.amount_centimes
        FROM public.payments p
        JOIN public.customers cu ON cu.company_id = c AND cu.id = p.customer_id
       WHERE 'incoming' = ANY(allowed) AND (p_key IS NULL OR p_key = 'incoming')
         AND p.company_id = c AND p.direction = 'in' AND p.method IN ('cheque','lcn')
         AND p.status IN ('recorded','deposited') AND p.due_date BETWEEN mon AND mon + 6
         AND app._weekly_payment_visible(c, p.id, hidden)
      UNION ALL
      SELECT 'outgoing', 'payment', p.id, p.supplier_id, p.instrument_number,
             s.name, p.due_date, p.status::text, p.amount_centimes
        FROM public.payments p
        JOIN public.suppliers s ON s.company_id = c AND s.id = p.supplier_id
       WHERE 'outgoing' = ANY(allowed) AND (p_key IS NULL OR p_key = 'outgoing')
         AND p.company_id = c AND p.direction = 'out' AND p.method = 'lcn'
         AND p.status IN ('recorded','deposited') AND p.due_date BETWEEN mon AND mon + 6
         AND app._weekly_payment_visible(c, p.id, hidden)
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
      -- company, owner, day, allowed keys and complete ordered list above.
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

CREATE FUNCTION app.money_weekly() RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$ SELECT app._money_weekly(NULL, NULL, NULL) $$;

CREATE FUNCTION app.money_weekly_rows(p_key text, p_revision text, p_cursor text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  BEGIN
    IF p_key IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
    RETURN app._money_weekly(p_key, p_revision, p_cursor);
  END
  $$;

ALTER FUNCTION app._weekly_document_visible(uuid, uuid, uuid, uuid[]) OWNER TO app_owner;
ALTER FUNCTION app._weekly_payment_visible(uuid, uuid, uuid[]) OWNER TO app_owner;
ALTER FUNCTION app._money_weekly(text, text, text) OWNER TO app_owner;
ALTER FUNCTION app.money_weekly() OWNER TO app_owner;
ALTER FUNCTION app.money_weekly_rows(text, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._weekly_document_visible(uuid, uuid, uuid, uuid[]),
  app._weekly_payment_visible(uuid, uuid, uuid[]), app._money_weekly(text, text, text),
  app.money_weekly(), app.money_weekly_rows(text, text, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.money_weekly(), app.money_weekly_rows(text, text, text) TO app_user;

-- 0565: Wave 1 Group E — small dead ends (BUG-007, BUG-020, BUG-021, BUG-046 / Top-10 #10).
--
-- 1. BUG-007 (timesheets.log 404):
--    - app.timesheet_log_once: when p_employee_id IS NULL ("Moi") and the signed-in member has no
--      linked public.employees row yet (e.g. Owner or office staff created on web), validate the
--      target project/task/date/minutes first, then auto-create a linked active employee row
--      (hourly_cost_centimes = 0, face_photo_path = 'placeholder:web') under an advisory lock so
--      logging own time on a task never dead-ends with not_found (404).
--    - app.list_employee_faces: also allow holders of tasks.manage or timesheets.log so managers
--      can pick any active worker in the task timesheet picker.
-- 2. BUG-020 ("Espèces" as a customer payment mode):
--    - app.record_customer_payment_once: when p_method = 'cash' and p_cash_register_id IS NULL,
--      resolve the company's first active cash register — or, if the company has none yet, create
--      'Caisse principale' under a per-company advisory lock — so Finance and Sales (ventes) can
--      record customer cash receipts without hitting a dead end while keeping fresh companies
--      register-free until first cash use and keeping app.record_customer_payment strict.
-- 3. BUG-021 (Banque balance on Comptabilité > Tableau de bord):
--    - app.cash_position: when no manual bank_balance_entries row is at or after the latest
--      balanced/reconciled bank_statements period_end for active accounts, return the sum of the
--      latest balanced/reconciled statement closing balances and max(period_end).
-- 4. BUG-046 / Top-10 #10 (Quote line discount Rem.% preserved):
--    - app._line_price_fields (8-arg): keep server price-list resolution authoritative when a rule
--      matches, and otherwise preserve client list_price_centimes + discount_bp whenever
--      app._discounted(list_price_centimes, discount_bp) = unit_price_centimes (so typed Rem.% on
--      quotes and direct orders is not silently folded into Prix unitaire and blanked).

-- ---------------------------------------------------------------------------------------------
-- 1. BUG-007: timesheet_log_once auto-links web members + list_employee_faces permission
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.timesheet_log_once(
  p_event uuid,
  p_employee_id uuid,
  p_project_id uuid,
  p_task_id uuid,
  p_work_date date,
  p_minutes integer,
  p_note text
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v uuid;
    h text;
    v_emp uuid := p_employee_id;
    v_emps uuid[];
    v_name text;
    v_note text := btrim(coalesce(p_note, ''));
  BEGIN
    PERFORM app.require_permission('timesheets.log');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_employee_id, p_project_id, p_task_id, p_work_date, p_minutes, p_note)::text);
    v := app._event_begin(p_event, 'timesheet_log', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF length(v_note) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- Validate the target project / task / date / minutes before resolving or creating a self-employee,
    -- so cross-company or invalid requests never leave a stray employees row behind.
    PERFORM app._timesheet_target_ok(p_project_id, p_task_id, p_work_date, p_minutes);
    IF v_emp IS NULL THEN
      v_emps := app._my_employee_ids();
      IF cardinality(v_emps) = 1 THEN
        v_emp := v_emps[1];
      ELSIF cardinality(v_emps) > 1 THEN
        SELECT array_agg(e.id) INTO v_emps
          FROM public.employees e
         WHERE e.company_id = c AND e.id = ANY(v_emps) AND e.active;
        IF cardinality(v_emps) <> 1 THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        v_emp := v_emps[1];
      ELSE
        PERFORM pg_advisory_xact_lock(hashtext('timesheet_self_emp'), hashtext(c::text || ':' || app.current_user_id()::text));
        v_emps := app._my_employee_ids();
        IF cardinality(v_emps) = 1 THEN
          v_emp := v_emps[1];
        ELSIF cardinality(v_emps) > 1 THEN
          RAISE EXCEPTION 'not_found';
        ELSE
          SELECT coalesce(nullif(btrim(u.display_name), ''), 'Membre') INTO v_name
            FROM public.users u
           WHERE u.id = app.current_user_id();
          INSERT INTO public.employees (company_id, display_name, face_photo_path, hourly_cost_centimes, user_id, active)
          VALUES (c, coalesce(v_name, 'Membre'), 'placeholder:web', 0, app.current_user_id(), true)
          RETURNING id INTO v_emp;
        END IF;
      END IF;
    END IF;
    PERFORM app._timesheet_employee_ok(v_emp);
    INSERT INTO public.timesheet_lines (company_id, employee_id, project_id, task_id, work_date, minutes, note,
                                        hourly_cost_centimes, source, client_event_id, created_by)
    SELECT c, v_emp, p_project_id, p_task_id, p_work_date, p_minutes, v_note, e.hourly_cost_centimes, 'manual', p_event,
           app.current_user_id()
      FROM public.employees e WHERE e.company_id = c AND e.id = v_emp
    RETURNING id INTO v;
    RETURN app._event_end(p_event, 'timesheet_log', h, v);
  END
  $$;
ALTER FUNCTION app.timesheet_log_once(uuid, uuid, uuid, uuid, date, integer, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.timesheet_log_once(uuid, uuid, uuid, uuid, date, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.timesheet_log_once(uuid, uuid, uuid, uuid, date, integer, text) TO app_user;

CREATE OR REPLACE FUNCTION app.list_employee_faces() RETURNS TABLE (id uuid, display_name text, face_photo_path text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account)
       AND NOT app.has_any_permission_or_worker(ARRAY['employees.view', 'production.manage', 'attendance.draft', 'tasks.manage', 'timesheets.log']) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN QUERY
      SELECT e.id, e.display_name, e.face_photo_path
        FROM public.employees e
       WHERE e.company_id = app.current_company_id() AND e.active
       ORDER BY e.display_name, e.id;
  END
  $$;
ALTER FUNCTION app.list_employee_faces() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.list_employee_faces() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_employee_faces() TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. BUG-020: customer cash payment resolves or creates 'Caisse principale' when register is NULL
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.record_customer_payment_once(
  p_event uuid,
  p_customer_id uuid,
  p_method app.payment_method,
  p_amount_centimes bigint,
  p_paid_on date,
  p_instrument jsonb,
  p_cash_register_id uuid,
  p_allocations jsonb
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v uuid;
    h text;
    v_reg uuid := p_cash_register_id;
  BEGIN
    PERFORM app.require_permission('payments.record');
    v_company := app.current_company_id();
    h := md5(jsonb_build_array(p_customer_id, p_method, p_amount_centimes, p_paid_on, coalesce(p_instrument, '{}'::jsonb), p_cash_register_id, coalesce(p_allocations, '[]'::jsonb))::text);
    v := app._event_begin(p_event, 'customer_payment', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_method = 'cash' AND v_reg IS NULL THEN
      SELECT r.id INTO v_reg
        FROM public.cash_registers r
       WHERE r.company_id = v_company AND r.active
       ORDER BY r.created_at, r.id
       LIMIT 1;
      IF v_reg IS NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('default_cash_register'), hashtext(v_company::text));
        SELECT r.id INTO v_reg
          FROM public.cash_registers r
         WHERE r.company_id = v_company AND r.active
         ORDER BY r.created_at, r.id
         LIMIT 1;
        IF v_reg IS NULL THEN
          INSERT INTO public.cash_registers (company_id, name, active, created_by)
          VALUES (v_company, 'Caisse principale', true, app.current_user_id())
          RETURNING id INTO v_reg;
        END IF;
      END IF;
    END IF;
    v := app.record_customer_payment(p_customer_id, p_method, p_amount_centimes, p_paid_on, coalesce(p_instrument, '{}'::jsonb),
                                     v_reg, coalesce(p_allocations, '[]'::jsonb));
    RETURN app._event_end(p_event, 'customer_payment', h, v);
  END
  $$;
ALTER FUNCTION app.record_customer_payment_once(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.record_customer_payment_once(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_customer_payment_once(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. BUG-021: cash_position() reflects balanced/reconciled bank statements when no newer manual entry exists
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.cash_position() RETURNS TABLE (cash_centimes bigint, bank_centimes bigint, bank_as_of date)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('cash.view');
    v_company := app.current_company_id();
    RETURN QUERY
      WITH manual AS (
        SELECT e.amount_centimes, e.as_of
          FROM public.bank_balance_entries e
         WHERE e.company_id = v_company
         ORDER BY e.as_of DESC, e.entered_at DESC, e.id DESC
         LIMIT 1
      ),
      stmt_latest AS (
        SELECT DISTINCT ON (s.account_id) s.closing_centimes, s.period_end
          FROM public.bank_statements s
          JOIN public.bank_accounts a ON a.company_id = s.company_id AND a.id = s.account_id AND a.active
         WHERE s.company_id = v_company
           AND s.status IN ('balanced', 'reconciled')
         ORDER BY s.account_id, s.period_end DESC, s.created_at DESC, s.id DESC
      ),
      stmt_sum AS (
        SELECT sum(closing_centimes)::bigint AS amount_centimes, max(period_end) AS as_of
          FROM stmt_latest
         HAVING count(*) > 0
      )
      SELECT (SELECT coalesce(sum(m.amount_centimes), 0)::bigint FROM public.cash_movements m WHERE m.company_id = v_company),
             CASE
               WHEN m.as_of IS NOT NULL AND (s.as_of IS NULL OR m.as_of >= s.as_of) THEN m.amount_centimes
               WHEN s.as_of IS NOT NULL THEN s.amount_centimes
               ELSE NULL
             END,
             CASE
               WHEN m.as_of IS NOT NULL AND (s.as_of IS NULL OR m.as_of >= s.as_of) THEN m.as_of
               WHEN s.as_of IS NOT NULL THEN s.as_of
               ELSE NULL
             END
        FROM (SELECT 1) one
        LEFT JOIN manual m ON true
        LEFT JOIN stmt_sum s ON true;
  END
  $$;
ALTER FUNCTION app.cash_position() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.cash_position() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cash_position() TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. BUG-046 / Top-10 #10: preserve valid typed list_price_centimes + discount_bp on quotes & orders
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._line_price_fields(
  p_customer uuid,
  p_incl boolean,
  p_item uuid,
  p_unit uuid,
  p_qty numeric,
  p_net bigint,
  p_discount integer,
  p_list_price bigint,
  OUT list_price_centimes bigint,
  OUT discount_bp integer,
  OUT price_rule_id uuid
)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    a app.price_answer;
  BEGIN
    IF p_discount IS NOT NULL AND (p_discount < 0 OR p_discount > 10000) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- 1. Server-authoritative price list resolution when an item and catalogue list price exist.
    IF p_item IS NOT NULL THEN
      a := app._price_resolve(p_customer, NULL, p_item, p_unit, p_qty, app.today(), p_incl);
      IF a.list_price_centimes IS NOT NULL THEN
        IF p_discount IS NOT NULL AND app._discounted(a.list_price_centimes, p_discount) = p_net THEN
          list_price_centimes := a.list_price_centimes;
          discount_bp := p_discount;
          price_rule_id := a.rule_id;
          RETURN;
        ELSIF p_net = a.price_centimes THEN
          list_price_centimes := a.list_price_centimes;
          discount_bp := a.discount_bp;
          price_rule_id := a.rule_id;
          RETURN;
        END IF;
      END IF;
    END IF;
    -- 2. Manual / unpriced line fallback: keep typed gross price + Rem.% when the math matches p_net exactly.
    IF p_list_price IS NOT NULL AND p_list_price > 0 AND p_list_price <= 1000000000000
       AND p_discount IS NOT NULL AND p_discount > 0
       AND app._discounted(p_list_price, p_discount) = p_net THEN
      list_price_centimes := p_list_price;
      discount_bp := p_discount;
      price_rule_id := NULL;
    END IF;
  END
  $$;
ALTER FUNCTION app._line_price_fields(uuid, boolean, uuid, uuid, numeric, bigint, integer, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._line_price_fields(uuid, boolean, uuid, uuid, numeric, bigint, integer, bigint) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app._write_quote_lines(p_quote_id uuid, p_include_vat boolean, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_lines app.sales_line[];
    v_customer uuid;
    v_same_basis boolean;
    ln app.sales_line;
  BEGIN
    v_lines := ARRAY(SELECT x FROM app._sales_lines(p_lines, p_include_vat,
                                                    ARRAY['list_price_centimes', 'discount_bp', 'price_rule_id']) x);
    SELECT q.customer_id,
           q.limit_customer_id IS NOT DISTINCT FROM q.customer_id AND q.limit_prices_include_vat IS NOT DISTINCT FROM p_include_vat
      INTO v_customer, v_same_basis
      FROM public.quotes q WHERE q.company_id = v_company AND q.id = p_quote_id;
    FOREACH ln IN ARRAY v_lines LOOP
      CONTINUE WHEN ln.item_id IS NULL;
      CONTINUE WHEN v_same_basis AND EXISTS (SELECT 1 FROM public.quote_lines l
                             WHERE l.company_id = v_company AND l.quote_id = p_quote_id AND l.item_id = ln.item_id
                               AND l.unit_id IS NOT DISTINCT FROM ln.unit_id AND l.qty = ln.qty
                               AND l.unit_price_centimes = ln.unit_price_centimes);
      PERFORM app._check_line_limit(v_customer, p_include_vat, ln.item_id, ln.unit_id, ln.qty, ln.unit_price_centimes);
    END LOOP;
    DELETE FROM public.quote_lines WHERE company_id = v_company AND quote_id = p_quote_id;
    INSERT INTO public.quote_lines (company_id, quote_id, position, item_id, description, unit_id, qty, qty_base,
                                    unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                    list_price_centimes, discount_bp, price_rule_id)
    SELECT v_company, p_quote_id, u.position, u.item_id, u.description, u.unit_id, u.qty, u.qty_base,
           u.unit_price_centimes, u.vat_rate_bp, u.ht_centimes, u.vat_centimes, u.ttc_centimes,
           f.list_price_centimes, f.discount_bp, f.price_rule_id
      FROM unnest(v_lines) u
      CROSS JOIN LATERAL app._line_price_fields(v_customer, p_include_vat, u.item_id, u.unit_id, u.qty, u.unit_price_centimes,
                                                app._j_int(u.extra, 'discount_bp'),
                                                app._j_bigint(u.extra, 'list_price_centimes')) f;
    UPDATE public.quotes q
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc,
           limit_customer_id = v_customer, limit_prices_include_vat = p_include_vat
      FROM (SELECT coalesce(sum(u.ht_centimes), 0)::bigint AS ht, coalesce(sum(u.vat_centimes), 0)::bigint AS vat,
                   coalesce(sum(u.ttc_centimes), 0)::bigint AS ttc
              FROM unnest(v_lines) u) s
     WHERE q.id = p_quote_id;
  END
  $$;
ALTER FUNCTION app._write_quote_lines(uuid, boolean, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._write_quote_lines(uuid, boolean, jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app._insert_sales_order(
  p_customer_id uuid,
  p_quote_id uuid,
  p_project_id uuid,
  p_include_vat boolean,
  p_lines app.sales_line[],
  p_quote_line_ids uuid[]
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_date date := app.today();
    v_year integer;
    v_number integer;
    v_id uuid;
  BEGIN
    IF coalesce(cardinality(p_lines), 0) = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    v_year := extract(year FROM v_date)::integer;
    v_number := app.next_document_number(v_company, 'sales_order', v_year);
    INSERT INTO public.sales_orders (company_id, number, year, customer_id, quote_id, project_id, order_date, prices_include_vat,
                                     ht_centimes, vat_centimes, ttc_centimes, created_by)
    SELECT v_company, v_number, v_year, p_customer_id, p_quote_id, p_project_id, v_date, p_include_vat,
           sum(u.ht_centimes), sum(u.vat_centimes), sum(u.ttc_centimes), app.current_user_id()
      FROM unnest(p_lines) u
    RETURNING id INTO v_id;
    INSERT INTO public.sales_order_lines (company_id, sales_order_id, position, item_id, description, unit_id, qty, qty_base,
                                          unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes, quote_line_id,
                                          list_price_centimes, discount_bp, price_rule_id)
    SELECT v_company, v_id, u.position, u.item_id, u.description, u.unit_id, u.qty, u.qty_base,
           u.unit_price_centimes, u.vat_rate_bp, u.ht_centimes, u.vat_centimes, u.ttc_centimes, p_quote_line_ids[u.position],
           -- a line from a quote line gets the quote line's three (trigger line_copy_quote)
           f.list_price_centimes, f.discount_bp, f.price_rule_id
      FROM unnest(p_lines) u
      CROSS JOIN LATERAL app._line_price_fields(p_customer_id, p_include_vat,
                                                CASE WHEN p_quote_line_ids[u.position] IS NULL THEN u.item_id END,
                                                u.unit_id, u.qty, u.unit_price_centimes,
                                                CASE WHEN p_quote_line_ids[u.position] IS NULL THEN app._j_int(u.extra, 'discount_bp') END,
                                                CASE WHEN p_quote_line_ids[u.position] IS NULL THEN app._j_bigint(u.extra, 'list_price_centimes') END) f;
    RETURN v_id;
  END
  $$;
ALTER FUNCTION app._insert_sales_order(uuid, uuid, uuid, boolean, app.sales_line[], uuid[]) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._insert_sales_order(uuid, uuid, uuid, boolean, app.sales_line[], uuid[]) FROM PUBLIC;

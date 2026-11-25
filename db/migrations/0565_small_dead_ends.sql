-- 0565: first-use timesheets and cash receipts, complete bank balances, and quoted prices.
ALTER TABLE public.employees
  ADD COLUMN timesheet_provisional boolean NOT NULL DEFAULT false,
  ADD COLUMN hourly_cost_pending boolean NOT NULL DEFAULT false;

-- Older HR saves allowed several active records for one member. Keep the oldest link.
DO $$
DECLARE
  unlinked bigint;
BEGIN
  WITH ranked AS (
    SELECT id, row_number() OVER (PARTITION BY company_id, user_id ORDER BY created_at, id) AS position
      FROM public.employees WHERE active AND user_id IS NOT NULL
  )
  UPDATE public.employees e SET user_id = NULL
    FROM ranked r WHERE e.id = r.id AND r.position > 1;
  GET DIAGNOSTICS unlinked = ROW_COUNT;
  RAISE NOTICE '0565: unlinked % duplicate active employee record(s)', unlinked;
END $$;

-- Archived employee records keep their member link for historical timesheets.
CREATE UNIQUE INDEX employees_one_active_per_member ON public.employees (company_id, user_id)
  WHERE active AND user_id IS NOT NULL;

-- Both callers take this lock before looking up the member's active employee.
CREATE FUNCTION app._lock_employee_link(p_user uuid) RETURNS void
  LANGUAGE sql VOLATILE SET search_path = app, public, pg_temp AS $$
    SELECT pg_advisory_xact_lock(hashtext('employee_link'), hashtext(app.current_company_id()::text || ':' || p_user::text))
  $$;
ALTER FUNCTION app._lock_employee_link(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._lock_employee_link(uuid) FROM PUBLIC;

ALTER FUNCTION app.save_employee(jsonb) RENAME TO _save_employee_details;
REVOKE ALL ON FUNCTION app._save_employee_details(jsonb) FROM PUBLIC, app_user;
CREATE FUNCTION app.save_employee(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
  DECLARE
    c uuid := app.current_company_id();
    member_id uuid;
    employee_id uuid;
    previous_member uuid;
    was_active boolean;
    other_id uuid;
    other_is_provisional boolean;
  BEGIN
    PERFORM app.require_permission('employees.edit');
    employee_id := app._j_uuid(p, 'id');
    IF employee_id IS NOT NULL AND (p ? 'user_id' OR p ? 'active') THEN
      SELECT e.user_id, e.active INTO previous_member, was_active
        FROM public.employees e WHERE e.company_id = c AND e.id = employee_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    END IF;
    member_id := CASE WHEN p ? 'user_id' THEN app._j_uuid(p, 'user_id') ELSE previous_member END;
    IF member_id IS NOT NULL AND coalesce(app._j_bool(p, 'active'), was_active, true) THEN
      PERFORM app._lock_employee_link(member_id);
      SELECT e.id, e.timesheet_provisional INTO other_id, other_is_provisional
        FROM public.employees e WHERE e.company_id = c AND e.user_id = member_id AND e.active
          AND e.id IS DISTINCT FROM employee_id;
      IF FOUND THEN
        -- Reactivation must never retire the employee that currently owns the member's timesheets.
        IF was_active IS FALSE OR NOT other_is_provisional THEN
          RAISE EXCEPTION 'employee_already_active';
        END IF;
        IF employee_id IS NULL THEN
          -- HR is filling in the person already referenced by the original timesheet.
          p := p || jsonb_build_object('id', other_id);
          IF p->>'face_photo_path' = 'placeholder:face' THEN p := p - 'face_photo_path'; END IF;
        ELSE
          -- Keep historical lines and self-read access when HR links an existing HR record.
          UPDATE public.employees SET active = false, timesheet_provisional = false
           WHERE company_id = c AND id = other_id;
        END IF;
      END IF;
    END IF;
    employee_id := app._save_employee_details(p);
    UPDATE public.employees SET timesheet_provisional = false
     WHERE company_id = c AND id = employee_id AND timesheet_provisional;
    RETURN employee_id;
  END $$;
ALTER FUNCTION app.save_employee(jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.save_employee(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.save_employee(jsonb) TO app_user;

CREATE FUNCTION app._mark_hourly_cost_set() RETURNS trigger
  LANGUAGE plpgsql SET search_path = app, public, pg_temp AS $$
  BEGIN
    NEW.hourly_cost_pending := false;
    RETURN NEW;
  END $$;
ALTER FUNCTION app._mark_hourly_cost_set() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._mark_hourly_cost_set() FROM PUBLIC;
CREATE TRIGGER employee_hourly_cost_set BEFORE UPDATE OF hourly_cost_centimes ON public.employees
  FOR EACH ROW EXECUTE FUNCTION app._mark_hourly_cost_set();

CREATE FUNCTION app.timesheet_cost_pending(p_employee uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
    SELECT EXISTS (SELECT 1 FROM public.employees e
      WHERE e.company_id = app.current_company_id() AND e.id = p_employee AND e.hourly_cost_pending
        AND (e.user_id = app.current_user_id() OR app.has_permission('costs.view')))
  $$;
ALTER FUNCTION app.timesheet_cost_pending(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.timesheet_cost_pending(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.timesheet_cost_pending(uuid) TO app_user;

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
      PERFORM app._lock_employee_link(app.current_user_id());
      SELECT array_agg(e.id) INTO v_emps FROM public.employees e
       WHERE e.company_id = c AND e.user_id = app.current_user_id() AND e.active;
      IF cardinality(v_emps) > 1 THEN
        RAISE EXCEPTION 'not_found';
      ELSIF v_emps IS NOT NULL THEN
        v_emp := v_emps[1];
      ELSE
        SELECT coalesce(nullif(btrim(u.display_name), ''), 'Membre') INTO v_name
          FROM public.users u WHERE u.id = app.current_user_id();
        INSERT INTO public.employees (company_id, display_name, face_photo_path, hourly_cost_centimes, user_id,
                                      timesheet_provisional, hourly_cost_pending)
        VALUES (c, v_name, 'file:' || app._face_placeholder_file()::text, 0, app.current_user_id(), true, true)
        RETURNING id INTO v_emp;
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

-- The project card reader also serves historical timesheet names. Both readers use the
-- same directory scope. Project managers can see the people assigned to their projects.
CREATE OR REPLACE FUNCTION app.employee_cards() RETURNS TABLE (id uuid, display_name text, face_photo_path text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
    SELECT e.id, e.display_name, e.face_photo_path FROM public.employees e
     WHERE e.company_id = app.current_company_id() AND (
       NOT (SELECT app.has_any_permission(ARRAY['timesheets.log','tasks.manage']))
       OR (SELECT app.has_any_permission_or_worker(ARRAY['employees.view','production.manage','attendance.draft']))
       OR EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account)
       OR e.user_id = app.current_user_id()
       OR EXISTS (SELECT 1 FROM public.project_task_assignees a
         JOIN public.project_tasks t ON t.company_id = a.company_id AND t.id = a.task_id
         JOIN public.projects p ON p.company_id = t.company_id AND p.id = t.project_id
         WHERE a.company_id = e.company_id AND a.employee_id = e.id AND p.manager_user_id = app.current_user_id())
     )
  $$;

CREATE OR REPLACE FUNCTION app.list_employee_faces() RETURNS TABLE (id uuid, display_name text, face_photo_path text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
  BEGIN
    PERFORM app.require_member();
    IF NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account)
       AND NOT app.has_any_permission_or_worker(ARRAY['employees.view','production.manage','attendance.draft','tasks.manage','timesheets.log']) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN QUERY SELECT f.id, f.display_name, f.face_photo_path
      FROM app.employee_cards() f JOIN public.employees e ON e.id = f.id
     WHERE e.company_id = app.current_company_id() AND e.active ORDER BY f.display_name, f.id;
  END $$;

-- 2. BUG-020: customer cash payment resolves or creates 'Caisse principale' when register is NULL
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.cash_registers ADD COLUMN is_default boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX cash_register_one_default ON public.cash_registers (company_id) WHERE active AND is_default;
GRANT SELECT (is_default) ON public.cash_registers TO app_user;

CREATE FUNCTION app._lock_cash_registers() RETURNS void
  LANGUAGE sql VOLATILE SET search_path = app, public, pg_temp AS $$
    SELECT pg_advisory_xact_lock(hashtext('default_cash_register'), hashtext(app.current_company_id()::text))
  $$;
ALTER FUNCTION app._lock_cash_registers() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._lock_cash_registers() FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.create_cash_register(p_name text, p_photo_path text DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
  DECLARE v_id uuid;
  BEGIN
    PERFORM app.require_permission('cash.manage');
    IF nullif(btrim(p_name), '') IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
    PERFORM app._lock_cash_registers();
    IF lower(btrim(p_name)) = 'caisse principale' THEN
      SELECT r.id INTO v_id FROM public.cash_registers r
       WHERE r.company_id = app.current_company_id() AND r.active AND lower(btrim(r.name)) = 'caisse principale'
       ORDER BY r.is_default DESC, r.created_at, r.id LIMIT 1;
      IF FOUND THEN
        IF nullif(btrim(p_photo_path), '') IS NOT NULL THEN
          UPDATE public.cash_registers SET photo_path = btrim(p_photo_path)
           WHERE company_id = app.current_company_id() AND id = v_id AND photo_path IS NULL;
        END IF;
        RETURN v_id;
      END IF;
    END IF;
    INSERT INTO public.cash_registers (company_id, name, photo_path, created_by)
    VALUES (app.current_company_id(), btrim(p_name), nullif(btrim(p_photo_path), ''), app.current_user_id())
    RETURNING id INTO v_id;
    RETURN v_id;
  END $$;

CREATE FUNCTION app.set_default_cash_register_once(p_event uuid, p_register uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
  DECLARE
    c uuid := app.current_company_id();
    h text := md5(jsonb_build_array(p_register)::text);
    v uuid;
  BEGIN
    PERFORM app.require_permission('cash.manage');
    v := app._event_begin(p_event, 'cash_register_default', h);
    IF v IS NOT NULL THEN RETURN v; END IF;
    PERFORM app._lock_cash_registers();
    IF NOT EXISTS (SELECT 1 FROM public.cash_registers WHERE company_id = c AND id = p_register AND active) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.cash_registers SET is_default = false WHERE company_id = c AND is_default AND id <> p_register;
    UPDATE public.cash_registers SET is_default = true WHERE company_id = c AND id = p_register AND NOT is_default;
    RETURN app._event_end(p_event, 'cash_register_default', h, p_register);
  END $$;
ALTER FUNCTION app.set_default_cash_register_once(uuid,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.set_default_cash_register_once(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_default_cash_register_once(uuid,uuid) TO app_user;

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
    active_count integer;
  BEGIN
    PERFORM app.require_permission('payments.record');
    v_company := app.current_company_id();
    h := md5(jsonb_build_array(p_customer_id, p_method, p_amount_centimes, p_paid_on, coalesce(p_instrument, '{}'::jsonb), p_cash_register_id, coalesce(p_allocations, '[]'::jsonb))::text);
    v := app._event_begin(p_event, 'customer_payment', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_method = 'cash' AND v_reg IS NULL THEN
      PERFORM app._lock_cash_registers();
      SELECT count(*), (array_agg(r.id ORDER BY r.is_default DESC, r.id))[1] INTO active_count, v_reg
        FROM public.cash_registers r WHERE r.company_id = v_company AND r.active;
      IF active_count = 0 THEN
        INSERT INTO public.cash_registers (company_id, name, active, is_default, created_by)
        VALUES (v_company, 'Caisse principale', true, true, app.current_user_id()) RETURNING id INTO v_reg;
      ELSIF active_count > 1 AND NOT EXISTS (
        SELECT 1 FROM public.cash_registers WHERE company_id = v_company AND id = v_reg AND is_default
      ) THEN
        RAISE EXCEPTION 'cash_default_required';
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

-- Only the definer can read these tables. The dashboard projection exposes labels, closing amounts and dates.
CREATE POLICY cash_dashboard_accounts ON public.bank_accounts FOR SELECT TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('cash.view')));
CREATE POLICY cash_dashboard_statements ON public.bank_statements FOR SELECT TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('cash.view')));

CREATE FUNCTION app.cash_position_detail()
  RETURNS TABLE (cash_centimes bigint, bank_centimes bigint, bank_as_of date, accounts jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
  DECLARE c uuid := app.current_company_id();
  BEGIN
    PERFORM app.require_permission('cash.view');
    RETURN QUERY
      WITH manual AS (
        SELECT e.amount_centimes, e.as_of FROM public.bank_balance_entries e WHERE e.company_id = c
         ORDER BY e.as_of DESC, e.entered_at DESC, e.id DESC LIMIT 1
      ), closings AS (
        SELECT a.id, a.label, s.period_end, s.closing_centimes
          FROM public.bank_accounts a
          LEFT JOIN LATERAL (
            SELECT b.period_end, b.closing_centimes FROM public.bank_statements b
             WHERE b.company_id = a.company_id AND b.account_id = a.id AND b.status IN ('balanced','reconciled')
             ORDER BY b.period_end DESC, b.created_at DESC, b.id DESC LIMIT 1
          ) s ON true
         WHERE a.company_id = c AND a.active
      ), coverage AS (
        SELECT count(*) > 0 AND count(*) = count(closing_centimes) AS complete,
               min(period_end) AS oldest, sum(closing_centimes)::bigint AS total,
               coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', label, 'asOf', period_end, 'closingCentimes', closing_centimes)
                 ORDER BY lower(label), id), '[]'::jsonb) AS lines FROM closings
      )
      SELECT (SELECT coalesce(sum(m.amount_centimes), 0)::bigint FROM public.cash_movements m WHERE m.company_id = c),
             CASE WHEN v.complete AND (m.as_of IS NULL OR v.oldest > m.as_of) THEN v.total ELSE m.amount_centimes END,
             CASE WHEN v.complete AND (m.as_of IS NULL OR v.oldest > m.as_of) THEN v.oldest ELSE m.as_of END,
             v.lines
        FROM coverage v LEFT JOIN manual m ON true;
  END $$;
ALTER FUNCTION app.cash_position_detail() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.cash_position_detail() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cash_position_detail() TO app_user;

CREATE OR REPLACE FUNCTION app.cash_position() RETURNS TABLE (cash_centimes bigint, bank_centimes bigint, bank_as_of date)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
    SELECT c.cash_centimes, c.bank_centimes, c.bank_as_of FROM app.cash_position_detail() c
  $$;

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
  p_proposal_rule uuid,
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
    IF p_item IS NOT NULL THEN
      a := app._price_resolve(p_customer, NULL, p_item, p_unit, p_qty, app.today(), p_incl);
    END IF;
    -- A returned proposal is only attributed to the independently resolved rule when all figures agree.
    IF p_proposal_rule = a.rule_id AND p_net = a.price_centimes
       AND (p_list_price IS NULL OR p_list_price = a.list_price_centimes)
       AND p_discount IS NOT DISTINCT FROM a.discount_bp THEN
      list_price_centimes := a.list_price_centimes;
      discount_bp := a.discount_bp;
      price_rule_id := a.rule_id;
      RETURN;
    END IF;
    IF p_list_price IS NOT NULL OR p_discount IS NOT NULL THEN
      list_price_centimes := coalesce(p_list_price, a.list_price_centimes);
      IF list_price_centimes BETWEEN 0 AND 1000000000000
         AND app._discounted(list_price_centimes, p_discount) = p_net THEN
        discount_bp := p_discount;
        RETURN;
      END IF;
      list_price_centimes := NULL;
    END IF;
    IF p_net = a.price_centimes THEN
      list_price_centimes := a.list_price_centimes;
      discount_bp := a.discount_bp;
      price_rule_id := a.rule_id;
    END IF;
  END
  $$;
ALTER FUNCTION app._line_price_fields(uuid, boolean, uuid, uuid, numeric, bigint, integer, bigint, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._line_price_fields(uuid, boolean, uuid, uuid, numeric, bigint, integer, bigint, uuid) FROM PUBLIC;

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
                                                app._j_bigint(u.extra, 'list_price_centimes'), app._j_uuid(u.extra, 'price_rule_id')) f;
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
                                                CASE WHEN p_quote_line_ids[u.position] IS NULL THEN app._j_bigint(u.extra, 'list_price_centimes') END,
                                                CASE WHEN p_quote_line_ids[u.position] IS NULL THEN app._j_uuid(u.extra, 'price_rule_id') END) f;
    RETURN v_id;
  END
  $$;
ALTER FUNCTION app._insert_sales_order(uuid, uuid, uuid, boolean, app.sales_line[], uuid[]) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._insert_sales_order(uuid, uuid, uuid, boolean, app.sales_line[], uuid[]) FROM PUBLIC;

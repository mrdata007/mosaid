-- Payroll C8 (2/4): pay run payments (net pay 4432, CNSS 4441, IR 44525, CIMR 4443),
-- posted with source_type = 'pay_run' so the AI ledger wall (0971) hides them.

-- ---------------------------------------------------------------------------------------------
-- 1. pay_run_payments
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.pay_run_payments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES public.companies (id),
  run_id           uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('wages', 'cnss', 'ir', 'cimr')),
  method           text NOT NULL CHECK (method IN ('virement', 'cheque', 'especes')),
  paid_on          date NOT NULL,
  amount_centimes  bigint NOT NULL CHECK (amount_centimes > 0),
  bank_account_id  uuid,
  cash_register_id uuid,
  cash_movement_id uuid,
  reference        text CHECK (reference IS NULL OR (reference = btrim(reference) AND char_length(reference) BETWEEN 1 AND 80)),
  note             text CHECK (note IS NULL OR (note = btrim(note) AND char_length(note) BETWEEN 1 AND 300)),
  ledger_entry_id  uuid,
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (kind = 'wages' OR method IN ('virement', 'cheque')),
  CHECK ((method = 'especes') = (cash_register_id IS NOT NULL)),
  CHECK (method <> 'especes' OR bank_account_id IS NULL),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, run_id) REFERENCES public.pay_runs (company_id, id),
  FOREIGN KEY (company_id, bank_account_id) REFERENCES public.bank_accounts (company_id, id),
  FOREIGN KEY (company_id, cash_register_id) REFERENCES public.cash_registers (company_id, id),
  FOREIGN KEY (company_id, cash_movement_id) REFERENCES public.cash_movements (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX pay_run_payments_run_idx ON public.pay_run_payments (company_id, run_id, kind, paid_on, created_at);

ALTER TABLE public.pay_run_payments OWNER TO app_owner;
ALTER TABLE public.pay_run_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_run_payments FORCE ROW LEVEL SECURITY;
CREATE POLICY pay_run_payments_company ON public.pay_run_payments FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND app.payroll_enabled() AND NOT app._payroll_ai_channel()
         AND (SELECT app.has_permission('payroll.view')))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND app.payroll_enabled() AND NOT app._payroll_ai_channel()
              AND (SELECT app.has_permission('payroll.view')));
REVOKE ALL ON public.pay_run_payments FROM PUBLIC, app_user;

CREATE FUNCTION app.tg_pay_run_payments_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  IF (to_jsonb(NEW) - 'ledger_entry_id') IS DISTINCT FROM (to_jsonb(OLD) - 'ledger_entry_id')
     OR OLD.ledger_entry_id IS NOT NULL THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pay_run_payments_guard BEFORE UPDATE OR DELETE ON public.pay_run_payments
  FOR EACH ROW EXECUTE FUNCTION app.tg_pay_run_payments_guard();
CREATE TRIGGER pay_run_payments_no_truncate BEFORE TRUNCATE ON public.pay_run_payments
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();

ALTER FUNCTION app.tg_pay_run_payments_guard() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_pay_run_payments_guard() FROM PUBLIC, app_user;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.pay_run_payments
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('amount_centimes', 'reference', 'note');
INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES ('pay_run_payments', 'payroll.view');

-- ---------------------------------------------------------------------------------------------
-- 2. Record a payment on a posted pay run (payroll.pay)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.payroll_run_pay_once(
  p_event uuid,
  p_run uuid,
  p_kind text,
  p_method text,
  p_paid_on date,
  p_amount_centimes bigint,
  p_bank_account uuid DEFAULT NULL,
  p_cash_register uuid DEFAULT NULL,
  p_reference text DEFAULT NULL,
  p_note text DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'pay_run_pay';
  v_ref text := nullif(btrim(p_reference), '');
  v_note text := nullif(btrim(p_note), '');
  h text;
  v uuid;
  r public.pay_runs%ROWTYPE;
  v_bactive boolean;
  v_rule_key text;
  v_due bigint;
  v_paid bigint;
  v_set public.ledger_settings;
  v_pstatus text;
  v_ystatus text;
  v_id uuid;
  v_mv uuid;
  v_journal text;
  v_label text;
  v_lines jsonb;
  v_entry uuid;
BEGIN
  PERFORM app._payroll_guard('payroll.pay');
  IF p_run IS NULL OR p_kind IS NULL OR p_kind NOT IN ('wages', 'cnss', 'ir', 'cimr')
     OR p_method IS NULL OR p_method NOT IN ('virement', 'cheque', 'especes') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_kind <> 'wages' AND p_method = 'especes' THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  IF p_paid_on IS NULL OR p_paid_on > app.today() THEN
    RAISE EXCEPTION 'invalid_date';
  END IF;
  IF (p_method = 'especes') <> (p_cash_register IS NOT NULL) OR (p_method = 'especes' AND p_bank_account IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF (v_ref IS NOT NULL AND char_length(v_ref) > 80) OR (v_note IS NOT NULL AND char_length(v_note) > 300) THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  h := encode(sha256(convert_to(jsonb_build_array(
    p_run, p_kind, p_method, p_paid_on, p_amount_centimes, p_bank_account, p_cash_register, v_ref, v_note
  )::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;

  -- Lock order: pay_runs -> bank_accounts -> ledger_settings -> cash_register -> ledger.
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF r.status <> 'valide' THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  IF p_bank_account IS NOT NULL THEN
    SELECT b.active INTO v_bactive FROM public.bank_accounts b WHERE b.company_id = c AND b.id = p_bank_account;
    IF v_bactive IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT v_bactive THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END IF;

  v_rule_key := CASE p_kind
    WHEN 'wages' THEN 'payroll_net'
    WHEN 'cnss'  THEN 'payroll_cnss'
    WHEN 'ir'    THEN 'payroll_ir'
    WHEN 'cimr'  THEN 'payroll_retirement'
  END;
  SELECT coalesce(sum(coalesce((x ->> 'credit')::bigint, 0) - coalesce((x ->> 'debit')::bigint, 0)), 0) INTO v_due
    FROM public.ledger_pay_run_events e
    CROSS JOIN LATERAL jsonb_array_elements(e.lines) x
   WHERE e.company_id = c AND e.run_id = p_run AND e.event = 'post' AND x ->> 'key' = v_rule_key;
  SELECT coalesce(sum(p.amount_centimes), 0) INTO v_paid
    FROM public.pay_run_payments p
   WHERE p.company_id = c AND p.run_id = p_run AND p.kind = p_kind;
  IF p_amount_centimes > v_due - v_paid THEN
    RAISE EXCEPTION 'over_allocated';
  END IF;

  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = c FOR SHARE;
  IF v_set.books_start IS NOT NULL AND p_paid_on < v_set.books_start THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT p.status, y.status INTO v_pstatus, v_ystatus
    FROM public.fiscal_periods p JOIN public.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
   WHERE p.company_id = c AND p_paid_on BETWEEN p.start_date AND p.end_date;
  IF v_ystatus = 'closed' THEN
    RAISE EXCEPTION 'year_closed';
  ELSIF v_pstatus IS NOT NULL AND v_pstatus <> 'open' THEN
    RAISE EXCEPTION 'period_locked';
  END IF;

  v_id := gen_random_uuid();
  IF p_method = 'especes' THEN
    v_mv := app._post_cash(p_cash_register, 'payroll_wage', -p_amount_centimes, p_paid_on, 'pay_run_payment', v_id, r.number);
  END IF;

  INSERT INTO public.pay_run_payments (
    id, company_id, run_id, kind, method, paid_on, amount_centimes, bank_account_id,
    cash_register_id, cash_movement_id, reference, note, created_by
  ) VALUES (
    v_id, c, p_run, p_kind, p_method, p_paid_on, p_amount_centimes, p_bank_account,
    p_cash_register, v_mv, v_ref, v_note, app.current_user_id()
  );

  v_journal := CASE WHEN p_method = 'especes' THEN 'CS' ELSE 'BQ' END;
  v_label := CASE p_kind
    WHEN 'wages' THEN 'Paiement salaires '
    WHEN 'cnss'  THEN 'Paiement CNSS '
    WHEN 'ir'    THEN 'Paiement IR '
    WHEN 'cimr'  THEN 'Paiement CIMR '
  END || coalesce(r.number, to_char(make_date(r.year, r.month, 1), 'YYYY-MM'));

  v_lines := jsonb_build_array(
    jsonb_build_object('key', v_rule_key, 'debit', p_amount_centimes, 'credit', 0),
    CASE WHEN p_method = 'especes'
      THEN jsonb_build_object('key', 'cash', 'cash_register_id', p_cash_register, 'debit', 0, 'credit', p_amount_centimes)
      ELSE jsonb_build_object('key', 'bank', 'debit', 0, 'credit', p_amount_centimes)
    END
  );
  INSERT INTO public.ledger_payroll_settlement_events (
    company_id, source_id, source_event, kind, event_date, journal_code, label, lines, total_centimes
  ) VALUES (
    c, v_id, 'pay', p_kind, p_paid_on, v_journal, left(v_label, 200), v_lines, p_amount_centimes
  );

  IF coalesce(v_set.live, false) THEN
    v_entry := app._ledger_from_pay_run(v_id, 'pay');
    UPDATE public.pay_run_payments SET ledger_entry_id = v_entry WHERE company_id = c AND id = v_id;
  END IF;

  RETURN app._event_end(p_event, k, h, v_id);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Reads for payments and safe payment sources (payroll.view)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.payroll_run_payments_list(p_run uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  r public.pay_runs%ROWTYPE;
  v_payments jsonb;
  v_due_wages bigint := 0;
  v_due_cnss bigint := 0;
  v_due_ir bigint := 0;
  v_due_cimr bigint := 0;
  v_paid_wages bigint := 0;
  v_paid_cnss bigint := 0;
  v_paid_ir bigint := 0;
  v_paid_cimr bigint := 0;
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  IF p_run IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  SELECT
    coalesce(sum(CASE WHEN x ->> 'key' = 'payroll_net'        THEN coalesce((x ->> 'credit')::bigint, 0) - coalesce((x ->> 'debit')::bigint, 0) ELSE 0 END), 0),
    coalesce(sum(CASE WHEN x ->> 'key' = 'payroll_cnss'       THEN coalesce((x ->> 'credit')::bigint, 0) - coalesce((x ->> 'debit')::bigint, 0) ELSE 0 END), 0),
    coalesce(sum(CASE WHEN x ->> 'key' = 'payroll_ir'         THEN coalesce((x ->> 'credit')::bigint, 0) - coalesce((x ->> 'debit')::bigint, 0) ELSE 0 END), 0),
    coalesce(sum(CASE WHEN x ->> 'key' = 'payroll_retirement' THEN coalesce((x ->> 'credit')::bigint, 0) - coalesce((x ->> 'debit')::bigint, 0) ELSE 0 END), 0)
    INTO v_due_wages, v_due_cnss, v_due_ir, v_due_cimr
    FROM public.ledger_pay_run_events e
    CROSS JOIN LATERAL jsonb_array_elements(e.lines) x
   WHERE e.company_id = c AND e.run_id = p_run AND e.event = 'post';

  SELECT
    coalesce(sum(CASE WHEN p.kind = 'wages' THEN p.amount_centimes ELSE 0 END), 0),
    coalesce(sum(CASE WHEN p.kind = 'cnss'  THEN p.amount_centimes ELSE 0 END), 0),
    coalesce(sum(CASE WHEN p.kind = 'ir'    THEN p.amount_centimes ELSE 0 END), 0),
    coalesce(sum(CASE WHEN p.kind = 'cimr'  THEN p.amount_centimes ELSE 0 END), 0)
    INTO v_paid_wages, v_paid_cnss, v_paid_ir, v_paid_cimr
    FROM public.pay_run_payments p
   WHERE p.company_id = c AND p.run_id = p_run;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', p.id,
    'kind', p.kind,
    'method', p.method,
    'paid_on', p.paid_on,
    'amount_centimes', p.amount_centimes,
    'bank_account_id', p.bank_account_id,
    'bank_account_label', b.label,
    'cash_register_id', p.cash_register_id,
    'cash_register_name', cr.name,
    'reference', p.reference,
    'note', p.note,
    'ledger_entry_id', p.ledger_entry_id,
    'created_at', p.created_at
  ) ORDER BY p.paid_on DESC, p.created_at DESC, p.id DESC), '[]'::jsonb)
    INTO v_payments
    FROM public.pay_run_payments p
    LEFT JOIN public.bank_accounts b ON b.company_id = p.company_id AND b.id = p.bank_account_id
    LEFT JOIN public.cash_registers cr ON cr.company_id = p.company_id AND cr.id = p.cash_register_id
   WHERE p.company_id = c AND p.run_id = p_run;

  RETURN jsonb_build_object(
    'run_id', r.id,
    'number', r.number,
    'status', r.status,
    'totals', jsonb_build_object(
      'wages', jsonb_build_object('due_centimes', v_due_wages, 'paid_centimes', v_paid_wages, 'remaining_centimes', greatest(v_due_wages - v_paid_wages, 0)),
      'cnss',  jsonb_build_object('due_centimes', v_due_cnss,  'paid_centimes', v_paid_cnss,  'remaining_centimes', greatest(v_due_cnss - v_paid_cnss, 0)),
      'ir',    jsonb_build_object('due_centimes', v_due_ir,    'paid_centimes', v_paid_ir,    'remaining_centimes', greatest(v_due_ir - v_paid_ir, 0)),
      'cimr',  jsonb_build_object('due_centimes', v_due_cimr,  'paid_centimes', v_paid_cimr,  'remaining_centimes', greatest(v_due_cimr - v_paid_cimr, 0))
    ),
    'payments', v_payments
  );
END $$;

CREATE FUNCTION app.payroll_payment_sources() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  v_banks jsonb;
  v_cash jsonb;
  v_def uuid;
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id, 'label', a.label, 'bank_name', a.bank_name, 'rib_last4', a.rib_last4, 'is_default', a.is_default
  ) ORDER BY a.is_default DESC, a.label, a.id), '[]'::jsonb)
    INTO v_banks
    FROM public.bank_accounts a
   WHERE a.company_id = c AND a.active;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', cr.id, 'name', cr.name
  ) ORDER BY cr.created_at, cr.id), '[]'::jsonb)
    INTO v_cash
    FROM public.cash_registers cr
   WHERE cr.company_id = c AND cr.active;

  SELECT coalesce(
    (SELECT s.salary_bank_account_id FROM public.payroll_settings s
      JOIN public.bank_accounts a ON a.company_id = s.company_id AND a.id = s.salary_bank_account_id AND a.active
      WHERE s.company_id = c AND s.salary_bank_account_id IS NOT NULL ORDER BY s.valid_from DESC LIMIT 1),
    (SELECT a.id FROM public.bank_accounts a WHERE a.company_id = c AND a.active AND a.is_default LIMIT 1)
  ) INTO v_def;

  RETURN jsonb_build_object('bank_accounts', v_banks, 'cash_registers', v_cash, 'default_bank_account_id', v_def, 'today', app.today());
END $$;

ALTER FUNCTION app.payroll_run_pay_once(uuid, uuid, text, text, date, bigint, uuid, uuid, text, text) OWNER TO app_owner;
ALTER FUNCTION app.payroll_run_payments_list(uuid) OWNER TO app_owner;
ALTER FUNCTION app.payroll_payment_sources() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_run_pay_once(uuid, uuid, text, text, date, bigint, uuid, uuid, text, text),
  app.payroll_run_payments_list(uuid), app.payroll_payment_sources() FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.payroll_run_pay_once(uuid, uuid, text, text, date, bigint, uuid, uuid, text, text),
  app.payroll_run_payments_list(uuid), app.payroll_payment_sources() TO app_user;

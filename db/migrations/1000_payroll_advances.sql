-- Payroll C8 (1/4): mid-month salary advances (account 3431, signed receipt, recovered once on payslip),
-- ledger-side settlement events table (no employee id/name, hidden from AI via source_type 'pay_run'),
-- and cash_movements kinds ('payroll_advance', 'payroll_wage') skipped from cash_movement entries so
-- payments and advances post with source_type = 'pay_run' (0971 AI ledger wall).

-- ---------------------------------------------------------------------------------------------
-- 1. Cash register movement kinds for payroll (covered_by_pay_run)
-- ---------------------------------------------------------------------------------------------
DO $cash$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.conname
      FROM pg_constraint c
     WHERE c.conrelid = 'public.cash_movements'::regclass
       AND c.contype = 'c'
       AND (pg_get_constraintdef(c.oid) LIKE '%to_bank%' OR pg_get_constraintdef(c.oid) LIKE '%payment_out%')
  LOOP
    EXECUTE 'ALTER TABLE public.cash_movements DROP CONSTRAINT ' || quote_ident(r.conname);
  END LOOP;
  ALTER TABLE public.cash_movements
    ADD CONSTRAINT cash_movements_kind_check CHECK (kind IN (
      'opening', 'payment_in', 'payment_out', 'expense', 'to_bank', 'from_bank',
      'count_adjustment', 'reversal', 'payroll_advance', 'payroll_wage'
    )),
    ADD CONSTRAINT cash_movements_direction_check CHECK (CASE kind
      WHEN 'opening' THEN amount_centimes > 0
      WHEN 'payment_in' THEN amount_centimes > 0
      WHEN 'from_bank' THEN amount_centimes > 0
      WHEN 'payment_out' THEN amount_centimes < 0
      WHEN 'expense' THEN amount_centimes < 0
      WHEN 'to_bank' THEN amount_centimes < 0
      WHEN 'payroll_advance' THEN amount_centimes < 0
      WHEN 'payroll_wage' THEN amount_centimes < 0
      ELSE true
    END);
END $cash$;

-- Restated from 0305_ledger_post_treasury.sql:244 (app._ledger_lines_cash_movement).
-- One change: payroll_advance and payroll_wage movements return {'skip': 'covered_by_pay_run'} because their
-- accounting entries are posted under source_type = 'pay_run' (hidden from AI channels by 0971).
CREATE OR REPLACE FUNCTION app._ledger_lines_cash_movement(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    m        public.cash_movements;
    v_cash   uuid;
    v_other  uuid;
    v_amount bigint;
    v_label  text;
    v_dr     jsonb;
    v_cr     jsonb;
    v_origin text := 'auto';
  BEGIN
    SELECT * INTO m FROM public.cash_movements x WHERE x.id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF m.kind IN ('payment_in', 'payment_out') OR (m.kind = 'reversal' AND m.source_type = 'payment') THEN
      RETURN jsonb_build_object('skip', 'covered_by_payment');
    END IF;
    IF m.kind IN ('expense', 'reversal') THEN
      RETURN jsonb_build_object('skip', 'covered_by_expense');
    END IF;
    IF m.kind IN ('payroll_advance', 'payroll_wage') THEN
      RETURN jsonb_build_object('skip', 'covered_by_pay_run');
    END IF;
    v_cash := (app._ledger_rule(m.company_id, 'cash', 'cash_register', m.register_id)).account_id;
    v_amount := abs(m.amount_centimes);
    IF m.kind = 'opening' THEN
      v_label := 'Ouverture de caisse';
      v_origin := 'opening';
      v_other := (app._ledger_rule(m.company_id, 'opening_balance')).account_id;
      v_dr := jsonb_build_object('account_id', v_cash, 'debit', v_amount, 'cash_register_id', m.register_id, 'label', v_label);
      v_cr := jsonb_build_object('account_id', v_other, 'credit', v_amount, 'label', v_label);
    ELSIF m.kind = 'to_bank' THEN
      v_label := 'Versement de la caisse en banque';
      v_other := (app._ledger_rule(m.company_id, 'bank')).account_id;
      v_dr := jsonb_build_object('account_id', v_other, 'debit', v_amount, 'label', v_label);
      v_cr := jsonb_build_object('account_id', v_cash, 'credit', v_amount, 'cash_register_id', m.register_id, 'label', v_label);
    ELSIF m.kind = 'from_bank' THEN
      v_label := 'Retrait de banque en caisse';
      v_other := (app._ledger_rule(m.company_id, 'bank')).account_id;
      v_dr := jsonb_build_object('account_id', v_cash, 'debit', v_amount, 'cash_register_id', m.register_id, 'label', v_label);
      v_cr := jsonb_build_object('account_id', v_other, 'credit', v_amount, 'label', v_label);
    ELSIF m.kind = 'count_adjustment' THEN
      IF m.amount_centimes < 0 THEN
        v_label := 'Écart de caisse en moins';
        v_other := (app._ledger_rule(m.company_id, 'cash_shortage')).account_id;
        v_dr := jsonb_build_object('account_id', v_other, 'debit', v_amount, 'label', v_label);
        v_cr := jsonb_build_object('account_id', v_cash, 'credit', v_amount, 'cash_register_id', m.register_id, 'label', v_label);
      ELSE
        v_label := 'Écart de caisse en plus';
        v_other := (app._ledger_rule(m.company_id, 'cash_surplus')).account_id;
        v_dr := jsonb_build_object('account_id', v_cash, 'debit', v_amount, 'cash_register_id', m.register_id, 'label', v_label);
        v_cr := jsonb_build_object('account_id', v_other, 'credit', v_amount, 'label', v_label);
      END IF;
    ELSE
      RETURN jsonb_build_object('skip', 'skipped_kind');
    END IF;
    RETURN jsonb_build_object('journal', 'CS', 'date', m.occurred_on, 'doc_date', m.occurred_on, 'origin', v_origin, 'late', 'refuse',
                              'label', v_label, 'lines', jsonb_build_array(v_dr, v_cr));
  END
  $$;
ALTER FUNCTION app._ledger_lines_cash_movement(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_lines_cash_movement(uuid) FROM PUBLIC, app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. ledger_payroll_settlement_events: ledger-side events for pay payments and advances
-- ---------------------------------------------------------------------------------------------
-- Same isolation pattern as ledger_pay_run_events (0959): no employee_id, no person name in label,
-- append-only, RLS ledger.view, NO grant to app_user (read only by ledger definer functions).
CREATE TABLE public.ledger_payroll_settlement_events (
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  source_id      uuid NOT NULL,
  source_event   text NOT NULL CHECK (source_event IN ('pay', 'advance')),
  kind           text NOT NULL CHECK (kind IN ('wages', 'cnss', 'ir', 'cimr', 'advance')),
  event_date     date NOT NULL,
  journal_code   text NOT NULL CHECK (journal_code IN ('BQ', 'CS')),
  label          text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 200),
  lines          jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) >= 2),
  total_centimes bigint NOT NULL CHECK (total_centimes > 0),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, source_id, source_event),
  UNIQUE (source_id, source_event)
);
ALTER TABLE public.ledger_payroll_settlement_events OWNER TO app_owner;
ALTER TABLE public.ledger_payroll_settlement_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY ledger_payroll_settlement_events_select ON public.ledger_payroll_settlement_events FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
REVOKE ALL ON public.ledger_payroll_settlement_events FROM PUBLIC, app_user;
CREATE TRIGGER ledger_payroll_settlement_events_immutable BEFORE UPDATE OR DELETE ON public.ledger_payroll_settlement_events
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_immutable();
CREATE TRIGGER ledger_payroll_settlement_events_no_truncate BEFORE TRUNCATE ON public.ledger_payroll_settlement_events
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_ledger_immutable();

-- ---------------------------------------------------------------------------------------------
-- 3. salary_advances and salary_advance_recoveries
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.salary_advances (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES public.companies (id),
  employee_id        uuid NOT NULL,
  number             integer NOT NULL CHECK (number > 0),
  display_number     text NOT NULL CHECK (display_number ~ '^AV-[0-9]{4}-[0-9]{4,}$'),
  given_on           date NOT NULL,
  amount_centimes    bigint NOT NULL CHECK (amount_centimes BETWEEN 1 AND 100000000),
  method             text NOT NULL CHECK (method IN ('virement', 'especes', 'cheque')),
  bank_account_id    uuid,
  cash_register_id   uuid,
  cash_movement_id   uuid,
  recover_mode       text NOT NULL DEFAULT 'next' CHECK (recover_mode IN ('next', 'fixed')),
  recover_centimes   bigint CHECK (recover_centimes IS NULL OR (recover_centimes > 0 AND recover_centimes <= amount_centimes)),
  recovered_centimes bigint NOT NULL DEFAULT 0 CHECK (recovered_centimes >= 0 AND recovered_centimes <= amount_centimes),
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'recovered')),
  note               text CHECK (note IS NULL OR (note = btrim(note) AND char_length(note) BETWEEN 1 AND 300)),
  ledger_entry_id    uuid,
  created_by         uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK ((method = 'especes') = (cash_register_id IS NOT NULL)),
  CHECK (method <> 'especes' OR bank_account_id IS NULL),
  CHECK (recover_mode <> 'fixed' OR recover_centimes IS NOT NULL),
  CHECK (recover_mode <> 'next' OR recover_centimes IS NULL),
  CHECK (status = CASE WHEN recovered_centimes >= amount_centimes THEN 'recovered' ELSE 'active' END),
  UNIQUE (company_id, id),
  UNIQUE (company_id, display_number),
  FOREIGN KEY (company_id, employee_id) REFERENCES public.employees (company_id, id),
  FOREIGN KEY (company_id, bank_account_id) REFERENCES public.bank_accounts (company_id, id),
  FOREIGN KEY (company_id, cash_register_id) REFERENCES public.cash_registers (company_id, id),
  FOREIGN KEY (company_id, cash_movement_id) REFERENCES public.cash_movements (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX salary_advances_emp_idx ON public.salary_advances (company_id, employee_id, given_on DESC, id);
CREATE INDEX salary_advances_status_idx ON public.salary_advances (company_id, status, employee_id);

ALTER TABLE public.salary_advances OWNER TO app_owner;
ALTER TABLE public.salary_advances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.salary_advances FORCE ROW LEVEL SECURITY;
CREATE POLICY salary_advances_company ON public.salary_advances FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND app.payroll_enabled() AND NOT app._payroll_ai_channel())
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND app.payroll_enabled() AND NOT app._payroll_ai_channel());
REVOKE ALL ON public.salary_advances FROM PUBLIC, app_user;

CREATE TABLE public.salary_advance_recoveries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  advance_id      uuid NOT NULL,
  run_id          uuid NOT NULL,
  payslip_id      uuid NOT NULL,
  employee_id     uuid NOT NULL,
  amount_centimes bigint NOT NULL CHECK (amount_centimes > 0),
  reversed_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, advance_id, payslip_id),
  FOREIGN KEY (company_id, advance_id) REFERENCES public.salary_advances (company_id, id),
  FOREIGN KEY (company_id, run_id) REFERENCES public.pay_runs (company_id, id),
  FOREIGN KEY (company_id, payslip_id) REFERENCES public.payslips (company_id, id)
);
CREATE INDEX salary_advance_recoveries_run_idx ON public.salary_advance_recoveries (company_id, run_id);

ALTER TABLE public.salary_advance_recoveries OWNER TO app_owner;
ALTER TABLE public.salary_advance_recoveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.salary_advance_recoveries FORCE ROW LEVEL SECURITY;
CREATE POLICY salary_advance_recoveries_company ON public.salary_advance_recoveries FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND app.payroll_enabled() AND NOT app._payroll_ai_channel())
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND app.payroll_enabled() AND NOT app._payroll_ai_channel());
REVOKE ALL ON public.salary_advance_recoveries FROM PUBLIC, app_user;

CREATE FUNCTION app.tg_salary_advances_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['recovered_centimes', 'status', 'ledger_entry_id', 'updated_at'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['recovered_centimes', 'status', 'ledger_entry_id', 'updated_at']) THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  IF OLD.ledger_entry_id IS NOT NULL AND NEW.ledger_entry_id IS DISTINCT FROM OLD.ledger_entry_id THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER salary_advances_guard BEFORE UPDATE OR DELETE ON public.salary_advances
  FOR EACH ROW EXECUTE FUNCTION app.tg_salary_advances_guard();
CREATE TRIGGER salary_advances_no_truncate BEFORE TRUNCATE ON public.salary_advances
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();

CREATE FUNCTION app.tg_salary_advance_recoveries_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  IF (to_jsonb(NEW) - 'reversed_at') IS DISTINCT FROM (to_jsonb(OLD) - 'reversed_at')
     OR OLD.reversed_at IS NOT NULL THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER salary_advance_recoveries_guard BEFORE UPDATE OR DELETE ON public.salary_advance_recoveries
  FOR EACH ROW EXECUTE FUNCTION app.tg_salary_advance_recoveries_guard();
CREATE TRIGGER salary_advance_recoveries_no_truncate BEFORE TRUNCATE ON public.salary_advance_recoveries
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();

ALTER FUNCTION app.tg_salary_advances_guard() OWNER TO app_owner;
ALTER FUNCTION app.tg_salary_advance_recoveries_guard() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_salary_advances_guard(), app.tg_salary_advance_recoveries_guard() FROM PUBLIC, app_user;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.salary_advances
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked(
    'amount_centimes', 'recovered_centimes', 'recover_centimes', 'note'
  );
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.salary_advance_recoveries
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('amount_centimes');
INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES
  ('salary_advances', 'payroll.view'),
  ('salary_advance_recoveries', 'payroll.view');

-- ---------------------------------------------------------------------------------------------
-- 4. Functions: give an advance (payroll.pay), list/get (payroll.view)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.salary_advance_give_once(
  p_event uuid,
  p_employee uuid,
  p_amount_centimes bigint,
  p_given_on date,
  p_method text,
  p_bank_account uuid DEFAULT NULL,
  p_cash_register uuid DEFAULT NULL,
  p_recover_mode text DEFAULT 'next',
  p_recover_centimes bigint DEFAULT NULL,
  p_note text DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'salary_advance_give';
  v_mode text := coalesce(p_recover_mode, 'next');
  v_note text := nullif(btrim(p_note), '');
  h text;
  v uuid;
  emp public.employees%ROWTYPE;
  v_bactive boolean;
  v_set public.ledger_settings;
  v_pstatus text;
  v_ystatus text;
  v_no integer;
  v_disp text;
  v_id uuid;
  v_mv uuid;
  v_journal text;
  v_label text;
  v_lines jsonb;
  v_entry uuid;
BEGIN
  PERFORM app._payroll_guard('payroll.pay');
  IF p_employee IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 OR p_amount_centimes > 100000000 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  IF p_given_on IS NULL OR p_given_on > app.today() THEN
    RAISE EXCEPTION 'invalid_date';
  END IF;
  IF p_method IS NULL OR p_method NOT IN ('virement', 'especes', 'cheque') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF v_mode NOT IN ('next', 'fixed') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF v_mode = 'fixed' AND (p_recover_centimes IS NULL OR p_recover_centimes <= 0 OR p_recover_centimes > p_amount_centimes) THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  IF v_mode = 'next' AND p_recover_centimes IS NOT NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 300 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF (p_method = 'especes') <> (p_cash_register IS NOT NULL) OR (p_method = 'especes' AND p_bank_account IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;

  h := encode(sha256(convert_to(jsonb_build_array(
    p_employee, p_amount_centimes, p_given_on, p_method, p_bank_account, p_cash_register,
    v_mode, p_recover_centimes, v_note
  )::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;

  -- Lock order: employees -> bank_accounts -> ledger_settings -> counter -> cash_register -> ledger.
  SELECT * INTO emp FROM public.employees e WHERE e.company_id = c AND e.id = p_employee FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF NOT emp.active THEN
    RAISE EXCEPTION 'invalid_event';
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

  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = c FOR SHARE;
  IF v_set.books_start IS NOT NULL AND p_given_on < v_set.books_start THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT p.status, y.status INTO v_pstatus, v_ystatus
    FROM public.fiscal_periods p JOIN public.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
   WHERE p.company_id = c AND p_given_on BETWEEN p.start_date AND p.end_date;
  IF v_ystatus = 'closed' THEN
    RAISE EXCEPTION 'year_closed';
  ELSIF v_pstatus IS NOT NULL AND v_pstatus <> 'open' THEN
    RAISE EXCEPTION 'period_locked';
  END IF;

  v_no := app.next_document_number(c, 'salary_advance', extract(year FROM p_given_on)::int);
  v_disp := 'AV-' || extract(year FROM p_given_on)::int::text || '-' || lpad(v_no::text, greatest(4, length(v_no::text)), '0');
  v_id := gen_random_uuid();

  IF p_method = 'especes' THEN
    v_mv := app._post_cash(p_cash_register, 'payroll_advance', -p_amount_centimes, p_given_on, 'salary_advance', v_id, v_disp);
  END IF;

  INSERT INTO public.salary_advances (
    id, company_id, employee_id, number, display_number, given_on, amount_centimes, method,
    bank_account_id, cash_register_id, cash_movement_id, recover_mode, recover_centimes, note, created_by
  ) VALUES (
    v_id, c, p_employee, v_no, v_disp, p_given_on, p_amount_centimes, p_method,
    p_bank_account, p_cash_register, v_mv, v_mode, p_recover_centimes, v_note, app.current_user_id()
  );

  v_journal := CASE WHEN p_method = 'especes' THEN 'CS' ELSE 'BQ' END;
  v_label := 'Avance sur salaire ' || v_disp;
  v_lines := jsonb_build_array(
    jsonb_build_object('key', 'payroll_advances', 'debit', p_amount_centimes, 'credit', 0),
    CASE WHEN p_method = 'especes'
      THEN jsonb_build_object('key', 'cash', 'cash_register_id', p_cash_register, 'debit', 0, 'credit', p_amount_centimes)
      ELSE jsonb_build_object('key', 'bank', 'debit', 0, 'credit', p_amount_centimes)
    END
  );
  INSERT INTO public.ledger_payroll_settlement_events (
    company_id, source_id, source_event, kind, event_date, journal_code, label, lines, total_centimes
  ) VALUES (
    c, v_id, 'advance', 'advance', p_given_on, v_journal, v_label, v_lines, p_amount_centimes
  );

  IF coalesce(v_set.live, false) THEN
    v_entry := app._ledger_from_pay_run(v_id, 'advance');
    UPDATE public.salary_advances SET ledger_entry_id = v_entry WHERE company_id = c AND id = v_id;
  END IF;

  RETURN app._event_end(p_event, k, h, v_id);
END $$;

CREATE FUNCTION app.salary_advances_list(p_employee uuid DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  v jsonb;
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', a.id,
    'employee_id', a.employee_id,
    'employee_name', e.display_name,
    'display_number', a.display_number,
    'given_on', a.given_on,
    'amount_centimes', a.amount_centimes,
    'recovered_centimes', a.recovered_centimes,
    'remaining_centimes', a.amount_centimes - a.recovered_centimes,
    'method', a.method,
    'bank_account_id', a.bank_account_id,
    'bank_account_label', b.label,
    'cash_register_id', a.cash_register_id,
    'cash_register_name', cr.name,
    'recover_mode', a.recover_mode,
    'recover_centimes', a.recover_centimes,
    'status', a.status,
    'note', a.note,
    'ledger_entry_id', a.ledger_entry_id,
    'created_at', a.created_at
  ) ORDER BY a.given_on DESC, a.created_at DESC, a.id DESC), '[]'::jsonb)
    INTO v
    FROM public.salary_advances a
    JOIN public.employees e ON e.company_id = a.company_id AND e.id = a.employee_id
    LEFT JOIN public.bank_accounts b ON b.company_id = a.company_id AND b.id = a.bank_account_id
    LEFT JOIN public.cash_registers cr ON cr.company_id = a.company_id AND cr.id = a.cash_register_id
   WHERE a.company_id = c AND (p_employee IS NULL OR a.employee_id = p_employee);
  RETURN v;
END $$;

CREATE FUNCTION app.salary_advance_get(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  a public.salary_advances%ROWTYPE;
  e public.employees%ROWTYPE;
  co public.companies%ROWTYPE;
  cl public.company_legal_details%ROWTYPE;
  v_bank text;
  v_cash text;
  v_recs jsonb;
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  IF p_id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT * INTO a FROM public.salary_advances x WHERE x.company_id = c AND x.id = p_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT * INTO e FROM public.employees x WHERE x.company_id = c AND x.id = a.employee_id;
  SELECT * INTO co FROM public.companies x WHERE x.id = c;
  SELECT * INTO cl FROM public.company_legal_details x WHERE x.company_id = c;
  IF a.bank_account_id IS NOT NULL THEN
    SELECT b.label || ' (' || b.bank_name || ')' INTO v_bank
      FROM public.bank_accounts b WHERE b.company_id = c AND b.id = a.bank_account_id;
  END IF;
  IF a.cash_register_id IS NOT NULL THEN
    SELECT cr.name INTO v_cash FROM public.cash_registers cr WHERE cr.company_id = c AND cr.id = a.cash_register_id;
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id, 'run_id', r.run_id, 'run_number', pr.number, 'year', pr.year, 'month', pr.month,
    'payslip_id', r.payslip_id, 'payslip_number', ps.display_number, 'amount_centimes', r.amount_centimes,
    'reversed_at', r.reversed_at, 'created_at', r.created_at
  ) ORDER BY r.created_at, r.id), '[]'::jsonb)
    INTO v_recs
    FROM public.salary_advance_recoveries r
    JOIN public.pay_runs pr ON pr.company_id = r.company_id AND pr.id = r.run_id
    JOIN public.payslips ps ON ps.company_id = r.company_id AND ps.id = r.payslip_id
   WHERE r.company_id = c AND r.advance_id = a.id;

  RETURN jsonb_build_object(
    'id', a.id,
    'display_number', a.display_number,
    'given_on', a.given_on,
    'amount_centimes', a.amount_centimes,
    'recovered_centimes', a.recovered_centimes,
    'remaining_centimes', a.amount_centimes - a.recovered_centimes,
    'method', a.method,
    'bank_account_label', v_bank,
    'cash_register_name', v_cash,
    'recover_mode', a.recover_mode,
    'recover_centimes', a.recover_centimes,
    'status', a.status,
    'note', a.note,
    'ledger_entry_id', a.ledger_entry_id,
    'created_at', a.created_at,
    'employee', jsonb_build_object(
      'id', e.id, 'display_name', e.display_name, 'id_number', e.id_number, 'cnss_number', e.cnss_number
    ),
    'company', jsonb_build_object(
      'name', coalesce(nullif(cl.legal_name, ''), co.name),
      'address', cl.address, 'city', cl.city, 'ice', cl.ice, 'rc', cl.trade_register, 'cnss', cl.cnss_number
    ),
    'recoveries', v_recs
  );
END $$;

ALTER FUNCTION app.salary_advance_give_once(uuid, uuid, bigint, date, text, uuid, uuid, text, bigint, text) OWNER TO app_owner;
ALTER FUNCTION app.salary_advances_list(uuid) OWNER TO app_owner;
ALTER FUNCTION app.salary_advance_get(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.salary_advance_give_once(uuid, uuid, bigint, date, text, uuid, uuid, text, bigint, text),
  app.salary_advances_list(uuid), app.salary_advance_get(uuid) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.salary_advance_give_once(uuid, uuid, bigint, date, text, uuid, uuid, text, bigint, text),
  app.salary_advances_list(uuid), app.salary_advance_get(uuid) TO app_user;

-- Restated from 0262_bank_accounts.sql:24 (FORCE RLS on bank_accounts): allow payroll definer functions
-- (callable by rh holding payroll.view / payroll.pay, not cash.manage) to read bank accounts for payroll
-- payments and transfer files while keeping cash.manage mandatory for all writes (WITH CHECK).
ALTER POLICY bank_accounts_company ON public.bank_accounts
  USING (
    company_id = (SELECT app.current_company_id())
    AND (
      (SELECT app.has_permission('cash.manage'))
      OR (app.payroll_enabled() AND NOT app._payroll_ai_channel() AND (SELECT app.has_permission('payroll.view')))
    )
  )
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('cash.manage')));

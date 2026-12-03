-- P1-12 (WIRING_AUDIT): once a salary transfer file (CSV / SIMT) of a pay run is exported and not voided, the wages of
-- the people in that file cannot also be paid another way (cash, cheque): app.payroll_run_pay_once refuses with
-- `wages_in_transfer_file` (409). Payments are recorded per run (not per person), so "the people in the file" is the
-- amount of the last live file: a cash / cheque wage payment may only use what is due to the people NOT in the file
--   (wages due - last live file total - wages already paid by cash / cheque).
-- Recording the bank transfer itself (method virement) is unchanged.
-- To pay such a person another way, the owner first voids the file (payroll.transfer_batch_void: owner only here, the
-- PIN in the API, a reason). A void is an append-only row in payroll_transfer_batch_voids; payroll_transfer_batches
-- stays append-only and untouched. A voided file no longer counts for `transfer_exists` (1037) nor for this guard.
--
-- Restated functions (each copied from its last definition on main, only the marked lines changed):
--   app.payroll_run_pay_once            from 1165_ledger_per_bank_account.sql:2186 (per-bank routing kept; + the file guard)
--   app._payroll_transfer_batch_record  from 1037_payroll_transfer_guards.sql:137 (+ voided files skipped)
--   app.payroll_transfer_batches_list   from 1003_payroll_bank_transfers.sql:174  (+ voided_at, void_reason)

-- ---------------------------------------------------------------------------------------------
-- 1. Voids of exported transfer files (append-only, one per file)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.payroll_transfer_batch_voids (
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  batch_id    uuid NOT NULL,
  reason      text NOT NULL CHECK (reason = btrim(reason) AND char_length(reason) BETWEEN 1 AND 300),
  voided_by   uuid NOT NULL,
  voided_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, batch_id),
  FOREIGN KEY (company_id, batch_id) REFERENCES public.payroll_transfer_batches (company_id, id),
  FOREIGN KEY (company_id, voided_by) REFERENCES public.memberships (company_id, user_id)
);

ALTER TABLE public.payroll_transfer_batch_voids OWNER TO app_owner;
ALTER TABLE public.payroll_transfer_batch_voids ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_transfer_batch_voids FORCE ROW LEVEL SECURITY;
CREATE POLICY payroll_transfer_batch_voids_company ON public.payroll_transfer_batch_voids FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND app.payroll_enabled() AND NOT app._payroll_ai_channel()
         AND (SELECT app.has_permission('payroll.view')))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND app.payroll_enabled() AND NOT app._payroll_ai_channel()
              AND (SELECT app.has_permission('payroll.view')));
REVOKE ALL ON public.payroll_transfer_batch_voids FROM PUBLIC, app_user;

CREATE TRIGGER payroll_transfer_batch_voids_immutable BEFORE UPDATE OR DELETE ON public.payroll_transfer_batch_voids
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only();
CREATE TRIGGER payroll_transfer_batch_voids_no_truncate BEFORE TRUNCATE ON public.payroll_transfer_batch_voids
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.payroll_transfer_batch_voids
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('reason');
INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES ('payroll_transfer_batch_voids', 'payroll.view');

-- ---------------------------------------------------------------------------------------------
-- 2. Void an exported file (owner only, a reason; the PIN is the API's step-up)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.payroll_transfer_batch_void_once(p_event uuid, p_batch uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'pay_transfer_void';
  h text;
  v uuid;
  v_reason text := btrim(p_reason);
  v_run uuid;
BEGIN
  PERFORM app._payroll_guard('payroll.pay');
  IF NOT app.is_owner() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  IF p_batch IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF v_reason IS NULL OR v_reason = '' THEN
    RAISE EXCEPTION 'reason_required';
  END IF;
  IF char_length(v_reason) > 300 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_batch, v_reason)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;

  SELECT b.run_id INTO v_run FROM public.payroll_transfer_batches b WHERE b.company_id = c AND b.id = p_batch;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  -- Same lock as payroll_run_pay_once and _payroll_transfer_batch_record: a void and a payment never cross.
  PERFORM 1 FROM public.pay_runs x WHERE x.company_id = c AND x.id = v_run FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.payroll_transfer_batch_voids w WHERE w.company_id = c AND w.batch_id = p_batch) THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;

  INSERT INTO public.payroll_transfer_batch_voids (company_id, batch_id, reason, voided_by)
  VALUES (c, p_batch, v_reason, app.current_user_id());
  RETURN app._event_end(p_event, k, h, p_batch);
END $$;

ALTER FUNCTION app.payroll_transfer_batch_void_once(uuid, uuid, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_transfer_batch_void_once(uuid, uuid, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.payroll_transfer_batch_void_once(uuid, uuid, text) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. app.payroll_run_pay_once, restated from 1165_ledger_per_bank_account.sql:2186 (P1-12: the file guard)
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.payroll_run_pay_once(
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
  v_in_file bigint;
  v_other_paid bigint;
  v_set public.ledger_settings;
  v_pstatus text;
  v_ystatus text;
  v_id uuid;
  v_mv uuid;
  v_target record;
  v_target_bank uuid;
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

  -- P1-12: the wages in the last live (not voided) transfer file go through the bank only. Cash or cheque may only
  -- pay what is due to the people outside the file.
  IF p_kind = 'wages' AND p_method <> 'virement' THEN
    SELECT b.total_centimes INTO v_in_file
      FROM public.payroll_transfer_batches b
     WHERE b.company_id = c AND b.run_id = p_run
       AND NOT EXISTS (SELECT 1 FROM public.payroll_transfer_batch_voids w WHERE w.company_id = b.company_id AND w.batch_id = b.id)
     ORDER BY b.created_at DESC, b.id DESC
     LIMIT 1;
    IF FOUND THEN
      SELECT coalesce(sum(p.amount_centimes), 0) INTO v_other_paid
        FROM public.pay_run_payments p
       WHERE p.company_id = c AND p.run_id = p_run AND p.kind = 'wages' AND p.method <> 'virement';
      IF p_amount_centimes > v_due - v_in_file - v_other_paid THEN
        RAISE EXCEPTION 'wages_in_transfer_file';
      END IF;
    END IF;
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

  IF p_method = 'especes' THEN
    v_journal := 'CS';
  ELSE
    SELECT * INTO v_target FROM app._ledger_bank_target(c, p_bank_account);
    v_target_bank := v_target.bank_account_id;
    v_journal := v_target.journal_code;
  END IF;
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
      WHEN v_target_bank IS NOT NULL
      THEN jsonb_build_object('key', 'bank', 'bank_account_id', v_target_bank, 'debit', 0, 'credit', p_amount_centimes)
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

ALTER FUNCTION app.payroll_run_pay_once(uuid, uuid, text, text, date, bigint, uuid, uuid, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_run_pay_once(uuid, uuid, text, text, date, bigint, uuid, uuid, text, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.payroll_run_pay_once(uuid, uuid, text, text, date, bigint, uuid, uuid, text, text) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. app._payroll_transfer_batch_record, restated from 1037_payroll_transfer_guards.sql:137 (a voided file does not
--    count for transfer_exists)
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app._payroll_transfer_batch_record(
  p_run uuid,
  p_format text,
  p_bank_account uuid,
  p_beneficiary_count integer,
  p_total_centimes bigint,
  p_file_name text,
  p_sha256 text,
  p_config jsonb DEFAULT '{}'::jsonb,
  p_confirm_reissue boolean DEFAULT false
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  v_status text;
  v_prev record;
  v_id uuid;
BEGIN
  PERFORM app._payroll_guard('payroll.pay');
  IF p_run IS NULL OR p_format NOT IN ('simt34', 'csv') OR p_bank_account IS NULL
     OR p_beneficiary_count IS NULL OR p_beneficiary_count <= 0
     OR p_total_centimes IS NULL OR p_total_centimes <= 0
     OR p_file_name IS NULL OR btrim(p_file_name) = ''
     OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  SELECT x.status INTO v_status
    FROM public.pay_runs x
   WHERE x.company_id = c AND x.id = p_run
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF v_status <> 'valide' THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;

  SELECT to_char((b.created_at AT TIME ZONE 'Africa/Casablanca')::date, 'YYYY-MM-DD') AS batch_date,
         b.total_centimes
    INTO v_prev
    FROM public.payroll_transfer_batches b
   WHERE b.company_id = c AND b.run_id = p_run
     AND NOT EXISTS (SELECT 1 FROM public.payroll_transfer_batch_voids w WHERE w.company_id = b.company_id AND w.batch_id = b.id)
   ORDER BY b.created_at DESC, b.id DESC
   LIMIT 1;
  IF FOUND AND NOT coalesce(p_confirm_reissue, false) THEN
    RAISE EXCEPTION 'transfer_exists' USING DETAIL = v_prev.batch_date || '|' || v_prev.total_centimes::text;
  END IF;

  INSERT INTO public.payroll_transfer_batches (
    company_id, run_id, format, bank_account_id, beneficiary_count, total_centimes,
    file_name, sha256, config, created_by
  ) VALUES (
    c, p_run, p_format, p_bank_account, p_beneficiary_count, p_total_centimes,
    left(btrim(p_file_name), 120), p_sha256, coalesce(p_config, '{}'::jsonb), app.current_user_id()
  )
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;
ALTER FUNCTION app._payroll_transfer_batch_record(uuid, text, uuid, integer, bigint, text, text, jsonb, boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_transfer_batch_record(uuid, text, uuid, integer, bigint, text, text, jsonb, boolean) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app._payroll_transfer_batch_record(uuid, text, uuid, integer, bigint, text, text, jsonb, boolean) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 5. app.payroll_transfer_batches_list, restated from 1003_payroll_bank_transfers.sql:174 (+ voided_at, void_reason)
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.payroll_transfer_batches_list(p_run uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  v jsonb;
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  IF p_run IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', b.id,
    'format', b.format,
    'bank_account_id', b.bank_account_id,
    'bank_account_label', ba.label,
    'beneficiary_count', b.beneficiary_count,
    'total_centimes', b.total_centimes,
    'file_name', b.file_name,
    'sha256', b.sha256,
    'config', b.config,
    'created_at', b.created_at,
    'voided_at', w.voided_at,
    'void_reason', w.reason
  ) ORDER BY b.created_at DESC, b.id DESC), '[]'::jsonb)
    INTO v
    FROM public.payroll_transfer_batches b
    LEFT JOIN public.bank_accounts ba ON ba.company_id = b.company_id AND ba.id = b.bank_account_id
    LEFT JOIN public.payroll_transfer_batch_voids w ON w.company_id = b.company_id AND w.batch_id = b.id
   WHERE b.company_id = c AND b.run_id = p_run;
  RETURN v;
END $$;
ALTER FUNCTION app.payroll_transfer_batches_list(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_transfer_batches_list(uuid) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.payroll_transfer_batches_list(uuid) TO app_user;

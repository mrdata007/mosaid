-- Payroll C8 follow-up guards (#116):
--   1. Prevent bank transfer file generation when wages are already recorded paid (`transfer_already_paid`),
--      and restrict beneficiary RIB lookup to pay-facts rows effective on or before `app.today()`.
--      Restated from 1036_payroll_settings_simt.sql:110.
--   2. Warn / block re-export when a transfer batch already exists (`transfer_exists` with last batch date
--      and total centimes in DETAIL) unless `p_confirm_reissue = true`.
--      Restated from 1003_payroll_bank_transfers.sql:138.

CREATE OR REPLACE FUNCTION app._payroll_run_transfer_data(p_run uuid, p_bank_account uuid DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  r public.pay_runs%ROWTYPE;
  v_wages_due bigint;
  v_wages_paid bigint;
  v_transfer_total bigint;
  v_bank_id uuid;
  v_bank jsonb;
  v_company text;
  v_emitter_code text;
  v_beneficiaries jsonb;
BEGIN
  PERFORM app._payroll_guard('payroll.pay');
  IF p_run IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF r.status <> 'valide' THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;

  SELECT coalesce(sum(coalesce((x ->> 'credit')::bigint, 0) - coalesce((x ->> 'debit')::bigint, 0)), 0)
    INTO v_wages_due
    FROM public.ledger_pay_run_events e
    CROSS JOIN LATERAL jsonb_array_elements(e.lines) x
   WHERE e.company_id = c AND e.run_id = p_run AND e.event = 'post' AND x ->> 'key' = 'payroll_net';
  SELECT coalesce(sum(p.amount_centimes), 0)
    INTO v_wages_paid
    FROM public.pay_run_payments p
   WHERE p.company_id = c AND p.run_id = p_run AND p.kind = 'wages';
  SELECT coalesce(sum(p.net_to_pay_centimes), 0)::bigint
    INTO v_transfer_total
    FROM public.payslips p
   WHERE p.company_id = c AND p.run_id = p_run AND p.status = 'valide'
     AND p.pay_method = 'virement' AND p.net_to_pay_centimes > 0;
  IF v_transfer_total > 0 AND v_transfer_total > v_wages_due - v_wages_paid THEN
    RAISE EXCEPTION 'transfer_already_paid';
  END IF;

  v_bank_id := coalesce(
    p_bank_account,
    (SELECT s.salary_bank_account_id FROM public.payroll_settings s
      JOIN public.bank_accounts a ON a.company_id = s.company_id AND a.id = s.salary_bank_account_id AND a.active
      WHERE s.company_id = c AND s.salary_bank_account_id IS NOT NULL ORDER BY s.valid_from DESC LIMIT 1),
    (SELECT a.id FROM public.bank_accounts a WHERE a.company_id = c AND a.active AND a.is_default LIMIT 1)
  );
  IF v_bank_id IS NULL THEN
    RAISE EXCEPTION 'not_found' USING DETAIL = 'bank_account';
  END IF;

  SELECT jsonb_build_object(
    'id', a.id,
    'label', a.label,
    'bank_name', a.bank_name,
    'rib_last4', a.rib_last4,
    'active', a.active,
    'rib_key_id', a.rib_key_id,
    'rib_enc_b64', CASE WHEN a.rib_enc IS NOT NULL THEN encode(a.rib_enc, 'base64') ELSE NULL END,
    'wrapped_key', k.wrapped_key
  )
    INTO v_bank
    FROM public.bank_accounts a
    LEFT JOIN public.company_file_keys k ON k.company_id = a.company_id AND k.id = a.rib_key_id
   WHERE a.company_id = c AND a.id = v_bank_id;
  IF v_bank IS NULL THEN
    RAISE EXCEPTION 'not_found' USING DETAIL = 'bank_account';
  END IF;
  IF NOT (v_bank ->> 'active')::boolean THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;

  SELECT coalesce(nullif(cl.legal_name, ''), co.name) INTO v_company
    FROM public.companies co
    LEFT JOIN public.company_legal_details cl ON cl.company_id = co.id
   WHERE co.id = c;

  SELECT s.simt_emitter_code INTO v_emitter_code
    FROM public.payroll_settings s
   WHERE s.company_id = c AND s.simt_emitter_code IS NOT NULL
   ORDER BY (s.valid_from <= make_date(r.year, r.month, 1)) DESC, s.valid_from DESC
   LIMIT 1;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'employee_id', p.employee_id,
    'display_name', e.display_name,
    'payslip_number', p.display_number,
    'net_to_pay_centimes', p.net_to_pay_centimes,
    'rib_last4', f.rib_last4,
    'rib_key_id', f.rib_key_id,
    'rib_enc_b64', CASE WHEN f.rib_enc IS NOT NULL THEN encode(f.rib_enc, 'base64') ELSE NULL END,
    'wrapped_key', fk.wrapped_key
  ) ORDER BY p.number), '[]'::jsonb)
    INTO v_beneficiaries
    FROM public.payslips p
    JOIN public.employees e ON e.company_id = p.company_id AND e.id = p.employee_id
    LEFT JOIN LATERAL (
      SELECT x.rib_key_id, x.rib_enc, x.rib_last4
        FROM public.employee_pay_facts x
       WHERE x.company_id = p.company_id AND x.employee_id = p.employee_id
         AND x.valid_from <= app.today()
       ORDER BY x.valid_from DESC LIMIT 1
    ) f ON true
    LEFT JOIN public.company_file_keys fk ON fk.company_id = p.company_id AND fk.id = f.rib_key_id
   WHERE p.company_id = c AND p.run_id = p_run AND p.status = 'valide'
     AND p.pay_method = 'virement' AND p.net_to_pay_centimes > 0;

  RETURN jsonb_build_object(
    'company_id', c,
    'company_name', v_company,
    'simt_emitter_code', v_emitter_code,
    'execution_date', app.today(),
    'run', jsonb_build_object('id', r.id, 'year', r.year, 'month', r.month, 'number', r.number),
    'bank_account', v_bank,
    'beneficiaries', v_beneficiaries
  );
END $$;
ALTER FUNCTION app._payroll_run_transfer_data(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_run_transfer_data(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._payroll_run_transfer_data(uuid, uuid) TO app_user;

DROP FUNCTION app._payroll_transfer_batch_record(uuid, text, uuid, integer, bigint, text, text, jsonb);
CREATE FUNCTION app._payroll_transfer_batch_record(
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

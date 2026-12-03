-- 1172 (PR #279 follow-up): Re-check unpaid wages under the pay_runs FOR UPDATE lock inside
-- app._payroll_transfer_batch_record so a wage payment committed between
-- app._payroll_run_transfer_data and app._payroll_transfer_batch_record cannot record a transfer
-- batch or emit a bank file.
--
-- Source: copied from db/migrations/1171_payroll_cash_after_bank_file.sql:300-364
-- (applied-last definition of app._payroll_transfer_batch_record on origin/main 9714be6b;
-- preserves voided-batch exclusion via payroll_transfer_batch_voids). Adds v_wages_due /
-- v_wages_paid lookup and `v_wages_due - v_wages_paid < p_total_centimes` -> `transfer_already_paid`
-- immediately after the pay_runs FOR UPDATE + status check. Owner and grants restated from 1171.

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
  v_wages_due bigint;
  v_wages_paid bigint;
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

  SELECT coalesce(sum(coalesce((x ->> 'credit')::bigint, 0) - coalesce((x ->> 'debit')::bigint, 0)), 0)
    INTO v_wages_due
    FROM public.ledger_pay_run_events e
    CROSS JOIN LATERAL jsonb_array_elements(e.lines) x
   WHERE e.company_id = c AND e.run_id = p_run AND e.event = 'post' AND x ->> 'key' = 'payroll_net';
  SELECT coalesce(sum(p.amount_centimes), 0)
    INTO v_wages_paid
    FROM public.pay_run_payments p
   WHERE p.company_id = c AND p.run_id = p_run AND p.kind = 'wages';
  IF v_wages_due - v_wages_paid < p_total_centimes THEN
    RAISE EXCEPTION 'transfer_already_paid';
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

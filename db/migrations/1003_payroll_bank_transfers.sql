-- Payroll C8 (4/4): bank transfer file preparation (sealed beneficiary & company RIBs) and transfer audit batches.

CREATE TABLE public.payroll_transfer_batches (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL REFERENCES public.companies (id),
  run_id            uuid NOT NULL,
  format            text NOT NULL CHECK (format IN ('simt34', 'csv')),
  bank_account_id   uuid NOT NULL,
  beneficiary_count integer NOT NULL CHECK (beneficiary_count > 0),
  total_centimes    bigint NOT NULL CHECK (total_centimes > 0),
  file_name         text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 120),
  sha256            text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  config            jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by        uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, run_id) REFERENCES public.pay_runs (company_id, id),
  FOREIGN KEY (company_id, bank_account_id) REFERENCES public.bank_accounts (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX payroll_transfer_batches_run_idx ON public.payroll_transfer_batches (company_id, run_id, created_at DESC);

ALTER TABLE public.payroll_transfer_batches OWNER TO app_owner;
ALTER TABLE public.payroll_transfer_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_transfer_batches FORCE ROW LEVEL SECURITY;
CREATE POLICY payroll_transfer_batches_company ON public.payroll_transfer_batches FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND app.payroll_enabled() AND NOT app._payroll_ai_channel()
         AND (SELECT app.has_permission('payroll.view')))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND app.payroll_enabled() AND NOT app._payroll_ai_channel()
              AND (SELECT app.has_permission('payroll.view')));
REVOKE ALL ON public.payroll_transfer_batches FROM PUBLIC, app_user;

CREATE TRIGGER payroll_transfer_batches_immutable BEFORE UPDATE OR DELETE ON public.payroll_transfer_batches
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only();
CREATE TRIGGER payroll_transfer_batches_no_truncate BEFORE TRUNCATE ON public.payroll_transfer_batches
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.payroll_transfer_batches
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('total_centimes', 'beneficiary_count', 'file_name', 'sha256');
INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES ('payroll_transfer_batches', 'payroll.view');

-- Internal helper for the API's transfer file builder ONLY (INTERNAL_REGISTRY; never a public /v1/op endpoint).
-- Returns sealed employee RIBs and company bank account sealed RIB for virement payslips of a posted run.
CREATE FUNCTION app._payroll_run_transfer_data(p_run uuid, p_bank_account uuid DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  r public.pay_runs%ROWTYPE;
  v_bank_id uuid;
  v_bank jsonb;
  v_company text;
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
       ORDER BY x.valid_from DESC LIMIT 1
    ) f ON true
    LEFT JOIN public.company_file_keys fk ON fk.company_id = p.company_id AND fk.id = f.rib_key_id
   WHERE p.company_id = c AND p.run_id = p_run AND p.status = 'valide'
     AND p.pay_method = 'virement' AND p.net_to_pay_centimes > 0;

  RETURN jsonb_build_object(
    'company_id', c,
    'company_name', v_company,
    'execution_date', app.today(),
    'run', jsonb_build_object('id', r.id, 'year', r.year, 'month', r.month, 'number', r.number),
    'bank_account', v_bank,
    'beneficiaries', v_beneficiaries
  );
END $$;

CREATE FUNCTION app._payroll_transfer_batch_record(
  p_run uuid,
  p_format text,
  p_bank_account uuid,
  p_beneficiary_count integer,
  p_total_centimes bigint,
  p_file_name text,
  p_sha256 text,
  p_config jsonb DEFAULT '{}'::jsonb
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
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

CREATE FUNCTION app.payroll_transfer_batches_list(p_run uuid) RETURNS jsonb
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
    'created_at', b.created_at
  ) ORDER BY b.created_at DESC, b.id DESC), '[]'::jsonb)
    INTO v
    FROM public.payroll_transfer_batches b
    LEFT JOIN public.bank_accounts ba ON ba.company_id = b.company_id AND ba.id = b.bank_account_id
   WHERE b.company_id = c AND b.run_id = p_run;
  RETURN v;
END $$;

ALTER FUNCTION app._payroll_run_transfer_data(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._payroll_transfer_batch_record(uuid, text, uuid, integer, bigint, text, text, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.payroll_transfer_batches_list(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_run_transfer_data(uuid, uuid),
  app._payroll_transfer_batch_record(uuid, text, uuid, integer, bigint, text, text, jsonb),
  app.payroll_transfer_batches_list(uuid) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app._payroll_run_transfer_data(uuid, uuid),
  app._payroll_transfer_batch_record(uuid, text, uuid, integer, bigint, text, text, jsonb),
  app.payroll_transfer_batches_list(uuid) TO app_user;

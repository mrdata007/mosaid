-- Payroll C8 SIMT emitter code: dedicated column on payroll_settings (NOT derived from the emitter RIB).
-- Restates app.payroll_settings_list() and app.payroll_settings_set_once(...) from 0974_payroll_cimr_exempt_insurance.sql:323, 345
-- and updates app._payroll_run_transfer_data(uuid, uuid) from 1003_payroll_bank_transfers.sql:42 to return simt_emitter_code.

ALTER TABLE public.payroll_settings
  ADD COLUMN simt_emitter_code text
    CHECK (simt_emitter_code IS NULL OR (simt_emitter_code = btrim(simt_emitter_code) AND simt_emitter_code ~ '^[A-Z0-9]{6}$'));

DROP FUNCTION app.payroll_settings_list();
CREATE FUNCTION app.payroll_settings_list()
  RETURNS TABLE (id uuid, valid_from date, monthly_hours numeric, hours_per_day numeric, absence_divisor_days smallint,
                 ir_rounding text, amo_solidarity_only boolean, cimr_employee_bp integer, cimr_employer_bp integer,
                 work_accident_bp integer, salary_bank_account_id uuid, cnss_hours_rounding text, updated_at timestamptz,
                 cimr_product text, simt_emitter_code text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  RETURN QUERY
    SELECT s.id, s.valid_from, s.monthly_hours, s.hours_per_day, s.absence_divisor_days, s.ir_rounding,
           s.amo_solidarity_only, s.cimr_employee_bp, s.cimr_employer_bp, s.work_accident_bp,
           s.salary_bank_account_id, s.cnss_hours_rounding, s.updated_at, s.cimr_product, s.simt_emitter_code
      FROM public.payroll_settings s
     WHERE s.company_id = app.current_company_id()
     ORDER BY s.valid_from DESC;
END $$;

DROP FUNCTION app.payroll_settings_set_once(uuid, date, numeric, numeric, integer, text, boolean, integer, integer, integer, uuid, text, text);
CREATE FUNCTION app.payroll_settings_set_once(
  p_event uuid, p_valid_from date, p_monthly_hours numeric, p_hours_per_day numeric, p_absence_divisor_days integer,
  p_ir_rounding text, p_amo_solidarity_only boolean, p_cimr_employee_bp integer, p_cimr_employer_bp integer,
  p_work_accident_bp integer, p_salary_bank_account_id uuid, p_cnss_hours_rounding text DEFAULT NULL,
  p_cimr_product text DEFAULT NULL, p_simt_emitter_code text DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'payroll_settings_set';
  h text;
  v uuid;
  v_cnss_hours text;
  v_cimr_product text;
  v_simt_code text;
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  IF p_valid_from IS NULL OR p_valid_from <> date_trunc('month', p_valid_from)::date OR p_amo_solidarity_only IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to((jsonb_build_array(p_valid_from, p_monthly_hours, p_hours_per_day, p_absence_divisor_days,
    p_ir_rounding, p_amo_solidarity_only, p_cimr_employee_bp, p_cimr_employer_bp, p_work_accident_bp,
    p_salary_bank_account_id) || CASE WHEN p_cnss_hours_rounding IS NULL THEN '[]'::jsonb
                                      ELSE jsonb_build_array(p_cnss_hours_rounding) END
                              || CASE WHEN p_cimr_product IS NULL THEN '[]'::jsonb
                                      ELSE jsonb_build_array(jsonb_build_object('cimr_product', p_cimr_product)) END
                              || CASE WHEN p_simt_emitter_code IS NULL THEN '[]'::jsonb
                                      ELSE jsonb_build_array(jsonb_build_object('simt_emitter_code', p_simt_emitter_code)) END)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  v_cnss_hours := coalesce(p_cnss_hours_rounding,
    (SELECT x.cnss_hours_rounding FROM public.payroll_settings x
      WHERE x.company_id = c AND x.valid_from < p_valid_from ORDER BY x.valid_from DESC LIMIT 1));
  v_cimr_product := coalesce(p_cimr_product,
    (SELECT x.cimr_product FROM public.payroll_settings x
      WHERE x.company_id = c AND x.valid_from < p_valid_from ORDER BY x.valid_from DESC LIMIT 1));
  v_simt_code := CASE
    WHEN p_simt_emitter_code IS NULL THEN
      (SELECT x.simt_emitter_code FROM public.payroll_settings x
        WHERE x.company_id = c AND x.valid_from < p_valid_from ORDER BY x.valid_from DESC LIMIT 1)
    WHEN btrim(p_simt_emitter_code) = '' THEN NULL
    ELSE upper(btrim(p_simt_emitter_code))
  END;
  BEGIN
    INSERT INTO public.payroll_settings AS s (company_id, valid_from, monthly_hours, hours_per_day, absence_divisor_days,
      ir_rounding, amo_solidarity_only, cimr_employee_bp, cimr_employer_bp, work_accident_bp, salary_bank_account_id,
      cnss_hours_rounding, cimr_product, simt_emitter_code, created_by)
    VALUES (c, p_valid_from, p_monthly_hours, p_hours_per_day, p_absence_divisor_days, p_ir_rounding, p_amo_solidarity_only,
      p_cimr_employee_bp, p_cimr_employer_bp, p_work_accident_bp, p_salary_bank_account_id, v_cnss_hours,
      v_cimr_product, v_simt_code, app.current_user_id())
    ON CONFLICT (company_id, valid_from) DO UPDATE SET
      monthly_hours = EXCLUDED.monthly_hours, hours_per_day = EXCLUDED.hours_per_day,
      absence_divisor_days = EXCLUDED.absence_divisor_days, ir_rounding = EXCLUDED.ir_rounding,
      amo_solidarity_only = EXCLUDED.amo_solidarity_only, cimr_employee_bp = EXCLUDED.cimr_employee_bp,
      cimr_employer_bp = EXCLUDED.cimr_employer_bp, work_accident_bp = EXCLUDED.work_accident_bp,
      salary_bank_account_id = EXCLUDED.salary_bank_account_id,
      cnss_hours_rounding = coalesce(p_cnss_hours_rounding, s.cnss_hours_rounding),
      cimr_product = coalesce(p_cimr_product, s.cimr_product),
      simt_emitter_code = CASE
        WHEN p_simt_emitter_code IS NULL THEN s.simt_emitter_code
        WHEN btrim(p_simt_emitter_code) = '' THEN NULL
        ELSE upper(btrim(p_simt_emitter_code))
      END,
      updated_at = now()
    RETURNING s.id INTO v;
  EXCEPTION
    WHEN check_violation THEN RAISE EXCEPTION 'invalid_input';
    WHEN foreign_key_violation THEN RAISE EXCEPTION 'not_found';
  END;
  RETURN app._event_end(p_event, k, h, v);
END $$;

ALTER FUNCTION app.payroll_settings_list() OWNER TO app_owner;
ALTER FUNCTION app.payroll_settings_set_once(uuid, date, numeric, numeric, integer, text, boolean, integer, integer, integer, uuid, text, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_settings_list(),
  app.payroll_settings_set_once(uuid, date, numeric, numeric, integer, text, boolean, integer, integer, integer, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.payroll_settings_list(),
  app.payroll_settings_set_once(uuid, date, numeric, numeric, integer, text, boolean, integer, integer, integer, uuid, text, text, text) TO app_user;

-- Restated from 1003_payroll_bank_transfers.sql:42 (+ simt_emitter_code from payroll_settings).
CREATE OR REPLACE FUNCTION app._payroll_run_transfer_data(p_run uuid, p_bank_account uuid DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  r public.pay_runs%ROWTYPE;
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

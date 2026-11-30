-- Payroll C3: the pay engine (plan docs/superpowers/specs/2026-11-30-payroll-architecture.md §2.2, §3.3, §6).
-- app._payroll_compute(p_inputs, p_params) is pure: it reads no table, no clock, no setting. One employee's
-- month in, every payslip line and total out, all money in integer centimes.
-- Every legal rate comes in p_params: keys are the legal_parameters codes ('payroll.cnss_capped', ...) and the
-- values their `value` jsonb (the caller builds it with jsonb_object_agg(code, value) for the pay month), plus an
-- optional 'settings' object (the company's payroll_settings) that overrides 'payroll.calculation_defaults'.
-- No grant to app_user: only app_owner (the C4 run functions, SECURITY DEFINER, behind app._payroll_wall()) may
-- call it. It cannot reach company data, so it needs no wall of its own.
--
-- Choices the accountant must confirm (plan §8), each a switch read from p_params, default in brackets:
--   ir_rounding           'centime' (default from calculation_defaults) | 'art167' (annual base up to the upper
--                         ten dirhams, monthly IR up to the upper dirham, from payroll.ir_payment_rounding)
--   line_rounding         'half_away_from_zero' (default) | 'down' | 'up' — every payslip line, CNSS included
--   absence_divisor_days  26 — unpaid absence of monthly staff = base × days ÷ divisor, rounded once
--   hours_per_day         8 — day worker's hourly rate (overtime, paid days of hourly staff, declared days)
--   monthly_hours         191 (payroll.monthly_hours) — monthly staff's hourly rate for overtime, SMIG check
--   declared_half_days    'round_up' (default) | 'round_down' — fractional CNSS declared days
--   seniority_order       'overtime_then_seniority' [§2.2 order: seniority on base + overtime, art. 353]
--                         | 'seniority_then_overtime' (overtime on the hourly rate raised by seniority, art. 202;
--                         seniority then on base without overtime)
--   seniority_step        'anniversary_month' [the step applies in the month of the anniversary]
--                         | 'month_after'

CREATE FUNCTION app._payroll_round(p_value numeric, p_mode text) RETURNS bigint
  LANGUAGE plpgsql IMMUTABLE STRICT
  SET search_path = app, public, pg_temp
  AS $$
BEGIN
  -- round(numeric) is half away from zero, the house rule already used for VAT.
  CASE p_mode
    WHEN 'half_away_from_zero' THEN RETURN round(p_value)::bigint;
    WHEN 'down' THEN RETURN trunc(p_value)::bigint;
    WHEN 'up' THEN RETURN (sign(p_value) * ceil(abs(p_value)))::bigint;
    ELSE RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'line_rounding';
  END CASE;
END $$;

-- A legal value: p_params -> code -> key. Absent or JSON null is an error, never a silent default.
CREATE FUNCTION app._payroll_param(p_params jsonb, p_code text, p_key text) RETURNS jsonb
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  v jsonb := p_params -> p_code -> p_key;
BEGIN
  IF v IS NULL OR v = 'null'::jsonb THEN
    RAISE EXCEPTION 'parameter_missing' USING DETAIL = p_code || '.' || p_key;
  END IF;
  RETURN v;
END $$;

CREATE FUNCTION app._payroll_param_num(p_params jsonb, p_code text, p_key text) RETURNS numeric
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  v jsonb := app._payroll_param(p_params, p_code, p_key);
BEGIN
  IF jsonb_typeof(v) <> 'number' OR (v #>> '{}')::numeric < 0 THEN
    RAISE EXCEPTION 'parameter_invalid' USING DETAIL = p_code || '.' || p_key;
  END IF;
  RETURN (v #>> '{}')::numeric;
END $$;

-- A calculation choice: the company's setting first, then payroll.calculation_defaults. JSON null = not set.
CREATE FUNCTION app._payroll_setting(p_params jsonb, p_key text) RETURNS jsonb
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
BEGIN
  RETURN coalesce(nullif(p_params -> 'settings' -> p_key, 'null'::jsonb),
                  nullif(p_params -> 'payroll.calculation_defaults' -> p_key, 'null'::jsonb));
END $$;

CREATE FUNCTION app._payroll_setting_num(p_params jsonb, p_key text) RETURNS numeric
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  v jsonb := app._payroll_setting(p_params, p_key);
BEGIN
  IF v IS NULL THEN
    RAISE EXCEPTION 'parameter_missing' USING DETAIL = p_key;
  END IF;
  IF jsonb_typeof(v) <> 'number' OR (v #>> '{}')::numeric <= 0 THEN
    RAISE EXCEPTION 'parameter_invalid' USING DETAIL = p_key;
  END IF;
  RETURN (v #>> '{}')::numeric;
END $$;

-- A non-negative number of p_obj; p_default when the key is absent (NULL default = required).
CREATE FUNCTION app._payroll_in(p_obj jsonb, p_key text, p_default numeric, p_integer boolean) RETURNS numeric
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  v jsonb := p_obj -> p_key;
  n numeric;
BEGIN
  IF v IS NULL OR v = 'null'::jsonb THEN
    IF p_default IS NULL THEN
      RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = p_key;
    END IF;
    RETURN p_default;
  END IF;
  IF jsonb_typeof(v) <> 'number' THEN
    RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = p_key;
  END IF;
  n := (v #>> '{}')::numeric;
  IF n < 0 OR (p_integer AND n <> trunc(n)) THEN
    RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = p_key;
  END IF;
  RETURN n;
END $$;

-- A JSON boolean; absent or JSON null gives p_default (NULL default = required). 'oui', 1, "true" are refused.
CREATE FUNCTION app._payroll_bool(p_value jsonb, p_default boolean, p_error text, p_what text) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
BEGIN
  IF p_value IS NULL OR p_value = 'null'::jsonb THEN
    IF p_default IS NULL THEN
      RAISE EXCEPTION '%', p_error USING DETAIL = p_what;
    END IF;
    RETURN p_default;
  END IF;
  IF jsonb_typeof(p_value) <> 'boolean' THEN
    RAISE EXCEPTION '%', p_error USING DETAIL = p_what;
  END IF;
  RETURN p_value = 'true'::jsonb;
END $$;

CREATE FUNCTION app._payroll_line(
  p_rubric text, p_kind text, p_quantity numeric, p_unit text, p_base bigint, p_rate_bp numeric,
  p_gain bigint, p_deduction bigint, p_employer bigint
) RETURNS jsonb
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
BEGIN
  RETURN jsonb_build_object(
    'rubric', p_rubric, 'kind', p_kind, 'quantity', p_quantity, 'unit', p_unit,
    'base_centimes', p_base, 'rate_bp', p_rate_bp,
    'gain_centimes', coalesce(p_gain, 0), 'deduction_centimes', coalesce(p_deduction, 0),
    'employer_centimes', coalesce(p_employer, 0));
END $$;

-- CGI art. 73-I barème on an annual net taxable amount (centimes, not rounded): the first band whose
-- inclusive upper limit holds the amount (null = no limit), amount × rate − fixed deduction, never below 0.
CREATE FUNCTION app._payroll_ir_bareme(p_annual numeric, p_bands jsonb) RETURNS numeric
  LANGUAGE plpgsql IMMUTABLE STRICT
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  b jsonb;
BEGIN
  IF jsonb_typeof(p_bands) <> 'array' OR jsonb_array_length(p_bands) = 0 THEN
    RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'payroll.ir_brackets.bands';
  END IF;
  IF p_annual <= 0 THEN
    RETURN 0;
  END IF;
  FOR b IN SELECT e FROM jsonb_array_elements(p_bands) AS e LOOP
    IF b -> 'up_to_centimes' IS NULL OR b -> 'up_to_centimes' = 'null'::jsonb
       OR p_annual <= (b ->> 'up_to_centimes')::numeric THEN
      IF b -> 'rate_bp' IS NULL OR b -> 'deduction_centimes' IS NULL THEN
        RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'payroll.ir_brackets.bands';
      END IF;
      RETURN greatest(p_annual * (b ->> 'rate_bp')::numeric / 10000 - (b ->> 'deduction_centimes')::numeric, 0);
    END IF;
  END LOOP;
  RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'payroll.ir_brackets.bands';
END $$;

-- Not STRICT on purpose: jsonb_object_agg over no parameter row (a month whose rates are not loaded yet) is
-- NULL, and a NULL payslip must never pass silently.
CREATE FUNCTION app._payroll_compute(p_inputs jsonb, p_params jsonb) RETURNS jsonb
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  v_basis text := p_inputs ->> 'pay_basis';
  v_year int;
  v_month int;
  -- calculation choices
  v_line_mode text;
  v_ir_rounding text;
  v_half_days text;
  v_sen_order text;
  v_sen_step text;
  v_monthly_hours numeric;
  v_hours_per_day numeric;
  v_divisor numeric;
  v_month_days numeric;
  v_amo_solidarity boolean;
  v_cimr_employee_bp numeric;
  v_cimr_employer_bp numeric;
  -- work
  v_lines jsonb := '[]';
  v_var_lines jsonb := '[]';
  v_warnings jsonb := '[]';
  v_used text[] := ARRAY['payroll.calculation_defaults'];
  v_rate bigint;
  v_amount bigint;
  v_qty numeric;
  v_days_raw numeric;
  v_days_declared bigint;
  v_hourly_num numeric;   -- hourly rate = v_hourly_num / v_hourly_den centimes
  v_hourly_den numeric;
  v_sen_years int := 0;
  v_sen_bp numeric := 0;
  v_sen_base bigint := 0;
  v_gross bigint := 0;
  v_cnss_gross bigint := 0;
  v_gross_taxable bigint := 0;
  v_cnss_base bigint;
  v_cnss_employee bigint;
  v_amo_employee bigint;
  v_cimr_employee bigint := 0;
  v_cimr_deductible bigint := 0;
  v_fp_rate numeric;
  v_frais_pro bigint;
  v_cnss_deductible bigint;
  v_amo_deductible bigint;
  v_net_taxable bigint;
  v_annual_base numeric;
  v_ir_before_family numeric;
  v_family numeric;
  v_ir_annual numeric;
  v_ir bigint;
  v_net bigint;
  v_advances bigint := 0;
  v_refunds bigint := 0;
  v_net_to_pay bigint;
  v_cnss_employer bigint;
  v_af bigint;
  v_amo_employer bigint;
  v_tfp bigint;
  v_cimr_employer bigint := 0;
  v_employer_total bigint;
  v_dependents numeric;
  v_smig numeric;
  v_bucket text;
  v_bp numeric;
  v_item jsonb;
  v_text text;
  v_sy int; v_sm int; v_sd int;
  b jsonb;
BEGIN
  IF p_params IS NULL OR p_params = 'null'::jsonb OR p_params = '{}'::jsonb THEN
    RAISE EXCEPTION 'parameter_missing' USING DETAIL = 'params';
  END IF;
  IF p_inputs IS NULL OR jsonb_typeof(p_inputs) <> 'object' THEN
    RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'inputs';
  END IF;
  IF jsonb_typeof(p_params) <> 'object' THEN
    RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'params';
  END IF;

  -- Period (only used for seniority; the engine has no clock).
  v_year := app._payroll_in(p_inputs -> 'period', 'year', NULL, true)::int;
  v_month := app._payroll_in(p_inputs -> 'period', 'month', NULL, true)::int;
  IF v_month NOT BETWEEN 1 AND 12 OR v_year NOT BETWEEN 2000 AND 2200 THEN
    RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'period';
  END IF;

  -- Calculation choices.
  v_line_mode := app._payroll_setting(p_params, 'line_rounding') #>> '{}';
  IF v_line_mode IS NULL THEN
    RAISE EXCEPTION 'parameter_missing' USING DETAIL = 'line_rounding';
  END IF;
  v_ir_rounding := app._payroll_setting(p_params, 'ir_rounding') #>> '{}';
  v_half_days := app._payroll_setting(p_params, 'declared_half_days') #>> '{}';
  v_sen_order := coalesce(app._payroll_setting(p_params, 'seniority_order') #>> '{}', 'overtime_then_seniority');
  v_sen_step := coalesce(app._payroll_setting(p_params, 'seniority_step') #>> '{}', 'anniversary_month');
  PERFORM app._payroll_round(0, v_line_mode);
  IF v_ir_rounding IS NULL OR v_ir_rounding NOT IN ('centime', 'art167') THEN
    RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'ir_rounding';
  END IF;
  IF v_half_days IS NULL OR v_half_days NOT IN ('round_up', 'round_down') THEN
    RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'declared_half_days';
  END IF;
  IF v_sen_order NOT IN ('overtime_then_seniority', 'seniority_then_overtime') THEN
    RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'seniority_order';
  END IF;
  IF v_sen_step NOT IN ('anniversary_month', 'month_after') THEN
    RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'seniority_step';
  END IF;
  IF NOT app._payroll_bool(app._payroll_setting(p_params, 'annualize_month'), NULL, 'parameter_invalid', 'annualize_month') THEN
    -- Only the monthly method (month × 12, annual tax ÷ 12) is built.
    RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'annualize_month';
  END IF;
  v_hours_per_day := app._payroll_setting_num(p_params, 'hours_per_day');
  v_divisor := app._payroll_setting_num(p_params, 'absence_divisor_days');
  IF app._payroll_setting(p_params, 'monthly_hours') IS NOT NULL THEN
    v_monthly_hours := app._payroll_setting_num(p_params, 'monthly_hours');
  ELSE
    v_monthly_hours := app._payroll_param_num(p_params, 'payroll.monthly_hours', 'hours');
    v_used := v_used || 'payroll.monthly_hours'::text;
    IF v_monthly_hours = 0 THEN
      RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'payroll.monthly_hours.hours';
    END IF;
  END IF;
  v_amo_solidarity := app._payroll_bool(p_params -> 'settings' -> 'amo_solidarity_only', false, 'parameter_invalid', 'amo_solidarity_only');
  -- CIMR rates come from the company's adhesion contract (settings); JSON null = no CIMR.
  FOREACH v_bucket IN ARRAY ARRAY['cimr_employee_bp', 'cimr_employer_bp'] LOOP
    v_item := nullif(p_params -> 'settings' -> v_bucket, 'null'::jsonb);
    IF v_item IS NOT NULL AND (jsonb_typeof(v_item) <> 'number' OR (v_item #>> '{}')::numeric NOT BETWEEN 0 AND 10000) THEN
      RAISE EXCEPTION 'parameter_invalid' USING DETAIL = v_bucket;
    END IF;
  END LOOP;
  v_cimr_employee_bp := (p_params -> 'settings' ->> 'cimr_employee_bp')::numeric;
  v_cimr_employer_bp := (p_params -> 'settings' ->> 'cimr_employer_bp')::numeric;
  v_month_days := app._payroll_param_num(p_params, 'payroll.declared_days_warning', 'monthly_days');
  v_smig := app._payroll_param_num(p_params, 'payroll.smig', 'hourly_centimes');
  v_used := v_used || ARRAY['payroll.declared_days_warning', 'payroll.smig'];

  -- Seniority (Code du travail art. 350): completed years at the end of the pay month.
  v_text := p_inputs ->> 'seniority_start';
  IF v_text IS NOT NULL THEN
    IF v_text !~ '^\d{4}-\d{2}-\d{2}$' THEN
      RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'seniority_start';
    END IF;
    v_sy := split_part(v_text, '-', 1)::int;
    v_sm := split_part(v_text, '-', 2)::int;
    v_sd := split_part(v_text, '-', 3)::int;
    BEGIN
      PERFORM make_date(v_sy, v_sm, v_sd);  -- refuses 2023-02-31, 2023-13-01, year 0
    EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'seniority_start';
    END;
    v_sen_years := v_year - v_sy - CASE
      WHEN v_sen_step = 'anniversary_month' AND v_month < v_sm THEN 1
      WHEN v_sen_step = 'month_after' AND v_month <= v_sm THEN 1
      ELSE 0 END;
    v_sen_years := greatest(v_sen_years, 0);
    v_used := v_used || 'payroll.seniority'::text;
    b := app._payroll_param(p_params, 'payroll.seniority', 'bands');
    IF jsonb_typeof(b) <> 'array' THEN
      RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'payroll.seniority.bands';
    END IF;
    SELECT coalesce(max((e ->> 'rate_bp')::numeric), 0) INTO v_sen_bp
      FROM jsonb_array_elements(b) AS e WHERE (e ->> 'years')::numeric <= v_sen_years;
  END IF;

  -- Base pay.
  IF v_basis = 'mois' THEN
    v_rate := app._payroll_in(p_inputs, 'base_monthly_centimes', NULL, true);
    v_lines := v_lines || jsonb_build_array(app._payroll_line('base', 'gain', NULL, NULL, NULL, NULL, v_rate, 0, 0));
    v_gross := v_rate;
    v_sen_base := v_rate;
    v_qty := app._payroll_in(p_inputs, 'absence_days', 0, false);
    IF v_qty > 0 THEN
      v_amount := app._payroll_round(v_rate * v_qty / v_divisor, v_line_mode);
      IF v_amount > v_rate THEN
        v_amount := v_rate;
        v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'absence_exceeds_month', 'blocking', false));
      END IF;
      v_lines := v_lines || jsonb_build_array(app._payroll_line('absence', 'gain', v_qty, 'day', v_rate, NULL, -v_amount, 0, 0));
      v_gross := v_gross - v_amount;
      v_sen_base := v_sen_base - v_amount;
    END IF;
    v_hourly_num := v_rate;
    v_hourly_den := v_monthly_hours;
    v_days_raw := greatest(v_month_days - v_qty, 0);
    IF v_rate < v_smig * v_monthly_hours THEN
      v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'below_smig', 'blocking', false));
    END IF;
  ELSIF v_basis = 'jour' THEN
    v_rate := app._payroll_in(p_inputs, 'day_rate_centimes', NULL, true);
    v_qty := app._payroll_in(p_inputs, 'full_days', 0, true) + app._payroll_in(p_inputs, 'half_days', 0, true) / 2;
    v_amount := app._payroll_round(v_rate * v_qty, v_line_mode);
    v_lines := v_lines || jsonb_build_array(app._payroll_line('days', 'gain', v_qty, 'day', v_rate, NULL, v_amount, 0, 0));
    v_gross := v_amount;
    v_sen_base := v_amount;
    v_hourly_num := v_rate;
    v_hourly_den := v_hours_per_day;
    v_days_raw := v_qty;
    IF v_rate < v_smig * v_hours_per_day THEN
      v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'below_smig', 'blocking', false));
    END IF;
  ELSIF v_basis = 'heure' THEN
    v_rate := app._payroll_in(p_inputs, 'hourly_rate_centimes', NULL, true);
    v_qty := app._payroll_in(p_inputs, 'worked_minutes', 0, true);
    v_amount := app._payroll_round(v_rate * v_qty / 60, v_line_mode);
    v_lines := v_lines || jsonb_build_array(app._payroll_line('hours', 'gain', round(v_qty / 60, 2), 'hour', v_rate, NULL, v_amount, 0, 0));
    v_gross := v_amount;
    v_sen_base := v_amount;
    v_hourly_num := v_rate;
    v_hourly_den := 1;
    v_days_raw := v_qty / 60 / v_hours_per_day;
    IF v_rate < v_smig THEN
      v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'below_smig', 'blocking', false));
    END IF;
  ELSIF v_basis = 'tache' THEN
    RAISE EXCEPTION 'payroll_basis_unsupported';
  ELSE
    RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'pay_basis';
  END IF;

  -- Paid days typed by RH (congé payé, jour férié payé). Monthly staff: already inside the salary.
  FOREACH v_bucket IN ARRAY ARRAY['paid_leave_days', 'paid_holiday_days'] LOOP
    v_qty := app._payroll_in(p_inputs, v_bucket, 0, false);
    IF v_qty > 0 AND v_basis <> 'mois' THEN
      v_amount := app._payroll_round(v_qty * v_hourly_num * CASE WHEN v_basis = 'heure' THEN v_hours_per_day ELSE 1 END,
                                     v_line_mode);
      v_lines := v_lines || jsonb_build_array(app._payroll_line(
        CASE v_bucket WHEN 'paid_leave_days' THEN 'conge_paye' ELSE 'jour_ferie_paye' END,
        'gain', v_qty, 'day', NULL, NULL, v_amount, 0, 0));
      v_gross := v_gross + v_amount;
      v_sen_base := v_sen_base + v_amount;
      v_days_raw := v_days_raw + v_qty;
    END IF;
  END LOOP;

  -- Overtime (art. 201-202) on the base hourly rate; buckets named after payroll.overtime keys.
  IF p_inputs -> 'overtime_minutes' IS NOT NULL AND jsonb_typeof(p_inputs -> 'overtime_minutes') <> 'object' THEN
    RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'overtime_minutes';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(coalesce(p_inputs -> 'overtime_minutes', '{}')) k
             WHERE k NOT IN ('day', 'night', 'rest_day', 'rest_night')) THEN
    RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'overtime_minutes';
  END IF;
  FOREACH v_bucket IN ARRAY ARRAY['day', 'night', 'rest_day', 'rest_night'] LOOP
    v_qty := app._payroll_in(coalesce(p_inputs -> 'overtime_minutes', '{}'), v_bucket, 0, true);
    IF v_qty > 0 THEN
      v_bp := app._payroll_param_num(p_params, 'payroll.overtime', v_bucket || '_bp');
      v_used := v_used || 'payroll.overtime'::text;
      v_amount := app._payroll_round(
        v_qty * v_hourly_num * (10000 + v_bp)
          * CASE WHEN v_sen_order = 'seniority_then_overtime' THEN 10000 + v_sen_bp ELSE 10000 END
          / (60 * v_hourly_den * 10000 * 10000),
        v_line_mode);
      v_lines := v_lines || jsonb_build_array(app._payroll_line(
        'hs_' || v_bucket, 'gain', round(v_qty / 60, 2), 'hour',
        app._payroll_round(v_hourly_num / v_hourly_den, v_line_mode), v_bp, v_amount, 0, 0));
      v_gross := v_gross + v_amount;
      IF v_sen_order = 'overtime_then_seniority' THEN
        v_sen_base := v_sen_base + v_amount;
      END IF;
    END IF;
  END LOOP;

  -- Variable gains typed by RH. Their taxability is data (pay_rubrics flags), passed with each line.
  IF p_inputs -> 'variables' IS NOT NULL AND jsonb_typeof(p_inputs -> 'variables') <> 'array' THEN
    RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'variables';
  END IF;
  FOR v_item IN SELECT e FROM jsonb_array_elements(coalesce(p_inputs -> 'variables', '[]')) AS e LOOP
    IF coalesce(btrim(v_item ->> 'rubric'), '') = ''
       OR jsonb_typeof(v_item -> 'amount_centimes') IS DISTINCT FROM 'number'
       OR (v_item ->> 'amount_centimes')::numeric <> trunc((v_item ->> 'amount_centimes')::numeric)
       OR jsonb_typeof(v_item -> 'in_cnss_base') IS DISTINCT FROM 'boolean'
       OR jsonb_typeof(v_item -> 'in_ir_base') IS DISTINCT FROM 'boolean'
       OR jsonb_typeof(v_item -> 'in_seniority_base') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'variables';
    END IF;
    v_amount := (v_item ->> 'amount_centimes')::bigint;
    v_var_lines := v_var_lines || jsonb_build_array(app._payroll_line(v_item ->> 'rubric', 'gain', NULL, NULL, NULL, NULL, v_amount, 0, 0));
    v_gross := v_gross + v_amount;
    IF (v_item ->> 'in_seniority_base')::boolean THEN
      v_sen_base := v_sen_base + v_amount;
    END IF;
    IF NOT (v_item ->> 'in_cnss_base')::boolean THEN
      v_cnss_gross := v_cnss_gross - v_amount;  -- every system gain is in the base; take this one out
    END IF;
    IF NOT (v_item ->> 'in_ir_base')::boolean THEN
      v_gross_taxable := v_gross_taxable - v_amount;
    END IF;
  END LOOP;

  -- Prime d'ancienneté (art. 350, 353).
  IF v_sen_bp > 0 THEN
    v_amount := app._payroll_round(v_sen_base * v_sen_bp / 10000, v_line_mode);
    v_lines := v_lines || jsonb_build_array(app._payroll_line('anciennete', 'gain', v_sen_years, 'year', v_sen_base, v_sen_bp, v_amount, 0, 0));
    v_gross := v_gross + v_amount;
  END IF;
  v_lines := v_lines || v_var_lines;

  -- Every system gain line is in both the CNSS and the IR base; variables corrected above.
  v_cnss_gross := v_cnss_gross + v_gross;
  v_gross_taxable := v_gross_taxable + v_gross;

  -- Employee contributions.
  v_used := v_used || ARRAY['payroll.cnss_capped', 'payroll.amo', 'payroll.family_allowances', 'payroll.tfp',
                            'payroll.professional_expenses', 'payroll.deductible_contributions', 'payroll.ir_brackets',
                            'payroll.family_reduction'];
  v_cnss_base := least(greatest(v_cnss_gross, 0),
                       app._payroll_param_num(p_params, 'payroll.cnss_capped', 'monthly_ceiling_centimes')::bigint);
  v_cnss_employee := app._payroll_round(
    v_cnss_base * app._payroll_param_num(p_params, 'payroll.cnss_capped', 'employee_bp') / 10000, v_line_mode);
  IF v_amo_solidarity THEN
    -- Company with group cover from before 2006: only the employer's solidarity part goes to CNSS.
    v_amo_employee := 0;
  ELSE
    v_amo_employee := app._payroll_round(
      greatest(v_cnss_gross, 0) * app._payroll_param_num(p_params, 'payroll.amo', 'employee_bp') / 10000, v_line_mode);
  END IF;
  IF app._payroll_bool(p_inputs -> 'cimr_member', false, 'payroll_input_invalid', 'cimr_member') THEN
    IF v_cimr_employee_bp IS NULL OR v_cimr_employer_bp IS NULL THEN
      v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'cimr_rate_missing', 'blocking', true));
    ELSE
      v_cimr_employee := app._payroll_round(greatest(v_gross_taxable, 0) * v_cimr_employee_bp / 10000, v_line_mode);
      v_cimr_employer := app._payroll_round(greatest(v_gross_taxable, 0) * v_cimr_employer_bp / 10000, v_line_mode);
    END IF;
  END IF;

  -- Frais professionnels (CGI art. 59-I-A): rate by the annualised taxable gross, annual cap, ÷ 12, rounded once.
  v_fp_rate := CASE
    WHEN v_gross_taxable * 12 <= app._payroll_param_num(p_params, 'payroll.professional_expenses', 'annual_threshold_centimes')
      THEN app._payroll_param_num(p_params, 'payroll.professional_expenses', 'lower_income_bp')
    ELSE app._payroll_param_num(p_params, 'payroll.professional_expenses', 'higher_income_bp') END;
  v_frais_pro := greatest(app._payroll_round(
    least(v_gross_taxable * 12 * v_fp_rate / 10000,
          app._payroll_param_num(p_params, 'payroll.professional_expenses', 'annual_cap_centimes')) / 12, v_line_mode), 0);

  -- Net taxable salary (CGI art. 59-II, 59-III; CIMR capped at a share of the net taxable salary).
  v_cnss_deductible := CASE WHEN app._payroll_bool(app._payroll_param(p_params, 'payroll.deductible_contributions', 'employee_cnss'), NULL,
           'parameter_invalid', 'payroll.deductible_contributions.employee_cnss')
                            THEN v_cnss_employee ELSE 0 END;
  v_amo_deductible := CASE WHEN app._payroll_bool(app._payroll_param(p_params, 'payroll.deductible_contributions', 'employee_amo'), NULL,
           'parameter_invalid', 'payroll.deductible_contributions.employee_amo')
                           THEN v_amo_employee ELSE 0 END;
  IF v_cimr_employee > 0
     AND app._payroll_bool(app._payroll_param(p_params, 'payroll.deductible_contributions', 'qualifying_retirement'), NULL,
           'parameter_invalid', 'payroll.deductible_contributions.qualifying_retirement') THEN
    v_used := v_used || 'payroll.cimr_deduction'::text;
    v_cimr_deductible := least(v_cimr_employee, greatest(app._payroll_round(
      (v_gross_taxable - v_cnss_deductible - v_amo_deductible - v_frais_pro)
        * app._payroll_param_num(p_params, 'payroll.cimr_deduction', 'net_taxable_salary_cap_bp') / 10000, v_line_mode), 0));
  END IF;
  IF v_gross_taxable < 0 THEN
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'negative_taxable_base', 'blocking', false));
  END IF;
  v_net_taxable := v_gross_taxable - v_cnss_deductible - v_amo_deductible - v_cimr_deductible - v_frais_pro;

  -- IR (CGI art. 73-I, 74): annualise, barème, family reduction, floor 0, ÷ 12.
  v_annual_base := v_net_taxable * 12;
  IF v_ir_rounding = 'art167' THEN
    v_used := v_used || 'payroll.ir_payment_rounding'::text;
    v_bp := app._payroll_param_num(p_params, 'payroll.ir_payment_rounding', 'base_round_up_centimes');
    IF v_bp = 0 THEN
      RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'payroll.ir_payment_rounding.base_round_up_centimes';
    END IF;
    v_annual_base := ceil(v_annual_base / v_bp) * v_bp;
  END IF;
  v_ir_before_family := app._payroll_ir_bareme(v_annual_base, app._payroll_param(p_params, 'payroll.ir_brackets', 'bands'));
  v_dependents := app._payroll_in(p_inputs, 'dependents', 0, true);
  v_family := least(
    least(v_dependents, app._payroll_param_num(p_params, 'payroll.family_reduction', 'maximum_people'))
      * app._payroll_param_num(p_params, 'payroll.family_reduction', 'annual_per_person_centimes'),
    app._payroll_param_num(p_params, 'payroll.family_reduction', 'annual_cap_centimes'));
  v_ir_annual := greatest(v_ir_before_family - v_family, 0);
  IF v_ir_rounding = 'art167' THEN
    v_bp := app._payroll_param_num(p_params, 'payroll.ir_payment_rounding', 'remittance_round_up_centimes');
    IF v_bp = 0 THEN
      RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'payroll.ir_payment_rounding.remittance_round_up_centimes';
    END IF;
    v_ir := (ceil(v_ir_annual / 12 / v_bp) * v_bp)::bigint;
  ELSE
    v_ir := round(v_ir_annual / 12)::bigint;
  END IF;

  v_lines := v_lines || jsonb_build_array(
    app._payroll_line('cnss', 'deduction', NULL, NULL, v_cnss_base,
      app._payroll_param_num(p_params, 'payroll.cnss_capped', 'employee_bp'), 0, v_cnss_employee, 0));
  IF NOT v_amo_solidarity THEN
    v_lines := v_lines || jsonb_build_array(app._payroll_line('amo', 'deduction', NULL, NULL, greatest(v_cnss_gross, 0),
      app._payroll_param_num(p_params, 'payroll.amo', 'employee_bp'), 0, v_amo_employee, 0));
  END IF;
  IF v_cimr_employee > 0 THEN
    v_lines := v_lines || jsonb_build_array(app._payroll_line('cimr', 'deduction', NULL, NULL, greatest(v_gross_taxable, 0),
      v_cimr_employee_bp, 0, v_cimr_employee, 0));
  END IF;
  v_lines := v_lines || jsonb_build_array(app._payroll_line('ir', 'deduction', NULL, NULL, v_net_taxable, NULL, 0, v_ir, 0));
  v_net := v_gross - v_cnss_employee - v_amo_employee - v_cimr_employee - v_ir;

  -- Advances taken back and non-taxable refunds (outside the gross).
  FOREACH v_bucket IN ARRAY ARRAY['advances', 'refunds'] LOOP
    IF p_inputs -> v_bucket IS NOT NULL AND jsonb_typeof(p_inputs -> v_bucket) <> 'array' THEN
      RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = v_bucket;
    END IF;
    FOR v_item IN SELECT e FROM jsonb_array_elements(coalesce(p_inputs -> v_bucket, '[]')) AS e LOOP
      v_amount := app._payroll_in(v_item, 'amount_centimes', NULL, true);
      IF v_bucket = 'advances' THEN
        v_lines := v_lines || jsonb_build_array(app._payroll_line('avance', 'deduction', NULL, NULL, NULL, NULL, 0, v_amount, 0)
                                                 || jsonb_build_object('ref', v_item -> 'ref'));
        v_advances := v_advances + v_amount;
      ELSE
        IF coalesce(btrim(v_item ->> 'rubric'), '') = '' THEN
          RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'refunds';
        END IF;
        v_lines := v_lines || jsonb_build_array(app._payroll_line(v_item ->> 'rubric', 'refund', NULL, NULL, NULL, NULL, v_amount, 0, 0));
        v_refunds := v_refunds + v_amount;
      END IF;
    END LOOP;
  END LOOP;
  v_net_to_pay := v_net - v_advances + v_refunds;
  IF v_net_to_pay < 0 THEN
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'negative_net_to_pay', 'blocking', true));
  END IF;

  -- Employer contributions.
  v_cnss_employer := app._payroll_round(
    v_cnss_base * app._payroll_param_num(p_params, 'payroll.cnss_capped', 'employer_bp') / 10000, v_line_mode);
  v_af := app._payroll_round(
    greatest(v_cnss_gross, 0) * app._payroll_param_num(p_params, 'payroll.family_allowances', 'employer_bp') / 10000, v_line_mode);
  v_bp := CASE WHEN v_amo_solidarity THEN app._payroll_param_num(p_params, 'payroll.amo', 'solidarity_bp')
               ELSE app._payroll_param_num(p_params, 'payroll.amo', 'employer_bp') END;
  v_amo_employer := app._payroll_round(greatest(v_cnss_gross, 0) * v_bp / 10000, v_line_mode);
  v_lines := v_lines || jsonb_build_array(
    app._payroll_line('cnss_employer', 'employer', NULL, NULL, v_cnss_base,
      app._payroll_param_num(p_params, 'payroll.cnss_capped', 'employer_bp'), 0, 0, v_cnss_employer),
    app._payroll_line('allocations_familiales', 'employer', NULL, NULL, greatest(v_cnss_gross, 0),
      app._payroll_param_num(p_params, 'payroll.family_allowances', 'employer_bp'), 0, 0, v_af),
    app._payroll_line('amo_employer', 'employer', NULL, NULL, greatest(v_cnss_gross, 0), v_bp, 0, 0, v_amo_employer));
  v_tfp := app._payroll_round(
    greatest(v_cnss_gross, 0) * app._payroll_param_num(p_params, 'payroll.tfp', 'employer_bp') / 10000, v_line_mode);
  v_lines := v_lines || jsonb_build_array(app._payroll_line('tfp', 'employer', NULL, NULL, greatest(v_cnss_gross, 0),
    app._payroll_param_num(p_params, 'payroll.tfp', 'employer_bp'), 0, 0, v_tfp));
  IF v_cimr_employer > 0 THEN
    v_lines := v_lines || jsonb_build_array(app._payroll_line('cimr_employer', 'employer', NULL, NULL, greatest(v_gross_taxable, 0),
      v_cimr_employer_bp, 0, 0, v_cimr_employer));
  END IF;
  v_employer_total := v_cnss_employer + v_af + v_amo_employer + v_tfp + v_cimr_employer;

  -- CNSS declared days: given by the caller, or derived; fractions per declared_half_days.
  IF p_inputs -> 'days_declared' IS NOT NULL AND p_inputs -> 'days_declared' <> 'null'::jsonb THEN
    v_days_declared := app._payroll_in(p_inputs, 'days_declared', NULL, true);
  ELSIF v_half_days = 'round_up' THEN
    v_days_declared := ceil(v_days_raw);
  ELSE
    v_days_declared := floor(v_days_raw);
  END IF;
  IF v_days_declared > v_month_days THEN
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'declared_days_over', 'blocking', false));
  END IF;

  -- Every *_centimes value is a whole number EXCEPT ir_annual_base_centimes, ir_annual_before_family_centimes and
  -- ir_annual_centimes: annual amounts before the ÷ 12, kept exact (e.g. 135 203,6 centimes). C6 must store them as
  -- numeric or not at all, never as integers; only ir_centimes is the rounded amount withheld.
  RETURN jsonb_build_object(
    'lines', (SELECT coalesce(jsonb_agg(l || jsonb_build_object('position', n) ORDER BY n), '[]')
                FROM jsonb_array_elements(v_lines) WITH ORDINALITY AS x(l, n)),
    'totals', jsonb_build_object(
      'gross_centimes', v_gross,
      'cnss_gross_centimes', v_cnss_gross,
      'cnss_base_centimes', v_cnss_base,
      'gross_taxable_centimes', v_gross_taxable,
      'cnss_employee_centimes', v_cnss_employee,
      'amo_employee_centimes', v_amo_employee,
      'cimr_employee_centimes', v_cimr_employee,
      'cimr_deductible_centimes', v_cimr_deductible,
      'frais_pro_rate_bp', v_fp_rate,
      'frais_pro_centimes', v_frais_pro,
      'net_taxable_centimes', v_net_taxable,
      'ir_annual_base_centimes', v_annual_base,
      'ir_annual_before_family_centimes', v_ir_before_family,
      'family_reduction_annual_centimes', v_family,
      'ir_annual_centimes', v_ir_annual,
      'ir_centimes', v_ir,
      'net_centimes', v_net,
      'advances_centimes', v_advances,
      'refunds_centimes', v_refunds,
      'net_to_pay_centimes', v_net_to_pay,
      'cnss_employer_centimes', v_cnss_employer,
      'family_allowances_centimes', v_af,
      'amo_employer_centimes', v_amo_employer,
      'tfp_centimes', v_tfp,
      'cimr_employer_centimes', v_cimr_employer,
      'employer_total_centimes', v_employer_total,
      'days_declared', v_days_declared,
      'seniority_years', v_sen_years,
      'seniority_rate_bp', v_sen_bp),
    'warnings', v_warnings,
    'params_used', (SELECT to_jsonb(array_agg(DISTINCT u ORDER BY u)) FROM unnest(v_used) AS u),
    'choices', jsonb_build_object(
      'ir_rounding', v_ir_rounding, 'line_rounding', v_line_mode, 'declared_half_days', v_half_days,
      'seniority_order', v_sen_order, 'seniority_step', v_sen_step, 'monthly_hours', v_monthly_hours,
      'hours_per_day', v_hours_per_day, 'absence_divisor_days', v_divisor, 'amo_solidarity_only', v_amo_solidarity));
END $$;

ALTER FUNCTION app._payroll_round(numeric, text) OWNER TO app_owner;
ALTER FUNCTION app._payroll_param(jsonb, text, text) OWNER TO app_owner;
ALTER FUNCTION app._payroll_param_num(jsonb, text, text) OWNER TO app_owner;
ALTER FUNCTION app._payroll_setting(jsonb, text) OWNER TO app_owner;
ALTER FUNCTION app._payroll_setting_num(jsonb, text) OWNER TO app_owner;
ALTER FUNCTION app._payroll_in(jsonb, text, numeric, boolean) OWNER TO app_owner;
ALTER FUNCTION app._payroll_bool(jsonb, boolean, text, text) OWNER TO app_owner;
ALTER FUNCTION app._payroll_line(text, text, numeric, text, bigint, numeric, bigint, bigint, bigint) OWNER TO app_owner;
ALTER FUNCTION app._payroll_ir_bareme(numeric, jsonb) OWNER TO app_owner;
ALTER FUNCTION app._payroll_compute(jsonb, jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_round(numeric, text), app._payroll_param(jsonb, text, text),
  app._payroll_param_num(jsonb, text, text), app._payroll_setting(jsonb, text), app._payroll_setting_num(jsonb, text),
  app._payroll_in(jsonb, text, numeric, boolean), app._payroll_bool(jsonb, boolean, text, text),
  app._payroll_line(text, text, numeric, text, bigint, numeric, bigint, bigint, bigint),
  app._payroll_ir_bareme(numeric, jsonb), app._payroll_compute(jsonb, jsonb)
  FROM PUBLIC, app_user;

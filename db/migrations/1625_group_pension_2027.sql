-- MONEY. Loi de finances 2027 (n° 60-26), group complementary pension (CIMR), contributions paid from 1 January 2027:
--   * employee's share: deductible up to 18 % (CGI art. 28-III-A). The 50 % limit is now only for individual contracts;
--     1586 had carried it over from 2026 for the group contract too, so a high CIMR rate was deducted too much.
--   * employer's share: exempt up to 18 % of the net taxable salary (art. 57-11°). Above it the payslip warns.
-- Base of both: the net taxable salary before the pension, as for the 50 % limit (for someone whose only income is this
-- salary, their global taxable income). December 2026 and earlier do not change.
-- Source: Médias24 of 2026-12-25, on the DGI's summary note of 2026-12-24 (the note and the BO could not be opened here),
-- in agreement with Finances News, Le360 and Nexora: status 'secondary'. The row is UNSIGNED, as every 2027 row.
-- legal_parameters is append-only, so the 50 % row of 2027 stays and the new row wins over it.
-- Restated: app._payroll_compute(jsonb, jsonb), copied from 1624_meal_allowance_worked_days.sql; changes marked 1625.
INSERT INTO public.legal_parameters (code, valid_from, valid_to, value, source_url, source_date)
VALUES ('payroll.group_pension', DATE '2027-01-01', DATE '2027-12-31',
        '{"employee_cap_bp":1800,"employer_exempt_cap_bp":1800,"articles":"CGI art. 28-III-A, 57-11°","source_status":"secondary"}',
        'https://medias24.com/2026/12/25/retraite-complementaire-la-loi-de-finances-2027-elargit-lexoneration-dir-1807265/',
        DATE '2026-12-25');

CREATE OR REPLACE FUNCTION app._payroll_compute(p_inputs jsonb, p_params jsonb) RETURNS jsonb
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
  v_cnss_hours_mode text;  -- D1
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
  v_normal_minutes numeric := 0;  -- D1: hourly staff's worked minutes, overtime excluded
  v_cnss_x numeric;               -- D1: normal hours × 26 / 191, before rounding
  v_ot_acc bigint := 0;           -- D6: the month's variables flagged in_overtime_base
  v_ot_num numeric;               -- D6: overtime hourly rate = v_ot_num / v_ot_den centimes
  v_ot_den numeric;
  v_day_value numeric;            -- E5: one day's pay of the person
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
  v_pension_net bigint;           -- 1625: net taxable salary before the pension
  v_pension_cap_bp numeric;       -- 1625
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
  -- C7: the year to date (earlier posted payslips of the year, given by the run) and this month's place in it
  v_ytd jsonb;
  v_ytd_months int := 0;
  v_ytd_gross numeric := 0;
  v_ytd_fp numeric := 0;
  v_ytd_net_taxable numeric := 0;
  v_ytd_family numeric := 0;
  v_ytd_ir numeric := 0;
  v_ytd_days numeric := 0;
  v_leaving boolean;
  v_cnss_subject boolean;  -- C23
  v_regularise boolean;
  v_n int;                 -- months of the year with a payslip, this one included
  v_g_cum numeric;         -- taxable gross, year to date
  v_fp_cum numeric;        -- frais professionnels, year to date, exact
  v_s_cum numeric;         -- net taxable, year to date
  v_f_sum numeric;         -- annual family reduction of each month of the year to date, added up
  v_ir_due numeric;        -- IR due on the year to date, exact
  -- D3: the company's CIMR product and the base it gives
  v_cimr_product text;
  v_cimr_base bigint := 0;
  v_cimr_on boolean := false;
  -- D4: exempt allowances (per exempt code, the ceilings are monthly: what earlier lines of the month already used)
  v_exempt_code text;
  v_ceilings jsonb;
  v_exempt_used jsonb := '{}';
  v_ir_exempt bigint;
  v_cnss_exempt bigint;
  v_ir_exempt_total bigint := 0;
  v_cnss_exempt_total bigint := 0;
  -- D2: the employee share of a private health insurance
  v_ins_lines jsonb := '[]';
  v_insurance bigint := 0;
  v_ins_deductible bigint := 0;
  -- R2: the rounding of the net to pay up to the whole dirham
  v_net_rounding bigint := 0;
  -- R5 / R6: the period's base pay (share ceilings), a line's days and daily amount, a ceiling being built
  v_base_pay bigint := 0;
  v_line_days numeric;
  v_code_days numeric;
  v_fp_cap numeric;        -- R1/R1b: the frais professionnels cap of the year to date
  v_daily bigint;
  v_dim text;
  v_cap numeric;
  v_cap_ir numeric;
  v_cap_cnss numeric;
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
  -- D1: no legal default row can carry it for 2026 (rows cannot overlap): the switch's default is here, echoed in
  -- choices, and the company's payroll_settings.cnss_hours_rounding overrides it.
  v_cnss_hours_mode := coalesce(app._payroll_setting(p_params, 'cnss_hours_rounding') #>> '{}', 'nearest');
  IF v_cnss_hours_mode NOT IN ('nearest', 'up') THEN
    RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'cnss_hours_rounding';
  END IF;
  -- D7: 'down' is refused here (parameter_invalid, line_rounding).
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
    -- C7: the tax is always computed on an annualised base (the year to date × 12 / N); nothing else is built.
    RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'annualize_month';
  END IF;

  -- C7: the year to date. 'ytd' = the sums of this person's earlier posted payslips of the same calendar year at this
  -- company (months before this one, and an earlier payslip of this same month); absent = none (first payslip of
  -- the year). 'months' counts the distinct earlier months only, so it is at most month − 1, and
  -- 'family_annual_sum_centimes' holds one annual reduction per earlier month (this month's is added below, once).
  v_ytd := nullif(p_inputs -> 'ytd', 'null'::jsonb);
  IF v_ytd IS NOT NULL THEN
    IF jsonb_typeof(v_ytd) <> 'object' THEN
      RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'ytd';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_ytd) k
                WHERE k NOT IN ('months', 'gross_taxable_centimes', 'frais_pro_centimes', 'net_taxable_centimes',
                                'family_annual_sum_centimes', 'ir_centimes', 'days_declared')) THEN
      RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'ytd';
    END IF;
    v_ytd_months := app._payroll_in(v_ytd, 'months', NULL, true)::int;
    v_ytd_fp := app._payroll_in(v_ytd, 'frais_pro_centimes', NULL, true);
    v_ytd_family := app._payroll_in(v_ytd, 'family_annual_sum_centimes', NULL, true);
    v_ytd_ir := app._payroll_in(v_ytd, 'ir_centimes', NULL, true);
    v_ytd_days := app._payroll_in(v_ytd, 'days_declared', NULL, true);
    -- Taxable gross and net taxable can be below zero (a correction line); whole centimes all the same.
    FOREACH v_bucket IN ARRAY ARRAY['gross_taxable_centimes', 'net_taxable_centimes'] LOOP
      IF jsonb_typeof(v_ytd -> v_bucket) IS DISTINCT FROM 'number'
         OR (v_ytd ->> v_bucket)::numeric <> trunc((v_ytd ->> v_bucket)::numeric) THEN
        RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'ytd.' || v_bucket;
      END IF;
    END LOOP;
    v_ytd_gross := (v_ytd ->> 'gross_taxable_centimes')::numeric;
    v_ytd_net_taxable := (v_ytd ->> 'net_taxable_centimes')::numeric;
    IF v_ytd_months > v_month - 1 THEN
      RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'ytd.months';
    END IF;
  END IF;
  v_n := v_ytd_months + 1;
  v_leaving := app._payroll_bool(p_inputs -> 'leaving', false, 'payroll_input_invalid', 'leaving');
  v_regularise := v_month = 12 OR v_leaving;
  -- C23: false = a gérant outside the CNSS (absent = true).
  v_cnss_subject := app._payroll_bool(p_inputs -> 'cnss_subject', true, 'payroll_input_invalid', 'cnss_subject');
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
  -- D3: the CIMR product of the adhesion contract; not set = Al Kamil (the base used before 0974).
  v_cimr_product := coalesce(app._payroll_setting(p_params, 'cimr_product') #>> '{}', 'al_kamil');
  IF v_cimr_product NOT IN ('al_kamil', 'al_mounassib')
     OR coalesce(jsonb_typeof(app._payroll_setting(p_params, 'cimr_product')), 'string') <> 'string' THEN
    RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'cimr_product';
  END IF;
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
    -- R7: the base line says its days (the CNSS month, 26).
    v_lines := v_lines || jsonb_build_array(app._payroll_line('base', 'gain', v_month_days, 'day', NULL, NULL, v_rate, 0, 0));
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
    -- D1: declared days come from the normal hours at the end (191 h = 26 days), never hours ÷ hours_per_day;
    -- v_days_raw keeps only the paid days typed below.
    v_normal_minutes := v_qty;
    v_days_raw := 0;
    IF v_rate < v_smig THEN
      v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'below_smig', 'blocking', false));
    END IF;
  ELSIF v_basis = 'tache' THEN
    RAISE EXCEPTION 'payroll_basis_unsupported';
  ELSE
    RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'pay_basis';
  END IF;
  -- R5: the base salary of the period (monthly base less unpaid absence; the days' or hours' pay).
  v_base_pay := v_gross;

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

  -- E5: a jour férié WORKED (art. 224/226). The day itself is already in the time worked (days, hours, or the
  -- monthly salary); this adds its majoration (+100 %) as money only: never a declared CNSS day.
  v_qty := app._payroll_in(p_inputs, 'worked_holiday_days', 0, false);
  IF v_qty > 0 THEN
    v_bp := app._payroll_param_num(p_params, 'payroll.public_holidays', 'worked_majoration_bp');
    v_used := v_used || 'payroll.public_holidays'::text;
    -- One day's pay, exact: monthly = base ÷ absence divisor, day worker = day rate, hourly = hours per day × rate.
    v_day_value := CASE v_basis WHEN 'mois' THEN v_rate / v_divisor WHEN 'jour' THEN v_rate::numeric
                                ELSE v_rate * v_hours_per_day END;
    v_amount := app._payroll_round(v_qty * v_day_value * v_bp / 10000, v_line_mode);
    v_lines := v_lines || jsonb_build_array(app._payroll_line('jour_ferie_travaille', 'gain', v_qty, 'day',
      app._payroll_round(v_day_value, v_line_mode), v_bp, v_amount, 0, 0));
    v_gross := v_gross + v_amount;
    v_sen_base := v_sen_base + v_amount;
  END IF;

  -- D6 (art. 202): overtime is paid on the salary AND its accessories. The month's variables whose rubric is flagged
  -- in_overtime_base (fixed salary accessories; never family allowances, tips, expense refunds, nor seniority, which
  -- comes after overtime) raise the hourly rate by their amount ÷ monthly hours. Shape errors are raised by the
  -- variables loop below. Never below zero: a negative flagged line (a correction) cannot lower the rate under the
  -- base (art. 203 punishes paying overtime on less than the salary).
  IF jsonb_typeof(p_inputs -> 'variables') = 'array' THEN
    SELECT greatest(coalesce(sum((e ->> 'amount_centimes')::numeric), 0), 0)::bigint INTO v_ot_acc
      FROM jsonb_array_elements(p_inputs -> 'variables') AS e
     WHERE jsonb_typeof(e) = 'object' AND e -> 'in_overtime_base' = 'true'::jsonb
       AND jsonb_typeof(e -> 'amount_centimes') = 'number';
  END IF;
  IF v_ot_acc = 0 THEN
    v_ot_num := v_hourly_num;
    v_ot_den := v_hourly_den;
  ELSE
    v_ot_num := v_hourly_num * v_monthly_hours + v_ot_acc * v_hourly_den;
    v_ot_den := v_hourly_den * v_monthly_hours;
  END IF;

  -- Overtime (art. 201-202) on the hourly rate of salary + flagged accessories; buckets named after payroll.overtime keys.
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
        v_qty * v_ot_num * (10000 + v_bp)
          * CASE WHEN v_sen_order = 'seniority_then_overtime' THEN 10000 + v_sen_bp ELSE 10000 END
          / (60 * v_ot_den * 10000 * 10000),
        v_line_mode);
      v_lines := v_lines || jsonb_build_array(app._payroll_line(
        'hs_' || v_bucket, 'gain', round(v_qty / 60, 2), 'hour',
        app._payroll_round(v_ot_num / v_ot_den, v_line_mode), v_bp, v_amount, 0, 0));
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
       OR jsonb_typeof(v_item -> 'in_seniority_base') IS DISTINCT FROM 'boolean'
       -- D6: optional (absent = not in the overtime base), a JSON boolean when given.
       OR coalesce(jsonb_typeof(v_item -> 'in_overtime_base'), 'boolean') <> 'boolean'
       -- D4: optional exempt code (an exempt allowance): a code, outside every base, never below zero.
       OR coalesce(jsonb_typeof(v_item -> 'exempt_code'), 'string') <> 'string'
       OR (v_item ? 'exempt_code' AND (coalesce(v_item ->> 'exempt_code', '') !~ '^[a-z][a-z0-9_]{1,39}$'
             OR (v_item ->> 'in_cnss_base')::boolean OR (v_item ->> 'in_ir_base')::boolean
             OR (v_item ->> 'in_seniority_base')::boolean OR v_item -> 'in_overtime_base' = 'true'::jsonb
             OR (v_item ->> 'amount_centimes')::numeric < 0)) THEN
      RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'variables';
    END IF;
    v_amount := (v_item ->> 'amount_centimes')::bigint;
    -- R6: a line typed per day says its days and daily amount; its amount must be exactly days × daily amount.
    v_line_days := NULL;
    v_daily := NULL;
    IF v_item ? 'days' OR v_item ? 'daily_amount_centimes' THEN
      IF jsonb_typeof(v_item -> 'days') IS DISTINCT FROM 'number'
         OR jsonb_typeof(v_item -> 'daily_amount_centimes') IS DISTINCT FROM 'number'
         OR (v_item ->> 'days')::numeric <= 0 OR (v_item ->> 'days')::numeric > 31
         OR (v_item ->> 'days')::numeric * 2 <> trunc((v_item ->> 'days')::numeric * 2)
         OR (v_item ->> 'daily_amount_centimes')::numeric < 0
         OR (v_item ->> 'daily_amount_centimes')::numeric <> trunc((v_item ->> 'daily_amount_centimes')::numeric)
         OR app._payroll_round((v_item ->> 'days')::numeric * (v_item ->> 'daily_amount_centimes')::numeric, v_line_mode)
            <> v_amount THEN
        RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'variables';
      END IF;
      v_line_days := (v_item ->> 'days')::numeric;
      v_daily := (v_item ->> 'daily_amount_centimes')::bigint;
    END IF;
    v_exempt_code := v_item ->> 'exempt_code';
    IF v_exempt_code IS NULL THEN
      v_var_lines := v_var_lines || jsonb_build_array(app._payroll_line(v_item ->> 'rubric', 'gain', v_line_days,
        CASE WHEN v_line_days IS NOT NULL THEN 'day' END, v_daily, NULL, v_amount, 0, 0));  -- R6
    ELSE
      -- D4: a flat exempt allowance. In the gross; exempt up to its monthly IR and CNSS ceilings (per exempt code, all
      -- lines of the month together); the part above a ceiling goes back into that base. No ceiling row = no payslip
      -- (parameter_missing), never an exemption guessed.
      v_used := v_used || 'payroll.exempt_allowances'::text;
      v_ceilings := app._payroll_param(p_params, 'payroll.exempt_allowances', v_exempt_code);
      IF jsonb_typeof(v_ceilings) <> 'object' THEN
        RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'payroll.exempt_allowances.' || v_exempt_code;
      END IF;
      -- R5: each of IR and CNSS has its month's ceiling: the lowest of the forms given (fixed monthly amount; per day ×
      -- days; SMIG hours per day × payroll.smig × days; share of the base salary). Days = the SUM of the days typed on
      -- every line of this exempt code in the month (R6; the ceiling is shared by the code's lines, so it is built from
      -- all their days, at most 31), or, when none of them says its days, the period's days. Hourly staff have no
      -- period days: a per-day ceiling then needs the days on the line (refused, payroll_input_invalid
      -- 'variables.days_required'), never a 0 ceiling. None given = parameter_missing.
      SELECT sum((e ->> 'days')::numeric) INTO v_code_days  -- NULL when no line of the code says its days
        FROM jsonb_array_elements(p_inputs -> 'variables') AS e
       WHERE jsonb_typeof(e) = 'object' AND e ->> 'exempt_code' = v_exempt_code AND jsonb_typeof(e -> 'days') = 'number';
      IF v_code_days IS NULL AND v_basis = 'heure'
         AND EXISTS (SELECT 1 FROM jsonb_object_keys(v_ceilings) k
                      WHERE k IN ('ir_daily_ceiling_centimes', 'ir_daily_smig_hours', 'cnss_daily_ceiling_centimes', 'cnss_daily_smig_hours')) THEN
        RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'variables.days_required';
      END IF;
      -- 1624: the period's days without the paid leave and paid holidays typed: nothing is exempt for a day not worked.
      v_code_days := CASE WHEN v_code_days IS NULL
        THEN greatest(v_days_raw - app._payroll_in(p_inputs, 'paid_leave_days', 0, false)
                                 - app._payroll_in(p_inputs, 'paid_holiday_days', 0, false), 0)
        ELSE least(v_code_days, 31) END;
      FOREACH v_dim IN ARRAY ARRAY['ir', 'cnss'] LOOP
        v_cap := NULL;
        FOR v_bucket IN SELECT k FROM jsonb_object_keys(v_ceilings) k
                         WHERE k IN (v_dim || '_monthly_ceiling_centimes', v_dim || '_daily_ceiling_centimes',
                                     v_dim || '_daily_smig_hours', v_dim || '_base_salary_bp') LOOP
          IF jsonb_typeof(v_ceilings -> v_bucket) <> 'number' OR (v_ceilings ->> v_bucket)::numeric < 0 THEN
            RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'payroll.exempt_allowances.' || v_exempt_code || '.' || v_bucket;
          END IF;
          v_bp := (v_ceilings ->> v_bucket)::numeric;
          v_bp := CASE
            WHEN v_bucket LIKE '%_monthly_ceiling_centimes' THEN v_bp
            WHEN v_bucket LIKE '%_daily_ceiling_centimes' THEN v_bp * v_code_days
            WHEN v_bucket LIKE '%_daily_smig_hours' THEN v_bp * v_smig * v_code_days
            ELSE app._payroll_round(greatest(v_base_pay, 0) * v_bp / 10000, v_line_mode) END;
          v_cap := least(coalesce(v_cap, v_bp), v_bp);
        END LOOP;
        IF v_cap IS NULL THEN
          RAISE EXCEPTION 'parameter_missing' USING DETAIL = 'payroll.exempt_allowances.' || v_exempt_code || '.' || v_dim;
        END IF;
        IF v_dim = 'ir' THEN v_cap_ir := trunc(v_cap); ELSE v_cap_cnss := trunc(v_cap); END IF;
      END LOOP;
      v_ir_exempt := least(v_amount, greatest(v_cap_ir - coalesce((v_exempt_used -> v_exempt_code ->> 'ir')::bigint, 0), 0));
      v_cnss_exempt := least(v_amount, greatest(v_cap_cnss - coalesce((v_exempt_used -> v_exempt_code ->> 'cnss')::bigint, 0), 0));
      v_exempt_used := v_exempt_used || jsonb_build_object(v_exempt_code, jsonb_build_object(
        'ir', coalesce((v_exempt_used -> v_exempt_code ->> 'ir')::bigint, 0) + v_ir_exempt,
        'cnss', coalesce((v_exempt_used -> v_exempt_code ->> 'cnss')::bigint, 0) + v_cnss_exempt));
      v_var_lines := v_var_lines || jsonb_build_array(app._payroll_line(v_item ->> 'rubric', 'gain', v_line_days,
        CASE WHEN v_line_days IS NOT NULL THEN 'day' END, v_daily, NULL, v_amount, 0, 0)  -- R6
        || jsonb_build_object('exempt_code', v_exempt_code, 'ir_exempt_centimes', v_ir_exempt, 'cnss_exempt_centimes', v_cnss_exempt));
      v_ir_exempt_total := v_ir_exempt_total + v_ir_exempt;
      v_cnss_exempt_total := v_cnss_exempt_total + v_cnss_exempt;
      -- Its flags say "outside both bases" (taken out below); the excess over each ceiling comes back in.
      v_cnss_gross := v_cnss_gross + (v_amount - v_cnss_exempt);
      v_gross_taxable := v_gross_taxable + (v_amount - v_ir_exempt);
    END IF;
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
  -- C23: a gérant outside the CNSS declares nothing to it: no CNSS gross, so every CNSS / AMO / AF / TFP base is 0.
  IF NOT v_cnss_subject THEN
    v_cnss_gross := 0;
  END IF;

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
      -- D3: Al Kamil on the taxable gross; Al Mounassib on the part of it above the CNSS ceiling (the "plafond du
      -- régime de base de la CNSS", the payroll.cnss_capped row: 6 000 DH in 2026).
      v_cimr_on := true;
      v_cimr_base := CASE v_cimr_product
        WHEN 'al_kamil' THEN greatest(v_gross_taxable, 0)
        ELSE greatest(v_gross_taxable - app._payroll_param_num(p_params, 'payroll.cnss_capped', 'monthly_ceiling_centimes')::bigint, 0) END;
      v_cimr_employee := app._payroll_round(v_cimr_base * v_cimr_employee_bp / 10000, v_line_mode);
      v_cimr_employer := app._payroll_round(v_cimr_base * v_cimr_employer_bp / 10000, v_line_mode);
    END IF;
  END IF;

  -- D2: the employee share of a private health insurance (typed by RH; withheld from the net).
  IF p_inputs -> 'insurance' IS NOT NULL AND jsonb_typeof(p_inputs -> 'insurance') <> 'array' THEN
    RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'insurance';
  END IF;
  FOR v_item IN SELECT e FROM jsonb_array_elements(coalesce(p_inputs -> 'insurance', '[]')) AS e LOOP
    IF jsonb_typeof(v_item) IS DISTINCT FROM 'object' OR coalesce(btrim(v_item ->> 'rubric'), '') = '' THEN
      RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'insurance';
    END IF;
    v_amount := app._payroll_in(v_item, 'amount_centimes', NULL, true);
    v_ins_lines := v_ins_lines || jsonb_build_array(app._payroll_line(v_item ->> 'rubric', 'deduction', NULL, NULL, NULL, NULL, 0, v_amount, 0));
    v_insurance := v_insurance + v_amount;
  END LOOP;

  -- The CNSS declared days (moved up from after the employer contributions, unchanged; nothing between uses them).
  -- CNSS declared days: given by the caller, or derived; fractions of days per declared_half_days.
  IF p_inputs -> 'days_declared' IS NOT NULL AND p_inputs -> 'days_declared' <> 'null'::jsonb THEN
    v_days_declared := app._payroll_in(p_inputs, 'days_declared', NULL, true);
  ELSIF v_half_days = 'round_up' THEN
    v_days_declared := ceil(v_days_raw);
  ELSE
    v_days_declared := floor(v_days_raw);
  END IF;
  -- D1/E4: hourly non-agricultural staff, 191 h = 26 days (art. 238): min(26, round(normal hours × 26 / 191)), plus
  -- the paid days typed (above), capped at 26. Overtime minutes are not in the normal hours, so never count.
  IF v_basis = 'heure' AND (p_inputs -> 'days_declared' IS NULL OR p_inputs -> 'days_declared' = 'null'::jsonb) THEN
    v_used := v_used || 'payroll.cnss_hourly_days'::text;
    v_bp := app._payroll_param_num(p_params, 'payroll.cnss_hourly_days', 'monthly_hours');
    IF v_bp = 0 THEN
      RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'payroll.cnss_hourly_days.monthly_hours';
    END IF;
    v_qty := app._payroll_param_num(p_params, 'payroll.cnss_hourly_days', 'monthly_days');
    v_cnss_x := v_normal_minutes * v_qty / (60 * v_bp);
    v_days_declared := least(v_qty,
      CASE v_cnss_hours_mode WHEN 'up' THEN ceil(v_cnss_x) ELSE round(v_cnss_x) END + v_days_declared)::bigint;
  END IF;
  -- C23: nothing is declared to the CNSS for a gérant outside it, whatever days were typed.
  IF NOT v_cnss_subject THEN
    v_days_declared := 0;
  END IF;

  -- Frais professionnels (CGI art. 59-I-A). C7: on the year to date. Rate by the annualised taxable gross of the year
  -- to date (G_cum × 12 / N against the annual threshold, compared as G_cum × 12 <= threshold × N). R1: cap = the
  -- monthly cap (annual cap ÷ 12 cut to the centime) × N; FP_cum = min(G_cum × rate, monthly cap × N), floor 0, rounded
  -- once; this month's = FP_cum − the earlier payslips' (below zero when the rate of the year to date falls from 35 %
  -- to 25 %: the year is put right). With N = 1: min(gross × rate, 2 916,66).
  v_g_cum := v_ytd_gross + v_gross_taxable;
  v_fp_rate := CASE
    WHEN v_g_cum * 12 <= app._payroll_param_num(p_params, 'payroll.professional_expenses', 'annual_threshold_centimes') * v_n
      THEN app._payroll_param_num(p_params, 'payroll.professional_expenses', 'lower_income_bp')
    ELSE app._payroll_param_num(p_params, 'payroll.professional_expenses', 'higher_income_bp') END;
  -- R1: the cap is the MONTHLY cap (annual cap ÷ 12 cut to the centime: 2 916,66, as on the real payslips) × N.
  -- R1b (Ali, 2026-12-02): December and the leaving month regularise to the annual cap prorated by months, so the year
  -- ends exactly on it (35 000,00 for a full year, like the état 9421): least(annual cap, trunc(annual cap × N / 12))
  -- for everyone (a full year at the cap: 11 × 2 916,66 then December 2 916,74).
  v_bp := app._payroll_param_num(p_params, 'payroll.professional_expenses', 'annual_cap_centimes');
  IF v_regularise THEN
    v_fp_cap := least(v_bp, trunc(v_bp * v_n / 12));
  ELSE
    v_fp_cap := trunc(v_bp / 12) * v_n;
  END IF;
  v_fp_cum := greatest(least(v_g_cum * v_fp_rate / 10000, v_fp_cap), 0);
  v_frais_pro := app._payroll_round(v_fp_cum, v_line_mode) - v_ytd_fp;

  -- Net taxable salary (CGI art. 59-II, 59-III; CIMR capped at a share of the net taxable salary).
  v_cnss_deductible := CASE WHEN app._payroll_bool(app._payroll_param(p_params, 'payroll.deductible_contributions', 'employee_cnss'), NULL,
           'parameter_invalid', 'payroll.deductible_contributions.employee_cnss')
                            THEN v_cnss_employee ELSE 0 END;
  v_amo_deductible := CASE WHEN app._payroll_bool(app._payroll_param(p_params, 'payroll.deductible_contributions', 'employee_amo'), NULL,
           'parameter_invalid', 'payroll.deductible_contributions.employee_amo')
                           THEN v_amo_employee ELSE 0 END;
  -- D2: the health insurance share is deductible under the AMO / prévoyance rule (CGI art. 59-III).
  v_ins_deductible := CASE WHEN v_insurance > 0 AND app._payroll_bool(app._payroll_param(p_params, 'payroll.deductible_contributions', 'employee_amo'), NULL,
           'parameter_invalid', 'payroll.deductible_contributions.employee_amo')
                           THEN v_insurance ELSE 0 END;
  -- D3: the CIMR deduction is capped at 50 % of the net taxable salary before it (CGI art. 59-II-A).
  IF v_cimr_employee > 0
     AND app._payroll_bool(app._payroll_param(p_params, 'payroll.deductible_contributions', 'qualifying_retirement'), NULL,
           'parameter_invalid', 'payroll.deductible_contributions.qualifying_retirement') THEN
    -- 1625: from 2027 a group contract has its own limit (art. 28-III-A); before, the row of 0951.
    IF p_params ? 'payroll.group_pension' THEN
      v_used := v_used || 'payroll.group_pension'::text;
      v_pension_cap_bp := app._payroll_param_num(p_params, 'payroll.group_pension', 'employee_cap_bp');
    ELSE
      v_used := v_used || 'payroll.cimr_deduction'::text;
      v_pension_cap_bp := app._payroll_param_num(p_params, 'payroll.cimr_deduction', 'net_taxable_salary_cap_bp');
    END IF;
    v_cimr_deductible := least(v_cimr_employee, greatest(app._payroll_round(
      (v_gross_taxable - v_cnss_deductible - v_amo_deductible - v_ins_deductible - v_frais_pro)
        * v_pension_cap_bp / 10000, v_line_mode), 0));
  END IF;
  -- 1625: the employer's share of a group pension is exempt up to a share of the net taxable salary (art. 57-11°, 2027).
  -- Above it the payslip only says so: no text read says how the excess is taxed on the slip.
  IF v_cimr_employer > 0 AND p_params ? 'payroll.group_pension' THEN
    v_used := v_used || 'payroll.group_pension'::text;
    v_pension_net := greatest(v_gross_taxable - v_cnss_deductible - v_amo_deductible - v_ins_deductible - v_frais_pro, 0);
    IF v_cimr_employer > app._payroll_round(
         v_pension_net * app._payroll_param_num(p_params, 'payroll.group_pension', 'employer_exempt_cap_bp') / 10000, v_line_mode) THEN
      v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'employer_pension_over_limit', 'blocking', false));
    END IF;
  END IF;
  IF v_gross_taxable < 0 THEN
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'negative_taxable_base', 'blocking', false));
  END IF;
  v_net_taxable := v_gross_taxable - v_cnss_deductible - v_amo_deductible - v_ins_deductible - v_cimr_deductible - v_frais_pro;

  -- IR (CGI art. 73-I, 74). C7: cumulative month to date. S_cum = the year's net taxable to date, annualised over the
  -- N months (A = S_cum × 12 / N), barème, the family reductions of the year to date, floor 0; the tax due on the year
  -- to date is that × N / 12, and this month withholds what is due minus what was withheld.
  v_s_cum := v_ytd_net_taxable + v_net_taxable;
  v_annual_base := CASE WHEN v_n = 1 THEN v_s_cum * 12 ELSE trim_scale(v_s_cum * 12 / v_n) END;
  IF v_ir_rounding = 'art167' THEN
    v_used := v_used || 'payroll.ir_payment_rounding'::text;
    v_bp := app._payroll_param_num(p_params, 'payroll.ir_payment_rounding', 'base_round_up_centimes');
    IF v_bp = 0 THEN
      RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'payroll.ir_payment_rounding.base_round_up_centimes';
    END IF;
    v_annual_base := ceil(v_annual_base / v_bp) * v_bp;
  END IF;
  -- R3: the monthly scale (monthly deduction = annual ÷ 12 cut to the centime), in its annual equivalent.
  v_ir_before_family := app._payroll_ir_bareme_monthly(v_annual_base, app._payroll_param(p_params, 'payroll.ir_brackets', 'bands'));
  v_dependents := app._payroll_in(p_inputs, 'dependents', 0, true);
  v_family := least(
    least(v_dependents, app._payroll_param_num(p_params, 'payroll.family_reduction', 'maximum_people'))
      * app._payroll_param_num(p_params, 'payroll.family_reduction', 'annual_per_person_centimes'),
    app._payroll_param_num(p_params, 'payroll.family_reduction', 'annual_cap_centimes'));
  -- C7: F_sum = this month's annual reduction + the earlier payslips' (a change of dependents counts from its month).
  -- IR_due (year to date) = max(barème(A) × N − F_sum, 0) / 12; its annual equivalent (ir_annual) = the same ÷ N.
  -- With N = 1: max(barème − family, 0), ÷ 12, as in 0968.
  v_f_sum := v_ytd_family + v_family;
  v_ir_annual := greatest(v_ir_before_family * v_n - v_f_sum, 0);
  v_ir_due := v_ir_annual / 12;
  v_ir_annual := CASE WHEN v_n = 1 THEN v_ir_annual ELSE trim_scale(v_ir_annual / v_n) END;
  IF v_ir_rounding = 'art167' THEN
    v_bp := app._payroll_param_num(p_params, 'payroll.ir_payment_rounding', 'remittance_round_up_centimes');
    IF v_bp = 0 THEN
      RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'payroll.ir_payment_rounding.remittance_round_up_centimes';
    END IF;
    -- Art. 167 (upper dirham) on what this payslip withholds.
    v_ir := (ceil((v_ir_due - v_ytd_ir) / v_bp) * v_bp)::bigint;
  ELSE
    -- Decision C6: the payslip is to the centime (half away from zero) on the year to date.
    v_ir := round(v_ir_due)::bigint - v_ytd_ir::bigint;
  END IF;
  -- C7: more already withheld than due (the pay went down): an ordinary month withholds 0 and carries the difference;
  -- December and the leaving month pay it back (a negative IR line: the regularisation).
  IF v_ir < 0 AND NOT v_regularise THEN
    v_ir := 0;
  END IF;

  IF v_cnss_subject THEN  -- C23: no CNSS / AMO line for a gérant outside the CNSS
    v_lines := v_lines || jsonb_build_array(
      app._payroll_line('cnss', 'deduction', NULL, NULL, v_cnss_base,
        app._payroll_param_num(p_params, 'payroll.cnss_capped', 'employee_bp'), 0, v_cnss_employee, 0));
    IF NOT v_amo_solidarity THEN
      v_lines := v_lines || jsonb_build_array(app._payroll_line('amo', 'deduction', NULL, NULL, greatest(v_cnss_gross, 0),
        app._payroll_param_num(p_params, 'payroll.amo', 'employee_bp'), 0, v_amo_employee, 0));
    END IF;
  END IF;
  v_lines := v_lines || v_ins_lines;  -- D2
  IF v_cimr_employee > 0 THEN
    v_lines := v_lines || jsonb_build_array(app._payroll_line('cimr', 'deduction', NULL, NULL, v_cimr_base,  -- D3: its base
      v_cimr_employee_bp, 0, v_cimr_employee, 0));
  END IF;
  v_lines := v_lines || jsonb_build_array(app._payroll_line('ir', 'deduction', NULL, NULL, v_net_taxable, NULL, 0, v_ir, 0));
  v_net := v_gross - v_cnss_employee - v_amo_employee - v_insurance - v_cimr_employee - v_ir;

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
  -- R2: the net to pay rounded UP to the whole dirham ("Arrondies"), a gain after the net: in no base, not in the gross
  -- nor the net, paid to the person (posted with the wages).
  IF v_net_to_pay > 0 AND v_net_to_pay % 100 <> 0 THEN
    v_net_rounding := 100 - v_net_to_pay % 100;
    v_lines := v_lines || jsonb_build_array(app._payroll_line('arrondi_net', 'gain', NULL, NULL, NULL, NULL, v_net_rounding, 0, 0));
    v_net_to_pay := v_net_to_pay + v_net_rounding;
  END IF;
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
  v_tfp := app._payroll_round(
    greatest(v_cnss_gross, 0) * app._payroll_param_num(p_params, 'payroll.tfp', 'employer_bp') / 10000, v_line_mode);
  IF v_cnss_subject THEN  -- C23: the four contributions collected by the CNSS; all 0 (base 0) and no line when off
    v_lines := v_lines || jsonb_build_array(
      app._payroll_line('cnss_employer', 'employer', NULL, NULL, v_cnss_base,
        app._payroll_param_num(p_params, 'payroll.cnss_capped', 'employer_bp'), 0, 0, v_cnss_employer),
      app._payroll_line('allocations_familiales', 'employer', NULL, NULL, greatest(v_cnss_gross, 0),
        app._payroll_param_num(p_params, 'payroll.family_allowances', 'employer_bp'), 0, 0, v_af),
      app._payroll_line('amo_employer', 'employer', NULL, NULL, greatest(v_cnss_gross, 0), v_bp, 0, 0, v_amo_employer));
    v_lines := v_lines || jsonb_build_array(app._payroll_line('tfp', 'employer', NULL, NULL, greatest(v_cnss_gross, 0),
      app._payroll_param_num(p_params, 'payroll.tfp', 'employer_bp'), 0, 0, v_tfp));
  END IF;
  IF v_cimr_employer > 0 THEN
    v_lines := v_lines || jsonb_build_array(app._payroll_line('cimr_employer', 'employer', NULL, NULL, v_cimr_base,  -- D3
      v_cimr_employer_bp, 0, 0, v_cimr_employer));
  END IF;
  v_employer_total := v_cnss_employer + v_af + v_amo_employer + v_tfp + v_cimr_employer;

  -- CNSS declared days: computed above, before the frais professionnels (its position has no effect on any amount).
  IF v_days_declared > v_month_days THEN
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'declared_days_over', 'blocking', false));
  END IF;

  -- Every *_centimes value is a whole number EXCEPT ir_annual_base_centimes, ir_annual_before_family_centimes and
  -- ir_annual_centimes: annual amounts before the ÷ 12, kept exact (e.g. 135 203,6 centimes). C6 must store them as
  -- numeric or not at all, never as integers; only ir_centimes is the rounded amount withheld. C7 adds one more exact
  -- amount, ytd_ir_due_centimes (the tax due on the year to date, before rounding).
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
      -- D2 / D4: the health insurance share (withheld, and its deductible part); the exempt parts of the allowances.
      'insurance_employee_centimes', v_insurance,
      'insurance_deductible_centimes', v_ins_deductible,
      'ir_exempt_centimes', v_ir_exempt_total,
      'cnss_exempt_centimes', v_cnss_exempt_total,
      'net_to_pay_centimes', v_net_to_pay,
      'net_rounding_centimes', v_net_rounding,  -- R2
      'cnss_employer_centimes', v_cnss_employer,
      'family_allowances_centimes', v_af,
      'amo_employer_centimes', v_amo_employer,
      'tfp_centimes', v_tfp,
      'cimr_employer_centimes', v_cimr_employer,
      'employer_total_centimes', v_employer_total,
      'days_declared', v_days_declared,
      'seniority_years', v_sen_years,
      'seniority_rate_bp', v_sen_bp,
      -- C7: the year to date, this payslip included (whole numbers except ytd_ir_due_centimes, the exact tax due).
      'ytd_months', v_n,
      'ytd_gross_taxable_centimes', v_g_cum,
      'ytd_frais_pro_centimes', v_ytd_fp + v_frais_pro,
      'ytd_net_taxable_centimes', v_s_cum,
      'ytd_family_annual_sum_centimes', v_f_sum,
      'ytd_ir_due_centimes', v_ir_due,
      'ytd_ir_centimes', v_ytd_ir + v_ir,
      'ytd_days_declared', v_ytd_days + v_days_declared,
      -- 1 = December or the leaving month: a negative IR (paid back) is allowed; 0 = an ordinary month.
      'ir_regularisation', CASE WHEN v_regularise THEN 1 ELSE 0 END)
      -- C23: said only when off, so every other payslip keeps its exact totals.
      || CASE WHEN v_cnss_subject THEN '{}'::jsonb ELSE jsonb_build_object('cnss_subject', 0) END,
    'warnings', v_warnings,
    'params_used', (SELECT to_jsonb(array_agg(DISTINCT u ORDER BY u)) FROM unnest(v_used) AS u),
    'choices', jsonb_build_object(
      'ir_rounding', v_ir_rounding, 'line_rounding', v_line_mode, 'declared_half_days', v_half_days,
      'seniority_order', v_sen_order, 'seniority_step', v_sen_step, 'monthly_hours', v_monthly_hours,
      'hours_per_day', v_hours_per_day, 'absence_divisor_days', v_divisor, 'amo_solidarity_only', v_amo_solidarity,
      'cnss_hours_rounding', v_cnss_hours_mode)
      -- D3: the CIMR product, when the person is a member under a contract with rates.
      || CASE WHEN v_cimr_on THEN jsonb_build_object('cimr_product', v_cimr_product) ELSE '{}'::jsonb END);
END $$;
ALTER FUNCTION app._payroll_compute(jsonb, jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_compute(jsonb, jsonb) FROM PUBLIC, app_user;

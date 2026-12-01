-- Payroll C7 decision (docs/reviews/accountant-research-impacts-2026-11-30.md §2 C7, §6): monthly IR is cumulative
-- month-to-date, with an automatic regularisation in December and in the month a person leaves. MONEY.
-- Restated (copied from the highest migration defining each; no helper they call was redefined after it):
--   app._payroll_compute    from 0968_payroll_engine_law_fixes.sql:56   (changes marked C7)
--   app._payroll_run_build  from 0970_pay_run_law_fixes.sql:102         (changes marked C7)
--   app.payroll_run_post_once, app.payroll_run_reverse_once  from 0960_payroll_post.sql:427 and :578 (their only
--                           definition; 0961-0972 do not restate them): a company-and-year advisory lock before the run
--                           lock; the reversal refuses later_regularisation_posted (Fable review, marked C7)
--
-- The method (the engine stays pure: what earlier payslips of the year hold comes in as input 'ytd', read by the run
-- code from POSTED payslips; the engine reads no table):
--   N        = months of the calendar year with a posted payslip at this company before this one, + 1 (this month).
--              A complementary payslip of the same month adds its amounts, never a month.
--   G_cum    = taxable gross of the year to date (earlier payslips + this one).
--   FP_cum   = min(rate × G_cum, annual cap × N / 12), rate 35 % when G_cum × 12 / N <= 78 000 DH else 25 % (CGI
--              art. 59-I-A: the annual threshold and cap applied to the annualised year to date). This month's frais
--              professionnels = round(FP_cum) − the frais professionnels of the earlier payslips.
--   S_cum    = net taxable of the year to date (earlier payslips' net taxable + this month's).
--   A        = S_cum × 12 / N, the annualised base (art. 167 rounding to the upper ten dirhams when chosen).
--   F_sum    = the annual family reduction in force each month of the year to date, added up (sum of the earlier
--              payslips' family_reduction_annual_centimes + this month's): a dependent counts from the month it is
--              declared, never backwards.
--   IR_due   = max(barème(A) × N − F_sum, 0) / 12, the tax due on the year to date (exact).
--   IR       = round(IR_due) − IR already withheld this year ('centime': the payslip is to the centime, decision C6),
--              or that difference rounded up to the dirham ('art167').
--   A month that would give a negative IR (pay went down, more was withheld than is due) withholds 0 and carries the
--   difference. December, and the month the person leaves (input 'leaving', set by the run when employees.left_on is
--   in the month), are the regularisation months: the difference is paid back (a negative IR line).
-- With N = 1 (first payslip of the year, or no 'ytd' input) every figure is exactly the monthly method of 0955 / 0968
-- (month × 12, annual tax ÷ 12), so the twelve plan §6 golden payslips do not move. A steady salary gives the same IR
-- every month as the monthly method whenever the annual tax divides by 12 to the centime; otherwise the centimes are
-- spread so that the twelve payslips add up to the annual tax exactly (the monthly method could be up to 6 centimes
-- off a year).
-- No switch keeps the monthly method: plan 2026-11-30 §2.2 / §8 lists no IR-method setting, and decision C7 makes the
-- cumulative method the only one. The calculation_defaults key annualize_month (signed 2026 row) stays required
-- true: the cumulative method annualises too (× 12 / N).

-- Restated from 0968_payroll_engine_law_fixes.sql:56 (its D1, D6, D7, E5 marks kept; this migration's changes marked C7).
-- Not STRICT on purpose: jsonb_object_agg over no parameter row (a month whose rates are not loaded yet) is
-- NULL, and a NULL payslip must never pass silently.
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
  v_regularise boolean;
  v_n int;                 -- months of the year with a payslip, this one included
  v_g_cum numeric;         -- taxable gross, year to date
  v_fp_cum numeric;        -- frais professionnels, year to date, exact
  v_s_cum numeric;         -- net taxable, year to date
  v_f_sum numeric;         -- annual family reduction of each month of the year to date, added up
  v_ir_due numeric;        -- IR due on the year to date, exact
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
       OR coalesce(jsonb_typeof(v_item -> 'in_overtime_base'), 'boolean') <> 'boolean' THEN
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

  -- Frais professionnels (CGI art. 59-I-A). C7: on the year to date. Rate by the annualised taxable gross of the year
  -- to date (G_cum × 12 / N against the annual threshold, compared as G_cum × 12 <= threshold × N), cap = annual cap ×
  -- N / 12; FP_cum = min(G_cum × 12 × rate, cap × N) / 12, floor 0, rounded once; this month's = FP_cum − the earlier
  -- payslips' (below zero when the rate of the year to date falls from 35 % to 25 %: the year is put right). With
  -- N = 1 this is the 0968 formula exactly.
  v_g_cum := v_ytd_gross + v_gross_taxable;
  v_fp_rate := CASE
    WHEN v_g_cum * 12 <= app._payroll_param_num(p_params, 'payroll.professional_expenses', 'annual_threshold_centimes') * v_n
      THEN app._payroll_param_num(p_params, 'payroll.professional_expenses', 'lower_income_bp')
    ELSE app._payroll_param_num(p_params, 'payroll.professional_expenses', 'higher_income_bp') END;
  v_fp_cum := greatest(least(v_g_cum * 12 * v_fp_rate / 10000,
          app._payroll_param_num(p_params, 'payroll.professional_expenses', 'annual_cap_centimes') * v_n), 0) / 12;
  v_frais_pro := app._payroll_round(v_fp_cum, v_line_mode) - v_ytd_fp;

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
  v_ir_before_family := app._payroll_ir_bareme(v_annual_base, app._payroll_param(p_params, 'payroll.ir_brackets', 'bands'));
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
      'net_to_pay_centimes', v_net_to_pay,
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
      'ir_regularisation', CASE WHEN v_regularise THEN 1 ELSE 0 END),
    'warnings', v_warnings,
    'params_used', (SELECT to_jsonb(array_agg(DISTINCT u ORDER BY u)) FROM unnest(v_used) AS u),
    'choices', jsonb_build_object(
      'ir_rounding', v_ir_rounding, 'line_rounding', v_line_mode, 'declared_half_days', v_half_days,
      'seniority_order', v_sen_order, 'seniority_step', v_sen_step, 'monthly_hours', v_monthly_hours,
      'hours_per_day', v_hours_per_day, 'absence_divisor_days', v_divisor, 'amo_solidarity_only', v_amo_solidarity,
      'cnss_hours_rounding', v_cnss_hours_mode));
END $$;

-- Restated from 0970_pay_run_law_fixes.sql:102 (its D1, D6, E5, C9 marks kept; this migration's changes marked C7):
--   * 'ytd' = the person's POSTED payslips (status valide; a reversed one is annule and never counts) of the same
--     company and calendar year, months before the run's month, plus an earlier payslip of the run's own month from
--     another run (a complementary run): its amounts count, its month does not ('months' = distinct earlier months).
--     Always given, zeros included, so the engine's input says what it was told.
--   * 'leaving' = true when employees.left_on falls in the month: the IR regularisation month.
--   * a payslip of a LATER month of the year already posted (a month paid out of order): warning
--     'ytd_later_month_posted'; that later payslip did not count this month, the next run's year to date will. Blocking
--     when that later payslip is a regularisation (December or the leaving month): reverse that run first (Fable review).
--   * 'family_annual_sum_centimes' counts each earlier month's annual family reduction once (Fable review).
CREATE OR REPLACE FUNCTION app._payroll_run_build(p_run uuid, p_employee uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  r public.pay_runs%ROWTYPE;
  e public.employees%ROWTYPE;
  ms date;
  me date;
  v_typed jsonb;
  v_prof jsonb;
  v_terms jsonb;
  v_basis text;
  v_src text;
  v_inputs jsonb;
  v_time jsonb;
  v_warn jsonb := '[]';
  v_ot jsonb;
  v_full bigint;
  v_half bigint;
  v_minutes bigint;
  v_days bigint;
  v_rows bigint;
  v_hash text;
  v_moved bigint;
  v_paid numeric;
  v_list jsonb;
  item jsonb;
  rb public.pay_rubrics%ROWTYPE;
  k text;
  v_excl text;
  v_abs bigint;
  v_misfits text[];
  v_settings jsonb;
  v_hours numeric;
  v_partial boolean;
  v_prev_days numeric;      -- C9
  v_min_days numeric;       -- C9
  v_ytd jsonb;              -- C7
  v_later smallint;         -- C7
  v_later_regul boolean;    -- C7 (Fable review)
BEGIN
  PERFORM app._payroll_wall();
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT * INTO e FROM public.employees x WHERE x.company_id = c AND x.id = p_employee;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  ms := make_date(r.year, r.month, 1);
  me := (ms + interval '1 month' - interval '1 day')::date;
  SELECT x.typed INTO v_typed FROM public.pay_run_employees x
   WHERE x.company_id = c AND x.run_id = p_run AND x.employee_id = p_employee;
  v_typed := coalesce(v_typed, '{}'::jsonb);
  v_prof := app._payroll_profile(c, p_employee, ms);
  v_terms := nullif(v_prof -> 'terms', 'null'::jsonb);

  -- Left out, and why.
  v_excl := CASE
    WHEN e.hired_on > me THEN 'not_hired_yet'
    WHEN e.left_on < ms THEN 'left_before_month'
    WHEN NOT e.active AND e.left_on IS NULL THEN 'inactive'
    -- Piece work (tache) is out of v1 and has no pay terms: listed "hors paie".
    WHEN v_terms IS NULL AND (e.pay_basis = 'tache' OR e.worker_kind = 'tacheron') THEN 'piece_work'
    WHEN v_terms IS NULL THEN 'no_pay_terms' END;
  IF v_excl IS NOT NULL THEN
    -- Someone left out without terms (or made inactive) who still worked this month: validated roll-call days (net of
    -- reversals) or validated timesheet lines. Blocking until the person gets pay terms or RH acknowledges it.
    IF v_excl IN ('no_pay_terms', 'inactive') THEN
      SELECT coalesce(sum(CASE WHEN d.entry = 'reversal' THEN -1 ELSE 1 END * CASE d.state WHEN 'present' THEN 1.0 ELSE 0.5 END), 0)
        INTO v_paid
        FROM public.attendance_days d
        JOIN public.attendance_sheets s ON s.company_id = d.company_id AND s.id = d.sheet_id
       WHERE d.company_id = c AND d.employee_id = p_employee AND s.status = 'valide' AND d.state IN ('present', 'demi')
         AND d.work_date BETWEEN ms AND me;
      SELECT count(*) INTO v_rows FROM public.timesheet_lines l
       WHERE l.company_id = c AND l.employee_id = p_employee AND l.status = 'validated' AND l.work_date BETWEEN ms AND me;
      IF v_paid <> 0 OR v_rows > 0 THEN
        v_warn := jsonb_build_array(jsonb_build_object('code', 'excluded_has_time',
          'blocking', NOT coalesce((v_typed ->> 'excluded_time_ack')::boolean, false),
          'detail', jsonb_build_object('attendance_days', v_paid, 'timesheet_lines', v_rows)));
      END IF;
    END IF;
    RETURN jsonb_build_object('excluded_reason', v_excl, 'source', jsonb_build_object('profile', v_prof), 'warnings', v_warn);
  END IF;

  v_basis := v_terms ->> 'pay_basis';
  v_src := coalesce(v_typed ->> 'time_source_override', v_terms ->> 'time_source');
  v_inputs := jsonb_build_object(
    'period', jsonb_build_object('year', r.year, 'month', r.month),
    'pay_basis', v_basis,
    CASE v_basis WHEN 'mois' THEN 'base_monthly_centimes' WHEN 'jour' THEN 'day_rate_centimes' ELSE 'hourly_rate_centimes' END,
      (v_terms -> 'amount_centimes'),
    'cimr_member', coalesce((v_terms ->> 'cimr_member')::boolean, false),
    'dependents', coalesce((v_prof -> 'facts' ->> 'dependents')::int, 0));
  IF v_terms ->> 'seniority_start' IS NOT NULL THEN
    v_inputs := v_inputs || jsonb_build_object('seniority_start', v_terms ->> 'seniority_start');
  END IF;
  -- C7: the year to date from the posted payslips (stored totals, never recomputed), and the leaving month.
  SELECT jsonb_build_object(
           'months', count(DISTINCT p.month) FILTER (WHERE p.month < r.month),
           'gross_taxable_centimes', coalesce(sum((p.totals ->> 'gross_taxable_centimes')::bigint), 0)::bigint,
           'frais_pro_centimes', coalesce(sum((p.totals ->> 'frais_pro_centimes')::bigint), 0)::bigint,
           'net_taxable_centimes', coalesce(sum(p.net_taxable_centimes), 0)::bigint,
           -- Fable review: one annual family reduction per EARLIER month (the engine adds this month's once), never one
           -- per payslip: a complementary payslip of a month carries the same reduction again.
           'family_annual_sum_centimes', coalesce((
             SELECT sum(m.f) FROM (
               SELECT max((q.totals ->> 'family_reduction_annual_centimes')::numeric) AS f
                 FROM public.payslips q
                WHERE q.company_id = c AND q.employee_id = p_employee AND q.year = r.year AND q.status = 'valide'
                  AND q.month < r.month
                GROUP BY q.month) m), 0),
           'ir_centimes', coalesce(sum(p.ir_centimes), 0)::bigint,
           'days_declared', coalesce(sum(p.days_declared), 0)::bigint)
    INTO v_ytd
    FROM public.payslips p
   WHERE p.company_id = c AND p.employee_id = p_employee AND p.year = r.year AND p.status = 'valide'
     AND (p.month < r.month OR (p.month = r.month AND p.run_id <> p_run));
  v_inputs := v_inputs || jsonb_build_object('ytd', v_ytd);
  IF e.left_on BETWEEN ms AND me THEN
    v_inputs := v_inputs || jsonb_build_object('leaving', true);
  END IF;
  -- Fable review (lead decision): when that later payslip is a regularisation (December or the leaving month,
  -- totals.ir_regularisation = 1) the year is closed on it: blocking, its run must be reversed first.
  SELECT max(p.month), coalesce(bool_or(p.totals ->> 'ir_regularisation' = '1'), false) INTO v_later, v_later_regul
    FROM public.payslips p
   WHERE p.company_id = c AND p.employee_id = p_employee AND p.year = r.year AND p.status = 'valide' AND p.month > r.month;
  IF v_later IS NOT NULL THEN
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'ytd_later_month_posted', 'blocking', v_later_regul,
      'detail', v_later));
  END IF;
  IF nullif(v_prof -> 'facts', 'null'::jsonb) IS NULL THEN
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'pay_facts_missing', 'blocking', false));
  END IF;
  IF v_typed ? 'time_source_override' THEN
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'time_source_overridden', 'blocking', false,
      'detail', v_terms ->> 'time_source'));
  END IF;
  -- Typed values that no longer fit the person's terms (changed after the fill) are ignored: never silently.
  v_misfits := app._payroll_typed_misfits(v_typed, v_terms);
  IF cardinality(v_misfits) > 0 THEN
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'typed_input_ignored', 'blocking', true, 'detail', to_jsonb(v_misfits)));
  END IF;
  -- The month's monthly hours, as the engine reads them (company setting first, then the month's legal row; a month
  -- without legal rows stops the compute on parameter_missing before this is used).
  v_settings := app._payroll_settings_profile(c, ms);
  v_hours := coalesce((v_settings ->> 'monthly_hours')::numeric,
    (SELECT (p.value ->> 'hours')::numeric FROM public.legal_parameters p
      WHERE p.code = 'payroll.monthly_hours' AND daterange(p.valid_from, p.valid_to, '[]') @> ms));

  -- Paid days typed by RH (congé payé, jour férié payé; inside the salary of monthly staff).
  v_paid := coalesce((v_typed ->> 'paid_leave_days')::numeric, 0) + coalesce((v_typed ->> 'paid_holiday_days')::numeric, 0);
  -- E5: + worked_holiday_days (the majoration of a holiday worked; money only, for every pay basis).
  FOREACH k IN ARRAY ARRAY['paid_leave_days', 'paid_holiday_days', 'worked_holiday_days', 'absence_days'] LOOP
    IF v_typed ? k AND (k <> 'absence_days' OR v_basis = 'mois') THEN
      v_inputs := v_inputs || jsonb_build_object(k, v_typed -> k);
    END IF;
  END LOOP;
  v_ot := coalesce(v_typed -> 'overtime_minutes', '{}'::jsonb);

  -- Time, from the person's single source.
  IF v_src = 'manual' THEN
    IF v_basis = 'jour' THEN
      v_inputs := v_inputs || jsonb_build_object('full_days', coalesce(v_typed -> 'full_days', '0'), 'half_days', coalesce(v_typed -> 'half_days', '0'));
    ELSIF v_basis = 'heure' THEN
      v_inputs := v_inputs || jsonb_build_object('worked_minutes', coalesce(v_typed -> 'worked_minutes', '0'));
    END IF;
    IF v_typed ? 'days_declared' THEN
      v_inputs := v_inputs || jsonb_build_object('days_declared', v_typed -> 'days_declared');
    END IF;
    v_time := jsonb_build_object('kind', 'manual');
  ELSIF v_src = 'attendance' THEN
    -- app.attendance_month's counting rule (0801), every site of the company.
    SELECT coalesce(sum(k2.sign) FILTER (WHERE k2.state = 'present'), 0),
           coalesce(sum(k2.sign) FILTER (WHERE k2.state = 'demi'), 0),
           coalesce(sum(k2.sign * k2.overtime_minutes), 0),
           coalesce(sum(k2.sign) FILTER (WHERE k2.state = 'absent'), 0),
           count(*), md5(coalesce(string_agg(k2.id::text, ',' ORDER BY k2.id), ''))
      INTO v_full, v_half, v_minutes, v_abs, v_rows, v_hash
      FROM (SELECT d.id, CASE WHEN d.entry = 'reversal' THEN -1 ELSE 1 END AS sign, d.state, d.overtime_minutes
              FROM public.attendance_days d
              JOIN public.attendance_sheets s ON s.company_id = d.company_id AND s.id = d.sheet_id
             WHERE d.company_id = c AND d.employee_id = p_employee AND s.status = 'valide'
               AND d.work_date BETWEEN ms AND me) k2;
    IF EXISTS (SELECT 1 FROM public.attendance_days d
                 JOIN public.attendance_sheets s ON s.company_id = d.company_id AND s.id = d.sheet_id
                WHERE d.company_id = c AND d.employee_id = p_employee AND s.status <> 'valide'
                  AND d.work_date BETWEEN ms AND me) THEN
      v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'sheet_unvalidated', 'blocking', true));
    END IF;
    -- Roll-call overtime is all 'day' (25 %); RH moves minutes to the other buckets, taken from that total.
    v_moved := coalesce((v_ot ->> 'night')::bigint, 0) + coalesce((v_ot ->> 'rest_day')::bigint, 0) + coalesce((v_ot ->> 'rest_night')::bigint, 0);
    IF v_moved > v_minutes THEN
      v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'overtime_moved_exceeds', 'blocking', true));
      v_ot := (v_ot - 'day') || jsonb_build_object('day', 0);
    ELSE
      v_ot := (v_ot - 'day') || jsonb_build_object('day', v_minutes - v_moved);
    END IF;
    IF v_basis = 'jour' THEN
      v_inputs := v_inputs || jsonb_build_object('full_days', v_full, 'half_days', v_half);
    ELSIF v_basis = 'heure' THEN
      v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'time_source_unsupported', 'blocking', true));
    ELSIF v_abs > 0 THEN
      -- Monthly staff on Pointage: the roll call's absences are not read (unpaid absence is typed); say how many.
      v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'attendance_absences', 'blocking', false, 'detail', v_abs));
    END IF;
    v_time := jsonb_build_object('kind', 'attendance', 'rows', v_rows, 'hash', v_hash, 'full_days', v_full,
                                 'half_days', v_half, 'overtime_minutes', v_minutes);
  ELSE
    SELECT coalesce(sum(l.minutes), 0), count(DISTINCT l.work_date), count(*), md5(coalesce(string_agg(l.id::text, ',' ORDER BY l.id), ''))
      INTO v_minutes, v_days, v_rows, v_hash
      FROM public.timesheet_lines l
     WHERE l.company_id = c AND l.employee_id = p_employee AND l.status = 'validated' AND l.work_date BETWEEN ms AND me;
    IF v_basis <> 'mois' AND EXISTS (SELECT 1 FROM public.timesheet_lines l
                WHERE l.company_id = c AND l.employee_id = p_employee AND l.status <> 'validated'
                  AND l.work_date BETWEEN ms AND me) THEN
      v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'timesheet_unvalidated', 'blocking', true));
    END IF;
    IF v_basis = 'heure' THEN
      -- Overtime typed by RH is part of the validated minutes: paid once, in its bucket.
      SELECT coalesce(sum(x.value::bigint), 0) INTO v_moved FROM jsonb_each_text(v_ot) x;
      IF v_moved > v_minutes THEN
        v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'overtime_moved_exceeds', 'blocking', true));
        v_inputs := v_inputs || jsonb_build_object('worked_minutes', 0);
      ELSE
        v_inputs := v_inputs || jsonb_build_object('worked_minutes', v_minutes - v_moved);
      END IF;
      IF v_moved = 0 AND v_hours IS NOT NULL AND v_minutes > v_hours * 60 THEN
        v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'overtime_not_typed', 'blocking', false,
          'detail', v_minutes - v_hours * 60));
      END IF;
      -- D1/E4: the CNSS declared days are the engine's (normal hours × 26 / 191, + paid days, capped at 26), never
      -- the number of distinct dates (25 dates of 8 h are 200 h = 26 days, not 25).
    ELSIF v_basis = 'jour' THEN
      -- A timesheet line is minutes, not a day: a day worker on timesheets is typed (manual, with a reason) for the run.
      v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'time_source_unsupported', 'blocking', true));
    ELSE
      v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'time_source_ignored', 'blocking', false));
    END IF;
    v_time := CASE WHEN v_basis = 'mois' THEN jsonb_build_object('kind', 'timesheets')
                   ELSE jsonb_build_object('kind', 'timesheets', 'rows', v_rows, 'hash', v_hash, 'minutes', v_minutes, 'days', v_days) END;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_each(v_ot) x WHERE x.value <> '0'::jsonb) THEN
    v_inputs := v_inputs || jsonb_build_object('overtime_minutes',
      (SELECT jsonb_object_agg(x.key, x.value) FROM jsonb_each(v_ot) x WHERE x.value <> '0'::jsonb));
  END IF;

  -- Variables and refunds: the flags come from the company's rubric, never from what was typed.
  FOREACH k IN ARRAY ARRAY['variables', 'refunds'] LOOP
    v_list := '[]';
    FOR item IN SELECT x FROM jsonb_array_elements(coalesce(v_typed -> k, '[]'::jsonb)) x LOOP
      SELECT * INTO rb FROM public.pay_rubrics x WHERE x.company_id = c AND x.code = item ->> 'rubric';
      IF NOT FOUND OR NOT rb.active OR rb.kind <> (CASE k WHEN 'variables' THEN 'gain' ELSE 'refund' END)
         OR NOT app._payroll_typed_rubric_allowed(rb.code) THEN
        v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'rubric_unusable', 'blocking', true, 'detail', item ->> 'rubric'));
      ELSIF k = 'variables' THEN
        v_list := v_list || jsonb_build_array(jsonb_build_object('rubric', rb.code, 'amount_centimes', item -> 'amount_centimes',
          'in_cnss_base', rb.in_cnss_base, 'in_ir_base', rb.in_ir_base, 'in_seniority_base', rb.in_seniority_base,
          'in_overtime_base', rb.in_overtime_base));  -- D6
      ELSE
        v_list := v_list || jsonb_build_array(jsonb_build_object('rubric', rb.code, 'amount_centimes', item -> 'amount_centimes'));
      END IF;
    END LOOP;
    IF jsonb_array_length(v_list) > 0 THEN
      v_inputs := v_inputs || jsonb_build_object(k, v_list);
    END IF;
  END LOOP;
  IF jsonb_array_length(coalesce(v_typed -> 'advances', '[]'::jsonb)) > 0 THEN
    v_inputs := v_inputs || jsonb_build_object('advances', v_typed -> 'advances');
  END IF;

  -- Person checks (§2.2, §3.4).
  IF e.cnss_number IS NULL THEN
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'no_cnss_number',
      'blocking', NOT coalesce((v_typed ->> 'cnss_missing_ack')::boolean, false)));
  END IF;
  -- Monthly staff who join after the 1st or leave before the last day would get a whole month: blocking until RH
  -- types the unpaid days and acknowledges (partial_month_ack). Day and hourly staff are paid for their time anyway.
  v_partial := v_basis = 'mois' AND NOT coalesce((v_typed ->> 'partial_month_ack')::boolean, false);
  IF e.hired_on BETWEEN ms AND me THEN
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'entered_in_month', 'blocking', v_partial AND e.hired_on > ms));
  END IF;
  IF e.left_on BETWEEN ms AND me THEN
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'left_in_month', 'blocking', v_partial AND e.left_on < me));
  END IF;
  -- C9 (art. 219): a day / hourly worker is paid a public holiday not worked when he worked the day before it OR at least
  -- 13 days in the previous month. The run has no holiday dates (paid_holiday_days is a count), so the day-before part
  -- cannot be checked: when paid holiday days are typed and the person's dated source (validated roll call, validated
  -- timesheets) shows fewer days last month than the threshold, a non-blocking hint asks RH to check. Typed (manual)
  -- time has no dates: no hint.
  IF coalesce((v_typed ->> 'paid_holiday_days')::numeric, 0) > 0 AND v_basis IN ('jour', 'heure')
     AND v_src IN ('attendance', 'timesheets') THEN
    SELECT (p.value ->> 'previous_month_min_days')::numeric INTO v_min_days FROM public.legal_parameters p
     WHERE p.code = 'payroll.public_holidays' AND daterange(p.valid_from, p.valid_to, '[]') @> ms;
    IF v_min_days IS NOT NULL THEN
      IF v_src = 'attendance' THEN
        SELECT coalesce(sum(CASE WHEN d.entry = 'reversal' THEN -1 ELSE 1 END * CASE d.state WHEN 'present' THEN 1.0 ELSE 0.5 END), 0)
          INTO v_prev_days
          FROM public.attendance_days d
          JOIN public.attendance_sheets s ON s.company_id = d.company_id AND s.id = d.sheet_id
         WHERE d.company_id = c AND d.employee_id = p_employee AND s.status = 'valide' AND d.state IN ('present', 'demi')
           AND d.work_date BETWEEN (ms - interval '1 month')::date AND ms - 1;
      ELSE
        SELECT count(DISTINCT l.work_date) INTO v_prev_days FROM public.timesheet_lines l
         WHERE l.company_id = c AND l.employee_id = p_employee AND l.status = 'validated'
           AND l.work_date BETWEEN (ms - interval '1 month')::date AND ms - 1;
      END IF;
      IF v_prev_days < v_min_days THEN
        v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'holiday_pay_eligibility', 'blocking', false,
          'detail', jsonb_build_object('previous_month_days', v_prev_days, 'minimum_days', v_min_days)));
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object('excluded_reason', NULL, 'inputs', v_inputs,
    'source', jsonb_build_object('profile', v_prof, 'time', v_time), 'warnings', v_warn);
END $$;

ALTER FUNCTION app._payroll_compute(jsonb, jsonb) OWNER TO app_owner;
ALTER FUNCTION app._payroll_run_build(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_compute(jsonb, jsonb), app._payroll_run_build(uuid, uuid) FROM PUBLIC, app_user;

-- ---------------------------------------------------------------------------------------------
-- Fable review of #236: post and reverse under one company-and-year lock; no reversal under a later regularisation
-- ---------------------------------------------------------------------------------------------
-- Restated from 0960_payroll_post.sql:427 (changes marked C7).
CREATE OR REPLACE FUNCTION app.payroll_run_post_once(p_event uuid, p_run uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'pay_run_post';
  h text;
  v uuid;
  r public.pay_runs%ROWTYPE;
  v_set public.ledger_settings;
  v_date date;
  v_run_no integer;
  v_no integer;
  v_slip uuid;
  v_lines jsonb;
  v_bad text;
  v_entry uuid;
  v_label text;
  v_pstatus text;
  v_ystatus text;
  pe record;
  t jsonb;
  v_year integer;  -- C7
BEGIN
  PERFORM app._payroll_guard('payroll.post');
  IF NOT app._ledger_pay_run_wired() THEN
    RAISE EXCEPTION 'invalid_event' USING DETAIL = 'ledger_upgrade_pending';
  END IF;
  IF p_run IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_run)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;

  -- C7 (Fable review): one posting or reversal at a time per company and year, before the run lock and the freshness
  -- check: the year to date a run was computed on cannot change under it (a posting that waited finds its preview stale).
  SELECT x.year INTO v_year FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run;
  IF FOUND THEN
    PERFORM pg_advisory_xact_lock(hashtext('payroll_year:' || c::text), v_year);
  END IF;

  -- 1. The month's run lock.
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF r.status IN ('valide', 'annule') THEN
    RAISE EXCEPTION 'already_decided';
  ELSIF r.status <> 'verifie' THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;

  -- 2. Under the lock: the checked preview is still exactly what a compute would write, and nothing blocks.
  IF NOT app._payroll_run_fresh(p_run) THEN
    RAISE EXCEPTION 'stale';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(app._payroll_run_warnings(p_run, true)) w WHERE (w ->> 'blocking')::boolean) THEN
    RAISE EXCEPTION 'run_blocked';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.pay_run_employees pe2
                  WHERE pe2.company_id = c AND pe2.run_id = p_run AND pe2.excluded_reason IS NULL) THEN
    RAISE EXCEPTION 'run_empty';
  END IF;
  -- Advances taken back need C8 (the advances themselves, their balance, the 3431 check): refused until then.
  IF EXISTS (SELECT 1 FROM public.pay_run_employees pe2
              WHERE pe2.company_id = c AND pe2.run_id = p_run
                AND (jsonb_array_length(coalesce(pe2.typed -> 'advances', '[]'::jsonb)) > 0
                     OR jsonb_array_length(coalesce(pe2.inputs -> 'advances', '[]'::jsonb)) > 0
                     OR coalesce((pe2.result -> 'totals' ->> 'advances_centimes')::bigint, 0) <> 0)) THEN
    RAISE EXCEPTION 'advances_unsupported';
  END IF;
  -- Every line of the preview names a rubric of the company (labels and ledger key come from it).
  SELECT l ->> 'rubric' INTO v_bad
    FROM public.pay_run_employees pe2
    CROSS JOIN LATERAL jsonb_array_elements(pe2.result -> 'lines') l
   WHERE pe2.company_id = c AND pe2.run_id = p_run AND pe2.excluded_reason IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.pay_rubrics rb WHERE rb.company_id = c AND rb.code = l ->> 'rubric')
   LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'rule_missing' USING DETAIL = v_bad;
  END IF;

  -- The entry date; a month before the books start is closed to postings (live or paused).
  v_date := (make_date(r.year, r.month, 1) + interval '1 month' - interval '1 day')::date;
  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = c FOR SHARE;
  IF v_set.books_start IS NOT NULL AND v_date < v_set.books_start THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  -- A locked month or a closed year refuses too, live AND paused (Fable C6 review): a paused posting into a locked
  -- month would wait in ledger_pay_run_events and make every resume fail on period_locked.
  SELECT p.status, y.status INTO v_pstatus, v_ystatus
    FROM public.fiscal_periods p JOIN public.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
   WHERE p.company_id = c AND v_date BETWEEN p.start_date AND p.end_date;
  IF v_ystatus = 'closed' THEN
    RAISE EXCEPTION 'year_closed';
  ELSIF v_pstatus IS NOT NULL AND v_pstatus <> 'open' THEN
    RAISE EXCEPTION 'period_locked';
  END IF;

  -- 3-4. Numbers, then the payslips from the stored preview (ordered by name, so the book reads in order).
  v_run_no := app.next_document_number(c, 'pay_run', r.year);
  FOR pe IN SELECT y.employee_id, y.inputs, y.source, y.result, y.params_snapshot
              FROM public.pay_run_employees y
              JOIN public.employees e ON e.company_id = y.company_id AND e.id = y.employee_id
             WHERE y.company_id = c AND y.run_id = p_run AND y.excluded_reason IS NULL
             ORDER BY lower(e.display_name), y.employee_id LOOP
    t := pe.result -> 'totals';
    v_no := app.next_document_number(c, 'payslip', r.year);
    INSERT INTO public.payslips (company_id, run_id, employee_id, year, month, number, display_number, pay_basis, pay_method,
                                 dependents, days_declared, totals, gross_centimes, cnss_base_centimes, net_taxable_centimes,
                                 ir_centimes, net_centimes, net_to_pay_centimes, employer_total_centimes, ir_annual_base_centimes,
                                 ir_annual_before_family_centimes, ir_annual_centimes, choices, params_snapshot)
    VALUES (c, p_run, pe.employee_id, r.year, r.month, v_no,
            'BP-' || r.year::text || '-' || lpad(v_no::text, greatest(4, length(v_no::text)), '0'),
            pe.inputs ->> 'pay_basis', pe.source -> 'profile' -> 'facts' ->> 'pay_method',
            coalesce((pe.inputs ->> 'dependents')::int, 0), (t ->> 'days_declared')::numeric::int, t,
            (t ->> 'gross_centimes')::bigint, (t ->> 'cnss_base_centimes')::bigint, (t ->> 'net_taxable_centimes')::bigint,
            (t ->> 'ir_centimes')::bigint, (t ->> 'net_centimes')::bigint, (t ->> 'net_to_pay_centimes')::bigint,
            (t ->> 'employer_total_centimes')::bigint, (t ->> 'ir_annual_base_centimes')::numeric,
            (t ->> 'ir_annual_before_family_centimes')::numeric, (t ->> 'ir_annual_centimes')::numeric,
            coalesce(pe.params_snapshot -> 'choices', '{}'::jsonb), pe.params_snapshot)
    RETURNING id INTO v_slip;
    INSERT INTO public.payslip_lines (company_id, payslip_id, position, rubric_code, kind, label_fr, label_ar, ledger_key, quantity,
                                      unit, base_centimes, rate_bp, gain_centimes, deduction_centimes, employer_centimes, ref)
    SELECT c, v_slip, (l ->> 'position')::smallint, l ->> 'rubric', l ->> 'kind', rb.label_fr, rb.label_ar, rb.ledger_key,
           (l ->> 'quantity')::numeric, l ->> 'unit', (l ->> 'base_centimes')::bigint, (l ->> 'rate_bp')::numeric,
           (l ->> 'gain_centimes')::bigint, (l ->> 'deduction_centimes')::bigint, (l ->> 'employer_centimes')::bigint, l ->> 'ref'
      FROM jsonb_array_elements(pe.result -> 'lines') l
      JOIN public.pay_rubrics rb ON rb.company_id = c AND rb.code = l ->> 'rubric';
  END LOOP;

  -- 5. The aggregated entry: kept on the ledger side, written now when the ledger is live (else at the replay).
  v_lines := app._payroll_run_ledger_lines(p_run);
  v_label := 'Paie ' || lpad(r.month::text, 2, '0') || '/' || r.year::text || ' PAIE-' || r.year::text || '-'
             || lpad(v_run_no::text, greatest(4, length(v_run_no::text)), '0');
  INSERT INTO public.ledger_pay_run_events (company_id, run_id, event, event_date, label, lines, total_centimes)
  VALUES (c, p_run, 'post', v_date, v_label, v_lines,
          (SELECT coalesce(sum((x ->> 'debit')::bigint), 0) FROM jsonb_array_elements(v_lines) x));
  IF coalesce(v_set.live, false) THEN
    v_entry := app._ledger_from_pay_run(p_run, 'post');
  END IF;

  UPDATE public.pay_runs x
     SET status = 'valide', number = 'PAIE-' || r.year::text || '-' || lpad(v_run_no::text, greatest(4, length(v_run_no::text)), '0'),
         posted_by = app.current_user_id(), posted_at = now(), ledger_entry_id = v_entry, updated_at = now()
   WHERE x.company_id = c AND x.id = p_run;
  RETURN app._event_end(p_event, k, h, p_run);
END $$;

-- Restated from 0960_payroll_post.sql:578 (changes marked C7).
CREATE OR REPLACE FUNCTION app.payroll_run_reverse_once(p_event uuid, p_run uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'pay_run_reverse';
  h text;
  v uuid;
  r public.pay_runs%ROWTYPE;
  v_reason text := btrim(p_reason);
  v_set public.ledger_settings;
  v_post public.ledger_pay_run_events;
  v_pstatus text;
  v_ystatus text;
  v_before boolean;
  v_year integer;  -- C7
BEGIN
  PERFORM app._payroll_guard('payroll.post');
  IF NOT app.is_owner() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  IF NOT app._ledger_pay_run_wired() THEN
    RAISE EXCEPTION 'invalid_event' USING DETAIL = 'ledger_upgrade_pending';
  END IF;
  IF p_run IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF v_reason IS NULL OR v_reason = '' THEN
    RAISE EXCEPTION 'reason_required';
  END IF;
  IF char_length(v_reason) > 300 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_run, v_reason)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  -- C7 (Fable review): the same company-and-year lock as the posting, before the run lock.
  SELECT x.year INTO v_year FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run;
  IF FOUND THEN
    PERFORM pg_advisory_xact_lock(hashtext('payroll_year:' || c::text), v_year);
  END IF;
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF r.status = 'annule' THEN
    RAISE EXCEPTION 'already_decided';
  ELSIF r.status <> 'valide' THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  -- C7 (Fable review): a later month's regularisation payslip (December or a leaving month) of one of this run's
  -- people closed the year on these payslips: reverse that later run first.
  IF EXISTS (SELECT 1 FROM public.payslips m
               JOIN public.payslips l ON l.company_id = m.company_id AND l.employee_id = m.employee_id
              WHERE m.company_id = c AND m.run_id = p_run AND l.year = r.year AND l.month > r.month AND l.status = 'valide'
                AND l.totals ->> 'ir_regularisation' = '1') THEN
    RAISE EXCEPTION 'later_regularisation_posted';
  END IF;
  SELECT * INTO v_post FROM public.ledger_pay_run_events x WHERE x.company_id = c AND x.run_id = p_run AND x.event = 'post';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;

  -- The ledger month must be open (live or paused: never a locked month or a closed year). A run dated before the
  -- books start was posted before the ledger existed: its post event was carried in as before_start (no entry), so
  -- its reversal is the payroll side only with the same skip (Fable C6 review), never period_locked.
  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = c FOR SHARE;
  v_before := v_set.books_start IS NOT NULL AND v_post.event_date < v_set.books_start
              AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                               WHERE ev.company_id = c AND ev.source_type = 'pay_run' AND ev.source_id = p_run
                                 AND ev.source_event = 'post' AND ev.entry_id IS NOT NULL);
  -- A post that has an entry in a month now before the books start: the books cannot take its mirror.
  IF v_set.books_start IS NOT NULL AND v_post.event_date < v_set.books_start AND NOT v_before THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT p.status, y.status INTO v_pstatus, v_ystatus
    FROM public.fiscal_periods p JOIN public.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
   WHERE p.company_id = c AND v_post.event_date BETWEEN p.start_date AND p.end_date;
  IF v_before THEN
    NULL;
  ELSIF v_ystatus = 'closed' THEN
    RAISE EXCEPTION 'year_closed';
  ELSIF v_pstatus IS NOT NULL AND v_pstatus <> 'open' THEN
    RAISE EXCEPTION 'period_locked';
  END IF;

  UPDATE public.payslips p SET status = 'annule', cancelled_at = now()
   WHERE p.company_id = c AND p.run_id = p_run AND p.status = 'valide';
  INSERT INTO public.ledger_pay_run_events (company_id, run_id, event, event_date, label, lines, total_centimes)
  VALUES (c, p_run, 'reverse', v_post.event_date, left('Annulation ' || v_post.label, 200),
          (SELECT jsonb_agg(jsonb_build_object('key', x ->> 'key', 'debit', (x ->> 'credit')::bigint, 'credit', (x ->> 'debit')::bigint) ORDER BY n)
             FROM jsonb_array_elements(v_post.lines) WITH ORDINALITY AS l (x, n)),
          v_post.total_centimes);
  IF v_before THEN
    PERFORM app._ledger_skip(c, 'pay_run', p_run, 'reverse', 'before_start');
  ELSIF coalesce(v_set.live, false) THEN
    PERFORM app._ledger_from_pay_run(p_run, 'reverse');
  END IF;
  UPDATE public.pay_runs x
     SET status = 'annule', reversed_by = app.current_user_id(), reversed_at = now(), reverse_reason = v_reason, updated_at = now()
   WHERE x.company_id = c AND x.id = p_run;
  RETURN app._event_end(p_event, k, h, p_run);
END $$;

ALTER FUNCTION app.payroll_run_post_once(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.payroll_run_reverse_once(uuid, uuid, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_run_post_once(uuid, uuid), app.payroll_run_reverse_once(uuid, uuid, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.payroll_run_post_once(uuid, uuid), app.payroll_run_reverse_once(uuid, uuid, text) TO app_user;

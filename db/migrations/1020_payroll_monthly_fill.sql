-- Payroll W4-3: the monthly fill (docs/reviews/accountant-research-impacts-2026-11-30.md §2 C8/E3, C12/E1, E2, D1/E4).
-- MONEY. Everything here is in the run fill: the engine (app._payroll_compute, last restated in 0974) is NOT touched;
-- what changes is what the run gives it.
--   C8/E3   Partial month. Monthly staff who join or leave during the month are paid base × min(26, working days)
--           / 26 (working days = Monday to Saturday of the contract inside the month; Sunday is the weekly rest), never
--           losing more days than they missed (Fable review, lead decision): the days taken off are
--           least(26 − min(26, working days), missed days), missed days = the Monday-Saturday days of the month outside
--           the contract. No missed day = no proration (hired Monday 2 November 2026 or 2 February 2026, whose 1st is a
--           Sunday: whole month). The run adds those days to the unpaid absence the engine receives: the engine's
--           absence line (base × days / absence divisor) and its declared days (26 − absence) do the rest. Unpaid
--           absence typed by RH stays on 26 days (the engine's divisor, 26 by default); typed absence AND a proration
--           in the same month block ('partial_month_and_absence', detail prorated / typed / total) until RH confirms
--           with partial_month_ack that the typed days are the whole deduction. A company that set another absence
--           divisor gets a blocking 'partial_month_divisor' (RH counts that month by hand). partial_month_ack keeps the
--           0957 way (RH typed the unpaid days, no proration). entered_in_month / left_in_month no longer block. Declared
--           days typed by RH for a prorated person win, with a notice ('declared_days_override', detail typed /
--           computed). What the proration used is in source.partial_month (from, to, working_days, missed_days,
--           paid_days, month_days, absence_days).
--   E2      Daily presence: RH's switch (typed time_mode = 'daily_presence') for a day worker on timesheets, who was
--           refused before (time_source_unsupported, still the answer without the switch). One validated date = one
--           day: full when its validated minutes are above half a working day (hours_per_day), a half day when they are
--           at most half (exactly half = a half day); a date without validated minutes counts nothing (a timesheet line
--           has 1 minute at least). Minutes above a working day are overtime in the 'day' bucket (RH may move them to
--           night / rest buckets).
--   C12/E1  CNSS declared days: two half days = one day (an odd half per declared_half_days: UP by default, the 0951
--           seed; at most half a day over-declared, no money effect: pay counts the half day as a half), or hours
--           × 26 / 191 for hourly staff (engine, 0968), capped at 26: the run caps the day workers' count and RH's typed
--           figure (non-blocking 'declared_days_capped', detail = the figure before the cap).
--   D1/E4   unchanged (engine 0968 + run 0970): hourly staff's declared days = normal hours × 26 / 191, capped at 26.
-- Restated (copied from the migration applied last that defines each; no payroll function is reordered by
-- db/src/migrate.ts; changes marked W4-3):
--   app._payroll_typed_check(jsonb)        0974:226  + time_mode
--   app._payroll_typed_misfits(jsonb,jsonb) 0957:264  + time_mode only for a day worker on timesheets; no typed 'day'
--                                                       overtime under it
--   app._payroll_run_build(uuid,uuid)      0974:1269 C8/E3 proration, E2 daily presence, C12/E1 cap (0973's year to
--                                                       date untouched: a prorated month is an ordinary posted month);
--                                                       for W4-2 (#252): terms.cnss_subject = false is passed to the
--                                                       engine and that person never gets no_cnss_number

-- Restated from 0974_payroll_cimr_exempt_insurance.sql:226 (W4-3 E2: + time_mode).
CREATE OR REPLACE FUNCTION app._payroll_typed_check(p_typed jsonb) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k text;
  v jsonb;
  n numeric;
  item jsonb;
  rb public.pay_rubrics%ROWTYPE;
BEGIN
  PERFORM app._payroll_wall();
  IF p_typed IS NULL OR jsonb_typeof(p_typed) <> 'object' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  FOR k, v IN SELECT * FROM jsonb_each(p_typed) LOOP
    CASE
      WHEN k = 'time_source_override' THEN
        IF v <> '"manual"'::jsonb THEN RAISE EXCEPTION 'invalid_input'; END IF;
      WHEN k = 'time_mode' THEN  -- E2: a day worker's validated timesheets read as daily presence
        IF v <> '"daily_presence"'::jsonb THEN RAISE EXCEPTION 'invalid_input'; END IF;
      WHEN k = 'override_reason' THEN
        IF jsonb_typeof(v) <> 'string' OR btrim(v #>> '{}') = '' OR char_length(v #>> '{}') > 300 THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
      WHEN k IN ('cnss_missing_ack', 'excluded_time_ack', 'partial_month_ack') THEN
        IF jsonb_typeof(v) <> 'boolean' THEN RAISE EXCEPTION 'invalid_input'; END IF;
      WHEN k IN ('full_days', 'half_days', 'worked_minutes', 'days_declared') THEN
        IF jsonb_typeof(v) <> 'number' THEN RAISE EXCEPTION 'invalid_input'; END IF;
        n := (v #>> '{}')::numeric;
        IF n < 0 OR n <> trunc(n) OR n > (CASE k WHEN 'full_days' THEN 31 WHEN 'half_days' THEN 62
                                                 WHEN 'days_declared' THEN 31 ELSE 44640 END) THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
      WHEN k IN ('absence_days', 'paid_leave_days', 'paid_holiday_days', 'worked_holiday_days') THEN  -- E5: + worked_holiday_days
        IF jsonb_typeof(v) <> 'number' THEN RAISE EXCEPTION 'invalid_input'; END IF;
        n := (v #>> '{}')::numeric;
        IF n < 0 OR n > 31 OR n * 2 <> trunc(n * 2) THEN RAISE EXCEPTION 'invalid_input'; END IF;
      WHEN k = 'overtime_minutes' THEN
        IF jsonb_typeof(v) <> 'object' THEN RAISE EXCEPTION 'invalid_input'; END IF;
        FOR item IN SELECT jsonb_build_object('k', e.key, 'v', e.value) FROM jsonb_each(v) e LOOP
          IF item ->> 'k' NOT IN ('day', 'night', 'rest_day', 'rest_night') OR jsonb_typeof(item -> 'v') <> 'number'
             OR (item ->> 'v')::numeric < 0 OR (item ->> 'v')::numeric > 44640
             OR (item ->> 'v')::numeric <> trunc((item ->> 'v')::numeric) THEN
            RAISE EXCEPTION 'invalid_input';
          END IF;
        END LOOP;
      WHEN k IN ('variables', 'refunds', 'deductions') THEN  -- D2: + deductions (health insurance shares)
        IF jsonb_typeof(v) <> 'array' OR jsonb_array_length(v) > 50 THEN RAISE EXCEPTION 'invalid_input'; END IF;
        FOR item IN SELECT e FROM jsonb_array_elements(v) e LOOP
          IF jsonb_typeof(item) <> 'object' OR (SELECT count(*) FROM jsonb_object_keys(item)) <> 2
             OR jsonb_typeof(item -> 'rubric') IS DISTINCT FROM 'string'
             OR jsonb_typeof(item -> 'amount_centimes') IS DISTINCT FROM 'number'
             OR (item ->> 'amount_centimes')::numeric <> trunc((item ->> 'amount_centimes')::numeric)
             OR (item ->> 'amount_centimes')::numeric NOT BETWEEN 1 AND 100000000 THEN
            RAISE EXCEPTION 'invalid_input';
          END IF;
          IF NOT app._payroll_typed_rubric_allowed(item ->> 'rubric') THEN
            RAISE EXCEPTION 'rubric_reserved';
          END IF;
          SELECT * INTO rb FROM public.pay_rubrics x WHERE x.company_id = c AND x.code = item ->> 'rubric';
          IF NOT FOUND THEN
            RAISE EXCEPTION 'not_found';
          END IF;
          IF NOT rb.active OR rb.kind <> (CASE k WHEN 'variables' THEN 'gain' WHEN 'deductions' THEN 'deduction' ELSE 'refund' END)
             OR (k = 'deductions' AND rb.behaviour IS DISTINCT FROM 'health_insurance') THEN
            RAISE EXCEPTION 'invalid_input';
          END IF;
        END LOOP;
      WHEN k = 'advances' THEN
        IF jsonb_typeof(v) <> 'array' OR jsonb_array_length(v) > 20 THEN RAISE EXCEPTION 'invalid_input'; END IF;
        FOR item IN SELECT e FROM jsonb_array_elements(v) e LOOP
          IF jsonb_typeof(item) <> 'object' OR (SELECT count(*) FROM jsonb_object_keys(item)) <> 2
             OR jsonb_typeof(item -> 'ref') IS DISTINCT FROM 'string'
             OR btrim(item ->> 'ref') = '' OR char_length(item ->> 'ref') > 60
             OR jsonb_typeof(item -> 'amount_centimes') IS DISTINCT FROM 'number'
             OR (item ->> 'amount_centimes')::numeric <> trunc((item ->> 'amount_centimes')::numeric)
             OR (item ->> 'amount_centimes')::numeric NOT BETWEEN 1 AND 100000000 THEN
            RAISE EXCEPTION 'invalid_input';
          END IF;
        END LOOP;
      ELSE
        RAISE EXCEPTION 'invalid_input';
    END CASE;
  END LOOP;
  -- A switch to manual time always says why (logged in the row's audit), and a reason needs the switch.
  IF (p_typed ? 'time_source_override') <> (p_typed ? 'override_reason') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
END $$;
ALTER FUNCTION app._payroll_typed_check(jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_typed_check(jsonb) FROM PUBLIC, app_user;

-- Restated from 0957_pay_run_functions.sql:264 (W4-3 E2: time_mode).
CREATE OR REPLACE FUNCTION app._payroll_typed_misfits(p_typed jsonb, p_terms jsonb) RETURNS text[]
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  v_src text;
  v_basis text;
  v text[] := ARRAY[]::text[];
BEGIN
  PERFORM app._payroll_wall();
  p_typed := coalesce(p_typed, '{}'::jsonb);
  IF p_terms IS NULL OR p_terms = 'null'::jsonb THEN
    SELECT coalesce(array_agg(x.k ORDER BY x.k), ARRAY[]::text[]) INTO v FROM jsonb_object_keys(p_typed) AS x(k)
     WHERE x.k NOT IN ('cnss_missing_ack', 'excluded_time_ack', 'partial_month_ack');
    RETURN v;
  END IF;
  v_src := coalesce(p_typed ->> 'time_source_override', p_terms ->> 'time_source');
  v_basis := p_terms ->> 'pay_basis';
  IF (p_typed ? 'full_days' OR p_typed ? 'half_days') AND NOT (v_src = 'manual' AND v_basis = 'jour') THEN
    v := v || ARRAY['full_days'];
  END IF;
  IF p_typed ? 'worked_minutes' AND NOT (v_src = 'manual' AND v_basis = 'heure') THEN
    v := v || ARRAY['worked_minutes'];
  END IF;
  IF p_typed ? 'days_declared' AND v_src <> 'manual' THEN
    v := v || ARRAY['days_declared'];
  END IF;
  IF p_typed ? 'absence_days' AND v_basis <> 'mois' THEN
    v := v || ARRAY['absence_days'];
  END IF;
  IF v_src = 'attendance' AND coalesce(p_typed -> 'overtime_minutes', '{}'::jsonb) ? 'day' THEN
    v := v || ARRAY['overtime_minutes.day'];
  END IF;
  -- E2: daily presence reads a day worker's validated timesheets: never with typed time nor another pay basis. Its
  -- 'day' overtime bucket is the time above a working day (like the roll-call total): never typed.
  IF p_typed ? 'time_mode' AND NOT (v_src = 'timesheets' AND v_basis = 'jour') THEN
    v := v || ARRAY['time_mode'];
  ELSIF p_typed ? 'time_mode' AND coalesce(p_typed -> 'overtime_minutes', '{}'::jsonb) ? 'day' THEN
    v := v || ARRAY['overtime_minutes.day'];
  END IF;
  RETURN v;
END $$;
ALTER FUNCTION app._payroll_typed_misfits(jsonb, jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_typed_misfits(jsonb, jsonb) FROM PUBLIC, app_user;

-- Restated from 0974_payroll_cimr_exempt_insurance.sql:1269 (its D1, D2, D4, D6, E5, C7, C9 marks kept; this
-- migration's changes marked W4-3).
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
  v_month_days numeric;     -- W4-3: the CNSS month (payroll.declared_days_warning.monthly_days, 26)
  v_divisor numeric;        -- W4-3: the absence divisor the engine uses (26 by default)
  v_day_minutes numeric;    -- W4-3 E2: one working day (hours_per_day × 60)
  v_half_rule text;         -- W4-3 C12/E1: an odd half declared day, up (default) or down
  v_from date;              -- W4-3 C8/E3: first and last contract day inside the month
  v_to date;
  v_work bigint;            -- W4-3 C8/E3: Monday-Saturday contract days of the month
  v_part numeric;           -- W4-3 C8/E3: days of the month outside the contract, paid as absence
  v_part_info jsonb;        -- W4-3: what the proration used, shown to RH (source.partial_month)
  v_dp_ot bigint;           -- W4-3 E2: minutes above a working day
  v_raw numeric;            -- W4-3 C12/E1: declared days before the cap
  v_missed bigint;          -- W4-3 C8/E3 (Fable review): Monday-Saturday days of the month outside the contract
  v_typed_abs numeric;      -- W4-3 C8/E3 (Fable review): unpaid absence typed by RH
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
  -- W4-3 for W4-2 (#252, C23): a person not subject to CNSS (the gérant's "assujetti CNSS" switch in the pay terms)
  -- says so to the engine. Absent before #252: nothing changes.
  IF v_terms -> 'cnss_subject' = 'false'::jsonb THEN
    v_inputs := v_inputs || jsonb_build_object('cnss_subject', false);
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
  -- W4-3: the month's day rules, as the engine reads them (_payroll_setting: the company setting first, then the
  -- month's payroll.calculation_defaults row), and the CNSS month (payroll.declared_days_warning, 26 days). NULL when
  -- the month has no legal row: nothing below uses them then, and the compute stops on parameter_missing.
  v_divisor := coalesce((v_settings ->> 'absence_divisor_days')::numeric,
    (SELECT (p.value ->> 'absence_divisor_days')::numeric FROM public.legal_parameters p
      WHERE p.code = 'payroll.calculation_defaults' AND daterange(p.valid_from, p.valid_to, '[]') @> ms));
  v_day_minutes := round(coalesce((v_settings ->> 'hours_per_day')::numeric,
    (SELECT (p.value ->> 'hours_per_day')::numeric FROM public.legal_parameters p
      WHERE p.code = 'payroll.calculation_defaults' AND daterange(p.valid_from, p.valid_to, '[]') @> ms)) * 60);
  v_half_rule := coalesce(v_settings ->> 'declared_half_days',
    (SELECT p.value ->> 'declared_half_days' FROM public.legal_parameters p
      WHERE p.code = 'payroll.calculation_defaults' AND daterange(p.valid_from, p.valid_to, '[]') @> ms));
  v_month_days := (SELECT (p.value ->> 'monthly_days')::numeric FROM public.legal_parameters p
      WHERE p.code = 'payroll.declared_days_warning' AND daterange(p.valid_from, p.valid_to, '[]') @> ms);

  -- Paid days typed by RH (congé payé, jour férié payé; inside the salary of monthly staff).
  v_paid := coalesce((v_typed ->> 'paid_leave_days')::numeric, 0) + coalesce((v_typed ->> 'paid_holiday_days')::numeric, 0);
  -- E5: + worked_holiday_days (the majoration of a holiday worked; money only, for every pay basis).
  FOREACH k IN ARRAY ARRAY['paid_leave_days', 'paid_holiday_days', 'worked_holiday_days', 'absence_days'] LOOP
    IF v_typed ? k AND (k <> 'absence_days' OR v_basis = 'mois') THEN
      v_inputs := v_inputs || jsonb_build_object(k, v_typed -> k);
    END IF;
  END LOOP;
  v_ot := coalesce(v_typed -> 'overtime_minutes', '{}'::jsonb);

  -- W4-3 C8/E3: monthly staff who join or leave during the month are paid min(26, working days) / 26 of the month. The
  -- days of the month outside the contract reach the engine as unpaid absence, 26 − min(26, working days), added to
  -- the absence RH typed: the engine's absence line (base × days / 26) and its declared days (26 − absence) then give
  -- base × (min(26, working days) − typed absence) / 26 and as many declared days, with no change to the engine.
  -- Working days = Monday to Saturday from the first to the last contract day inside the month (Sunday is the weekly
  -- rest; a public holiday is a paid day of monthly staff, so it counts). The 26 is the CNSS month; when the company
  -- set another absence divisor the engine's absence line would not give that fraction: blocking, RH counts the month
  -- by hand. partial_month_ack = RH counts the month by hand (the 0957 way: the unpaid days are typed, no proration).
  -- Day and hourly staff are paid for their time: nothing to prorate.
  v_from := greatest(coalesce(e.hired_on, ms), ms);
  v_to := least(coalesce(e.left_on, me), me);
  v_partial := v_basis = 'mois' AND (v_from > ms OR v_to < me)
               AND NOT coalesce((v_typed ->> 'partial_month_ack')::boolean, false);
  IF v_partial AND v_month_days IS NOT NULL AND v_divisor IS NOT NULL THEN
    IF v_divisor <> v_month_days THEN
      v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'partial_month_divisor', 'blocking', true,
        'detail', jsonb_build_object('absence_divisor_days', v_divisor, 'month_days', v_month_days)));
    ELSE
      SELECT count(*) FILTER (WHERE g.d::date BETWEEN v_from AND v_to),
             count(*) FILTER (WHERE g.d::date NOT BETWEEN v_from AND v_to)
        INTO v_work, v_missed
        FROM generate_series(ms, me, interval '1 day') AS g(d)
       WHERE extract(isodow FROM g.d) <> 7;
      -- Fable review (lead decision): never more days taken off than were missed.
      v_part := least(v_month_days - least(v_month_days, v_work), v_missed);
      v_part_info := jsonb_build_object('from', v_from, 'to', v_to, 'working_days', v_work, 'missed_days', v_missed,
        'paid_days', v_month_days - v_part, 'month_days', v_month_days, 'absence_days', v_part);
      IF v_part > 0 THEN
        v_typed_abs := coalesce((v_typed ->> 'absence_days')::numeric, 0);
        v_inputs := v_inputs || jsonb_build_object('absence_days', v_typed_abs + v_part);
        -- Fable review: typed absence on top of a proration may count the same days twice. Blocking until RH confirms
        -- (partial_month_ack: the typed days are the whole deduction, no proration).
        IF v_typed_abs > 0 THEN
          v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'partial_month_and_absence', 'blocking', true,
            'detail', jsonb_build_object('prorated', v_part, 'typed', v_typed_abs, 'total', v_typed_abs + v_part)));
        END IF;
      END IF;
    END IF;
  END IF;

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
    ELSIF v_basis = 'jour' AND v_typed ->> 'time_mode' = 'daily_presence' THEN
      -- W4-3 E2: daily presence (RH's switch for this run). One validated date = one day, however many lines (projects)
      -- it has: a full day when the date's validated minutes are above half a working day (hours_per_day), a half day
      -- up to that; the minutes above a working day are overtime, all in the 'day' bucket like the roll-call total (RH
      -- may move minutes to the night / rest buckets, taken from it).
      SELECT count(*) FILTER (WHERE x.m * 2 > v_day_minutes), count(*) FILTER (WHERE x.m * 2 <= v_day_minutes),
             coalesce(sum(greatest(x.m - v_day_minutes, 0)), 0)
        INTO v_full, v_half, v_dp_ot
        FROM (SELECT sum(l.minutes) AS m FROM public.timesheet_lines l
               WHERE l.company_id = c AND l.employee_id = p_employee AND l.status = 'validated'
                 AND l.work_date BETWEEN ms AND me
               GROUP BY l.work_date) x;
      v_moved := coalesce((v_ot ->> 'night')::bigint, 0) + coalesce((v_ot ->> 'rest_day')::bigint, 0) + coalesce((v_ot ->> 'rest_night')::bigint, 0);
      IF v_moved > v_dp_ot THEN
        v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'overtime_moved_exceeds', 'blocking', true));
        v_ot := (v_ot - 'day') || jsonb_build_object('day', 0);
      ELSE
        v_ot := (v_ot - 'day') || jsonb_build_object('day', v_dp_ot - v_moved);
      END IF;
      v_inputs := v_inputs || jsonb_build_object('full_days', v_full, 'half_days', v_half);
    ELSIF v_basis = 'jour' THEN
      -- A timesheet line is minutes, not a day: a day worker on timesheets is read as daily presence (RH's switch,
      -- time_mode) or typed (manual, with a reason) for the run.
      v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'time_source_unsupported', 'blocking', true));
    ELSE
      v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'time_source_ignored', 'blocking', false));
    END IF;
    v_time := CASE WHEN v_basis = 'mois' THEN jsonb_build_object('kind', 'timesheets')
                   ELSE jsonb_build_object('kind', 'timesheets', 'rows', v_rows, 'hash', v_hash, 'minutes', v_minutes, 'days', v_days) END;
    IF v_basis = 'jour' AND v_typed ->> 'time_mode' = 'daily_presence' THEN
      -- W4-3 E2: what daily presence counted, shown to RH.
      v_time := v_time || jsonb_build_object('mode', 'daily_presence', 'full_days', v_full, 'half_days', v_half,
                                             'overtime_minutes', v_dp_ot);
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_each(v_ot) x WHERE x.value <> '0'::jsonb) THEN
    v_inputs := v_inputs || jsonb_build_object('overtime_minutes',
      (SELECT jsonb_object_agg(x.key, x.value) FROM jsonb_each(v_ot) x WHERE x.value <> '0'::jsonb));
  END IF;

  -- Variables, refunds and (D2) health insurance shares: the flags and behaviours come from the company's rubric, never
  -- from what was typed. The typed 'deductions' reach the engine as 'insurance'.
  FOREACH k IN ARRAY ARRAY['variables', 'refunds', 'deductions'] LOOP
    v_list := '[]';
    FOR item IN SELECT x FROM jsonb_array_elements(coalesce(v_typed -> k, '[]'::jsonb)) x LOOP
      SELECT * INTO rb FROM public.pay_rubrics x WHERE x.company_id = c AND x.code = item ->> 'rubric';
      IF NOT FOUND OR NOT rb.active
         OR rb.kind <> (CASE k WHEN 'variables' THEN 'gain' WHEN 'deductions' THEN 'deduction' ELSE 'refund' END)
         OR (k = 'deductions' AND rb.behaviour IS DISTINCT FROM 'health_insurance')
         OR NOT app._payroll_typed_rubric_allowed(rb.code) THEN
        v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'rubric_unusable', 'blocking', true, 'detail', item ->> 'rubric'));
      ELSIF k = 'variables' THEN
        v_list := v_list || jsonb_build_array(jsonb_build_object('rubric', rb.code, 'amount_centimes', item -> 'amount_centimes',
          'in_cnss_base', rb.in_cnss_base, 'in_ir_base', rb.in_ir_base, 'in_seniority_base', rb.in_seniority_base,
          'in_overtime_base', rb.in_overtime_base)  -- D6
          -- D4: an exempt allowance names its exempt code (its ceilings are legal parameters).
          || CASE WHEN rb.exempt_code IS NOT NULL THEN jsonb_build_object('exempt_code', rb.exempt_code) ELSE '{}'::jsonb END);
      ELSE
        v_list := v_list || jsonb_build_array(jsonb_build_object('rubric', rb.code, 'amount_centimes', item -> 'amount_centimes'));
      END IF;
    END LOOP;
    IF jsonb_array_length(v_list) > 0 THEN
      v_inputs := v_inputs || jsonb_build_object(CASE k WHEN 'deductions' THEN 'insurance' ELSE k END, v_list);
    END IF;
  END LOOP;
  IF jsonb_array_length(coalesce(v_typed -> 'advances', '[]'::jsonb)) > 0 THEN
    v_inputs := v_inputs || jsonb_build_object('advances', v_typed -> 'advances');
  END IF;

  -- Person checks (§2.2, §3.4).
  -- W4-3 for W4-2 (#252, lead): a person not subject to CNSS has nothing to declare: no no_cnss_number at all (not even
  -- a notice every month); everyone else as before.
  IF e.cnss_number IS NULL AND v_terms -> 'cnss_subject' IS DISTINCT FROM 'false'::jsonb THEN
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'no_cnss_number',
      'blocking', NOT coalesce((v_typed ->> 'cnss_missing_ack')::boolean, false)));
  END IF;
  -- Joining or leaving in the month: said, never blocking any more (W4-3 C8/E3: monthly staff are prorated above, or
  -- RH counted the month by hand with partial_month_ack; when the proration cannot apply, partial_month_divisor
  -- blocks). Day and hourly staff are paid for their time anyway.
  IF e.hired_on BETWEEN ms AND me THEN
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'entered_in_month', 'blocking', false));
  END IF;
  IF e.left_on BETWEEN ms AND me THEN
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'left_in_month', 'blocking', false));
  END IF;
  -- W4-3 C12/E1: CNSS declared days never above the CNSS month (26). Day workers: full days + half days ÷ 2 (two half
  -- days = one day; an odd half rounds per declared_half_days, up by default) + the paid days typed, the engine's own
  -- count, which it does not cap: above 26 the run gives it 26. Declared days typed by RH (manual time) are capped
  -- the same way. Hourly staff: the engine's hours × 26 / 191 is already capped at 26; monthly staff: 26 − absence.
  IF v_month_days IS NOT NULL THEN
    IF v_inputs ? 'days_declared' THEN
      v_raw := (v_inputs ->> 'days_declared')::numeric;
    ELSIF v_basis = 'jour' AND v_inputs ? 'full_days' THEN
      v_raw := (v_inputs ->> 'full_days')::numeric + (v_inputs ->> 'half_days')::numeric / 2 + v_paid;
      v_raw := CASE WHEN v_half_rule = 'round_down' THEN floor(v_raw) ELSE ceil(v_raw) END;
    END IF;
    IF v_raw > v_month_days THEN
      v_inputs := v_inputs || jsonb_build_object('days_declared', v_month_days);
      v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'declared_days_capped', 'blocking', false,
        'detail', v_raw));
    END IF;
    -- Fable review (SHOULD): declared days typed by RH for a prorated monthly person replace the prorated count: said.
    IF v_part_info IS NOT NULL AND v_typed ? 'days_declared' THEN
      v_raw := greatest(v_month_days - coalesce((v_inputs ->> 'absence_days')::numeric, 0), 0);
      v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'declared_days_override', 'blocking', false,
        'detail', jsonb_build_object('typed', (v_inputs ->> 'days_declared')::numeric,
          'computed', CASE WHEN v_half_rule = 'round_down' THEN floor(v_raw) ELSE ceil(v_raw) END)));
    END IF;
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
    'source', jsonb_build_object('profile', v_prof, 'time', v_time)
              -- W4-3: the proration of a partial month, when there is one.
              || CASE WHEN v_part_info IS NOT NULL THEN jsonb_build_object('partial_month', v_part_info) ELSE '{}'::jsonb END,
    'warnings', v_warn);
END $$;

ALTER FUNCTION app._payroll_run_build(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_run_build(uuid, uuid) FROM PUBLIC, app_user;

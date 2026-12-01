-- Payroll law fixes, run side (docs/reviews/accountant-research-impacts-2026-11-30.md §1: D1/E4, D6, E5, C9).
-- Restated from 0957_pay_run_functions.sql, still the highest migration defining these two after C6 (#219, 0959-0961:
-- C6 restates the rubric seed, payroll_run_get, the stale triggers and tg_pay_runs_guard, none of them here),
-- changes marked:
--   app._payroll_typed_check (0957:171)  E5: RH may type worked_holiday_days (halves, 0-31).
--   app._payroll_run_build   (0957:304)  D1/E4: hourly staff on timesheets no longer get days_declared = distinct
--                                        validated dates: the engine derives it from the normal hours (× 26 / 191).
--                                        D6: each variable carries its rubric's in_overtime_base.
--                                        E5: worked_holiday_days passed to the engine.
--                                        C9: non-blocking 'holiday_pay_eligibility' hint (art. 219).
-- Nothing here touches app.payroll_run_get, the stale triggers or tg_pay_runs_guard (restated by C6).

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
      WHEN k IN ('variables', 'refunds') THEN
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
          IF NOT rb.active OR rb.kind <> (CASE k WHEN 'variables' THEN 'gain' ELSE 'refund' END) THEN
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

ALTER FUNCTION app._payroll_typed_check(jsonb) OWNER TO app_owner;
ALTER FUNCTION app._payroll_run_build(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_typed_check(jsonb), app._payroll_run_build(uuid, uuid) FROM PUBLIC, app_user;

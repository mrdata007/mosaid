-- Payroll C4 (spec §3.4, §3.5): open a month's run, fill what RH types, compute every person with the C3 engine.
-- Entry points (granted to app_user) start with app._payroll_guard; internal helpers (not granted) start with
-- app._payroll_wall. Nothing here computes a pay figure: app._payroll_compute (0955) does, from
--   * p_params = the month's payroll.* legal_parameters rows (code -> value) + 'settings' = the company's
--     payroll_settings in effect for the month. A month without rows (e.g. 2027 before it is loaded) raises
--     parameter_missing; there is never a fallback to another year.
--   * p_inputs = the person's pay terms and pay facts IN EFFECT for the month (the latest row dated on or before
--     the first of the month: a future-dated row never reaches an earlier month), the time read from the person's
--     single time source, and what RH typed.
-- Time sources (§3.5, one per person and run, never two added together):
--   attendance  validated sheets of the month, the counting rule of app.attendance_month (roll-call rows not
--               reversed + corrections; present = 1, demi = 0.5; overtime minutes summed) for EVERY site (payroll
--               is company-wide, not limited to the sites the preparer sees). Overtime goes to the 'day' bucket;
--               RH may move minutes to night / rest_day / rest_night (taken from the roll-call total).
--               jour: days and half-days. mois: overtime only (unpaid absence is typed). heure: not supported
--               (blocking; switch the person to manual for the run).
--   timesheets  validated timesheet lines of the month. heure: worked minutes = validated minutes minus the
--               overtime minutes RH typed (overtime is paid in its own bucket, never twice); CNSS declared days =
--               the number of distinct validated days (+ paid days typed), never hours / 8. jour: days = distinct
--               validated days. mois: nothing read (info warning).
--   manual      nothing read: RH types days / half-days (jour), worked minutes (heure), unpaid absence (mois),
--               overtime by bucket, and may type the CNSS declared days.
-- A person can be switched to manual for one run with a reason (typed time_source_override + override_reason).

-- ---------------------------------------------------------------------------------------------
-- 1. Typed variables: which rubric codes RH may type
-- ---------------------------------------------------------------------------------------------
-- Every system code is reserved (app.payroll_rubric_code_reserved, 0952). Among the seeded system rubrics, these are
-- the ones the engine never emits: they exist to be typed (the free taxable bonus, the exempt allowances that ship
-- inactive). Any other reserved code (base, hs_*, cnss, ir, avance, *_employer ...) can never be a typed line.
CREATE FUNCTION app._payroll_typed_rubric_allowed(p_code text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  SELECT p_code IS NOT NULL AND (NOT app.payroll_rubric_code_reserved(p_code)
    OR p_code IN ('prime_imposable', 'indemnite_transport', 'prime_panier', 'indemnite_representation'))
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. What is in effect for a month
-- ---------------------------------------------------------------------------------------------
-- The company settings in effect on p_month (the first of the month), as the engine reads them ('settings' of
-- p_params). JSON null = the legal default. {} when the company has no settings row yet.
CREATE FUNCTION app._payroll_settings_profile(p_company uuid, p_month date) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  v jsonb;
BEGIN
  PERFORM app._payroll_wall();
  SELECT jsonb_build_object(
           'monthly_hours', s.monthly_hours, 'hours_per_day', s.hours_per_day,
           'absence_divisor_days', s.absence_divisor_days, 'ir_rounding', s.ir_rounding,
           'amo_solidarity_only', s.amo_solidarity_only, 'cimr_employee_bp', s.cimr_employee_bp,
           'cimr_employer_bp', s.cimr_employer_bp)
    INTO v
    FROM public.payroll_settings s
   WHERE s.company_id = p_company AND s.valid_from <= p_month
   ORDER BY s.valid_from DESC LIMIT 1;
  RETURN coalesce(v, '{}'::jsonb);
END $$;

-- One person's pay terms and pay facts in effect on p_month: the values the run uses ('terms', 'facts'; null when
-- none) and which rows they came from ('refs'). The stale triggers (0958) compare 'terms' and 'facts' only, so a
-- new month's row with the same values, or a RIB change, does not make a run stale.
CREATE FUNCTION app._payroll_profile(p_company uuid, p_employee uuid, p_month date) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  t public.employee_pay_terms%ROWTYPE;
  f public.employee_pay_facts%ROWTYPE;
BEGIN
  PERFORM app._payroll_wall();
  SELECT * INTO t FROM public.employee_pay_terms x
   WHERE x.company_id = p_company AND x.employee_id = p_employee AND x.valid_from <= p_month
   ORDER BY x.valid_from DESC LIMIT 1;
  SELECT * INTO f FROM public.employee_pay_facts x
   WHERE x.company_id = p_company AND x.employee_id = p_employee AND x.valid_from <= p_month
   ORDER BY x.valid_from DESC LIMIT 1;
  RETURN jsonb_build_object(
    'terms', CASE WHEN t.id IS NOT NULL THEN jsonb_build_object(
      'pay_basis', t.pay_basis, 'amount_centimes', coalesce(t.base_monthly_centimes, t.day_rate_centimes, t.hourly_rate_centimes),
      'time_source', t.time_source, 'seniority_start', t.seniority_start, 'cimr_member', t.cimr_member,
      'contract_kind', t.contract_kind) END,
    'facts', CASE WHEN f.id IS NOT NULL THEN jsonb_build_object('dependents', f.dependents, 'pay_method', f.pay_method) END,
    'refs', jsonb_build_object('terms_id', t.id, 'terms_from', t.valid_from, 'facts_id', f.id, 'facts_from', f.valid_from));
END $$;

-- The month's parameters for the caller's company: the payroll.* legal rows whose validity covers the whole month
-- (dated, with their source) and p_params, exactly what app._payroll_compute receives. parameter_missing when the
-- month has no legal row at all: never a fallback to another year.
CREATE FUNCTION app._payroll_run_params(p_year integer, p_month integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  ms date;
  me date;
  v_values jsonb;
  v_rows jsonb;
  v_settings_from date;
BEGIN
  PERFORM app._payroll_wall();
  IF p_year IS NULL OR p_month IS NULL OR p_year NOT BETWEEN 2000 AND 2200 OR p_month NOT BETWEEN 1 AND 12 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  ms := make_date(p_year, p_month, 1);
  me := (ms + interval '1 month' - interval '1 day')::date;
  SELECT jsonb_object_agg(p.code, p.value ORDER BY p.code),
         jsonb_agg(jsonb_build_object('code', p.code, 'valid_from', p.valid_from, 'valid_to', p.valid_to,
                                      'source_url', p.source_url, 'source_date', p.source_date) ORDER BY p.code)
    INTO v_values, v_rows
    FROM public.legal_parameters p
   WHERE p.code LIKE 'payroll.%' AND daterange(p.valid_from, p.valid_to, '[]') @> daterange(ms, me, '[]');
  IF v_values IS NULL THEN
    RAISE EXCEPTION 'parameter_missing' USING DETAIL = 'payroll.* ' || to_char(ms, 'YYYY-MM');
  END IF;
  SELECT max(s.valid_from) INTO v_settings_from FROM public.payroll_settings s
   WHERE s.company_id = c AND s.valid_from <= ms;
  RETURN jsonb_build_object(
    'month', to_char(ms, 'YYYY-MM'),
    'legal', v_rows,
    'settings_from', v_settings_from,
    'p_params', v_values || jsonb_build_object('settings', app._payroll_settings_profile(c, ms)));
END $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Who the run lists, and what RH may type
-- ---------------------------------------------------------------------------------------------
-- Active employees, those who left during the month or the month before (listed: paid for their last days, or shown
-- as gone), hired on or before the end of the month; and anyone with validated time in the month (an inactive record
-- still on a roll call or a timesheet is listed, so its time is never left out silently).
CREATE FUNCTION app._payroll_run_population(p_run uuid) RETURNS SETOF uuid
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  r public.pay_runs%ROWTYPE;
  ms date;
  me date;
BEGIN
  PERFORM app._payroll_wall();
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  ms := make_date(r.year, r.month, 1);
  me := (ms + interval '1 month' - interval '1 day')::date;
  RETURN QUERY
    SELECT e.id FROM public.employees e
     WHERE e.company_id = c
       AND (((e.active OR e.left_on >= (ms - interval '1 month')::date)
             AND (e.hired_on IS NULL OR e.hired_on <= me))
            OR EXISTS (SELECT 1 FROM public.attendance_days d
                         JOIN public.attendance_sheets s ON s.company_id = d.company_id AND s.id = d.sheet_id
                        WHERE d.company_id = c AND d.employee_id = e.id AND s.status = 'valide'
                          AND d.work_date BETWEEN ms AND me)
            OR EXISTS (SELECT 1 FROM public.timesheet_lines l
                        WHERE l.company_id = c AND l.employee_id = e.id AND l.status = 'validated'
                          AND l.work_date BETWEEN ms AND me))
     ORDER BY e.id;
END $$;

-- Shape of RH's typed object (fill). Raises invalid_input, rubric_reserved (a system code that is not a typed
-- rubric) or not_found (no such rubric in the company). The rubric's flags are never typed: they are read from
-- pay_rubrics at compute.
CREATE FUNCTION app._payroll_typed_check(p_typed jsonb) RETURNS void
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
      WHEN k IN ('absence_days', 'paid_leave_days', 'paid_holiday_days') THEN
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

-- Typed keys the person's time source or pay basis would ignore (refused at fill, a blocking warning at compute when
-- the terms changed since): days / half-days only for typed day workers, worked minutes only for typed hourly staff,
-- declared days only for typed time, unpaid absence only for monthly staff, the 'day' overtime bucket never under
-- Pointage (it is the roll-call total). A person without pay terms takes only the acknowledgements.
CREATE FUNCTION app._payroll_typed_misfits(p_typed jsonb, p_terms jsonb) RETURNS text[]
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
  RETURN v;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Build one person's engine inputs (reads only; the compute and the check both call it)
-- ---------------------------------------------------------------------------------------------
-- Returns { excluded_reason, inputs, source: { profile, time }, warnings }. Warnings: { code, blocking[, detail] }.
CREATE FUNCTION app._payroll_run_build(p_run uuid, p_employee uuid) RETURNS jsonb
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
  v_half_rule text;
  v_partial boolean;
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
  -- The month's monthly hours and half-day rule, as the engine reads them (company setting first, then the month's
  -- legal row; a month without legal rows stops the compute on parameter_missing before these are used).
  v_settings := app._payroll_settings_profile(c, ms);
  v_hours := coalesce((v_settings ->> 'monthly_hours')::numeric,
    (SELECT (p.value ->> 'hours')::numeric FROM public.legal_parameters p
      WHERE p.code = 'payroll.monthly_hours' AND daterange(p.valid_from, p.valid_to, '[]') @> ms));
  v_half_rule := coalesce(v_settings ->> 'declared_half_days',
    (SELECT p.value ->> 'declared_half_days' FROM public.legal_parameters p
      WHERE p.code = 'payroll.calculation_defaults' AND daterange(p.valid_from, p.valid_to, '[]') @> ms));

  -- Paid days typed by RH (congé payé, jour férié payé; inside the salary of monthly staff).
  v_paid := coalesce((v_typed ->> 'paid_leave_days')::numeric, 0) + coalesce((v_typed ->> 'paid_holiday_days')::numeric, 0);
  FOREACH k IN ARRAY ARRAY['paid_leave_days', 'paid_holiday_days', 'absence_days'] LOOP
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
      -- Paid days follow the month's half-day rule, like every other declared day.
      v_inputs := v_inputs || jsonb_build_object('days_declared',
        v_days + (CASE WHEN v_half_rule = 'round_down' THEN floor(v_paid) ELSE ceil(v_paid) END)::bigint);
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
          'in_cnss_base', rb.in_cnss_base, 'in_ir_base', rb.in_ir_base, 'in_seniority_base', rb.in_seniority_base));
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

  RETURN jsonb_build_object('excluded_reason', NULL, 'inputs', v_inputs,
    'source', jsonb_build_object('profile', v_prof, 'time', v_time), 'warnings', v_warn);
END $$;

-- Adds the people the run does not list yet (never removes one: a person who no longer qualifies gets a reason).
CREATE FUNCTION app._payroll_run_sync(p_run uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
BEGIN
  PERFORM app._payroll_wall();
  INSERT INTO public.pay_run_employees (company_id, run_id, employee_id)
  SELECT c, p_run, p.id FROM app._payroll_run_population(p_run) AS p(id)
  ON CONFLICT (company_id, run_id, employee_id) DO NOTHING;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Open the month (payroll.prepare, no PIN)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.payroll_run_open_once(p_event uuid, p_year integer, p_month integer) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'pay_run_open';
  h text;
  v uuid;
  x record;
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  IF p_year IS NULL OR p_month IS NULL OR p_year NOT BETWEEN 2000 AND 2200 OR p_month NOT BETWEEN 1 AND 12 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_year, p_month)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  BEGIN
    INSERT INTO public.pay_runs (company_id, year, month, kind, prepared_by, client_event_id)
    VALUES (c, p_year, p_month, 'principal', app.current_user_id(), p_event)
    RETURNING id INTO v;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'run_exists';
  END;
  PERFORM app._payroll_run_sync(v);
  -- The people left out are listed with their reason from the start; time is read at compute.
  FOR x IN SELECT pe.id, pe.employee_id FROM public.pay_run_employees pe WHERE pe.company_id = c AND pe.run_id = v LOOP
    UPDATE public.pay_run_employees pe SET excluded_reason = app._payroll_run_build(v, x.employee_id) ->> 'excluded_reason'
     WHERE pe.company_id = c AND pe.id = x.id;
  END LOOP;
  RETURN app._event_end(p_event, k, h, v);
END $$;

-- A checked run that receives a new input goes back to brouillon (§3.4); a computed run is marked stale.
CREATE FUNCTION app._payroll_run_touch(p_run uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
BEGIN
  PERFORM app._payroll_wall();
  UPDATE public.pay_runs r
     SET status = 'brouillon', checked_by = NULL, checked_at = NULL, self_checked = false,
         stale_at = CASE WHEN r.computed_at IS NULL THEN NULL ELSE coalesce(r.stale_at, now()) END,
         stale_reason = CASE WHEN r.computed_at IS NULL THEN NULL ELSE coalesce(r.stale_reason, p_reason) END,
         updated_at = now()
   WHERE r.company_id = c AND r.id = p_run AND r.status IN ('brouillon', 'verifie');
END $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Fill one person (payroll.prepare, no PIN): replaces what RH typed for this person and month
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.payroll_run_fill_once(p_event uuid, p_run uuid, p_employee uuid, p_typed jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'pay_run_fill';
  h text;
  v uuid;
  v_status text;
  v_month date;
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  IF p_run IS NULL OR p_employee IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  PERFORM app._payroll_typed_check(p_typed);
  h := encode(sha256(convert_to(jsonb_build_array(p_run, p_employee, p_typed)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  SELECT r.status INTO v_status FROM public.pay_runs r WHERE r.company_id = c AND r.id = p_run FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF v_status NOT IN ('brouillon', 'verifie') THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  PERFORM app._payroll_run_touch(p_run, 'typed_input');
  PERFORM app._payroll_run_sync(p_run);
  -- What the person's time source or pay basis would ignore is refused now, not dropped at compute.
  SELECT make_date(r.year, r.month, 1) INTO v_month FROM public.pay_runs r WHERE r.company_id = c AND r.id = p_run;
  IF cardinality(app._payroll_typed_misfits(p_typed,
       nullif(app._payroll_profile(c, p_employee, v_month) -> 'terms', 'null'::jsonb))) > 0 THEN
    RAISE EXCEPTION 'payroll_input_invalid';
  END IF;
  UPDATE public.pay_run_employees pe
     SET typed = p_typed, filled_by = app.current_user_id(), filled_at = now(), updated_at = now()
   WHERE pe.company_id = c AND pe.run_id = p_run AND pe.employee_id = p_employee
  RETURNING pe.id INTO v;
  IF v IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  RETURN app._event_end(p_event, k, h, v);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Compute (payroll.prepare, no PIN, as often as wanted): every listed person through app._payroll_compute
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.payroll_run_compute(p_run uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  r public.pay_runs%ROWTYPE;
  v_params jsonb;
  w record;
  b jsonb;
  res jsonb;
  v_included int := 0;
  v_excluded int := 0;
  v_blocking int := 0;
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  -- Lock order (§3.4): the run row first. No employee row is locked (the pay terms writers lock the employee,
  -- then this run through the stale triggers of 0958).
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF r.status NOT IN ('brouillon', 'verifie') THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  -- Before anything is written: a month whose legal rates are not loaded stops here (parameter_missing).
  v_params := app._payroll_run_params(r.year, r.month);
  PERFORM app._payroll_run_touch(p_run, 'typed_input');
  PERFORM app._payroll_run_sync(p_run);
  FOR w IN SELECT pe.id, pe.employee_id FROM public.pay_run_employees pe
            WHERE pe.company_id = c AND pe.run_id = p_run ORDER BY pe.employee_id LOOP
    b := app._payroll_run_build(p_run, w.employee_id);
    IF b ->> 'excluded_reason' IS NOT NULL THEN
      UPDATE public.pay_run_employees pe
         SET excluded_reason = b ->> 'excluded_reason', inputs = NULL, result = NULL, params_snapshot = NULL,
             source = b -> 'source', warnings = b -> 'warnings', computed_at = now(), updated_at = now()
       WHERE pe.company_id = c AND pe.id = w.id;
      v_excluded := v_excluded + 1;
    ELSE
      res := app._payroll_compute(b -> 'inputs', v_params -> 'p_params');
      UPDATE public.pay_run_employees pe
         SET excluded_reason = NULL, inputs = b -> 'inputs', source = b -> 'source',
             warnings = (b -> 'warnings') || (res -> 'warnings'),
             result = jsonb_build_object('lines', res -> 'lines', 'totals', res -> 'totals', 'warnings', res -> 'warnings'),
             params_snapshot = jsonb_build_object(
               'params_used', res -> 'params_used',
               'choices', res -> 'choices',
               'legal', (SELECT coalesce(jsonb_agg(l ORDER BY l ->> 'code'), '[]'::jsonb)
                           FROM jsonb_array_elements(v_params -> 'legal') l
                          WHERE (res -> 'params_used') ? (l ->> 'code')),
               'settings_from', v_params -> 'settings_from'),
             computed_at = now(), updated_at = now()
       WHERE pe.company_id = c AND pe.id = w.id;
      v_included := v_included + 1;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements((b -> 'warnings') || (res -> 'warnings')) wn WHERE (wn ->> 'blocking')::boolean) THEN
        v_blocking := v_blocking + 1;
      END IF;
    END IF;
  END LOOP;
  UPDATE public.pay_runs x
     SET params_snapshot = v_params, computed_at = now(), computed_by = app.current_user_id(),
         stale_at = NULL, stale_reason = NULL, updated_at = now()
   WHERE x.company_id = c AND x.id = p_run;
  RETURN jsonb_build_object('included', v_included, 'excluded', v_excluded, 'blocking', v_blocking);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Cancel a draft opened by mistake (payroll.prepare, no PIN): brouillon -> annule, audited, frees the month
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.payroll_run_cancel_once(p_event uuid, p_run uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'pay_run_cancel';
  h text;
  v uuid;
  v_status text;
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  IF p_run IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_run)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  SELECT r.status INTO v_status FROM public.pay_runs r WHERE r.company_id = c AND r.id = p_run FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  -- Only a draft: a checked run goes back to brouillon first (any new input does it); a posted run is reversed (C6).
  IF v_status <> 'brouillon' THEN
    RAISE EXCEPTION 'already_decided';
  END IF;
  UPDATE public.pay_runs r SET status = 'annule', updated_at = now() WHERE r.company_id = c AND r.id = p_run;
  RETURN app._event_end(p_event, k, h, p_run);
END $$;

ALTER FUNCTION app._payroll_typed_misfits(jsonb, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.payroll_run_cancel_once(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_typed_misfits(jsonb, jsonb), app.payroll_run_cancel_once(uuid, uuid) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.payroll_run_cancel_once(uuid, uuid) TO app_user;
ALTER FUNCTION app._payroll_typed_rubric_allowed(text) OWNER TO app_owner;
ALTER FUNCTION app._payroll_settings_profile(uuid, date) OWNER TO app_owner;
ALTER FUNCTION app._payroll_profile(uuid, uuid, date) OWNER TO app_owner;
ALTER FUNCTION app._payroll_run_params(integer, integer) OWNER TO app_owner;
ALTER FUNCTION app._payroll_run_population(uuid) OWNER TO app_owner;
ALTER FUNCTION app._payroll_typed_check(jsonb) OWNER TO app_owner;
ALTER FUNCTION app._payroll_run_build(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._payroll_run_sync(uuid) OWNER TO app_owner;
ALTER FUNCTION app._payroll_run_touch(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.payroll_run_open_once(uuid, integer, integer) OWNER TO app_owner;
ALTER FUNCTION app.payroll_run_fill_once(uuid, uuid, uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.payroll_run_compute(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_typed_rubric_allowed(text), app._payroll_settings_profile(uuid, date),
  app._payroll_profile(uuid, uuid, date), app._payroll_run_params(integer, integer), app._payroll_run_population(uuid),
  app._payroll_typed_check(jsonb), app._payroll_run_build(uuid, uuid), app._payroll_run_sync(uuid),
  app._payroll_run_touch(uuid, text), app.payroll_run_open_once(uuid, integer, integer),
  app.payroll_run_fill_once(uuid, uuid, uuid, jsonb), app.payroll_run_compute(uuid)
  FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.payroll_run_open_once(uuid, integer, integer),
  app.payroll_run_fill_once(uuid, uuid, uuid, jsonb), app.payroll_run_compute(uuid) TO app_user;

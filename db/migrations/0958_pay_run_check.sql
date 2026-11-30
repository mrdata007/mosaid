-- Payroll C4 (spec §3.4, §5): check a run (brouillon -> verifie), read runs, and keep a checked run honest.
-- The freeze, prepared for C6: once a run is verifie its rows and its params_snapshot cannot change (0956 guards);
-- what C6 posts is that snapshot. Any change after the check of what the month's run used
--   * pay terms or pay facts of a listed person (employee_pay_terms / employee_pay_facts, the row in effect for the
--     run month), or the company settings in effect (payroll_settings)       -> triggers below: the run is marked
--     stale and goes back to brouillon (a new compute and a new check are needed); a RIB change or a new month's row
--     with the same values is no change;
--   * attendance, timesheets, employee identity (CNSS number, dates), a rubric -> found by app._payroll_run_fresh,
--     which rebuilds every person's inputs: the check refuses (stale), payroll.run_get shows it, C6 calls it again
--     before posting.
-- Nothing here is ever silently recomputed: only payroll.run_compute writes a preview.

-- ---------------------------------------------------------------------------------------------
-- 1. Freshness and blocking warnings
-- ---------------------------------------------------------------------------------------------
-- true when the stored preview is exactly what a compute would write now: computed, not marked stale, the same
-- month parameters, the same people, and for each person the same inputs, sources and warnings, and the engine
-- giving the same lines and totals from the stored inputs and the stored p_params (reproducible).
CREATE FUNCTION app._payroll_run_fresh(p_run uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  r public.pay_runs%ROWTYPE;
  v_params jsonb;
  pe public.pay_run_employees%ROWTYPE;
  b jsonb;
  res jsonb;
BEGIN
  PERFORM app._payroll_wall();
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF r.computed_at IS NULL OR r.stale_at IS NOT NULL THEN
    RETURN false;
  END IF;
  v_params := app._payroll_run_params(r.year, r.month);
  IF (v_params -> 'p_params', v_params -> 'legal') IS DISTINCT FROM (r.params_snapshot -> 'p_params', r.params_snapshot -> 'legal') THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM app._payroll_run_population(p_run) AS p(id)
              WHERE NOT EXISTS (SELECT 1 FROM public.pay_run_employees y
                                 WHERE y.company_id = c AND y.run_id = p_run AND y.employee_id = p.id)) THEN
    RETURN false;
  END IF;
  FOR pe IN SELECT * FROM public.pay_run_employees y WHERE y.company_id = c AND y.run_id = p_run LOOP
    IF pe.computed_at IS NULL THEN
      RETURN false;
    END IF;
    b := app._payroll_run_build(p_run, pe.employee_id);
    -- Which dated rows the values came from (refs) is informative only: the same values from a new row are no change.
    IF (b ->> 'excluded_reason') IS DISTINCT FROM pe.excluded_reason
       OR (b -> 'source') #- '{profile,refs}' IS DISTINCT FROM pe.source #- '{profile,refs}' THEN
      RETURN false;
    END IF;
    IF pe.excluded_reason IS NOT NULL AND (b -> 'warnings') IS DISTINCT FROM pe.warnings THEN
      RETURN false;
    END IF;
    IF pe.excluded_reason IS NULL THEN
      IF (b -> 'inputs') IS DISTINCT FROM pe.inputs OR (b -> 'warnings') || (pe.result -> 'warnings') IS DISTINCT FROM pe.warnings THEN
        RETURN false;
      END IF;
      res := app._payroll_compute(pe.inputs, r.params_snapshot -> 'p_params');
      IF jsonb_build_object('lines', res -> 'lines', 'totals', res -> 'totals', 'warnings', res -> 'warnings') IS DISTINCT FROM pe.result
         OR (res -> 'params_used', res -> 'choices') IS DISTINCT FROM (pe.params_snapshot -> 'params_used', pe.params_snapshot -> 'choices') THEN
        RETURN false;
      END IF;
    END IF;
  END LOOP;
  RETURN true;
END $$;

-- Run-level warnings, live: not_computed / stale (blocking), rate_unverified (blocking: a legal row the run used
-- has no accountant signature, 0260 verified_at or 0951 signoff; detail = the codes), the paid people with a
-- blocking warning (people_blocked, detail = how many), and the people left out who worked this month without an
-- acknowledgement (excluded_has_time, detail = how many).
CREATE FUNCTION app._payroll_run_warnings(p_run uuid, p_fresh boolean) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  r public.pay_runs%ROWTYPE;
  v jsonb := '[]';
  v_codes jsonb;
  v_people int;
BEGIN
  PERFORM app._payroll_wall();
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF r.computed_at IS NULL THEN
    RETURN jsonb_build_array(jsonb_build_object('code', 'not_computed', 'blocking', true));
  END IF;
  IF NOT p_fresh THEN
    v := v || jsonb_build_array(jsonb_build_object('code', 'stale', 'blocking', true, 'detail', r.stale_reason));
  END IF;
  SELECT jsonb_agg(DISTINCT l.code ORDER BY l.code) INTO v_codes
    FROM public.pay_run_employees pe
    CROSS JOIN LATERAL jsonb_array_elements(pe.params_snapshot -> 'legal') j
    CROSS JOIN LATERAL (SELECT j ->> 'code' AS code, (j ->> 'valid_from')::date AS valid_from) l
    JOIN public.legal_parameters p ON p.code = l.code AND p.valid_from = l.valid_from
   WHERE pe.company_id = c AND pe.run_id = p_run AND pe.excluded_reason IS NULL
     AND p.verified_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.legal_parameter_signoffs s WHERE s.code = p.code AND s.valid_from = p.valid_from);
  IF v_codes IS NOT NULL THEN
    v := v || jsonb_build_array(jsonb_build_object('code', 'rate_unverified', 'blocking', true, 'detail', v_codes));
  END IF;
  SELECT count(*) INTO v_people FROM public.pay_run_employees pe
   WHERE pe.company_id = c AND pe.run_id = p_run AND pe.excluded_reason IS NULL
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(pe.warnings) w WHERE (w ->> 'blocking')::boolean);
  IF v_people > 0 THEN
    v := v || jsonb_build_array(jsonb_build_object('code', 'people_blocked', 'blocking', true, 'detail', v_people));
  END IF;
  SELECT count(*) INTO v_people FROM public.pay_run_employees pe
   WHERE pe.company_id = c AND pe.run_id = p_run AND pe.excluded_reason IS NOT NULL
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(pe.warnings) w WHERE (w ->> 'blocking')::boolean);
  IF v_people > 0 THEN
    v := v || jsonb_build_array(jsonb_build_object('code', 'excluded_has_time', 'blocking', true, 'detail', v_people));
  END IF;
  RETURN v;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Check (payroll.check, no PIN): brouillon -> verifie. Posting is C6.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.payroll_run_check_once(p_event uuid, p_run uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'pay_run_check';
  h text;
  v uuid;
  r public.pay_runs%ROWTYPE;
  v_me uuid := app.current_user_id();
  v_self boolean := false;
BEGIN
  PERFORM app._payroll_guard('payroll.check');
  IF p_run IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_run)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF r.status <> 'brouillon' THEN
    RAISE EXCEPTION 'already_decided';
  END IF;
  -- Not the preparer (who opened, computed or typed), unless owner (§3.4, app._owner_may_self_approve of 0076).
  IF v_me IN (r.prepared_by, r.computed_by)
     OR EXISTS (SELECT 1 FROM public.pay_run_employees pe WHERE pe.company_id = c AND pe.run_id = p_run AND pe.filled_by = v_me) THEN
    IF NOT (app.is_owner() AND app._owner_may_self_approve()) THEN
      RAISE EXCEPTION 'self_decision';
    END IF;
    v_self := true;
  END IF;
  IF NOT app._payroll_run_fresh(p_run) THEN
    RAISE EXCEPTION 'stale';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(app._payroll_run_warnings(p_run, true)) w WHERE (w ->> 'blocking')::boolean) THEN
    RAISE EXCEPTION 'run_blocked';
  END IF;
  UPDATE public.pay_runs x
     SET status = 'verifie', checked_by = v_me, checked_at = now(), self_checked = v_self, updated_at = now()
   WHERE x.company_id = c AND x.id = p_run;
  RETURN app._event_end(p_event, k, h, p_run);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Reads (payroll.view)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.payroll_runs_list()
  RETURNS TABLE (id uuid, year smallint, month smallint, kind text, status text, computed_at timestamptz,
                 checked_at timestamptz, stale boolean, people integer, included integer,
                 gross_centimes bigint, net_to_pay_centimes bigint, employer_total_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  RETURN QUERY
    SELECT r.id, r.year, r.month, r.kind, r.status, r.computed_at, r.checked_at,
           (r.computed_at IS NULL OR r.stale_at IS NOT NULL),
           (SELECT count(*)::int FROM public.pay_run_employees pe WHERE pe.company_id = r.company_id AND pe.run_id = r.id),
           (SELECT count(*)::int FROM public.pay_run_employees pe WHERE pe.company_id = r.company_id AND pe.run_id = r.id AND pe.excluded_reason IS NULL),
           (SELECT coalesce(sum((pe.result -> 'totals' ->> 'gross_centimes')::bigint), 0)::bigint FROM public.pay_run_employees pe
             WHERE pe.company_id = r.company_id AND pe.run_id = r.id AND pe.excluded_reason IS NULL),
           (SELECT coalesce(sum((pe.result -> 'totals' ->> 'net_to_pay_centimes')::bigint), 0)::bigint FROM public.pay_run_employees pe
             WHERE pe.company_id = r.company_id AND pe.run_id = r.id AND pe.excluded_reason IS NULL),
           (SELECT coalesce(sum((pe.result -> 'totals' ->> 'employer_total_centimes')::bigint), 0)::bigint FROM public.pay_run_employees pe
             WHERE pe.company_id = r.company_id AND pe.run_id = r.id AND pe.excluded_reason IS NULL)
      FROM public.pay_runs r
     WHERE r.company_id = app.current_company_id()
     ORDER BY r.year DESC, r.month DESC, r.created_at DESC;
END $$;

-- One run with every person: what was typed, what the engine received, what was read, the warnings, the preview
-- lines and totals, the engine's choices, and the live run warnings (fresh = what a compute would write now).
CREATE FUNCTION app.payroll_run_get(p_run uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  r public.pay_runs%ROWTYPE;
  v_fresh boolean;
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  v_fresh := r.computed_at IS NOT NULL AND r.stale_at IS NULL AND app._payroll_run_fresh(p_run);
  RETURN jsonb_build_object(
    'id', r.id, 'year', r.year, 'month', r.month, 'kind', r.kind, 'status', r.status,
    'prepared_by', r.prepared_by, 'computed_by', r.computed_by, 'computed_at', r.computed_at,
    'checked_by', r.checked_by, 'checked_at', r.checked_at, 'self_checked', r.self_checked,
    'stale_at', r.stale_at, 'stale_reason', r.stale_reason, 'fresh', v_fresh,
    'legal', coalesce(r.params_snapshot -> 'legal', '[]'::jsonb),
    'warnings', app._payroll_run_warnings(p_run, v_fresh),
    'people', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', pe.id, 'employee_id', pe.employee_id, 'display_name', e.display_name,
               'excluded_reason', pe.excluded_reason, 'typed', pe.typed, 'inputs', pe.inputs, 'source', pe.source,
               'warnings', pe.warnings, 'lines', coalesce(pe.result -> 'lines', '[]'::jsonb),
               'totals', pe.result -> 'totals', 'choices', pe.params_snapshot -> 'choices',
               'computed_at', pe.computed_at, 'filled_at', pe.filled_at)
             ORDER BY pe.excluded_reason NULLS FIRST, lower(e.display_name), pe.employee_id)
        FROM public.pay_run_employees pe
        JOIN public.employees e ON e.company_id = pe.company_id AND e.id = pe.employee_id
       WHERE pe.company_id = c AND pe.run_id = p_run), '[]'::jsonb));
END $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Stale after the check: pay terms / facts / settings of the run month changed
-- ---------------------------------------------------------------------------------------------
-- Fires inside the payroll writers (payroll.prepare, behind app._payroll_guard). Compares what the run used with
-- what is now in effect for the run month; only a real difference marks the run (and a checked run goes back to
-- brouillon: the check was of other figures). Lock order: the writer holds the employee row, then takes the run row.
CREATE FUNCTION app.tg_payroll_profile_changed() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  x record;
  v_prof jsonb;
BEGIN
  FOR x IN SELECT r.id, make_date(r.year, r.month, 1) AS m, pe.source -> 'profile' AS prof
             FROM public.pay_runs r
             JOIN public.pay_run_employees pe ON pe.company_id = r.company_id AND pe.run_id = r.id
            WHERE r.company_id = NEW.company_id AND pe.employee_id = NEW.employee_id
              AND r.status IN ('brouillon', 'verifie') AND r.computed_at IS NOT NULL AND r.stale_at IS NULL
              AND make_date(r.year, r.month, 1) >= NEW.valid_from LOOP
    v_prof := app._payroll_profile(NEW.company_id, NEW.employee_id, x.m);
    IF (v_prof -> 'terms', v_prof -> 'facts') IS DISTINCT FROM (x.prof -> 'terms', x.prof -> 'facts') THEN
      UPDATE public.pay_runs r
         SET status = 'brouillon', checked_by = NULL, checked_at = NULL, self_checked = false,
             stale_at = now(), stale_reason = TG_TABLE_NAME, updated_at = now()
       WHERE r.company_id = NEW.company_id AND r.id = x.id;
    END IF;
  END LOOP;
  RETURN NULL;
END $$;

CREATE FUNCTION app.tg_payroll_settings_changed() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  x record;
BEGIN
  FOR x IN SELECT r.id, make_date(r.year, r.month, 1) AS m, r.params_snapshot -> 'p_params' -> 'settings' AS settings
             FROM public.pay_runs r
            WHERE r.company_id = NEW.company_id AND r.status IN ('brouillon', 'verifie')
              AND r.computed_at IS NOT NULL AND r.stale_at IS NULL
              AND make_date(r.year, r.month, 1) >= NEW.valid_from LOOP
    IF app._payroll_settings_profile(NEW.company_id, x.m) IS DISTINCT FROM x.settings THEN
      UPDATE public.pay_runs r
         SET status = 'brouillon', checked_by = NULL, checked_at = NULL, self_checked = false,
             stale_at = now(), stale_reason = 'payroll_settings', updated_at = now()
       WHERE r.company_id = NEW.company_id AND r.id = x.id;
    END IF;
  END LOOP;
  RETURN NULL;
END $$;

CREATE TRIGGER pay_runs_stale AFTER INSERT OR UPDATE ON public.employee_pay_terms
  FOR EACH ROW EXECUTE FUNCTION app.tg_payroll_profile_changed();
CREATE TRIGGER pay_runs_stale AFTER INSERT OR UPDATE ON public.employee_pay_facts
  FOR EACH ROW EXECUTE FUNCTION app.tg_payroll_profile_changed();
CREATE TRIGGER pay_runs_stale AFTER INSERT OR UPDATE ON public.payroll_settings
  FOR EACH ROW EXECUTE FUNCTION app.tg_payroll_settings_changed();

ALTER FUNCTION app._payroll_run_fresh(uuid) OWNER TO app_owner;
ALTER FUNCTION app._payroll_run_warnings(uuid, boolean) OWNER TO app_owner;
ALTER FUNCTION app.payroll_run_check_once(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.payroll_runs_list() OWNER TO app_owner;
ALTER FUNCTION app.payroll_run_get(uuid) OWNER TO app_owner;
ALTER FUNCTION app.tg_payroll_profile_changed() OWNER TO app_owner;
ALTER FUNCTION app.tg_payroll_settings_changed() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_run_fresh(uuid), app._payroll_run_warnings(uuid, boolean),
  app.payroll_run_check_once(uuid, uuid), app.payroll_runs_list(), app.payroll_run_get(uuid),
  app.tg_payroll_profile_changed(), app.tg_payroll_settings_changed() FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.payroll_run_check_once(uuid, uuid), app.payroll_runs_list(), app.payroll_run_get(uuid) TO app_user;

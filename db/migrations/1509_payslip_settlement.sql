-- Keep the frozen mentions and role checks from 1173. Only the date check changes.
CREATE OR REPLACE FUNCTION app.payroll_payslip_print(p_payslip uuid, p_paid_on date, p_layout text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  p public.payslips%ROWTYPE;
  r public.pay_runs%ROWTYPE;
  m public.payslip_mentions%ROWTYPE;
  e public.employees%ROWTYPE;
  l public.company_legal_details%ROWTYPE;
  v_company text;
  v_missing text[] := '{}'::text[];
  v_cnss boolean;  -- P1-17: the frozen payslip carries CNSS
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  IF p_payslip IS NULL OR p_layout IS NULL OR p_layout !~ '^v[0-9]{1,3}$' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  SELECT * INTO p FROM public.payslips x WHERE x.company_id = c AND x.id = p_payslip;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  -- A payslip exists only for a posted run (0959 guard + posting): the run is valide, or annule after its reversal.
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p.run_id;
  IF r.posted_at IS NULL THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;

  SELECT * INTO m FROM public.payslip_mentions x WHERE x.company_id = c AND x.payslip_id = p.id;
  IF NOT FOUND THEN
    SELECT * INTO e FROM public.employees x WHERE x.company_id = c AND x.id = p.employee_id;
    SELECT * INTO l FROM public.company_legal_details x WHERE x.company_id = c;
    SELECT co.name INTO v_company FROM public.companies co WHERE co.id = c;
    -- P1-17: outside the CNSS = the engine's marker (totals.cnss_subject = 0) and no CNSS line with an amount (the 1010
    -- posting test); anything else carries CNSS and needs the employee's CNSS number.
    v_cnss := coalesce(p.totals ->> 'cnss_subject', '1') <> '0'
              OR EXISTS (SELECT 1 FROM public.payslip_lines pl
                          WHERE pl.company_id = c AND pl.payslip_id = p.id
                            AND pl.rubric_code IN ('cnss', 'amo', 'cnss_employer', 'allocations_familiales', 'amo_employer', 'tfp')
                            AND (pl.deduction_centimes <> 0 OR pl.employer_centimes <> 0));
    IF nullif(btrim(l.address), '') IS NULL THEN
      v_missing := v_missing || 'employer_address'::text;
    END IF;
    IF nullif(btrim(l.cnss_number), '') IS NULL THEN
      v_missing := v_missing || 'employer_cnss'::text;
    END IF;
    IF v_cnss AND nullif(btrim(e.cnss_number), '') IS NULL THEN  -- P1-17
      v_missing := v_missing || 'employee_cnss'::text;
    END IF;
    IF nullif(btrim(e.trade), '') IS NULL THEN
      v_missing := v_missing || 'employee_job'::text;
    END IF;
    IF e.hired_on IS NULL THEN
      v_missing := v_missing || 'employee_hired_on'::text;
    END IF;
    IF p_paid_on IS NULL THEN
      v_missing := v_missing || 'paid_on'::text;
    END IF;
    IF cardinality(v_missing) > 0 THEN
      RAISE EXCEPTION 'payslip_incomplete' USING DETAIL = array_to_string(v_missing, ',');
    END IF;
    -- Only v2 prints a plan. Actual settlement dates are checked by payroll_run_pay_once.
    IF NOT isfinite(p_paid_on) OR p_paid_on < make_date(p.year, p.month, 1)
       OR (p_layout <> 'v2' AND p_paid_on > app.today()) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    INSERT INTO public.payslip_mentions (company_id, payslip_id, employer_name, employer_address, employer_cnss, employer_ice,
                                         employer_tax_id, employee_name, employee_cin, employee_cnss, employee_job,
                                         employee_hired_on, paid_on, layout_version, printed_by)
    VALUES (c, p.id, left(coalesce(nullif(btrim(l.legal_name), ''), btrim(v_company)), 200),
            left(concat_ws(', ', btrim(l.address), nullif(btrim(l.city), '')), 400), left(btrim(l.cnss_number), 40),
            left(nullif(btrim(l.ice), ''), 40), left(nullif(btrim(l.tax_id), ''), 40), left(btrim(e.display_name), 200),
            e.id_number, CASE WHEN v_cnss THEN btrim(e.cnss_number) END,  -- P1-17: NULL outside the CNSS
            btrim(e.trade), e.hired_on, p_paid_on, p_layout, app.current_user_id())
    ON CONFLICT (company_id, payslip_id) DO NOTHING;
    -- Two first prints at once: the first one's row wins, both answer it.
    SELECT * INTO m FROM public.payslip_mentions x WHERE x.company_id = c AND x.payslip_id = p.id;
  END IF;

  RETURN jsonb_build_object(
    'id', p.id, 'employee_id', p.employee_id, 'year', p.year, 'month', p.month, 'number', p.display_number,
    'status', p.status, 'cancelled_at', p.cancelled_at, 'run_number', r.number, 'posted_at', r.posted_at,
    'pay_basis', p.pay_basis, 'pay_method', p.pay_method, 'dependents', p.dependents, 'days_declared', p.days_declared,
    'totals', p.totals,
    'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                'position', x.position, 'rubric', x.rubric_code, 'kind', x.kind, 'label_fr', x.label_fr, 'label_ar', x.label_ar,
                'ledger_key', x.ledger_key, 'quantity', x.quantity, 'unit', x.unit, 'base_centimes', x.base_centimes,
                'rate_bp', x.rate_bp, 'gain_centimes', x.gain_centimes, 'deduction_centimes', x.deduction_centimes,
                'employer_centimes', x.employer_centimes) ORDER BY x.position), '[]'::jsonb)
                FROM public.payslip_lines x WHERE x.company_id = c AND x.payslip_id = p.id),
    'mentions', jsonb_build_object(
      'employer_name', m.employer_name, 'employer_address', m.employer_address, 'employer_cnss', m.employer_cnss,
      'employer_ice', m.employer_ice, 'employer_tax_id', m.employer_tax_id, 'employee_name', m.employee_name,
      'employee_cin', m.employee_cin, 'employee_cnss', m.employee_cnss, 'employee_job', m.employee_job,
      'employee_hired_on', m.employee_hired_on, 'paid_on', m.paid_on, 'layout_version', m.layout_version, 'printed_at', m.printed_at));
END $$;
ALTER FUNCTION app.payroll_payslip_print(uuid, date, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_payslip_print(uuid, date, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.payroll_payslip_print(uuid, date, text) TO app_user;

-- Pay run payments settle the wages account for a whole run. They do not identify a beneficiary.
-- Preserve the first-print mentions and the v1 entry point, including its payroll.view checks.
CREATE OR REPLACE FUNCTION app.payroll_payslip_statement(p_payslip uuid, p_planned_on date, p_layout text)
  RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_doc jsonb;
  v_run uuid;
  v_pay jsonb;
  v_wages jsonb;
  v_dates jsonb;
  v_state text;
BEGIN
  v_doc := app.payroll_payslip_print(p_payslip, p_planned_on, p_layout);
  SELECT p.run_id INTO STRICT v_run FROM public.payslips p
   WHERE p.company_id = app.current_company_id() AND p.id = p_payslip;
  v_pay := app.payroll_run_payments_list(v_run);
  v_wages := v_pay #> '{totals,wages}';

  -- A reprint carries dates only. Never put bank details, notes or other people's pay on a slip.
  SELECT coalesce(jsonb_agg(day ORDER BY day), '[]'::jsonb) INTO v_dates
    FROM (SELECT DISTINCT x ->> 'paid_on' AS day
            FROM jsonb_array_elements(v_pay -> 'payments') x WHERE x ->> 'kind' = 'wages') d;
  v_state := CASE
    WHEN v_doc ->> 'status' = 'annule' THEN 'cancelled'
    WHEN (v_wages ->> 'due_centimes')::bigint = 0 THEN 'nothing_due'
    WHEN jsonb_array_length(v_dates) = 0 THEN 'unpaid'
    WHEN (v_wages ->> 'remaining_centimes')::bigint = 0 THEN 'settled'
    ELSE 'partial'
  END;
  RETURN v_doc || jsonb_build_object('settlement', jsonb_build_object('state', v_state, 'dates', v_dates));
END $$;
ALTER FUNCTION app.payroll_payslip_statement(uuid, date, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_payslip_statement(uuid, date, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.payroll_payslip_statement(uuid, date, text) TO app_user;

-- Pay run payments settle the wages account for a whole run. They do not identify a beneficiary.
-- Preserve the first-print mentions and the v1 entry point, including its payroll.view checks.
CREATE FUNCTION app.payroll_payslip_statement(p_payslip uuid, p_planned_on date, p_layout text)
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

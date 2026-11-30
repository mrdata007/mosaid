-- Payroll C6: reads of a posted run, and the payroll row of app.ledger_checks.
--   * app.payroll_payslips_list(run) (payroll.view): the run's payslips with their lines, as stored at posting.
--   * app.payroll_run_get restated from 0958_pay_run_check.sql:209: + the posting and reversal columns (number,
--     posted_by / at, ledger_entry_id, reversed_by / at, reverse_reason); freshness and the live warnings only for a
--     run still in brouillon / verifie: a posted or reversed run is frozen (fresh true, no warnings, never stale).
--   * app._ledger_checks_payroll(as_of) + app.ledger_checks restated from 0313_ledger_checks_union.sql:17 (one more
--     RETURN QUERY line). Row payroll_net_due (information, not blocking in C6): the balance of the account(s) of rule
--     key payroll_net (4432 by default) against the net to pay of the runs posted (minus reversed) from books_start.
--     No wage payment can be recorded before C8, so every wage paid outside Mosaid shows here as a difference: C8 adds
--     the payments and makes the row blocking, and adds the 3431 row (advances outstanding).

-- ---------------------------------------------------------------------------------------------
-- 1. Payslips of a run (payroll.view)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.payroll_payslips_list(p_run uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  IF p_run IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.pay_runs r WHERE r.company_id = c AND r.id = p_run) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'id', p.id, 'employee_id', p.employee_id, 'display_name', e.display_name, 'year', p.year, 'month', p.month,
             'number', p.display_number, 'status', p.status, 'cancelled_at', p.cancelled_at, 'pay_basis', p.pay_basis,
             'pay_method', p.pay_method, 'dependents', p.dependents, 'days_declared', p.days_declared,
             'gross_centimes', p.gross_centimes, 'net_taxable_centimes', p.net_taxable_centimes, 'ir_centimes', p.ir_centimes,
             'net_centimes', p.net_centimes, 'net_to_pay_centimes', p.net_to_pay_centimes,
             'employer_total_centimes', p.employer_total_centimes, 'totals', p.totals, 'file_id', p.file_id,
             'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                         'position', l.position, 'rubric', l.rubric_code, 'kind', l.kind, 'label_fr', l.label_fr, 'label_ar', l.label_ar,
                         'quantity', l.quantity, 'unit', l.unit, 'base_centimes', l.base_centimes, 'rate_bp', l.rate_bp,
                         'gain_centimes', l.gain_centimes, 'deduction_centimes', l.deduction_centimes,
                         'employer_centimes', l.employer_centimes) ORDER BY l.position), '[]'::jsonb)
                         FROM public.payslip_lines l WHERE l.company_id = p.company_id AND l.payslip_id = p.id))
           ORDER BY p.number)
      FROM public.payslips p
      JOIN public.employees e ON e.company_id = p.company_id AND e.id = p.employee_id
     WHERE p.company_id = c AND p.run_id = p_run), '[]'::jsonb);
END $$;
ALTER FUNCTION app.payroll_payslips_list(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_payslips_list(uuid) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.payroll_payslips_list(uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. One run (restated from 0958: + posting and reversal columns)
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.payroll_run_get(p_run uuid) RETURNS jsonb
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
  -- A posted or reversed run is what was posted: no recompute, never stale (C12 handles later corrections).
  v_fresh := r.status IN ('valide', 'annule')
             OR (r.computed_at IS NOT NULL AND r.stale_at IS NULL AND app._payroll_run_fresh(p_run));
  RETURN jsonb_build_object(
    'id', r.id, 'year', r.year, 'month', r.month, 'kind', r.kind, 'status', r.status,
    'prepared_by', r.prepared_by, 'computed_by', r.computed_by, 'computed_at', r.computed_at,
    'checked_by', r.checked_by, 'checked_at', r.checked_at, 'self_checked', r.self_checked,
    'stale_at', r.stale_at, 'stale_reason', r.stale_reason, 'fresh', v_fresh,
    'number', r.number, 'posted_by', r.posted_by, 'posted_at', r.posted_at, 'ledger_entry_id', r.ledger_entry_id,
    'reversed_by', r.reversed_by, 'reversed_at', r.reversed_at, 'reverse_reason', r.reverse_reason,
    'legal', coalesce(r.params_snapshot -> 'legal', '[]'::jsonb),
    'warnings', CASE WHEN r.status IN ('valide', 'annule') THEN '[]'::jsonb ELSE app._payroll_run_warnings(p_run, v_fresh) END,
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
ALTER FUNCTION app.payroll_run_get(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_run_get(uuid) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.payroll_run_get(uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. Ledger check: wages due (reads the ledger side only, never a pay table)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app._ledger_checks_payroll(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_zero    uuid[] := app._ledger_zeroing_ids(app.current_company_id(), p_as_of);
    v_set     public.ledger_settings;
    v_exp     bigint;
    v_act     bigint;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR NOT v_set.live OR NOT EXISTS (SELECT 1 FROM public.ledger_pay_run_events e WHERE e.company_id = v_company) THEN
      RETURN;
    END IF;
    SELECT coalesce(sum(coalesce((x ->> 'credit')::bigint, 0) - coalesce((x ->> 'debit')::bigint, 0)), 0) INTO v_exp
      FROM public.ledger_pay_run_events e
      CROSS JOIN LATERAL jsonb_array_elements(e.lines) x
     WHERE e.company_id = v_company AND x ->> 'key' = 'payroll_net'
       AND e.event_date >= coalesce(v_set.books_start, date '0001-01-01') AND (p_as_of IS NULL OR e.event_date <= p_as_of);
    SELECT coalesce(sum(l.credit_centimes - l.debit_centimes), 0) INTO v_act
      FROM public.ledger_lines l
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)))
       AND l.account_id IN (SELECT r.account_id FROM public.ledger_account_rules r WHERE r.company_id = v_company AND r.key = 'payroll_net');
    RETURN QUERY SELECT 'payroll_net_due'::text, 'Rémunérations dues : solde = paie validée non payée'::text, v_exp, v_act, v_act - v_exp, false;
  END
  $$;
ALTER FUNCTION app._ledger_checks_payroll(date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ledger_checks_payroll(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._ledger_checks_payroll(date) TO app_user;

-- Restated from 0313_ledger_checks_union.sql:17. One change: + the payroll row.
CREATE OR REPLACE FUNCTION app.ledger_checks(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_dr      bigint;
    v_cr      bigint;
    v_bad     bigint;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT coalesce(sum(l.debit_centimes), 0), coalesce(sum(l.credit_centimes), 0) INTO v_dr, v_cr
      FROM public.ledger_lines l
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of);
    SELECT count(*) INTO v_bad
      FROM public.ledger_unbalanced u
      JOIN public.ledger_entries e ON e.company_id = u.company_id AND e.id = u.entry_id
     WHERE u.company_id = v_company AND (p_as_of IS NULL OR e.entry_date <= p_as_of);
    RETURN QUERY SELECT 'balanced'::text, 'Total des débits = total des crédits'::text, v_dr, v_cr, v_cr - v_dr, true;
    RETURN QUERY SELECT 'unbalanced_entries'::text, 'Écritures déséquilibrées'::text, 0::bigint, v_bad, v_bad, true;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_sales(p_as_of) a;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_purchases(p_as_of) a;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_treasury(p_as_of) a;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_stock(p_as_of) a;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_activation(p_as_of) a;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_periods(p_as_of) a;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_vat(p_as_of) a;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_payroll(p_as_of) a;
  END
  $$;
ALTER FUNCTION app.ledger_checks(date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.ledger_checks(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ledger_checks(date) TO app_user;

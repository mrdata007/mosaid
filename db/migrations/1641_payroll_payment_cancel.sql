-- 1641 A wrong pay run payment can be cancelled. (REVIEW STOP: money; payroll).
--
-- Before: app.payroll_run_reverse_once refused a paid run ('payments_exist': "cancel that payment first") but nothing could cancel
-- a payment recorded by app.payroll_run_pay_once: a wrong date, amount or account stayed for ever, and so did the run.
--
-- 1. public.pay_run_payments: cancelled_at, cancelled_by, cancel_reason. Written once, together; the payment itself never changes
--    and is never deleted.
-- 2. app.payroll_run_payment_cancel_once (owner only, a reason; the PIN is the API's step-up). Same rules as
--    app.payroll_occasional_reverse_once: the month of the payment must be open. A payment dated before the books start is refused
--    (period_locked), as recording one is: its money came in with the opening balances.
--    Cash goes back into its register ('reversal', on the day of the payment, as the accounting entry).
-- 3. Accounting: the payment's stored lines swapped, event 'pay_cancel', same day. Books live: the payment's entry is reversed.
--    Books off or paused: both wait together and are replayed in order, as the cheque rejections of 1189.
-- 4. Every reader of pay_run_payments leaves the cancelled ones out. app.payroll_run_payments_list answers them apart
--    ('cancelled'), so the payslip (1509) sees live payments only.
-- 5. app._payroll_run_build: a person paid by the day or the hour with no time at all gets the notice 'no_time_counted' (a payslip
--    of 0 DH could be posted without a word).
--
-- Patched in place, from: payroll_run_reverse_once 1035, payroll_run_pay_once 1637, payroll_run_payments_list 1001,
-- _payroll_run_transfer_data 1037, _payroll_transfer_batch_record 1260, _cash_forecast_tax_payroll_lines 1192,
-- money_tax_social 1547, _ledger_from_pay_run 1189, _ledger_lines_cash_movement 1601, _payroll_run_build 1178.

-- ---------------------------------------------------------------------------------------------
-- 1. The cancellation, on the payment's own row
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.pay_run_payments
  ADD COLUMN cancelled_at  timestamptz,
  ADD COLUMN cancelled_by  uuid,
  ADD COLUMN cancel_reason text CHECK (cancel_reason IS NULL
                                       OR (cancel_reason = btrim(cancel_reason) AND char_length(cancel_reason) BETWEEN 1 AND 300)),
  ADD CONSTRAINT pay_run_payments_cancel_check CHECK (num_nulls(cancelled_at, cancelled_by, cancel_reason) IN (0, 3)),
  ADD CONSTRAINT pay_run_payments_cancelled_by_fkey FOREIGN KEY (company_id, cancelled_by)
    REFERENCES public.memberships (company_id, user_id);

CREATE OR REPLACE FUNCTION app.tg_pay_run_payments_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['ledger_entry_id', 'cancelled_at', 'cancelled_by', 'cancel_reason'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['ledger_entry_id', 'cancelled_at', 'cancelled_by', 'cancel_reason'])
     OR OLD.cancelled_at IS NOT NULL
     OR (OLD.ledger_entry_id IS NOT NULL AND NEW.ledger_entry_id IS DISTINCT FROM OLD.ledger_entry_id)
     OR (NEW.cancelled_at IS NULL AND OLD.ledger_entry_id IS NOT NULL) THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER audit_row ON public.pay_run_payments;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.pay_run_payments
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('amount_centimes', 'reference', 'note', 'cancel_reason');

ALTER TABLE public.ledger_payroll_settlement_events
  DROP CONSTRAINT ledger_payroll_settlement_events_source_event_check,
  ADD CONSTRAINT ledger_payroll_settlement_events_source_event_check
    CHECK (source_event IN ('pay', 'advance', 'cheque_rejected', 'cheque_cancelled', 'pay_cancel'));

-- ---------------------------------------------------------------------------------------------
-- 2. The readers and the ledger
-- ---------------------------------------------------------------------------------------------
SET LOCAL check_function_bodies = off;
DO $patch$
DECLARE
  r record;
  body text;
  n integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('app.payroll_run_reverse_once(uuid,uuid,text)', 1,
     $o$WHERE p.company_id = c AND p.run_id = p_run) THEN$o$,
     $n$WHERE p.company_id = c AND p.run_id = p_run AND p.cancelled_at IS NULL) THEN$n$),
    ('app.payroll_run_pay_once(uuid,uuid,text,text,date,bigint,uuid,uuid,text,text)', 1,
     $o$AND p.kind = p_kind;$o$,
     $n$AND p.kind = p_kind AND p.cancelled_at IS NULL;$n$),
    ('app.payroll_run_pay_once(uuid,uuid,text,text,date,bigint,uuid,uuid,text,text)', 1,
     $o$AND p.kind = 'wages' AND p.method <> 'virement';$o$,
     $n$AND p.kind = 'wages' AND p.method <> 'virement' AND p.cancelled_at IS NULL;$n$),
    ('app._payroll_run_transfer_data(uuid,uuid)', 1,
     $o$WHERE p.company_id = c AND p.run_id = p_run AND p.kind = 'wages';$o$,
     $n$WHERE p.company_id = c AND p.run_id = p_run AND p.kind = 'wages' AND p.cancelled_at IS NULL;$n$),
    ('app._payroll_transfer_batch_record(uuid,text,uuid,integer,bigint,text,text,jsonb,boolean)', 1,
     $o$WHERE p.company_id = c AND p.run_id = p_run AND p.kind = 'wages';$o$,
     $n$WHERE p.company_id = c AND p.run_id = p_run AND p.kind = 'wages' AND p.cancelled_at IS NULL;$n$),
    ('app._cash_forecast_tax_payroll_lines(uuid,date,date)', 3,
     $o$FROM public.pay_run_payments p WHERE p.company_id = p_company AND p.run_id = pr.id$o$,
     $n$FROM public.pay_run_payments p WHERE p.company_id = p_company AND p.run_id = pr.id AND p.cancelled_at IS NULL$n$),
    ('app._cash_forecast_tax_payroll_lines(uuid,date,date)', 1,
     $o$               AND p.method = 'cheque'
$o$,
     $n$               AND p.method = 'cheque' AND p.cancelled_at IS NULL
$n$),
    ('app.money_tax_social()', 1,
     $o$FROM public.pay_run_payments p WHERE p.company_id = c AND p.run_id = r.id$o$,
     $n$FROM public.pay_run_payments p WHERE p.company_id = c AND p.run_id = r.id AND p.cancelled_at IS NULL$n$),
    ('app.payroll_run_payments_list(uuid)', 2,
     $o$   WHERE p.company_id = c AND p.run_id = p_run;$o$,
     $n$   WHERE p.company_id = c AND p.run_id = p_run AND p.cancelled_at IS NULL;$n$),
    ('app.payroll_run_payments_list(uuid)', 1,
     $o$    'payments', v_payments
$o$,
     $n$    'payments', v_payments,
    'cancelled', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id', p.id,
        'kind', p.kind,
        'method', p.method,
        'paid_on', p.paid_on,
        'amount_centimes', p.amount_centimes,
        'cancelled_at', p.cancelled_at,
        'cancel_reason', p.cancel_reason
      ) ORDER BY p.cancelled_at DESC, p.id DESC), '[]'::jsonb)
        FROM public.pay_run_payments p
       WHERE p.company_id = c AND p.run_id = p_run AND p.cancelled_at IS NOT NULL
    )
$n$),
    ('app._ledger_from_pay_run(uuid,text)', 3,
     $o$'cheque_rejected', 'cheque_cancelled') THEN$o$,
     $n$'cheque_rejected', 'cheque_cancelled', 'pay_cancel') THEN$n$),
    ('app._payroll_run_build(uuid,uuid)', 1,
     $o$  RETURN jsonb_build_object('excluded_reason', NULL, 'inputs', v_inputs,$o$,
     $n$  -- 1641: paid by the day or the hour and nothing counted, worked or paid: a payslip of 0 DH. Said, never blocking (the
  -- person may not have worked), and not repeated when the time itself already has a blocking point.
  IF v_basis IN ('jour', 'heure')
     AND coalesce((v_inputs ->> 'full_days')::numeric, 0) = 0 AND coalesce((v_inputs ->> 'half_days')::numeric, 0) = 0
     AND coalesce((v_inputs ->> 'worked_minutes')::numeric, 0) = 0 AND NOT v_inputs ? 'overtime_minutes' AND v_paid = 0
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_warn) w
                      WHERE w ->> 'code' IN ('time_source_unsupported', 'sheet_unvalidated', 'timesheet_unvalidated',
                                             'overtime_moved_exceeds', 'typed_input_ignored')) THEN
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'no_time_counted', 'blocking', false));
  END IF;

  RETURN jsonb_build_object('excluded_reason', NULL, 'inputs', v_inputs,$n$),
    ('app._ledger_lines_cash_movement(uuid)', 1,
     $o$    IF m.kind IN ('expense', 'reversal') THEN$o$,
     $n$    IF m.source_type = 'pay_run_payment' THEN  -- 1641: wages paid in cash, and their cancellation
      RETURN jsonb_build_object('skip', 'covered_by_pay_run');
    END IF;
    IF m.kind IN ('expense', 'reversal') THEN$n$)
  ) x(fn, times, old, new) LOOP
    body := pg_get_functiondef(r.fn::regprocedure);
    n := (length(body) - length(replace(body, r.old, ''))) / length(r.old);
    IF n <> r.times THEN
      RAISE EXCEPTION '1641: % is not the version expected (% for %)', r.fn, n, r.times;
    END IF;
    EXECUTE replace(body, r.old, r.new);
  END LOOP;
END $patch$;
SET LOCAL check_function_bodies = on;

-- ---------------------------------------------------------------------------------------------
-- 3. Cancel a payment
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.payroll_run_payment_cancel_once(p_event uuid, p_payment uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'pay_run_pay_cancel';
  h text;
  v uuid;
  v_reason text := btrim(p_reason);
  v_run uuid;
  p public.pay_run_payments%ROWTYPE;
  v_post public.ledger_payroll_settlement_events;
  v_set public.ledger_settings;
  v_pstatus text;
  v_ystatus text;
BEGIN
  PERFORM app._payroll_guard('payroll.pay');
  IF NOT app.is_owner() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  IF p_payment IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF v_reason IS NULL OR v_reason = '' THEN
    RAISE EXCEPTION 'reason_required';
  END IF;
  IF char_length(v_reason) > 300 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_payment, v_reason)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;

  -- Lock order of app.payroll_run_pay_once: the run first, then ledger_settings, cash_register, ledger.
  SELECT x.run_id INTO v_run FROM public.pay_run_payments x WHERE x.company_id = c AND x.id = p_payment;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  PERFORM 1 FROM public.pay_runs x WHERE x.company_id = c AND x.id = v_run FOR UPDATE;
  SELECT * INTO STRICT p FROM public.pay_run_payments x WHERE x.company_id = c AND x.id = p_payment FOR UPDATE;
  IF p.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'already_decided';
  END IF;
  SELECT * INTO v_post FROM public.ledger_payroll_settlement_events x
   WHERE x.company_id = c AND x.source_id = p_payment AND x.source_event = 'pay';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;

  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = c FOR SHARE;
  IF v_set.books_start IS NOT NULL AND p.paid_on < v_set.books_start THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT fp.status, y.status INTO v_pstatus, v_ystatus
    FROM public.fiscal_periods fp JOIN public.fiscal_years y ON y.company_id = fp.company_id AND y.id = fp.fiscal_year_id
   WHERE fp.company_id = c AND p.paid_on BETWEEN fp.start_date AND fp.end_date;
  IF v_ystatus = 'closed' THEN
    RAISE EXCEPTION 'year_closed';
  ELSIF v_pstatus IS NOT NULL AND v_pstatus <> 'open' THEN
    RAISE EXCEPTION 'period_locked';
  END IF;

  IF p.method = 'especes' THEN
    PERFORM app._post_cash(p.cash_register_id, 'reversal', p.amount_centimes, p.paid_on, 'pay_run_payment', p.id);
  END IF;
  INSERT INTO public.ledger_payroll_settlement_events (
    company_id, source_id, source_event, kind, event_date, journal_code, label, lines, total_centimes
  ) VALUES (
    c, p.id, 'pay_cancel', v_post.kind, v_post.event_date, v_post.journal_code, left('Annulation ' || v_post.label, 200),
    app._ledger_swap_lines(v_post.lines), v_post.total_centimes
  );
  IF coalesce(v_set.live, false) THEN
    PERFORM app._ledger_from_pay_run(p.id, 'pay_cancel');
  END IF;
  UPDATE public.pay_run_payments x
     SET cancelled_at = now(), cancelled_by = app.current_user_id(), cancel_reason = v_reason
   WHERE x.company_id = c AND x.id = p.id;
  RETURN app._event_end(p_event, k, h, p.id);
END $$;
ALTER FUNCTION app.payroll_run_payment_cancel_once(uuid, uuid, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_run_payment_cancel_once(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.payroll_run_payment_cancel_once(uuid, uuid, text) TO app_user;

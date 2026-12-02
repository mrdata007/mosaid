-- 1170 (WIRING_AUDIT P0-2, MONEY - Fable review): a cheque / LCN already handed over to the supplier cannot be
-- cancelled (or bounced) through the generic payment status op.
--
-- Defect: supplier_payments.set_status -> app.set_payment_status_once (0055, its only definition) ->
-- app.set_payment_status (0035) accepted recorded -> cancelled on the payment created by app.instrument_give (0993)
-- and released its allocations (0035:557-561). The paper stayed 'given' and no longer reserves the bill
-- (0991:311-318 counts prepared / printed only), so the bill could be paid a second time, and the real cheque the
-- supplier still holds could no longer be recorded as cashed (cancelled -> cleared is refused).
--
-- Fix: the generic wrapper refuses, with issued_paper_managed, any move that releases allocations ('bounced',
-- 'cancelled') on a payment linked to a handed-over paper (issued_instruments.state = 'given', payment_id = it)
-- whose payment is 'recorded', 'deposited' or 'cleared' (a cashed cheque is not bounced from the generic op either).
-- Those outcomes go through the cheque module (app.instrument_outcome, 0993: cashed -> rejected with a reason and
-- its PIN) or the bank-statement bounce. An already bounced / cancelled payment keeps invalid_transition (0035).
-- Moves that release nothing (deposited / cleared) stay as they were. app.set_payment_status itself is NOT changed:
-- app.instrument_outcome (0993:432) and the bank-statement match (0270:59, bounce / clear) call it directly and keep
-- working. Customer payments ('in') have no issued paper and are untouched.
--
-- Restated from 0055 (the last and only definition of app.set_payment_status_once); only the guard is new.
CREATE OR REPLACE FUNCTION app.set_payment_status_once(p_event uuid, p_payment_id uuid, p_direction text, p_status app.payment_status, p_on date)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    d text;
  BEGIN
    IF p_direction = 'in' THEN
      PERFORM app.require_permission('payments.record');
    ELSIF p_direction = 'out' THEN
      PERFORM app.require_permission('supplier_payments.record');
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := md5(jsonb_build_array(p_payment_id, p_direction, p_status, p_on)::text);
    v := app._event_begin(p_event, 'payment_status', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT x.direction INTO d FROM public.payments x WHERE x.company_id = app.current_company_id() AND x.id = p_payment_id;
    IF d IS DISTINCT FROM p_direction THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- 1170 (P0-2): a handed-over paper's open outcome belongs to the cheque module.
    IF p_status IN ('bounced', 'cancelled') AND EXISTS (
         SELECT 1
           FROM public.issued_instruments i
           JOIN public.payments x ON x.company_id = i.company_id AND x.id = i.payment_id
          WHERE i.company_id = app.current_company_id() AND i.payment_id = p_payment_id
            AND i.state = 'given' AND x.status = ANY ('{recorded,deposited,cleared}'::app.payment_status[])) THEN
      RAISE EXCEPTION 'issued_paper_managed';
    END IF;
    PERFORM app.set_payment_status(p_payment_id, p_status, p_on);
    RETURN app._event_end(p_event, 'payment_status', h, p_payment_id);
  END
  $$;
ALTER FUNCTION app.set_payment_status_once(uuid, uuid, text, app.payment_status, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_payment_status_once(uuid, uuid, text, app.payment_status, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_payment_status_once(uuid, uuid, text, app.payment_status, date) TO app_user;

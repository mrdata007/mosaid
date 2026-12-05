-- 1393: « Corriger la date payé jusqu'au » only corrects a subscription that exists (Fable's re-check of #380).
-- A company with no paid_until (a pilot or a free account, set 'active' by hand) must not get dates by accident:
-- the correction is refused with 'no_payment_yet' ("Enregistrez d'abord un paiement"). Restated from 1392.

CREATE OR REPLACE FUNCTION staff.set_paid_until_once(p_token_hash text, p_event uuid, p_company uuid, p_paid_until date, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'paidUntil', p_paid_until, 'reason', p_reason)::text);
    r jsonb;
    c public.companies;
    today date := app._casablanca_day(now());
    v_grace date;
  BEGIN
    r := staff._event_begin(p_event, 'set_paid_until', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL OR p_paid_until IS NULL OR p_paid_until < today - 60 OR p_paid_until > today + 800 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF c.plan_state = 'locked' THEN
      RAISE EXCEPTION 'company_locked';
    END IF;
    IF c.plan_state <> 'active' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF c.paid_until IS NULL THEN
      RAISE EXCEPTION 'no_payment_yet';
    END IF;
    v_grace := p_paid_until + app._subscription_grace_days();
    UPDATE public.companies SET paid_until = p_paid_until, grace_until = v_grace WHERE id = p_company;
    r := jsonb_build_object('companyId', p_company, 'paidUntil', p_paid_until, 'graceUntil', v_grace);
    PERFORM staff._audit('staff', v, 'company.set_paid_until', p_company, NULL, p_reason,
                         jsonb_build_object('paidUntil', c.paid_until, 'graceUntil', c.grace_until), r, p_event);
    RETURN staff._event_done(p_event, 'set_paid_until', h, v, r);
  END
  $$;

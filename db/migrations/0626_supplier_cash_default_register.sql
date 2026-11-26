-- 0626 (retest 2026-11-26): a supplier payment in cash (Espèces) without a chosen cash register uses the
-- company's till exactly as a customer cash payment does (0565 record_customer_payment_once):
--   - a register given by the caller is used as it is (the payment table still checks it belongs to the company);
--   - none given: the designated (default) register, or the only active one; none at all: "Caisse principale"
--     is made (rolled back with the payment when the till cannot cover it: insufficient_cash);
--   - several active registers and none designated: cash_default_required, nothing written.
-- Before, a cash supplier payment without cashRegisterId was refused by the payment table's CHECK
-- (cash <=> a register), so the web never offered Espèces unless a till was already chosen by hand.
-- Same body as 0047 otherwise; permission supplier_payments.record, replay by event id, owner and grants kept.
CREATE OR REPLACE FUNCTION app.record_supplier_payment_once(p_event uuid, p_supplier_id uuid, p_method app.payment_method, p_amount_centimes bigint,
                                                 p_paid_on date, p_instrument jsonb, p_cash_register_id uuid, p_allocations jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v uuid;
    h text;
    v_reg uuid := p_cash_register_id;
    active_count integer;
  BEGIN
    PERFORM app.require_permission('supplier_payments.record');
    v_company := app.current_company_id();
    h := md5(jsonb_build_array(p_supplier_id, p_method, p_amount_centimes, p_paid_on, coalesce(p_instrument, '{}'::jsonb), p_cash_register_id, coalesce(p_allocations, '[]'::jsonb))::text);
    v := app._event_begin(p_event, 'supplier_payment', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_method = 'cash' AND v_reg IS NULL THEN
      PERFORM app._lock_cash_registers();
      SELECT count(*), (array_agg(r.id ORDER BY r.is_default DESC, r.id))[1] INTO active_count, v_reg
        FROM public.cash_registers r WHERE r.company_id = v_company AND r.active;
      IF active_count = 0 THEN
        INSERT INTO public.cash_registers (company_id, name, active, is_default, created_by)
        VALUES (v_company, 'Caisse principale', true, true, app.current_user_id()) RETURNING id INTO v_reg;
      ELSIF active_count > 1 AND NOT EXISTS (
        SELECT 1 FROM public.cash_registers WHERE company_id = v_company AND id = v_reg AND is_default
      ) THEN
        RAISE EXCEPTION 'cash_default_required';
      END IF;
    END IF;
    v := app.record_supplier_payment(p_supplier_id, p_method, p_amount_centimes, p_paid_on, coalesce(p_instrument, '{}'::jsonb),
                                     v_reg, coalesce(p_allocations, '[]'::jsonb));
    RETURN app._event_end(p_event, 'supplier_payment', h, v);
  END
  $$;

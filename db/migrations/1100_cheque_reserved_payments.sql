-- Cheque follow-up. Both public allocation entry points call this private 0328 overload.
CREATE OR REPLACE FUNCTION app._allocate(p_payment_id uuid, p_document_id uuid, p_amount bigint, p_fiscal jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    p public.payments%ROWTYPE;
    v_kind text;
    v_status text;
    v_partner uuid;
    v_free bigint;
    v_id uuid;
  BEGIN
    SELECT * INTO p FROM public.payments x WHERE x.company_id = v_company AND x.id = p_payment_id;
    IF p_amount IS NULL OR p_amount <= 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p.status IN ('bounced', 'cancelled') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF p.direction = 'in' THEN
      SELECT i.kind::text, i.status::text, i.customer_id INTO v_kind, v_status, v_partner
        FROM public.invoices i WHERE i.company_id = v_company AND i.id = p_document_id FOR UPDATE;
    ELSE
      SELECT s.kind::text, s.status::text, s.supplier_id INTO v_kind, v_status, v_partner
        FROM public.supplier_invoices s WHERE s.company_id = v_company AND s.id = p_document_id FOR UPDATE;
    END IF;
    IF v_kind IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_kind = 'credit_note' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_status NOT IN ('posted', 'confirmed') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF v_partner IS DISTINCT FROM coalesce(p.customer_id, p.supplier_id) THEN
      RAISE EXCEPTION 'partner_mismatch';
    END IF;
    -- issued_save takes the same supplier-invoice lock. Check after acquiring it, including
    -- for a later allocation on a payment that already existed when the leaf was prepared.
    IF p.direction = 'out' AND EXISTS (SELECT 1 FROM app._instrument_reservations(p_document_id))
       AND NOT EXISTS (
         SELECT 1 FROM public.issued_instruments i
         JOIN public.issued_instrument_allocations a ON (a.company_id,a.issued_instrument_id)=(i.company_id,i.id)
         WHERE i.company_id=v_company AND i.payment_id=p.id AND i.state IN ('prepared','printed')
           AND i.supplier_id=p.supplier_id AND i.kind::app.payment_method=p.method
           AND a.document_id=p_document_id AND NOT a.released AND a.amount_centimes=p_amount
           AND a.fiscal=coalesce(p_fiscal,'{}'::jsonb)
       ) THEN
      RAISE EXCEPTION 'over_allocated';
    END IF;
    SELECT p.amount_centimes - coalesce(sum(a.amount_centimes), 0) INTO v_free
      FROM public.payment_allocations a
     WHERE a.company_id = v_company AND a.payment_id = p.id AND a.released_at IS NULL;
    IF p_amount > v_free OR p_amount > app._document_open(p.direction, p_document_id) THEN
      RAISE EXCEPTION 'over_allocated';
    END IF;
    INSERT INTO public.payment_allocations (company_id, payment_id, direction, invoice_id, supplier_invoice_id, amount_centimes,
                                            created_by,fiscal_evidence)
    VALUES (v_company, p.id, p.direction,
            CASE WHEN p.direction = 'in' THEN p_document_id END,
            CASE WHEN p.direction = 'out' THEN p_document_id END,
            p_amount, app.current_user_id(),p_fiscal)
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

ALTER FUNCTION app._allocate(uuid,uuid,bigint,jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._allocate(uuid,uuid,bigint,jsonb) FROM PUBLIC,app_user;

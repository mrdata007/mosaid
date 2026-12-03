-- 1174 (WIRING_AUDIT P1-18, MONEY): the bill allocation of a cheque / LCN already handed over to the supplier
-- cannot be released by hand ("Annuler le lettrage").
--
-- Defect: supplier_payments.release_allocation -> app.release_allocation_once (0074) -> app.release_allocation
-- (last definition 0328) released the allocation of the payment created by app.instrument_give (0993). The paper
-- stayed 'given' with the supplier and no longer reserves the bill (0991:311-318 counts prepared / printed only),
-- so the bill reopened and a second payment was accepted. Same family as P0-2 (1170).
--
-- Fix: refuse, with issued_paper_managed, when the allocation's payment is linked to a handed-over paper
-- (issued_instruments.state = 'given', payment_id = it) and the payment is 'recorded', 'deposited' or 'cleared'
-- (the same condition as 1170). Undoing such a cheque goes through the cheque module (app.instrument_outcome:
-- rejected / cancelled) or the bank-statement bounce, which release through app.set_payment_status, not here.
-- No cheque-module function calls app.release_allocation (its only caller is app.release_allocation_once).
-- A paper-linked payment already bounced / cancelled keeps today's behaviour. Customer payments ('in') have no
-- issued paper and are untouched.
--
-- Restated from 0328_locked_payment_settlement.sql:1219; only the guard is new.
CREATE OR REPLACE FUNCTION app.release_allocation(p_allocation_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
DECLARE a public.payment_allocations; p public.payments;
BEGIN
  SELECT * INTO a FROM public.payment_allocations WHERE company_id=app.current_company_id() AND id=p_allocation_id;
  IF NOT FOUND THEN
    IF NOT (app.has_permission('payments.record') OR app.has_permission('supplier_payments.record')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RAISE EXCEPTION 'not_found';
  END IF;
  p:=app._payment_for(a.payment_id);
  -- 1174 (P1-18): a handed-over paper's allocation belongs to the cheque module.
  IF p.status = ANY ('{recorded,deposited,cleared}'::app.payment_status[]) AND EXISTS (
       SELECT 1 FROM public.issued_instruments i
        WHERE i.company_id=p.company_id AND i.payment_id=p.id AND i.state='given') THEN
    RAISE EXCEPTION 'issued_paper_managed';
  END IF;
  PERFORM app._cgi_lock_document_months(p.company_id,coalesce(p.supplier_id,p.customer_id),p.direction,p.paid_on,
    ARRAY[coalesce(a.invoice_id,a.supplier_invoice_id)]);
  UPDATE public.payment_allocations SET released_at=now(),released_by=app.current_user_id()
    WHERE company_id=p.company_id AND id=a.id AND released_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'already_decided'; END IF;
END $$;
ALTER FUNCTION app.release_allocation(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.release_allocation(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.release_allocation(uuid) TO app_user;

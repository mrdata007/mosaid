-- 0677: cancelling a credit-note draft takes its locks in the order the other credit-note writes use (PR #63
-- review S3, on 0675).
--
-- 0675 re-prices, when a credit-note draft is cancelled, the other drafts that correct the same invoice lines. That
-- read must not race with a credit note being created or posted on the same invoice:
--   create_credit_note (0031) locks the corrected invoice first, then writes its draft;
--   post_credit_note  (0403) locks its draft first, then the corrected invoice.
-- Restated from 0029 (the latest body), one addition before the draft's own lock: for a credit note, lock every
-- draft credit note of the same corrected invoice (this one included) in id order, then the corrected invoice.
--   - against create: the new draft waits for the cancel (and is then priced without the cancelled one), or the
--     cancel waits for it and its trigger re-prices it;
--   - against post of draft B: both take B before the invoice, so neither waits on the other in a cycle;
--   - two cancels on the same invoice: the same id order.
-- An invoice (not a credit note) is cancelled exactly as before. Errors and rights unchanged.

CREATE OR REPLACE FUNCTION app.cancel_draft_invoice(p_invoice_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_status app.invoice_status;
    v_kind app.receivable_kind;
    v_corrects uuid;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    SELECT x.kind, x.corrects_invoice_id INTO v_kind, v_corrects FROM public.invoices x
     WHERE x.company_id = v_company AND x.id = p_invoice_id;
    IF v_kind = 'credit_note' AND v_corrects IS NOT NULL THEN
      PERFORM 1 FROM public.invoices x
       WHERE x.company_id = v_company AND x.kind = 'credit_note' AND x.status = 'draft' AND x.corrects_invoice_id = v_corrects
       ORDER BY x.id FOR UPDATE;
      PERFORM 1 FROM public.invoices x WHERE x.company_id = v_company AND x.id = v_corrects FOR UPDATE;
    END IF;
    SELECT x.status INTO v_status FROM public.invoices x
     WHERE x.company_id = v_company AND x.id = p_invoice_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    UPDATE public.invoices SET status = 'cancelled', cancelled_by = app.current_user_id(), cancelled_at = now()
     WHERE id = p_invoice_id;
  END
  $$;
ALTER FUNCTION app.cancel_draft_invoice(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.cancel_draft_invoice(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cancel_draft_invoice(uuid) TO app_user;

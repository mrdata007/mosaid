-- Sales documents use separate dispatch keys for the pro forma and its source.
-- Extend 1510 (including credit notes) and 1452. The existing prepare/claim
-- functions still own permission, quota, document locking and recipient lookup.
-- No invoicing, numbering, posting or state transitions occur here.
CREATE OR REPLACE FUNCTION app._sales_send_doc(p_kind text, p_id uuid)
  RETURNS TABLE (customer_id uuid, doc_status text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    IF v_company IS NULL THEN RAISE EXCEPTION 'not_member'; END IF;
    IF p_id IS NULL THEN RAISE EXCEPTION 'invalid_input'; END IF;
    IF p_kind IN ('quote', 'quote_proforma') THEN
      SELECT q.customer_id, q.status::text INTO customer_id, doc_status
        FROM public.quotes q WHERE q.company_id = v_company AND q.id = p_id;
    ELSIF p_kind IN ('order', 'order_proforma') THEN
      SELECT o.customer_id, o.status::text INTO customer_id, doc_status
        FROM public.sales_orders o WHERE o.company_id = v_company AND o.id = p_id;
    ELSIF p_kind = 'invoice' THEN
      SELECT i.customer_id, i.status::text INTO customer_id, doc_status
        FROM public.invoices i
       WHERE i.company_id = v_company AND i.id = p_id AND i.kind IN ('invoice', 'credit_note');
    ELSE
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF customer_id IS NULL THEN RAISE EXCEPTION 'not_found'; END IF;
    IF (p_kind = 'quote' AND doc_status NOT IN ('draft', 'sent'))
       OR (p_kind = 'quote_proforma' AND doc_status NOT IN ('draft', 'sent', 'accepted'))
       OR (p_kind = 'order' AND doc_status NOT IN ('open', 'closed'))
       OR (p_kind = 'order_proforma' AND doc_status <> 'open')
       OR (p_kind = 'invoice' AND doc_status <> 'posted') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    RETURN NEXT;
  END
  $$;

CREATE OR REPLACE FUNCTION app.sales_send_finish(p_outbox_id uuid, p_kind text, p_id uuid, p_to text, p_status text, p_error text DEFAULT NULL, p_save boolean DEFAULT false)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_to text := lower(btrim(coalesce(p_to, '')));
    v_customer uuid;
    v_record app.chatter_record_type;
    v_note text;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    IF p_outbox_id IS NULL OR p_kind IS NULL OR p_kind NOT IN ('quote', 'quote_proforma', 'order', 'order_proforma', 'invoice')
       OR p_id IS NULL OR p_status IS NULL OR p_status NOT IN ('sent', 'failed', 'unknown')
       OR (p_error IS NOT NULL AND length(p_error) > 80) OR length(v_to) > 254 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- Match the exact reserved document and recipient. No state recheck after
    -- delivery. The source may have been confirmed since the claim.
    UPDATE public.mail_outbox o
       SET status = p_status, error_code = p_error, updated_at = now(),
           sent_at = CASE WHEN p_status = 'sent' THEN now() ELSE o.sent_at END
     WHERE o.id = p_outbox_id AND o.company_id = v_company AND o.kind = 'document_send'
       AND o.recipient_kind = 'customer' AND o.status = 'sending'
       AND starts_with(o.period_key, 'doc:' || p_kind || ':' || p_id::text || ':')
     RETURNING o.recipient_id INTO v_customer;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    IF p_status = 'sent' THEN
      v_record := CASE
        WHEN p_kind IN ('order', 'order_proforma') THEN 'sales_order'
        WHEN p_kind IN ('quote', 'quote_proforma') THEN 'quote'
        ELSE 'invoice' END;
      IF (SELECT u.preferred_language FROM public.users u WHERE u.id = app.current_user_id()) = 'ar' THEN
        v_note := CASE WHEN p_kind IN ('quote_proforma', 'order_proforma')
                       THEN 'أُرسلت فاتورة أولية إلى ' ELSE 'أُرسل بريد إلكتروني إلى ' END || v_to || ' (ملف PDF مرفق).';
      ELSE
        v_note := CASE WHEN p_kind IN ('quote_proforma', 'order_proforma')
                       THEN 'Facture pro forma envoyée à ' ELSE 'E-mail envoyé à ' END || v_to || ' (PDF joint).';
      END IF;
      INSERT INTO public.record_notes (company_id, record_type, record_id, kind, author_user_id, body, client_event_id)
      VALUES (v_company, v_record, p_id, 'note', app.current_user_id(), v_note, p_outbox_id)
      ON CONFLICT (company_id, client_event_id) DO NOTHING;
      IF coalesce(p_save, false) THEN
        UPDATE public.customers c SET email = v_to
         WHERE c.company_id = v_company AND c.id = v_customer AND c.email IS NULL;
      END IF;
    END IF;
  END
  $$;

ALTER FUNCTION app._sales_send_doc(text, uuid) OWNER TO app_owner;
ALTER FUNCTION app.sales_send_finish(uuid, text, uuid, text, text, text, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._sales_send_doc(text, uuid),
  app.sales_send_finish(uuid, text, uuid, text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.sales_send_finish(uuid, text, uuid, text, text, text, boolean) TO app_user;

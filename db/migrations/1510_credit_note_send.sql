-- The sales mail outbox and chatter share the invoice record type for both issued documents.
-- Opening balances have no issued PDF. Never offer an unposted credit to the mailer.
CREATE OR REPLACE FUNCTION app._sales_send_doc(p_kind text, p_id uuid)
  RETURNS TABLE (customer_id uuid, doc_status text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    IF v_company IS NULL THEN RAISE EXCEPTION 'not_member'; END IF;
    IF p_kind IS NULL OR p_id IS NULL OR p_kind NOT IN ('quote', 'invoice') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_kind = 'quote' THEN
      SELECT q.customer_id, q.status::text INTO customer_id, doc_status
        FROM public.quotes q WHERE q.company_id = v_company AND q.id = p_id;
    ELSE
      SELECT i.customer_id, i.status::text INTO customer_id, doc_status
        FROM public.invoices i
       WHERE i.company_id = v_company AND i.id = p_id AND i.kind IN ('invoice', 'credit_note');
    END IF;
    IF customer_id IS NULL THEN RAISE EXCEPTION 'not_found'; END IF;
    IF (p_kind = 'quote' AND doc_status NOT IN ('draft', 'sent'))
       OR (p_kind = 'invoice' AND doc_status <> 'posted') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    RETURN NEXT;
  END
  $$;

ALTER FUNCTION app._sales_send_doc(text, uuid) OWNER TO app_owner;
-- Internal only, just like 1452. The existing prepare / claim / finish entry points keep their grants.
REVOKE EXECUTE ON FUNCTION app._sales_send_doc(text, uuid) FROM PUBLIC;

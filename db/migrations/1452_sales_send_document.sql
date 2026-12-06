-- 1452: send a quote or a posted invoice by e-mail from Ventes (flow gap #2, 2026-12-06).
-- REVIEW STOP: outgoing e-mail with a customer's personal data (address). No ledger posting, no stock.
--
-- The e-mail itself leaves from the API (POST /v1/sales/send-document: Brevo, From "<company> via Mosaid",
-- Reply-To the company's own e-mail, the document's PDF attached). The database holds the rules:
--   app.sales_send_prepare(kind, id)      sales.manage. What the preview shows (company name and e-mail, customer e-mail
--                                         and language, when it was last sent). Read only.
--   app.sales_send_claim(kind, id, to)    sales.manage. Refuses when the company has no e-mail (no Reply-To); the
--                                         customer's address may be typed when the card has none. One send at a time per document (a second tap while the first is
--                                         running, or just after it left, is refused); the company's daily e-mail cap
--                                         (mail_settings.daily_cap, shared with the other e-mails) -> quota_exceeded.
--                                         Writes the outbox row ('sending') and returns its id.
--   app.sales_send_finish(outbox, status) sales.manage. Closes the row; on 'sent' writes one line in the record's
--                                         history (chatter note "E-mail envoyé à ...", written by the sender)
--                                         and, when asked (p_save) and the card has no e-mail yet, keeps the typed address.
-- Marking a draft quote as sent is the existing quotes.send op, called by the route before it renders the PDF.
--
-- APPLIED LAST source restated: mail_outbox_kind_check <- 1203_collection_c1_handover.sql (the only later change
-- to that constraint; checked with git grep over db/migrations). Only change: 'document_send' is added.

ALTER TABLE public.mail_outbox DROP CONSTRAINT IF EXISTS mail_outbox_kind_check;
ALTER TABLE public.mail_outbox
  ADD CONSTRAINT mail_outbox_kind_check
  CHECK (kind IN ('c1_reminder', 'c2_quote', 'c3_statement', 'i1_owner', 'm1_new', 'm2_deadlines', 'collection_reminder', 'document_send'));

-- ---------------------------------------------------------------------------------------------
-- Internal: the document behind (kind, id), checked for the caller's company and for a sendable state.
-- Returns the customer id and the printed state; raises not_found / invalid_transition.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app._sales_send_doc(p_kind text, p_id uuid)
  RETURNS TABLE (customer_id uuid, doc_status text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF p_kind IS NULL OR p_id IS NULL OR p_kind NOT IN ('quote', 'invoice') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_kind = 'quote' THEN
      RETURN QUERY SELECT q.customer_id, q.status::text FROM public.quotes q WHERE q.company_id = v_company AND q.id = p_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      -- only a quote still open to the customer: draft (it is marked sent first) or sent
      IF (SELECT q.status::text FROM public.quotes q WHERE q.company_id = v_company AND q.id = p_id) NOT IN ('draft', 'sent') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    ELSE
      RETURN QUERY SELECT i.customer_id, i.status::text FROM public.invoices i WHERE i.company_id = v_company AND i.id = p_id AND i.kind::text = 'invoice';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      -- a draft has no number and prints "BROUILLON": only a confirmed invoice is sent
      IF (SELECT i.status::text FROM public.invoices i WHERE i.company_id = v_company AND i.id = p_id) <> 'posted' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    END IF;
  END
  $$;

CREATE FUNCTION app.sales_send_prepare(p_kind text, p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company  uuid;
    v_customer uuid;
    v_status   text;
    v_cust     record;
    v_name     text;
    v_email    text;
    v_last     timestamptz;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    SELECT d.customer_id, d.doc_status INTO v_customer, v_status FROM app._sales_send_doc(p_kind, p_id) d;
    SELECT c.name, c.email, c.preferred_language INTO v_cust
      FROM public.customers c WHERE c.company_id = v_company AND c.id = v_customer;
    SELECT coalesce(nullif(btrim(d.legal_name), ''), co.name), nullif(btrim(d.email), '')
      INTO v_name, v_email
      FROM public.companies co
      LEFT JOIN public.company_legal_details d ON d.company_id = co.id
     WHERE co.id = v_company;
    SELECT max(o.sent_at) INTO v_last
      FROM public.mail_outbox o
     WHERE o.company_id = v_company AND o.kind = 'document_send' AND o.status = 'sent'
       AND o.period_key LIKE 'doc:' || p_kind || ':' || p_id::text || ':%';
    RETURN jsonb_build_object(
      'kind', p_kind,
      'status', v_status,
      'companyName', v_name,
      'companyEmail', v_email,
      'customerId', v_customer,
      'customerName', v_cust.name,
      'customerEmail', v_cust.email,
      'language', coalesce(v_cust.preferred_language, 'fr'),
      'lastSentAt', v_last
    );
  END
  $$;

CREATE FUNCTION app.sales_send_claim(p_kind text, p_id uuid, p_to text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company    uuid;
    v_customer   uuid;
    v_status     text;
    v_prep       jsonb;
    v_to         text := lower(btrim(coalesce(p_to, '')));
    v_as_of      date;
    v_cap        integer;
    v_sent_today integer;
    v_outbox_id  uuid;
    v_prefix     text;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    -- invalid_transition / not_found come from the document check
    SELECT d.customer_id, d.doc_status INTO v_customer, v_status FROM app._sales_send_doc(p_kind, p_id) d;
    IF v_to = '' OR length(v_to) > 254 OR v_to !~ '^[^@[:space:],;<>"'']+@[^@[:space:],;<>"'']+\.[^@[:space:],;<>"'']+$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    -- one send at a time per document: no two e-mails from a double tap, whatever the answers' order
    PERFORM pg_advisory_xact_lock(hashtextextended('sales_send:' || v_company::text || ':' || p_id::text, 0));
    v_prefix := 'doc:' || p_kind || ':' || p_id::text || ':';
    IF EXISTS (
      SELECT 1 FROM public.mail_outbox o
       WHERE o.company_id = v_company AND o.kind = 'document_send' AND o.period_key LIKE v_prefix || '%'
         AND ((o.status = 'sending' AND o.updated_at > now() - interval '3 minutes')
              OR (o.status = 'sent' AND o.updated_at > now() - interval '20 seconds'))
    ) THEN
      RETURN jsonb_build_object('refusal', 'send_in_progress');
    END IF;

    -- the daily cap is exact: one send of the company at a time past this point (released at the end of the statement)
    PERFORM pg_advisory_xact_lock(hashtextextended('sales_send_cap:' || v_company::text, 0));

    v_prep := app.sales_send_prepare(p_kind, p_id);
    IF (v_prep ->> 'companyEmail') IS NULL THEN
      RETURN jsonb_build_object('refusal', 'company_email_missing');
    END IF;

    -- the company's daily cap, shared with the other e-mails (default 200)
    v_as_of := app.today();
    SELECT coalesce(ms.daily_cap, 200) INTO v_cap
      FROM (SELECT 1) one
      LEFT JOIN public.mail_settings ms ON ms.company_id = v_company;
    SELECT count(*)::integer INTO v_sent_today
      FROM public.mail_outbox x
     WHERE x.company_id = v_company
       AND x.status IN ('sending', 'sent', 'unknown')
       AND app._casablanca_day(coalesce(x.sent_at, x.updated_at)) = v_as_of;
    IF v_sent_today >= v_cap THEN
      RAISE EXCEPTION 'quota_exceeded';
    END IF;

    INSERT INTO public.mail_outbox (company_id, kind, recipient_kind, recipient_id, period_key, status, attempts)
    VALUES (v_company, 'document_send', 'customer', v_customer, v_prefix || left(replace(gen_random_uuid()::text, '-', ''), 16), 'sending', 1)
    RETURNING id INTO v_outbox_id;

    RETURN v_prep || jsonb_build_object('outboxId', v_outbox_id, 'companyId', v_company);
  END
  $$;

CREATE FUNCTION app.sales_send_finish(p_outbox_id uuid, p_kind text, p_id uuid, p_to text, p_status text, p_error text DEFAULT NULL, p_save boolean DEFAULT false)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_to      text := lower(btrim(coalesce(p_to, '')));
    v_prefix  text;
    v_customer uuid;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    IF p_outbox_id IS NULL OR p_kind IS NULL OR p_kind NOT IN ('quote', 'invoice') OR p_id IS NULL
       OR p_status IS NULL OR p_status NOT IN ('sent', 'failed', 'unknown')
       OR (p_error IS NOT NULL AND length(p_error) > 80) OR length(v_to) > 254 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    v_prefix := 'doc:' || p_kind || ':' || p_id::text || ':';
    UPDATE public.mail_outbox o
       SET status = p_status,
           error_code = p_error,
           updated_at = now(),
           sent_at = CASE WHEN p_status = 'sent' THEN now() ELSE o.sent_at END
     WHERE o.id = p_outbox_id
       AND o.company_id = v_company
       AND o.kind = 'document_send'
       AND o.period_key LIKE v_prefix || '%'
       AND o.status = 'sending';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_status = 'sent' THEN
      -- the record's history: one line, by the person who sent it (same table as app.post_note)
      INSERT INTO public.record_notes (company_id, record_type, record_id, kind, author_user_id, body, client_event_id)
      VALUES (v_company, p_kind::app.chatter_record_type, p_id, 'note', app.current_user_id(),
              'E-mail envoyé à ' || v_to || ' (PDF joint).', p_outbox_id)
      ON CONFLICT (company_id, client_event_id) DO NOTHING;
      -- the typed address stays on the card, only when the card has none (never overwrites one)
      IF coalesce(p_save, false) THEN
        -- no state check here: the e-mail has left, a quote accepted meanwhile must not undo the log or the row
        IF p_kind = 'quote' THEN
          SELECT q.customer_id INTO v_customer FROM public.quotes q WHERE q.company_id = v_company AND q.id = p_id;
        ELSE
          SELECT i.customer_id INTO v_customer FROM public.invoices i WHERE i.company_id = v_company AND i.id = p_id;
        END IF;
        UPDATE public.customers c SET email = v_to
         WHERE c.company_id = v_company AND c.id = v_customer AND c.email IS NULL;
      END IF;
    END IF;
  END
  $$;

ALTER FUNCTION app._sales_send_doc(text, uuid) OWNER TO app_owner;
ALTER FUNCTION app.sales_send_prepare(text, uuid) OWNER TO app_owner;
ALTER FUNCTION app.sales_send_claim(text, uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.sales_send_finish(uuid, text, uuid, text, text, text, boolean) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION
  app._sales_send_doc(text, uuid),
  app.sales_send_prepare(text, uuid),
  app.sales_send_claim(text, uuid, text),
  app.sales_send_finish(uuid, text, uuid, text, text, text, boolean)
  FROM PUBLIC;

-- app._sales_send_doc is only called by the three below (all SECURITY DEFINER, owned by app_owner): no grant.
GRANT EXECUTE ON FUNCTION
  app.sales_send_prepare(text, uuid),
  app.sales_send_claim(text, uuid, text),
  app.sales_send_finish(uuid, text, uuid, text, text, text, boolean)
  TO app_user;

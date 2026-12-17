-- 1566: supplier mail. An RFQ remains a draft for purchase confirmation and numbering.
-- Only a successful delivery can set the RFQ step. An order is never edited by sending mail.
ALTER TABLE public.suppliers ADD COLUMN IF NOT EXISTS email text
  CHECK (email IS NULL OR (email = lower(btrim(email)) AND length(email) <= 254
    AND email ~ '^[^@[:space:],;<>"'']+@[^@[:space:],;<>"'']+\.[^@[:space:],;<>"'']+$'));
ALTER TABLE public.purchase_orders ADD COLUMN IF NOT EXISTS rfq_sent_at timestamptz;

ALTER TABLE public.mail_outbox DROP CONSTRAINT IF EXISTS mail_outbox_recipient_kind_check;
ALTER TABLE public.mail_outbox ADD CONSTRAINT mail_outbox_recipient_kind_check
  CHECK (recipient_kind IN ('customer', 'member') OR (recipient_kind = 'supplier' AND kind = 'document_send'));

-- Same owner-only outbox as 0202, with a tenant-scoped supplier name.
CREATE OR REPLACE FUNCTION app.mail_outbox_list(p_limit integer)
  RETURNS TABLE (id uuid, created_at timestamptz, kind text, recipient_kind text, recipient_name text, period_key text,
                 status text, attempts integer, error_code text, sent_at timestamptz, created_local text, sent_local text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app.require_owner();
  BEGIN
    RETURN QUERY
      SELECT o.id, o.created_at, o.kind, o.recipient_kind,
             CASE o.recipient_kind WHEN 'customer' THEN cu.name WHEN 'supplier' THEN su.name ELSE us.display_name END,
             o.period_key, o.status, o.attempts, o.error_code, o.sent_at,
             app.casablanca_local(o.created_at), CASE WHEN o.sent_at IS NOT NULL THEN app.casablanca_local(o.sent_at) END
        FROM public.mail_outbox o
        LEFT JOIN public.customers cu ON o.recipient_kind = 'customer' AND cu.company_id = o.company_id AND cu.id = o.recipient_id
        LEFT JOIN public.suppliers su ON o.recipient_kind = 'supplier' AND su.company_id = o.company_id AND su.id = o.recipient_id
        LEFT JOIN public.users us ON o.recipient_kind = 'member' AND us.id = o.recipient_id
       WHERE o.company_id = c
       ORDER BY o.created_at DESC, o.id
       LIMIT least(greatest(coalesce(p_limit, 50), 1), 200);
  END
  $$;

CREATE OR REPLACE FUNCTION app.purchase_send_prepare(p_kind text, p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    d record;
    last_sent timestamptz;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    PERFORM app.require_permission('purchases.view');
    IF p_id IS NULL OR p_kind IS NULL OR p_kind NOT IN ('rfq', 'purchase_order') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT o.status::text AS status, o.supplier_id, s.name, s.email,
           app._doc_display_number('purchase_order', o.year, o.number) AS display_number,
           coalesce(nullif(btrim(l.legal_name), ''), co.name) AS company_name,
           nullif(btrim(l.email), '') AS company_email
      INTO d FROM public.purchase_orders o
      JOIN public.suppliers s ON s.company_id = o.company_id AND s.id = o.supplier_id
      JOIN public.companies co ON co.id = o.company_id
      LEFT JOIN public.company_legal_details l ON l.company_id = o.company_id
     WHERE o.company_id = c AND o.id = p_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    IF d.status <> (CASE WHEN p_kind = 'rfq' THEN 'draft' ELSE 'sent' END) THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.purchase_order_lines WHERE company_id = c AND purchase_order_id = p_id) THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    SELECT max(m.sent_at) INTO last_sent FROM public.mail_outbox m
     WHERE m.company_id = c AND m.recipient_id = d.supplier_id AND m.recipient_kind = 'supplier'
       AND m.kind = 'document_send' AND m.status = 'sent'
       AND starts_with(m.period_key, 'doc:' || p_kind || ':' || p_id::text || ':');
    RETURN jsonb_build_object(
      'id', p_id, 'kind', p_kind, 'displayNumber', d.display_number,
      'companyName', d.company_name, 'companyEmail', d.company_email,
      'supplierId', d.supplier_id, 'supplierName', d.name, 'supplierEmail', d.email,
      'canSave', app.has_permission('partners.edit'), 'lastSentAt', last_sent
    );
  END
  $$;

CREATE OR REPLACE FUNCTION app.purchase_send_claim(p_kind text, p_id uuid, p_to text, p_event uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    dest text := lower(btrim(coalesce(p_to, '')));
    prefix text := 'doc:' || p_kind || ':' || p_id::text || ':';
    prep jsonb;
    cap integer;
    today_local date := app.today();
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    IF p_event IS NULL OR p_id IS NULL OR length(dest) > 254
       OR dest !~ '^[^@[:space:],;<>"'']+@[^@[:space:],;<>"'']+\.[^@[:space:],;<>"'']+$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('purchase_send:' || c::text || ':' || p_id::text, 0));
    prep := app.purchase_send_prepare(p_kind, p_id);
    IF prep ->> 'companyEmail' IS NULL THEN
      RETURN jsonb_build_object('refusal', 'company_email_missing');
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.mail_outbox m
       WHERE m.company_id = c AND m.kind = 'document_send' AND m.recipient_kind = 'supplier'
         AND starts_with(m.period_key, prefix)
         AND ((m.status IN ('sending', 'unknown') AND m.updated_at > now() - interval '3 minutes')
           OR (m.status = 'sent' AND m.updated_at > now() - interval '20 seconds'))
    ) THEN
      RETURN jsonb_build_object('refusal', 'send_in_progress');
    END IF;
    -- Same advisory lock and Casablanca day as sales_send_claim (1452).
    PERFORM pg_advisory_xact_lock(hashtextextended('sales_send_cap:' || c::text, 0));
    SELECT coalesce((SELECT daily_cap FROM public.mail_settings WHERE company_id = c), 200) INTO cap;
    IF (SELECT count(*) FROM public.mail_outbox m WHERE m.company_id = c
          AND m.status IN ('sending', 'sent', 'unknown')
          AND app._casablanca_day(coalesce(m.sent_at, m.updated_at)) = today_local) >= cap THEN
      RAISE EXCEPTION 'quota_exceeded';
    END IF;
    -- A retry of the same click is refused even after the short double-click window.
    INSERT INTO public.mail_outbox (id, company_id, kind, recipient_kind, recipient_id, period_key, status, attempts)
    VALUES (p_event, c, 'document_send', 'supplier', (prep ->> 'supplierId')::uuid,
            prefix || left(replace(p_event::text, '-', ''), 16), 'sending', 1)
    ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN jsonb_build_object('refusal', 'send_in_progress'); END IF;
    RETURN prep || jsonb_build_object('outboxId', p_event);
  END
  $$;

CREATE OR REPLACE FUNCTION app.purchase_send_finish(p_outbox_id uuid, p_kind text, p_id uuid, p_to text,
                                        p_status text, p_error text, p_save boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    dest text := lower(btrim(coalesce(p_to, '')));
    supplier uuid;
    description text;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    IF p_id IS NULL OR p_outbox_id IS NULL OR p_kind IS NULL OR p_kind NOT IN ('rfq', 'purchase_order')
       OR p_status IS NULL OR p_status NOT IN ('sent', 'failed', 'unknown')
       OR length(p_error) > 80 OR length(dest) > 254
       OR dest !~ '^[^@[:space:],;<>"'']+@[^@[:space:],;<>"'']+\.[^@[:space:],;<>"'']+$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE public.mail_outbox m
       SET status = p_status, error_code = p_error, updated_at = now(),
           sent_at = CASE WHEN p_status = 'sent' THEN now() END
     WHERE m.company_id = c AND m.id = p_outbox_id AND m.kind = 'document_send'
       AND m.recipient_kind = 'supplier' AND m.status = 'sending'
       AND starts_with(m.period_key, 'doc:' || p_kind || ':' || p_id::text || ':')
    RETURNING m.recipient_id INTO supplier;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    IF p_status <> 'sent' THEN RETURN; END IF;
    IF p_kind = 'rfq' THEN
      UPDATE public.purchase_orders SET rfq_sent_at = now()
       WHERE company_id = c AND id = p_id AND supplier_id = supplier AND status = 'draft';
      description := 'Demande de prix envoyée par e-mail / أُرسل طلب عرض السعر بالبريد الإلكتروني';
    ELSE
      description := 'Bon de commande envoyé par e-mail / أُرسل أمر الشراء بالبريد الإلكتروني';
    END IF;
    INSERT INTO public.record_notes (company_id, record_type, record_id, kind, author_user_id, body, client_event_id)
    VALUES (c, 'purchase_order', p_id, 'note', app.current_user_id(), description || ' · ' || dest, p_outbox_id)
    ON CONFLICT (company_id, client_event_id) DO NOTHING;
    IF p_save AND app.has_permission('partners.edit') THEN
      UPDATE public.suppliers SET email = dest WHERE company_id = c AND id = supplier AND email IS NULL;
    END IF;
  END
  $$;

ALTER FUNCTION app.mail_outbox_list(integer) OWNER TO app_owner;
ALTER FUNCTION app.purchase_send_prepare(text, uuid) OWNER TO app_owner;
ALTER FUNCTION app.purchase_send_claim(text, uuid, text, uuid) OWNER TO app_owner;
ALTER FUNCTION app.purchase_send_finish(uuid, text, uuid, text, text, text, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.mail_outbox_list(integer), app.purchase_send_prepare(text, uuid),
  app.purchase_send_claim(text, uuid, text, uuid),
  app.purchase_send_finish(uuid, text, uuid, text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mail_outbox_list(integer), app.purchase_send_prepare(text, uuid),
  app.purchase_send_claim(text, uuid, text, uuid),
  app.purchase_send_finish(uuid, text, uuid, text, text, text, boolean) TO app_user;

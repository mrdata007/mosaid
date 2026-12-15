-- Durable Mosaid IA sales receipts. Only the normal sales ops touch business records.
-- The claim, business work and finish must use the same caller transaction.
CREATE TABLE public.agent_sale_receipts (
  company_id uuid NOT NULL REFERENCES public.companies(id),
  actor_id uuid NOT NULL REFERENCES public.users(id),
  request_id uuid NOT NULL,
  session_binding bytea,
  conversation_id uuid NOT NULL,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 64),
  digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  kind text NOT NULL CHECK (kind ~ '^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$'),
  refs jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, actor_id, request_id, ordinal)
);
ALTER TABLE public.agent_sale_receipts OWNER TO app_owner;
ALTER TABLE public.agent_sale_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agent_sale_receipts FROM PUBLIC, app_user;
-- No permissive policy or direct grants. Always scope any future access by actor and tenant.
CREATE POLICY agent_sale_private ON public.agent_sale_receipts AS RESTRICTIVE TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND actor_id = (SELECT app.current_user_id()))
  WITH CHECK (false);

-- SQL NULL claims the step. The transaction lock serializes all ordinals of a request,
-- including the first two callers when no receipt exists. Only finished steps persist.
CREATE FUNCTION app.agent_sale_receipt(p_conversation uuid, p_request uuid, p_ordinal integer,
                                      p_digest text, p_kind text, p_refs jsonb)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    u uuid := app.current_user_id();
    session_key text := nullif(current_setting('app.pin_session_hash', true), '');
    binding bytea := sha256(convert_to('agent_sale:' || session_key, 'UTF8'));
    r public.agent_sale_receipts%ROWTYPE;
  BEGIN
    PERFORM app.require_member();
    IF current_setting('app.ai_channel', true) IS DISTINCT FROM '1'
       OR NOT app._voice_chat_allowed()
       OR EXISTS (SELECT 1 FROM public.users x WHERE x.id = u AND x.is_shop_account)
       OR EXISTS (SELECT 1 FROM public.enrolled_devices x WHERE x.id = app.current_device_id() AND x.kind IN ('shop', 'connector')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_conversation IS NULL OR p_request IS NULL OR p_ordinal IS NULL OR p_ordinal NOT BETWEEN 1 AND 64
       OR p_digest IS NULL OR p_digest !~ '^[a-f0-9]{64}$'
       OR p_kind IS NULL OR p_kind !~ '^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('agent_sale:' || c::text || u::text || p_request::text, 0));
    -- Sessionless adapters have a distinct NULL binding. A supplied session must still be live.
    IF session_key IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM auth.sessions s
        WHERE s.token_hash = session_key AND s.company_id = c AND s.user_id = u
          AND s.device_id = app.current_device_id() AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
    ) THEN
      RAISE EXCEPTION 'no_session';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.companies x WHERE x.id = c AND x.text_chat) THEN
      RAISE EXCEPTION 'text_chat_off';
    END IF;
    IF NOT app._terms_ai_data_ok(c) THEN
      RAISE EXCEPTION 'ai_data_not_accepted';
    END IF;
    IF EXISTS (SELECT 1 FROM public.agent_sale_receipts a
               WHERE a.company_id = c AND a.actor_id = u AND a.request_id = p_request
                 AND (a.digest <> p_digest OR a.conversation_id <> p_conversation
                      OR a.session_binding IS DISTINCT FROM binding
                      OR a.created_at <= clock_timestamp() - interval '24 hours')) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO r FROM public.agent_sale_receipts a
      WHERE a.company_id = c AND a.actor_id = u AND a.request_id = p_request AND a.ordinal = p_ordinal;
    IF FOUND THEN
      IF r.kind <> p_kind OR p_refs IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      RETURN r.refs;
    END IF;
    IF p_refs IS NULL THEN
      PERFORM set_config('app.agent_conversation_id', p_conversation::text, true);
      RETURN NULL;
    END IF;
    -- No prompts, document content, secrets or totals in the journal.
    IF jsonb_typeof(p_refs) <> 'object' OR p_refs - ARRAY['customerId','quoteId','orderId','invoiceId'] <> '{}'::jsonb
       OR EXISTS (SELECT 1 FROM jsonb_each(p_refs) WHERE jsonb_typeof(value) <> 'string')
       OR (p_refs ? 'customerId' AND NOT EXISTS (SELECT 1 FROM public.customers WHERE company_id = c AND id = (p_refs->>'customerId')::uuid))
       OR (p_refs ? 'quoteId' AND NOT EXISTS (SELECT 1 FROM public.quotes WHERE company_id = c AND id = (p_refs->>'quoteId')::uuid))
       OR (p_refs ? 'orderId' AND NOT EXISTS (SELECT 1 FROM public.sales_orders WHERE company_id = c AND id = (p_refs->>'orderId')::uuid))
       OR (p_refs ? 'invoiceId' AND NOT EXISTS (SELECT 1 FROM public.invoices WHERE company_id = c AND id = (p_refs->>'invoiceId')::uuid)) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    INSERT INTO public.agent_sale_receipts(company_id, actor_id, request_id, session_binding, conversation_id, ordinal, digest, kind, refs)
      VALUES (c, u, p_request, binding, p_conversation, p_ordinal, p_digest, p_kind, p_refs);
    PERFORM set_config('app.agent_conversation_id', '', true);
    RETURN p_refs;
  END
  $$;
ALTER FUNCTION app.agent_sale_receipt(uuid, uuid, integer, text, text, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.agent_sale_receipt(uuid, uuid, integer, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.agent_sale_receipt(uuid, uuid, integer, text, text, jsonb) TO app_user;

-- Add separately to avoid rewriting historical audit rows. Existing audit triggers omit this column.
ALTER TABLE public.audit_log ADD COLUMN agent_conversation_id uuid;
ALTER TABLE public.audit_log ALTER COLUMN agent_conversation_id SET DEFAULT (
  CASE WHEN current_setting('app.ai_channel', true) = '1'
    THEN nullif(current_setting('app.agent_conversation_id', true), '')::uuid END
);

-- 0046 record_thread with attribution only on actual audited business changes.
-- Keep record access, field masking, note search, pagination and the public row shape intact.
CREATE OR REPLACE FUNCTION app.record_thread(p_type app.chatter_record_type, p_id uuid, p_before_at timestamptz, p_before_id text,
                                  p_limit integer, p_q text)
  RETURNS TABLE (item_id text, kind text, at timestamptz, author_id uuid, author_name text, author_face text, body text,
                 label_key text, value_kind text, old_value text, new_value text, at_text text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_table text := app._chatter_table(p_type);
    v_like text;
  BEGIN
    PERFORM app.chatter_require(p_type, p_id, false);
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 51 OR (p_q IS NOT NULL AND (btrim(p_q) = '' OR length(p_q) > 100))
       OR ((p_before_at IS NULL) <> (p_before_id IS NULL)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_like := '%' || replace(replace(replace(p_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
    RETURN QUERY
      WITH items AS (
        SELECT n.id::text AS item_id, n.kind, n.created_at AS at, n.author_user_id AS author_id, n.body,
               NULL::text AS label_key, NULL::text AS value_kind, NULL::text AS old_value, NULL::text AS new_value, NULL::uuid AS conversation_id
          FROM public.record_notes n
         WHERE n.company_id = c AND n.record_type = p_type AND n.record_id = p_id AND n.deleted_at IS NULL
           AND (p_q IS NULL OR n.body ILIKE v_like ESCAPE '\')
        UNION ALL
        SELECT 'audit:' || a.id || ':created', 'created', a.at, a.user_id, NULL, NULL, NULL, NULL, NULL, a.agent_conversation_id
          FROM public.audit_log a
         WHERE p_q IS NULL AND a.company_id = c AND a.table_name = v_table AND a.row_id = p_id::text AND a.action = 'insert'
        UNION ALL
        SELECT 'audit:' || a.id || ':' || f.column_name, 'tracking', a.at, a.user_id, NULL, f.label_key, f.value_kind,
               CASE f.value_kind
                 WHEN 'customer' THEN (SELECT x.name FROM public.customers x WHERE x.company_id = c AND x.id::text = a.old_row ->> f.column_name)
                 WHEN 'supplier' THEN (SELECT x.name FROM public.suppliers x WHERE x.company_id = c AND x.id::text = a.old_row ->> f.column_name)
                 WHEN 'user' THEN (SELECT x.display_name FROM public.users x WHERE x.id::text = a.old_row ->> f.column_name)
                 ELSE a.old_row ->> f.column_name END,
               CASE f.value_kind
                 WHEN 'customer' THEN (SELECT x.name FROM public.customers x WHERE x.company_id = c AND x.id::text = a.new_row ->> f.column_name)
                 WHEN 'supplier' THEN (SELECT x.name FROM public.suppliers x WHERE x.company_id = c AND x.id::text = a.new_row ->> f.column_name)
                 WHEN 'user' THEN (SELECT x.display_name FROM public.users x WHERE x.id::text = a.new_row ->> f.column_name)
                 ELSE a.new_row ->> f.column_name END, a.agent_conversation_id
          FROM public.audit_log a
          JOIN public.chatter_tracked_fields f ON f.record_type = p_type
         WHERE p_q IS NULL AND a.company_id = c AND a.table_name = v_table AND a.row_id = p_id::text AND a.action = 'update'
           AND (a.old_row ->> f.column_name) IS DISTINCT FROM (a.new_row ->> f.column_name)
           AND (f.needs_permission IS NULL OR app.has_permission(f.needs_permission))
      )
      SELECT i.item_id, i.kind, i.at, i.author_id, CASE WHEN i.conversation_id IS NULL THEN u.display_name
             ELSE coalesce(u.display_name, i.author_id::text) || ' · Mosaid IA · ' || i.conversation_id::text END,
             u.face_photo_path, i.body, i.label_key, i.value_kind, i.old_value, i.new_value, i.at::text
        FROM items i LEFT JOIN public.users u ON u.id = i.author_id
       WHERE p_before_at IS NULL OR (i.at, i.item_id) < (p_before_at, p_before_id)
       ORDER BY i.at DESC, i.item_id DESC
       LIMIT p_limit;
  END
  $$;
ALTER FUNCTION app.record_thread(app.chatter_record_type, uuid, timestamptz, text, integer, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.record_thread(app.chatter_record_type, uuid, timestamptz, text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_thread(app.chatter_record_type, uuid, timestamptz, text, integer, text) TO app_user;

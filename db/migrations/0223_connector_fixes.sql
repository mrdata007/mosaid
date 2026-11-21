-- 0223 connector fixes (MCP M3 follow-up; REVIEW STOP: security). Calls made by the lead for Ali, 2026-11-20.
-- 1. Company-wide draft cap: auth.connector_begin_draft gains p_company_drafts_minute / p_company_drafts_day
--    (API: MCP_COMPANY_DRAFTS_PER_MIN = 30, MCP_COMPANY_DRAFTS_PER_DAY = 300), counted over every connection of
--    the company, on top of the per-connection draft limits; answers drafts_limited. A per-company advisory
--    lock keeps two connections from both passing the last slot. Body otherwise as 0160.
-- 2. No duplicate quote on retry: app.create_quote_once(event, customer, lines, project, valid_until), kind
--    `quote_create` in public.client_events (no CHECK list on kinds since 0064 / 0074). quotes.create takes an
--    optional clientEventId and always calls the _once function: a NULL event = a plain app.create_quote, as before.
--    The quote draft tool sends the event id the database builds from connection + tool + arguments (0160),
--    so a retry after an API crash (quote committed, audit not finished, claim taken over after 2 minutes)
--    gets the same quote back instead of a second one.

DROP FUNCTION auth.connector_begin_draft(text, text, text[], text, text, text, integer, integer, integer, integer, integer);

-- 1. Company draft cap.
CREATE FUNCTION auth.connector_begin_draft(p_access_hash text, p_tool text, p_ops text[], p_fingerprint text, p_summary text,
                                           p_ip text, p_max_minute integer, p_max_day integer, p_company_max_day integer,
                                           p_drafts_minute integer, p_drafts_day integer,
                                           p_company_drafts_minute integer, p_company_drafts_day integer)
  RETURNS TABLE (call_id bigint, state text, event_id uuid, created_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c record;
    v_id bigint;
    v_key text;
    v_state text;
    v_claim public.ai_tool_calls;
    v_tools constant text[] := ARRAY['creer_devis_brouillon', 'creer_demande_de_prix_brouillon', 'proposer_facture_fournisseur', 'creer_demande_chantier'];
  BEGIN
    IF p_tool IS NULL OR NOT (p_tool = ANY (v_tools)) OR p_fingerprint IS NULL OR p_fingerprint !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO c FROM auth.connector_context(p_access_hash);
    IF NOT FOUND THEN
      RETURN;
    END IF;
    PERFORM 1 FROM auth.connectors cn WHERE cn.device_id = c.device_id FOR UPDATE;
    -- 0223: one company at a time here, so two connections cannot both slip under the company draft cap.
    PERFORM pg_advisory_xact_lock(hashtextextended('connector_drafts:' || c.company_id::text, 223));

    -- Limits: general (as connector_begin_call), then the draft tools of this connection.
    IF (SELECT count(*) FROM public.ai_tool_calls a WHERE a.device_id = c.device_id AND a.event = 'tool_call' AND a.result <> 'rate_limited' AND a.at > now() - interval '1 minute') >= p_max_minute
       OR (SELECT count(*) FROM public.ai_tool_calls a WHERE a.device_id = c.device_id AND a.event = 'tool_call' AND a.result <> 'rate_limited' AND a.at > now() - interval '1 day') >= p_max_day
       OR (SELECT count(*) FROM public.ai_tool_calls a WHERE a.company_id = c.company_id AND a.event = 'tool_call' AND a.result <> 'rate_limited' AND a.at > now() - interval '1 day') >= p_company_max_day THEN
      v_state := 'rate_limited';
    ELSIF (SELECT count(*) FROM public.ai_tool_calls a WHERE a.device_id = c.device_id AND a.event = 'tool_call' AND a.tool = ANY (v_tools) AND a.result <> 'rate_limited' AND a.at > now() - interval '1 minute') >= p_drafts_minute
       OR (SELECT count(*) FROM public.ai_tool_calls a WHERE a.device_id = c.device_id AND a.event = 'tool_call' AND a.tool = ANY (v_tools) AND a.result <> 'rate_limited' AND a.at > now() - interval '1 day') >= p_drafts_day
       -- 0223: the whole company's draft tools (every connection), on top of the per-connection limits.
       OR (SELECT count(*) FROM public.ai_tool_calls a WHERE a.company_id = c.company_id AND a.event = 'tool_call' AND a.tool = ANY (v_tools) AND a.result <> 'rate_limited' AND a.at > now() - interval '1 minute') >= p_company_drafts_minute
       OR (SELECT count(*) FROM public.ai_tool_calls a WHERE a.company_id = c.company_id AND a.event = 'tool_call' AND a.tool = ANY (v_tools) AND a.result <> 'rate_limited' AND a.at > now() - interval '1 day') >= p_company_drafts_day THEN
      v_state := 'drafts_limited';
    END IF;
    IF v_state IS NOT NULL THEN
      v_key := encode(sha256(convert_to(p_access_hash || '|' || coalesce(p_ip, ''), 'UTF8')), 'hex');
      IF NOT EXISTS (SELECT 1 FROM public.ai_tool_calls a WHERE a.limit_key = v_key AND a.at > now() - interval '1 minute') THEN
        INSERT INTO public.ai_tool_calls (company_id, user_id, device_id, vendor, client_name, event, tool, ops, args_fingerprint, args_summary,
                                          result, limit_key, finished_at)
          VALUES (c.company_id, c.user_id, c.device_id, c.vendor, c.client_name, 'tool_call', p_tool, coalesce(p_ops, '{}'), p_fingerprint,
                  left(p_summary, 300), 'rate_limited', v_key, now())
          RETURNING id INTO v_id;
      END IF;
      RETURN QUERY SELECT v_id, v_state, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;

    -- Scope: "Brouillons autorisés" off, or a read-only link -> refused (logged, finished).
    IF NOT ('mosaid.draft' = ANY (c.scopes)) THEN
      INSERT INTO public.ai_tool_calls (company_id, user_id, device_id, vendor, client_name, event, tool, ops, args_fingerprint, args_summary,
                                        result, finished_at)
        VALUES (c.company_id, c.user_id, c.device_id, c.vendor, c.client_name, 'tool_call', p_tool, coalesce(p_ops, '{}'), p_fingerprint,
                left(p_summary, 300), 'insufficient_scope', now())
        RETURNING id INTO v_id;
      RETURN QUERY SELECT v_id, 'insufficient_scope'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;

    -- The claim: the identical call's row, still pending or done.
    SELECT * INTO v_claim FROM public.ai_tool_calls a
     WHERE a.device_id = c.device_id AND a.tool = p_tool AND a.draft_key = p_fingerprint AND a.result IN ('pending', 'ok');
    IF FOUND AND v_claim.result = 'pending' AND v_claim.at <= now() - interval '2 minutes' THEN
      UPDATE public.ai_tool_calls a SET result = 'abandoned', finished_at = now() WHERE a.id = v_claim.id;
      v_claim := NULL;
    ELSIF FOUND AND v_claim.result = 'pending' THEN
      INSERT INTO public.ai_tool_calls (company_id, user_id, device_id, vendor, client_name, event, tool, ops, args_fingerprint, args_summary,
                                        result, finished_at)
        VALUES (c.company_id, c.user_id, c.device_id, c.vendor, c.client_name, 'tool_call', p_tool, coalesce(p_ops, '{}'), p_fingerprint,
                left(p_summary, 300), 'draft_busy', now())
        RETURNING id INTO v_id;
      RETURN QUERY SELECT v_id, 'busy'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;

    IF v_claim.id IS NOT NULL THEN
      -- Done before: a plain audit row (no claim), the API answers with the first draft.
      INSERT INTO public.ai_tool_calls (company_id, user_id, device_id, vendor, client_name, event, tool, ops, args_fingerprint, args_summary, result)
        VALUES (c.company_id, c.user_id, c.device_id, c.vendor, c.client_name, 'tool_call', p_tool, coalesce(p_ops, '{}'), p_fingerprint,
                left(p_summary, 300), 'pending')
        RETURNING id INTO v_id;
      v_state := 'replay';
    ELSE
      INSERT INTO public.ai_tool_calls (company_id, user_id, device_id, vendor, client_name, event, tool, ops, args_fingerprint, args_summary,
                                        result, draft_key)
        VALUES (c.company_id, c.user_id, c.device_id, c.vendor, c.client_name, 'tool_call', p_tool, coalesce(p_ops, '{}'), p_fingerprint,
                left(p_summary, 300), 'pending', p_fingerprint)
        RETURNING id INTO v_id;
      v_state := 'go';
    END IF;
    UPDATE auth.connectors cn SET last_used_at = now() WHERE cn.device_id = c.device_id;
    UPDATE auth.oauth_clients cl SET last_used_at = now() WHERE cl.client_id = c.client_id;
    RETURN QUERY SELECT v_id, v_state, auth._draft_event_id(c.device_id, p_tool, p_fingerprint), v_claim.created_id;
  END
  $$;

-- 2. Replay-safe quote creation (as 0052 / 0099 create_purchase_order_once).
CREATE FUNCTION app.create_quote_once(p_event uuid, p_customer_id uuid, p_lines jsonb, p_project_id uuid, p_valid_until date)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    -- No event (the web, as before 0223): a plain create, no replay record.
    IF p_event IS NULL THEN
      RETURN app.create_quote(p_customer_id, p_lines, p_project_id, p_valid_until);
    END IF;
    h := md5(jsonb_build_array(p_customer_id, p_lines, p_project_id, p_valid_until)::text);
    v := app._event_begin(p_event, 'quote_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.create_quote(p_customer_id, p_lines, p_project_id, p_valid_until);
    RETURN app._event_end(p_event, 'quote_create', h, v);
  END
  $$;

ALTER FUNCTION auth.connector_begin_draft(text, text, text[], text, text, text, integer, integer, integer, integer, integer, integer, integer) OWNER TO app_owner;
ALTER FUNCTION app.create_quote_once(uuid, uuid, jsonb, uuid, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.connector_begin_draft(text, text, text[], text, text, text, integer, integer, integer, integer, integer, integer, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.create_quote_once(uuid, uuid, jsonb, uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.connector_begin_draft(text, text, text[], text, text, text, integer, integer, integer, integer, integer, integer, integer) TO app_auth;
GRANT EXECUTE ON FUNCTION app.create_quote_once(uuid, uuid, jsonb, uuid, date) TO app_user;

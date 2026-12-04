-- 1301: the draft tools' list moves from a constant inside auth.connector_begin_draft (0160 / 0223) to a table,
-- auth.connector_draft_tools, so a branch that adds a draft tool INSERTs one row instead of restating the whole
-- function (two branches restating it would drop each other's tools, depending on merge order). Body otherwise
-- exactly 0223 (limits, scope, claim, replay). REVIEW STOP: security (connector).
-- Adds the two sales draft tools (api/src/mcp/tools-draft-sales.ts): creer_facture_brouillon (invoices.create, a
-- draft: no number, no ledger, no stock) and proposer_encaissement_client (payments.propose, 1300: nothing moves
-- until a person confirms with payments.record + PIN).
-- The API's map (DRAFT_TOOL_OPS, pinned by api/test/mcp-protocol.test.ts) stays the first lock; this list is the
-- database's: a tool not in it -> invalid_input, nothing logged as a draft.
-- Merge order with the stock-drafts branch (#323, 1310_ai_drafts, same table, same shape, same function body
-- reading the table): everything here is idempotent (IF NOT EXISTS, ON CONFLICT DO NOTHING, CREATE OR REPLACE
-- with the table-reading body), so 1301 is safe before or after 1310. 1310 must also say CREATE TABLE IF NOT
-- EXISTS / ON CONFLICT DO NOTHING for a fresh database (1301 runs first there).

CREATE TABLE IF NOT EXISTS auth.connector_draft_tools (
  tool text PRIMARY KEY CHECK (tool ~ '^[a-z][a-z_]{2,62}$')
);
ALTER TABLE auth.connector_draft_tools OWNER TO app_owner;
ALTER TABLE auth.connector_draft_tools ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON auth.connector_draft_tools FROM PUBLIC;

INSERT INTO auth.connector_draft_tools (tool) VALUES
  ('creer_devis_brouillon'),
  ('creer_demande_de_prix_brouillon'),
  ('proposer_facture_fournisseur'),
  ('creer_demande_chantier'),
  ('creer_facture_brouillon'),
  ('proposer_encaissement_client')
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION auth.connector_begin_draft(p_access_hash text, p_tool text, p_ops text[], p_fingerprint text, p_summary text,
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
    -- 1301: one row per draft tool (auth.connector_draft_tools).
    v_tools constant text[] := ARRAY(SELECT t.tool FROM auth.connector_draft_tools t ORDER BY t.tool);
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

ALTER FUNCTION auth.connector_begin_draft(text, text, text[], text, text, text, integer, integer, integer, integer, integer, integer, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.connector_begin_draft(text, text, text[], text, text, text, integer, integer, integer, integer, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.connector_begin_draft(text, text, text[], text, text, text, integer, integer, integer, integer, integer, integer, integer) TO app_auth;

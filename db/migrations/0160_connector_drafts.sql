-- 0160: AI connector draft tools (MCP plan M3, docs/superpowers/plans/2026-11-18-plan-mcp.md §3.2, §3.3).
-- NEW objects only, plus the restated guard of public.ai_tool_calls (same rule, one more frozen column).
--
-- 1. No duplicate on retry (assistants re-send calls).
--    - public.ai_tool_calls.draft_key: the fingerprint of the exact arguments (the API's sha256 of the
--      tool + its sorted JSON arguments, the optional `reference` text included), set ONLY on the audit
--      row of a draft call that claims the work. A partial UNIQUE index on (connection, tool, draft_key)
--      over the rows still 'pending' or 'ok' makes that row the claim:
--        pending -> the work runs now; ok (created_id set: CHECK) -> the draft exists, a repeat returns
--        it; any other result (refused, failed) -> the row leaves the index, the claim is released and
--        a retry runs again. ai_tool_calls stays append-only: the guard only lets 'pending' move once.
--    - A claim left 'pending' for more than 2 minutes (the API process died mid-call) is closed as
--      'abandoned' by the next identical call, which then claims again.
--    - The event id handed to the three ops that take a clientEventId (purchase_orders.create,
--      bills.propose, site_requests.draft) is a UUID built HERE from (connection device id, tool,
--      fingerprint): the token's rotation does not change it, and the op's own replay rule (0047 /
--      0052: same event + same content -> the first id) is the second lock. quotes.create has no
--      event id: the claim is its only lock.
-- 2. auth.connector_begin_draft: the draft tools' begin. Under the connection's row lock (as
--    auth.connector_begin_call): the general limits (connection per minute / day, company per day) AND
--    the draft limits (draft tool calls of the connection per minute / day), then the scope (the
--    connection must still hold mosaid.draft: "Brouillons autorisés" is re-read by connector_context),
--    then the claim, then the audit row. Refused calls are logged (rate_limited rows: at most one per
--    minute per (token, IP), never counted, as 0098). The end is auth.connector_end_call (0098).

-- ---------------------------------------------------------------------------------------------
-- 1. The claim column
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.ai_tool_calls ADD COLUMN draft_key text CHECK (draft_key ~ '^[0-9a-f]{64}$');
ALTER TABLE public.ai_tool_calls ADD CONSTRAINT ai_tool_calls_draft_key_check2
  CHECK (draft_key IS NULL OR (event = 'tool_call' AND tool IS NOT NULL AND device_id IS NOT NULL AND (result <> 'ok' OR created_id IS NOT NULL)));
CREATE UNIQUE INDEX ai_tool_calls_draft_claim_idx ON public.ai_tool_calls (device_id, tool, draft_key)
  WHERE draft_key IS NOT NULL AND result IN ('pending', 'ok');

-- 0098's guard, plus draft_key frozen (a claim never moves to other arguments).
CREATE OR REPLACE FUNCTION app.tg_ai_tool_calls_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN
      IF OLD.at > now() - interval '12 months' THEN
        RAISE EXCEPTION 'immutable_row';
      END IF;
      RETURN OLD;
    END IF;
    IF OLD.result <> 'pending' OR NEW.result = 'pending'
       OR (NEW.id, NEW.company_id, NEW.user_id, NEW.device_id, NEW.event, NEW.tool, NEW.args_fingerprint, NEW.args_summary, NEW.at, NEW.draft_key)
          IS DISTINCT FROM (OLD.id, OLD.company_id, OLD.user_id, OLD.device_id, OLD.event, OLD.tool, OLD.args_fingerprint, OLD.args_summary, OLD.at, OLD.draft_key) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Begin a draft call
-- ---------------------------------------------------------------------------------------------

-- The event id of a draft: (device, tool, fingerprint) -> a version-8 UUID (RFC 9562), stable across
-- token rotations.
CREATE FUNCTION auth._draft_event_id(p_device uuid, p_tool text, p_fingerprint text) RETURNS uuid
  LANGUAGE sql IMMUTABLE
  SET search_path = auth, public, pg_temp
  AS $$
    WITH h AS (SELECT encode(sha256(convert_to('mosaid-draft|' || p_device::text || '|' || p_tool || '|' || p_fingerprint, 'UTF8')), 'hex') AS x)
    SELECT (substr(x, 1, 8) || '-' || substr(x, 9, 4) || '-8' || substr(x, 14, 3) || '-a' || substr(x, 18, 3) || '-' || substr(x, 21, 12))::uuid
      FROM h
  $$;

-- state: 'go' (claimed: run the op; event_id for its clientEventId), 'replay' (created_id = the draft
-- made by the first identical call: run nothing that creates), 'busy' (the identical call is running
-- now), 'rate_limited' / 'drafts_limited' (refused, nothing counted), 'insufficient_scope' (the
-- connection lost mosaid.draft). No row = the token is not valid (401). call_id = the audit row
-- (null only for a refused call whose 'rate_limited' row was already written this minute).
CREATE FUNCTION auth.connector_begin_draft(p_access_hash text, p_tool text, p_ops text[], p_fingerprint text, p_summary text,
                                           p_ip text, p_max_minute integer, p_max_day integer, p_company_max_day integer,
                                           p_drafts_minute integer, p_drafts_day integer)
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

    -- Limits: general (as connector_begin_call), then the draft tools of this connection.
    IF (SELECT count(*) FROM public.ai_tool_calls a WHERE a.device_id = c.device_id AND a.event = 'tool_call' AND a.result <> 'rate_limited' AND a.at > now() - interval '1 minute') >= p_max_minute
       OR (SELECT count(*) FROM public.ai_tool_calls a WHERE a.device_id = c.device_id AND a.event = 'tool_call' AND a.result <> 'rate_limited' AND a.at > now() - interval '1 day') >= p_max_day
       OR (SELECT count(*) FROM public.ai_tool_calls a WHERE a.company_id = c.company_id AND a.event = 'tool_call' AND a.result <> 'rate_limited' AND a.at > now() - interval '1 day') >= p_company_max_day THEN
      v_state := 'rate_limited';
    ELSIF (SELECT count(*) FROM public.ai_tool_calls a WHERE a.device_id = c.device_id AND a.event = 'tool_call' AND a.tool = ANY (v_tools) AND a.result <> 'rate_limited' AND a.at > now() - interval '1 minute') >= p_drafts_minute
       OR (SELECT count(*) FROM public.ai_tool_calls a WHERE a.device_id = c.device_id AND a.event = 'tool_call' AND a.tool = ANY (v_tools) AND a.result <> 'rate_limited' AND a.at > now() - interval '1 day') >= p_drafts_day THEN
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

ALTER FUNCTION auth._draft_event_id(uuid, text, text) OWNER TO app_owner;
ALTER FUNCTION auth.connector_begin_draft(text, text, text[], text, text, text, integer, integer, integer, integer, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth._draft_event_id(uuid, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.connector_begin_draft(text, text, text[], text, text, text, integer, integer, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.connector_begin_draft(text, text, text[], text, text, text, integer, integer, integer, integer, integer) TO app_auth;

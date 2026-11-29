-- 0850: Mosaid IA text chat (reuses the voice assistant's read-only brain, budget, audit and limits).
-- REVIEW STOP: AI path (paid calls), money (budget), company data (who may ask, who reads the log).
--
-- No conversation history table: the thread lives in the browser session only. The database keeps only:
--   1. The company switch (companies.text_chat + notice version, who/when; audited by audit_row).
--   2. Cost rows in public.ai_usage (task = 'text_chat', computed by app._ai_cost_micro from real tokens).
--   3. Tool audit rows in public.ai_tool_calls (vendor = 'mosaid_text', args_summary always NULL,
--      text_conversation_id frozen by tg_ai_tool_calls_guard).
--
-- Who may use it: same rule as voice (0502 app._voice_chat_allowed(): owner or role with users.manage,
-- never shop account or shop / connector device). Tools still run as the caller with the caller's own rights.
--
-- Error codes: invalid_input, not_found, not_member, forbidden_role, account_read_only, account_blocked,
-- text_chat_off, ai_budget_exceeded.

-- ---------------------------------------------------------------------------------------------
-- 1. The company switch
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.companies
  ADD COLUMN text_chat        boolean NOT NULL DEFAULT false,
  ADD COLUMN text_chat_notice text CHECK (text_chat_notice IS NULL OR text_chat_notice ~ '^[a-z0-9._-]{1,32}$'),
  ADD COLUMN text_chat_at     timestamptz,
  ADD COLUMN text_chat_by     uuid REFERENCES public.users (id),
  ADD CONSTRAINT companies_text_chat_notice CHECK (NOT text_chat OR text_chat_notice IS NOT NULL);
GRANT SELECT (text_chat) ON public.companies TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. AI usage task + worst case (restated from 0225_voice_chat.sql)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.ai_usage DROP CONSTRAINT ai_usage_task_check;
ALTER TABLE public.ai_usage ADD CONSTRAINT ai_usage_task_check
  CHECK (task IN ('tender_read', 'tender_go', 'inbox_read', 'voice_chat', 'text_chat'));

-- 0225 + text_chat (worst case of one text turn: up to 4 model rounds, each resending the thread and tool output: 120 000 input + 4 096 output tokens).
CREATE OR REPLACE FUNCTION app._ai_worst_case(p_task text, p_model text) RETURNS bigint
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE p_task WHEN 'tender_read' THEN app._ai_cost_micro(p_model, 400000, 16000, 0, 0)
                       WHEN 'inbox_read' THEN app._ai_cost_micro(p_model, 120000, app._ai_inbox_max_out(p_model), 0, 0)
                       WHEN 'voice_chat' THEN app._ai_live_cost_micro(p_model, 120000, 7500, 2000, 7500)
                       WHEN 'text_chat' THEN app._ai_cost_micro(p_model, 120000, 4096, 0, 0)
                       ELSE app._ai_cost_micro(p_model, 20000, 4000, 0, 0) END
  $$;
ALTER FUNCTION app._ai_worst_case(text, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_worst_case(text, text) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 3. Tool audit column + immutable guard (restated from 0225_voice_chat.sql)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.ai_tool_calls ADD COLUMN text_conversation_id uuid;
ALTER TABLE public.ai_tool_calls ADD CONSTRAINT ai_tool_calls_text_conversation
  CHECK (text_conversation_id IS NULL OR (event = 'tool_call' AND vendor = 'mosaid_text' AND draft_key IS NULL AND voice_session_id IS NULL));
CREATE INDEX ai_tool_calls_text_conv_idx ON public.ai_tool_calls (text_conversation_id, at) WHERE text_conversation_id IS NOT NULL;

-- 0225's guard, plus text_conversation_id frozen.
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
       OR (NEW.id, NEW.company_id, NEW.user_id, NEW.device_id, NEW.event, NEW.tool, NEW.args_fingerprint, NEW.args_summary, NEW.at, NEW.draft_key,
           NEW.voice_session_id, NEW.text_conversation_id)
          IS DISTINCT FROM (OLD.id, OLD.company_id, OLD.user_id, OLD.device_id, OLD.event, OLD.tool, OLD.args_fingerprint, OLD.args_summary, OLD.at,
                            OLD.draft_key, OLD.voice_session_id, OLD.text_conversation_id) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Company switch, status, begin, finish
-- ---------------------------------------------------------------------------------------------

-- Owner or admin (users.manage; same rule as set_company_voice_chat in 0502).
CREATE FUNCTION app.set_company_text_chat(p_on boolean, p_notice text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF NOT app._voice_chat_allowed() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_on IS NULL OR (p_on AND (p_notice IS NULL OR p_notice !~ '^[a-z0-9._-]{1,32}$')) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_on THEN
      UPDATE public.companies
         SET text_chat = true, text_chat_notice = p_notice, text_chat_at = now(), text_chat_by = app.current_user_id()
       WHERE id = v_company AND (NOT text_chat OR text_chat_notice IS DISTINCT FROM p_notice);
    ELSE
      UPDATE public.companies SET text_chat = false, text_chat_at = now(), text_chat_by = app.current_user_id()
       WHERE id = v_company AND text_chat;
    END IF;
  END
  $$;
ALTER FUNCTION app.set_company_text_chat(boolean, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_company_text_chat(boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_company_text_chat(boolean, text) TO app_user;

-- Any member (shop phone too: sees allowed = false). Flags only, no amounts.
CREATE FUNCTION app.text_chat_status(p_model text)
  RETURNS TABLE (enabled boolean, allowed boolean, budget_blocked boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    u uuid := app.current_user_id();
    d uuid := app.current_device_id();
  BEGIN
    PERFORM app.require_member();
    c := app.current_company_id();
    IF p_model IS NULL OR length(p_model) NOT BETWEEN 1 AND 100 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM app._ai_price(p_model, 0);
    RETURN QUERY
      SELECT x.text_chat,
             app._voice_chat_allowed()
               AND NOT EXISTS (SELECT 1 FROM public.users xu WHERE xu.id = u AND xu.is_shop_account)
               AND NOT EXISTS (SELECT 1 FROM public.enrolled_devices xd WHERE xd.id = d AND xd.kind IN ('shop', 'connector')),
             app._ai_committed(c) + app._ai_worst_case('text_chat', p_model) > app._ai_limit(c)
        FROM public.companies x WHERE x.id = c;
  END
  $$;
ALTER FUNCTION app.text_chat_status(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.text_chat_status(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.text_chat_status(text) TO app_user;

-- Internal op text_chat.begin: checks role, plan, switch, turn rate limits, and reserves budget.
CREATE FUNCTION app.text_chat_begin(p_model text, p_per_minute integer, p_company_per_day integer)
  RETURNS TABLE (company_id uuid, limited text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid;
    u uuid := app.current_user_id();
    d uuid := app.current_device_id();
    v_access text;
  BEGIN
    PERFORM app.require_member();
    c := app.current_company_id();
    IF p_model IS NULL OR length(p_model) NOT BETWEEN 1 AND 100
       OR p_per_minute IS NULL OR p_per_minute < 1
       OR p_company_per_day IS NULL OR p_company_per_day < 1 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM app._ai_price(p_model, 0);
    IF NOT app._voice_chat_allowed()
       OR EXISTS (SELECT 1 FROM public.users x WHERE x.id = u AND x.is_shop_account)
       OR EXISTS (SELECT 1 FROM public.enrolled_devices x WHERE x.id = d AND x.kind IN ('shop', 'connector')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    SELECT p.access INTO v_access FROM app.plan_status() p;
    IF v_access = 'read_only' THEN
      RAISE EXCEPTION 'account_read_only';
    ELSIF v_access IS DISTINCT FROM 'full' THEN
      RAISE EXCEPTION 'account_blocked';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.companies x WHERE x.id = c AND x.text_chat) THEN
      RAISE EXCEPTION 'text_chat_off';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('ai_budget:' || c::text, 0));
    IF (SELECT count(*) FROM public.ai_usage a
         WHERE a.company_id = c AND a.user_id = u AND a.task = 'text_chat' AND a.created_at > now() - interval '1 minute') >= p_per_minute
       OR (SELECT count(*) FROM public.ai_usage a
            WHERE a.company_id = c AND a.task = 'text_chat' AND a.created_at >= app._voice_chat_day_start()) >= p_company_per_day THEN
      RETURN QUERY SELECT c, 'rate_limited'::text;
      RETURN;
    END IF;
    PERFORM app._ai_budget_reserve('text_chat', p_model);
    RETURN QUERY SELECT c, NULL::text;
  END
  $$;
ALTER FUNCTION app.text_chat_begin(text, integer, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.text_chat_begin(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.text_chat_begin(text, integer, integer) TO app_user;

-- Internal op text_chat.finish: books one ai_usage row for a completed or failed turn.
CREATE FUNCTION app.text_chat_finish(p_model text, p_in bigint, p_out bigint, p_outcome text)
  RETURNS bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_cost bigint;
  BEGIN
    PERFORM app.require_member();
    c := app.current_company_id();
    IF p_model IS NULL OR length(p_model) NOT BETWEEN 1 AND 100
       OR p_in IS NULL OR p_out IS NULL OR p_in < 0 OR p_out < 0 OR greatest(p_in, p_out) > 100000000
       OR p_outcome IS NULL OR p_outcome NOT IN ('ok', 'echec') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    v_cost := app._ai_cost_micro(p_model, p_in, p_out, 0, 0);
    INSERT INTO public.ai_usage (company_id, task, model, input_tokens, output_tokens, cost_micro_usd, outcome, user_id)
    VALUES (c, 'text_chat', p_model, p_in, p_out, v_cost, p_outcome, app.current_user_id());
    RETURN v_cost;
  END
  $$;
ALTER FUNCTION app.text_chat_finish(text, bigint, bigint, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.text_chat_finish(text, bigint, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.text_chat_finish(text, bigint, bigint, text) TO app_user;

-- Books real token cost by session token hash even if the caller logged out mid-turn (0226 pattern).
CREATE FUNCTION auth.text_chat_finish_by_token(p_token_hash text, p_model text, p_in bigint, p_out bigint, p_outcome text)
  RETURNS bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  DECLARE
    t auth.sessions%ROWTYPE;
    v_cost bigint;
  BEGIN
    IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$'
       OR p_model IS NULL OR length(p_model) NOT BETWEEN 1 AND 100
       OR p_in IS NULL OR p_out IS NULL OR p_in < 0 OR p_out < 0 OR greatest(p_in, p_out) > 100000000
       OR p_outcome IS NULL OR p_outcome NOT IN ('ok', 'echec') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO t FROM auth.sessions x WHERE x.token_hash = p_token_hash;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_cost := app._ai_cost_micro(p_model, p_in, p_out, 0, 0);
    INSERT INTO public.ai_usage (company_id, task, model, input_tokens, output_tokens, cost_micro_usd, outcome, user_id)
    VALUES (t.company_id, 'text_chat', p_model, p_in, p_out, v_cost, p_outcome, t.user_id);
    RETURN v_cost;
  END
  $$;
ALTER FUNCTION auth.text_chat_finish_by_token(text, text, bigint, bigint, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.text_chat_finish_by_token(text, text, bigint, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.text_chat_finish_by_token(text, text, bigint, bigint, text) TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- 5. Text tool audit & limits (same shape as auth.voice_tool_begin / end in 0225)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION auth.text_tool_begin(p_token_hash text, p_conversation_id uuid, p_tool text, p_ops text[], p_fingerprint text,
                                     p_per_minute integer, p_per_conversation integer, p_company_per_day integer)
  RETURNS TABLE (call_id bigint, limited text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c record;
    v_id bigint;
    v_key text;
    v_day timestamptz := date_trunc('day', now() AT TIME ZONE 'Africa/Casablanca') AT TIME ZONE 'Africa/Casablanca';
  BEGIN
    IF p_conversation_id IS NULL OR p_tool IS NULL OR p_tool !~ '^[a-z_]{1,64}$'
       OR (p_fingerprint IS NOT NULL AND p_fingerprint !~ '^[0-9a-f]{64}$')
       OR p_per_minute IS NULL OR p_per_minute < 1 OR p_per_conversation IS NULL OR p_per_conversation < 1
       OR p_company_per_day IS NULL OR p_company_per_day < 1 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO c FROM auth.session_context(p_token_hash) x WHERE NOT x.is_shop;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('text_tool:' || c.company_id::text, 0));
    IF (SELECT count(*) FROM public.ai_tool_calls a
         WHERE a.company_id = c.company_id AND a.text_conversation_id = p_conversation_id
           AND a.result <> 'rate_limited' AND a.at > now() - interval '1 minute') >= p_per_minute
       OR (SELECT count(*) FROM public.ai_tool_calls a
            WHERE a.company_id = c.company_id AND a.text_conversation_id = p_conversation_id
              AND a.result <> 'rate_limited') >= p_per_conversation
       OR (SELECT count(*) FROM public.ai_tool_calls a
            WHERE a.company_id = c.company_id AND a.vendor = 'mosaid_text' AND a.event = 'tool_call'
              AND a.result <> 'rate_limited' AND a.at >= v_day) >= p_company_per_day THEN
      v_key := encode(sha256(convert_to(p_token_hash || '|' || p_conversation_id::text, 'UTF8')), 'hex');
      IF NOT EXISTS (SELECT 1 FROM public.ai_tool_calls a WHERE a.limit_key = v_key AND a.at > now() - interval '1 minute') THEN
        INSERT INTO public.ai_tool_calls (company_id, user_id, device_id, vendor, client_name, event, tool, ops, args_fingerprint, args_summary,
                                          result, limit_key, finished_at, text_conversation_id)
          VALUES (c.company_id, c.user_id, c.device_id, 'mosaid_text', 'Mosaid IA', 'tool_call', p_tool, coalesce(p_ops, '{}'),
                  p_fingerprint, NULL, 'rate_limited', v_key, now(), p_conversation_id)
          RETURNING id INTO v_id;
      END IF;
      RETURN QUERY SELECT v_id, 'rate_limited'::text;
      RETURN;
    END IF;
    INSERT INTO public.ai_tool_calls (company_id, user_id, device_id, vendor, client_name, event, tool, ops, args_fingerprint, args_summary,
                                      result, text_conversation_id)
      VALUES (c.company_id, c.user_id, c.device_id, 'mosaid_text', 'Mosaid IA', 'tool_call', p_tool, coalesce(p_ops, '{}'),
              p_fingerprint, NULL, 'pending', p_conversation_id)
      RETURNING id INTO v_id;
    RETURN QUERY SELECT v_id, NULL::text;
  END
  $$;

CREATE FUNCTION auth.text_tool_end(p_token_hash text, p_call_id bigint, p_result text, p_ops text[], p_rows integer, p_bytes integer,
                                   p_ms integer)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  BEGIN
    IF p_result IS NULL OR p_result !~ '^[a-z_]{1,40}$' OR p_result = 'pending' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE public.ai_tool_calls a
       SET result = p_result, ops = coalesce(p_ops, a.ops), row_count = p_rows, bytes = p_bytes, duration_ms = p_ms, finished_at = now()
      FROM auth.sessions t
     WHERE a.id = p_call_id AND a.result = 'pending' AND a.text_conversation_id IS NOT NULL
       AND t.token_hash = p_token_hash AND t.user_id = a.user_id AND t.company_id = a.company_id AND t.device_id IS NOT DISTINCT FROM a.device_id;
    RETURN FOUND;
  END
  $$;

ALTER FUNCTION auth.text_tool_begin(text, uuid, text, text[], text, integer, integer, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.text_tool_begin(text, uuid, text, text[], text, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.text_tool_begin(text, uuid, text, text[], text, integer, integer, integer) TO app_auth;
ALTER FUNCTION auth.text_tool_end(text, bigint, text, text[], integer, integer, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.text_tool_end(text, bigint, text, text[], integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.text_tool_end(text, bigint, text, text[], integer, integer, integer) TO app_auth;

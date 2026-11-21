-- 0430: Said text chat ("Chat Said", Gemini with the 9 read-only voice-chat tools).
-- Privacy: NO conversation text (no user prompt, no assistant answer, no tool args summary) is stored
-- in the database. Only turn metadata, token counts, micro-USD cost in ai_usage, and tool names/counts
-- in ai_tool_calls.
-- Access: company owner OR admin (app.is_owner() OR app.has_permission('users.manage')), never shop
-- accounts or shop/connector devices.

-- ---------------------------------------------------------------------------------------------
-- 1. Turns (per-question accounting & crash recovery)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.said_chat_turns (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES public.companies (id),
  user_id            uuid NOT NULL,
  device_id          uuid REFERENCES public.enrolled_devices (id),
  model              text NOT NULL CHECK (length(model) BETWEEN 1 AND 100),
  max_output_tokens  integer NOT NULL CHECK (max_output_tokens BETWEEN 1 AND 8192),
  started_at         timestamptz NOT NULL DEFAULT now(),
  ended_at           timestamptz,
  end_reason         text CHECK (end_reason IS NULL OR end_reason ~ '^[a-z_]{1,40}$'),
  input_tokens       integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens      integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cost_micro_usd     bigint CHECK (cost_micro_usd IS NULL OR cost_micro_usd >= 0),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id),
  CHECK ((ended_at IS NULL) = (end_reason IS NULL) AND (ended_at IS NULL) = (cost_micro_usd IS NULL))
);
CREATE INDEX said_chat_turns_company_idx ON public.said_chat_turns (company_id, started_at DESC);
CREATE INDEX said_chat_turns_user_idx ON public.said_chat_turns (user_id, started_at DESC);
ALTER TABLE public.said_chat_turns OWNER TO app_owner;

ALTER TABLE public.said_chat_turns ENABLE ROW LEVEL SECURITY;
CREATE POLICY said_chat_turns_select ON public.said_chat_turns FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND ((SELECT app.is_owner()) OR (SELECT app.has_permission('users.manage'))));
REVOKE ALL ON public.said_chat_turns FROM PUBLIC;
GRANT SELECT ON public.said_chat_turns TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Extend ai_usage (+ task 'said_chat' & said_turn_id)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.ai_usage DROP CONSTRAINT ai_usage_task_check;
ALTER TABLE public.ai_usage ADD CONSTRAINT ai_usage_task_check
  CHECK (task IN ('tender_read', 'tender_go', 'inbox_read', 'voice_chat', 'said_chat'));
ALTER TABLE public.ai_usage ADD COLUMN said_turn_id uuid REFERENCES public.said_chat_turns (id);
ALTER TABLE public.ai_usage ADD CONSTRAINT ai_usage_said_turn
  CHECK ((said_turn_id IS NOT NULL) = (task = 'said_chat'));
CREATE UNIQUE INDEX ai_usage_said_turn_idx ON public.ai_usage (said_turn_id) WHERE said_turn_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- 3. Worst case, committed spend & crash cleanup
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._ai_worst_case(p_task text, p_model text) RETURNS bigint
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE p_task WHEN 'tender_read' THEN app._ai_cost_micro(p_model, 400000, 16000, 0, 0)
                       WHEN 'inbox_read' THEN app._ai_cost_micro(p_model, 120000, app._ai_inbox_max_out(p_model), 0, 0)
                       WHEN 'voice_chat' THEN app._ai_live_cost_micro(p_model, 120000, 7500, 2000, 7500)
                       WHEN 'said_chat' THEN app._ai_cost_micro(p_model, 120000, 4096, 0, 0)
                       ELSE app._ai_cost_micro(p_model, 20000, 4000, 0, 0) END
  $$;
ALTER FUNCTION app._ai_worst_case(text, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_worst_case(text, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app._ai_committed(p_company uuid) RETURNS bigint
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RETURN app._ai_spent(p_company)
           + coalesce((SELECT sum(app._ai_worst_case(p.task, p.model)) FROM public.tender_ai_proposals p
                        WHERE p.company_id = p_company AND p.status = 'en_cours' AND p.created_at >= now() - interval '15 minutes'), 0)::bigint
           + coalesce((SELECT sum(app._ai_worst_case('inbox_read', i.ai_reserved_model)) FROM public.inbox_items i
                        WHERE i.company_id = p_company AND i.ai_reserved_at >= now() - interval '15 minutes'), 0)::bigint
           + coalesce((SELECT sum(app._ai_worst_case('voice_chat', s.model)) FROM public.voice_chat_sessions s
                        WHERE s.company_id = p_company AND s.ended_at IS NULL AND s.started_at >= now() - interval '15 minutes'), 0)::bigint
           + coalesce((SELECT sum(app._ai_worst_case('said_chat', t.model)) FROM public.said_chat_turns t
                        WHERE t.company_id = p_company AND t.ended_at IS NULL AND t.started_at >= now() - interval '15 minutes'), 0)::bigint;
  END
  $$;
ALTER FUNCTION app._ai_committed(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_committed(uuid) FROM PUBLIC;

CREATE FUNCTION app._said_chat_dead(p_company uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    WITH dead AS (
      UPDATE public.said_chat_turns t
         SET ended_at = now(), end_reason = 'lost',
             input_tokens = 120000, output_tokens = 4096,
             cost_micro_usd = app._ai_worst_case('said_chat', t.model)
       WHERE t.company_id = p_company AND t.ended_at IS NULL AND t.started_at < now() - interval '10 minutes'
      RETURNING t.*)
    INSERT INTO public.ai_usage (company_id, task, model, input_tokens, output_tokens, cost_micro_usd, outcome, user_id, said_turn_id)
    SELECT d.company_id, 'said_chat', d.model, 120000, 4096, d.cost_micro_usd, 'echec', d.user_id, d.id FROM dead d
    ON CONFLICT (said_turn_id) WHERE said_turn_id IS NOT NULL DO NOTHING;
  END
  $$;
ALTER FUNCTION app._said_chat_dead(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._said_chat_dead(uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 4. Role helper, status, begin, finish-by-token
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._said_chat_allowed() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT (app.is_owner() OR app.has_permission('users.manage'))
       AND NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account)
       AND NOT EXISTS (SELECT 1 FROM public.enrolled_devices d WHERE d.id = nullif(current_setting('app.device_id', true), '')::uuid AND d.kind IN ('shop', 'connector'))
  $$;
ALTER FUNCTION app._said_chat_allowed() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._said_chat_allowed() FROM PUBLIC;

CREATE FUNCTION app.said_chat_status(p_model text, p_hour_cap integer, p_day_cap integer)
  RETURNS TABLE (allowed boolean, is_owner boolean, budget_blocked boolean, hour_left integer, day_left integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_user uuid := app.current_user_id();
    v_allowed boolean := app._said_chat_allowed();
    v_owner boolean := app.is_owner();
    v_budget bigint;
    v_hour_used integer;
    v_day_used integer;
  BEGIN
    PERFORM app.require_member();
    IF p_model IS NULL OR p_hour_cap IS NULL OR p_hour_cap < 1 OR p_day_cap IS NULL OR p_day_cap < 1 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT count(*)::integer INTO v_hour_used
      FROM public.said_chat_turns t
     WHERE t.company_id = v_company AND t.user_id = v_user AND t.started_at >= now() - interval '1 hour';
    SELECT count(*)::integer INTO v_day_used
      FROM public.said_chat_turns t
     WHERE t.company_id = v_company AND t.user_id = v_user AND t.started_at >= app._voice_chat_day_start();
    RETURN QUERY SELECT
      v_allowed,
      v_owner,
      (app._ai_committed(v_company) + app._ai_worst_case('said_chat', p_model) > app._ai_limit(v_company)),
      greatest(0, p_hour_cap - v_hour_used),
      greatest(0, p_day_cap - v_day_used);
  END
  $$;
ALTER FUNCTION app.said_chat_status(text, integer, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.said_chat_status(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.said_chat_status(text, integer, integer) TO app_user;

CREATE FUNCTION app.said_chat_begin(p_model text, p_max_out integer, p_hour_cap integer, p_day_cap integer)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_user uuid := app.current_user_id();
    v_device uuid := nullif(current_setting('app.device_id', true), '')::uuid;
    v_access text;
    v_hour_used integer;
    v_day_used integer;
    v_turn uuid;
  BEGIN
    PERFORM app.require_member();
    IF p_model IS NULL OR length(p_model) NOT BETWEEN 1 AND 100
       OR p_max_out IS NULL OR p_max_out NOT BETWEEN 1 AND 8192
       OR p_hour_cap IS NULL OR p_hour_cap < 1 OR p_day_cap IS NULL OR p_day_cap < 1 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF NOT app._said_chat_allowed() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    SELECT ps.access INTO v_access FROM app.plan_status() ps;
    IF v_access = 'read_only' THEN
      RAISE EXCEPTION 'account_read_only';
    ELSIF v_access <> 'full' THEN
      RAISE EXCEPTION 'account_blocked';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('said_chat_user:' || v_user::text, 0));
    SELECT count(*)::integer INTO v_hour_used
      FROM public.said_chat_turns t
     WHERE t.company_id = v_company AND t.user_id = v_user AND t.started_at >= now() - interval '1 hour';
    SELECT count(*)::integer INTO v_day_used
      FROM public.said_chat_turns t
     WHERE t.company_id = v_company AND t.user_id = v_user AND t.started_at >= app._voice_chat_day_start();
    IF v_hour_used >= p_hour_cap OR v_day_used >= p_day_cap THEN
      RAISE EXCEPTION 'rate_limited';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('ai_budget:' || v_company::text, 0));
    PERFORM app._said_chat_dead(v_company);
    PERFORM app._ai_budget_reserve('said_chat', p_model);

    INSERT INTO public.said_chat_turns (company_id, user_id, device_id, model, max_output_tokens)
    VALUES (v_company, v_user, v_device, p_model, p_max_out)
    RETURNING id INTO v_turn;
    RETURN v_turn;
  END
  $$;
ALTER FUNCTION app.said_chat_begin(text, integer, integer, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.said_chat_begin(text, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.said_chat_begin(text, integer, integer, integer) TO app_user;

CREATE FUNCTION auth.said_chat_finish_by_token(p_token_hash text, p_turn uuid, p_in_tokens bigint, p_out_tokens bigint, p_reason text)
  RETURNS TABLE (cost_micro_usd bigint, replay boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    t auth.sessions%ROWTYPE;
    s public.said_chat_turns%ROWTYPE;
    v_cost bigint;
  BEGIN
    IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' OR p_turn IS NULL
       OR p_in_tokens IS NULL OR p_out_tokens IS NULL
       OR least(p_in_tokens, p_out_tokens) < 0
       OR greatest(p_in_tokens, p_out_tokens) > 100000000
       OR p_reason IS NULL OR p_reason !~ '^[a-z_]{1,40}$' OR p_reason = 'lost' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO t FROM auth.sessions x WHERE x.token_hash = p_token_hash;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO s FROM public.said_chat_turns x
     WHERE x.id = p_turn AND x.company_id = t.company_id AND x.user_id = t.user_id
       AND (x.device_id IS NULL OR x.device_id = t.device_id)
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.ended_at IS NOT NULL AND s.end_reason <> 'lost' THEN
      RETURN QUERY SELECT s.cost_micro_usd, true;
      RETURN;
    END IF;
    v_cost := app._ai_cost_micro(s.model, p_in_tokens, p_out_tokens, 0, 0);
    DELETE FROM public.ai_usage a WHERE a.company_id = s.company_id AND a.said_turn_id = s.id;
    UPDATE public.said_chat_turns
       SET ended_at = coalesce(ended_at, now()), end_reason = p_reason,
           input_tokens = p_in_tokens, output_tokens = p_out_tokens,
           cost_micro_usd = v_cost
     WHERE id = s.id;
    INSERT INTO public.ai_usage (company_id, task, model, input_tokens, output_tokens, cost_micro_usd, outcome, user_id, said_turn_id)
    VALUES (s.company_id, 'said_chat', s.model, p_in_tokens, p_out_tokens, v_cost,
            CASE WHEN p_in_tokens + p_out_tokens > 0 AND p_reason IN ('ok', 'max_tokens', 'aborted') THEN 'ok' ELSE 'echec' END,
            s.user_id, s.id);
    RETURN QUERY SELECT v_cost, false;
  END
  $$;
ALTER FUNCTION auth.said_chat_finish_by_token(text, uuid, bigint, bigint, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.said_chat_finish_by_token(text, uuid, bigint, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.said_chat_finish_by_token(text, uuid, bigint, bigint, text) TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- 5. Tool call audit (metadata only: args_summary is ALWAYS NULL)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.ai_tool_calls ADD COLUMN said_turn_id uuid REFERENCES public.said_chat_turns (id);
ALTER TABLE public.ai_tool_calls ADD CONSTRAINT ai_tool_calls_said_turn
  CHECK (said_turn_id IS NULL OR (event = 'tool_call' AND vendor = 'mosaid_chat' AND draft_key IS NULL));
CREATE INDEX ai_tool_calls_said_idx ON public.ai_tool_calls (said_turn_id, at) WHERE said_turn_id IS NOT NULL;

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
           NEW.voice_session_id, NEW.said_turn_id)
          IS DISTINCT FROM (OLD.id, OLD.company_id, OLD.user_id, OLD.device_id, OLD.event, OLD.tool, OLD.args_fingerprint, OLD.args_summary, OLD.at,
                            OLD.draft_key, OLD.voice_session_id, OLD.said_turn_id) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;

CREATE FUNCTION auth.said_tool_begin(p_token_hash text, p_said_turn uuid, p_tool text, p_ops text[], p_fingerprint text,
                                     p_per_turn integer, p_company_per_day integer)
  RETURNS TABLE (call_id bigint, limited text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c record;
    s public.said_chat_turns%ROWTYPE;
    v_id bigint;
    v_key text;
    v_day timestamptz := date_trunc('day', now() AT TIME ZONE 'Africa/Casablanca') AT TIME ZONE 'Africa/Casablanca';
  BEGIN
    IF p_tool IS NULL OR p_tool !~ '^[a-z_]{1,64}$' OR (p_fingerprint IS NOT NULL AND p_fingerprint !~ '^[0-9a-f]{64}$')
       OR p_per_turn IS NULL OR p_per_turn < 1 OR p_company_per_day IS NULL OR p_company_per_day < 1 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO c FROM auth.session_context(p_token_hash) x WHERE NOT x.is_shop;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    SELECT * INTO s FROM public.said_chat_turns t
     WHERE t.id = p_said_turn AND t.company_id = c.company_id AND t.user_id = c.user_id
       AND t.device_id IS NOT DISTINCT FROM c.device_id AND t.ended_at IS NULL
       FOR UPDATE;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    IF (SELECT count(*) FROM public.ai_tool_calls a WHERE a.said_turn_id = s.id AND a.result <> 'rate_limited') >= p_per_turn
       OR (SELECT count(*) FROM public.ai_tool_calls a
            WHERE a.company_id = s.company_id AND a.vendor = 'mosaid_chat' AND a.event = 'tool_call'
              AND a.result <> 'rate_limited' AND a.at >= v_day) >= p_company_per_day THEN
      v_key := encode(sha256(convert_to(p_token_hash || '|' || s.id::text, 'UTF8')), 'hex');
      IF NOT EXISTS (SELECT 1 FROM public.ai_tool_calls a WHERE a.limit_key = v_key AND a.at > now() - interval '1 minute') THEN
        INSERT INTO public.ai_tool_calls (company_id, user_id, device_id, vendor, client_name, event, tool, ops, args_fingerprint, args_summary,
                                          result, limit_key, finished_at, said_turn_id)
          VALUES (s.company_id, s.user_id, s.device_id, 'mosaid_chat', 'Said', 'tool_call', p_tool, coalesce(p_ops, '{}'),
                  p_fingerprint, NULL, 'rate_limited', v_key, now(), s.id)
          RETURNING id INTO v_id;
      END IF;
      RETURN QUERY SELECT v_id, 'rate_limited'::text;
      RETURN;
    END IF;
    INSERT INTO public.ai_tool_calls (company_id, user_id, device_id, vendor, client_name, event, tool, ops, args_fingerprint, args_summary,
                                      result, said_turn_id)
      VALUES (s.company_id, s.user_id, s.device_id, 'mosaid_chat', 'Said', 'tool_call', p_tool, coalesce(p_ops, '{}'),
              p_fingerprint, NULL, 'pending', s.id)
      RETURNING id INTO v_id;
    RETURN QUERY SELECT v_id, NULL::text;
  END
  $$;

CREATE FUNCTION auth.said_tool_end(p_token_hash text, p_call_id bigint, p_result text, p_ops text[], p_rows integer, p_bytes integer,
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
     WHERE a.id = p_call_id AND a.result = 'pending' AND a.said_turn_id IS NOT NULL
       AND t.token_hash = p_token_hash AND t.user_id = a.user_id AND t.company_id = a.company_id
       AND t.device_id IS NOT DISTINCT FROM a.device_id;
    RETURN FOUND;
  END
  $$;

ALTER FUNCTION auth.said_tool_begin(text, uuid, text, text[], text, integer, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.said_tool_begin(text, uuid, text, text[], text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.said_tool_begin(text, uuid, text, text[], text, integer, integer) TO app_auth;
ALTER FUNCTION auth.said_tool_end(text, bigint, text, text[], integer, integer, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.said_tool_end(text, bigint, text, text[], integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.said_tool_end(text, bigint, text, text[], integer, integer, integer) TO app_auth;

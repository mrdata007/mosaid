-- One server-generated turn ID per question. Every model remains separately priced.
-- Legacy usage without a turn ID continues to count once per row.
ALTER TABLE public.ai_usage ADD COLUMN IF NOT EXISTS text_turn_id uuid;
CREATE INDEX IF NOT EXISTS ai_usage_text_turn ON public.ai_usage(company_id,user_id,text_turn_id) WHERE text_turn_id IS NOT NULL;

CREATE OR REPLACE FUNCTION app.text_chat_begin(p_model text, p_per_minute integer, p_company_per_day integer, p_turn uuid)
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
    -- Only a previously settled call in this same question can continue.
    -- Recheck access and reserve budget even on these continuations.
    IF NOT EXISTS (SELECT 1 FROM public.ai_usage a
                    WHERE a.company_id = c AND a.user_id = u AND a.task = 'text_chat' AND a.text_turn_id = p_turn)
       AND ((SELECT count(DISTINCT coalesce(a.text_turn_id, a.id)) FROM public.ai_usage a
         WHERE a.company_id = c AND a.user_id = u AND a.task = 'text_chat' AND a.created_at > now() - interval '1 minute') >= p_per_minute
       OR (SELECT count(DISTINCT coalesce(a.text_turn_id, a.id)) FROM public.ai_usage a
            WHERE a.company_id = c AND a.task = 'text_chat' AND a.created_at >= app._voice_chat_day_start()) >= p_company_per_day) THEN
      RETURN QUERY SELECT c, 'rate_limited'::text;
      RETURN;
    END IF;
    PERFORM app._ai_budget_reserve('text_chat', p_model);
    RETURN QUERY SELECT c, NULL::text;
  END
  $$;
ALTER FUNCTION app.text_chat_begin(text, integer, integer, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.text_chat_begin(text, integer, integer, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.text_chat_begin(text, integer, integer, uuid) TO app_user;

CREATE OR REPLACE FUNCTION app.text_chat_begin(p_model text, p_per_minute integer, p_company_per_day integer)
  RETURNS TABLE (company_id uuid, limited text)
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp
  AS $$ SELECT * FROM app.text_chat_begin(p_model, p_per_minute, p_company_per_day, NULL::uuid) $$;

CREATE OR REPLACE FUNCTION auth.text_chat_finish_by_token(p_token_hash text, p_model text, p_in bigint, p_out bigint, p_outcome text, p_turn uuid)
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
    INSERT INTO public.ai_usage (company_id, task, model, input_tokens, output_tokens, cost_micro_usd, outcome, user_id, text_turn_id)
    VALUES (t.company_id, 'text_chat', p_model, p_in, p_out, v_cost, p_outcome, t.user_id, p_turn);
    RETURN v_cost;
  END
  $$;
ALTER FUNCTION auth.text_chat_finish_by_token(text, text, bigint, bigint, text, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.text_chat_finish_by_token(text, text, bigint, bigint, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.text_chat_finish_by_token(text, text, bigint, bigint, text, uuid) TO app_auth;

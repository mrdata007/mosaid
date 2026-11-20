-- 0140: AI cost per company (Marchés AI, plan 2026-11-18-plan-new-apps.md §6 slice MP5 and
-- 2026-11-18-plan-sector-ai.md "Phase 1b": log model + cost per call, budget guard 80 % warning,
-- stop at 100 % of 10 USD / month / company).
-- REVIEW STOP: AI path + company data (who can spend, who sees the costs).
--
-- 1. ai_usage: one row per call to the model (also a failed one: a failed call is billed too).
--    Tokens as the provider reports them (input, output, cache write, cache read). The cost is
--    computed HERE from the tokens (app._ai_cost_micro), never taken from the API process, in
--    micro-USD (1 USD = 1 000 000): tokens x USD per million tokens = micro-USD exactly.
--    No document content, no prompt, no answer is stored here.
--    Written only through app.ai_proposal_finish (0141), as the caller (company and user from the
--    session). Read by the owner only (app.ai_usage_summary): costs are owner figures.
-- 2. ai_budgets: the monthly limit of a company. No row = 10 USD (10 000 000 micro-USD). Set by us
--    (app.admin_set_ai_budget, admin login only, `npm run set-ai-switch -- --budget-usd N`), never by
--    the company. Month = calendar month in Casablanca.
-- 3. app.ai_budget_state(): limit, spent this month, warn (>= 80 %), blocked (>= 100 %). Any member
--    (the screens show "budget IA atteint" before the button is pressed). Spent amounts are NOT
--    returned to a non-owner (NULL): only the two flags.
-- 4. app._ai_budget_reserve(task, model): raises ai_budget_exceeded when this month's spend plus the
--    worst case of every run still in flight plus the WORST case of the next call (app._ai_worst_case:
--    max input + max output tokens at the model's price) would pass the limit. Called by the begin
--    functions of 0141 before any call is made. ai_budget_state also says can_read / can_advise.
-- 5. Prices (app._ai_price): USD per million tokens, platform.claude.com pricing as read 2026-11-18
--    (same figures as tools/gate-tests/src/doc/cost.ts). Cache write = 1.25 x input (5 min cache),
--    cache read: Opus 0.20, Sonnet 0.10 [skill table 2026-11-03], Haiku 0.01 [= 0.1 x input,
--    à vérifier]. Haiku 5.5 above 100 000 input tokens: 0.50 / 2.50 for the whole call. An unknown
--    model -> invalid_input (no call can be logged, so none can be made).
--
-- Error codes: invalid_input, ai_budget_exceeded, forbidden_role, not_member.

CREATE TABLE public.ai_budgets (
  company_id              uuid PRIMARY KEY REFERENCES public.companies (id),
  monthly_limit_micro_usd bigint NOT NULL CHECK (monthly_limit_micro_usd BETWEEN 0 AND 1000000000000),
  set_at                  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ai_budgets OWNER TO app_owner;

CREATE TABLE public.ai_usage (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES public.companies (id),
  task               text NOT NULL CHECK (task IN ('tender_read', 'tender_go')),
  proposal_id        uuid,
  model              text NOT NULL CHECK (length(model) BETWEEN 1 AND 100),
  input_tokens       integer NOT NULL CHECK (input_tokens >= 0),
  output_tokens      integer NOT NULL CHECK (output_tokens >= 0),
  cache_write_tokens integer NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
  cache_read_tokens  integer NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
  cost_micro_usd     bigint NOT NULL CHECK (cost_micro_usd >= 0),
  outcome            text NOT NULL CHECK (outcome IN ('ok', 'echec')),
  user_id            uuid NOT NULL REFERENCES public.users (id),
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_usage_month_idx ON public.ai_usage (company_id, created_at DESC);
ALTER TABLE public.ai_usage OWNER TO app_owner;

ALTER TABLE public.ai_budgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_usage ENABLE ROW LEVEL SECURITY;
-- Defence in depth only: app_user has no privilege on either table (reads through the functions).
CREATE POLICY ai_budgets_select ON public.ai_budgets FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
CREATE POLICY ai_usage_select ON public.ai_usage FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
REVOKE ALL ON public.ai_budgets, public.ai_usage FROM PUBLIC;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.ai_budgets
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('company_id');

-- ---------------------------------------------------------------------------------------------
-- Prices and cost
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._ai_price(p_model text, p_input_tokens bigint,
                              OUT usd_in numeric, OUT usd_out numeric, OUT usd_cache_write numeric, OUT usd_cache_read numeric)
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    CASE p_model
      WHEN 'claude-haiku-5-5' THEN
        IF coalesce(p_input_tokens, 0) > 100000 THEN
          usd_in := 0.50; usd_out := 2.50; usd_cache_read := 0.05;
        ELSE
          usd_in := 0.10; usd_out := 0.50; usd_cache_read := 0.01;
        END IF;
      WHEN 'claude-sonnet-5-5' THEN usd_in := 2; usd_out := 10; usd_cache_read := 0.10;
      WHEN 'claude-opus-5-5' THEN usd_in := 4; usd_out := 20; usd_cache_read := 0.20;
      ELSE RAISE EXCEPTION 'invalid_input';
    END CASE;
    usd_cache_write := usd_in * 1.25;
  END
  $$;
ALTER FUNCTION app._ai_price(text, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_price(text, bigint) FROM PUBLIC;

-- micro-USD, rounded UP to the micro-dollar.
CREATE FUNCTION app._ai_cost_micro(p_model text, p_in bigint, p_out bigint, p_cw bigint, p_cr bigint) RETURNS bigint
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT ceil(p_in * pr.usd_in + p_out * pr.usd_out + p_cw * pr.usd_cache_write + p_cr * pr.usd_cache_read)::bigint
      FROM app._ai_price(p_model, p_in + p_cw + p_cr) pr
  $$;
ALTER FUNCTION app._ai_cost_micro(text, bigint, bigint, bigint, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_cost_micro(text, bigint, bigint, bigint, bigint) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- Budget
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._ai_month_start() RETURNS timestamptz
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT date_trunc('month', now() AT TIME ZONE 'Africa/Casablanca') AT TIME ZONE 'Africa/Casablanca'
  $$;
ALTER FUNCTION app._ai_month_start() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_month_start() FROM PUBLIC;

CREATE FUNCTION app._ai_limit(p_company uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce((SELECT b.monthly_limit_micro_usd FROM public.ai_budgets b WHERE b.company_id = p_company), 10000000)
  $$;
ALTER FUNCTION app._ai_limit(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_limit(uuid) FROM PUBLIC;

CREATE FUNCTION app._ai_spent(p_company uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(sum(u.cost_micro_usd), 0)::bigint FROM public.ai_usage u
     WHERE u.company_id = p_company AND u.created_at >= app._ai_month_start()
  $$;
ALTER FUNCTION app._ai_spent(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_spent(uuid) FROM PUBLIC;

-- Worst case of one call of a task (the reserve of 0141's begin functions): reading 400 000 input +
-- 16 000 output tokens, advice 20 000 + 4 000.
CREATE FUNCTION app._ai_worst_case(p_task text, p_model text) RETURNS bigint
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE p_task WHEN 'tender_read' THEN app._ai_cost_micro(p_model, 400000, 16000, 0, 0)
                       ELSE app._ai_cost_micro(p_model, 20000, 4000, 0, 0) END
  $$;
ALTER FUNCTION app._ai_worst_case(text, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_worst_case(text, text) FROM PUBLIC;

-- Spent this month + the worst case of every run still in flight (en_cours, younger than 15 min):
-- parallel runs on several tenders cannot all pass the last dollar (QA fix).
-- plpgsql: tender_ai_proposals is created by 0141 (the body is resolved at the first call).
CREATE FUNCTION app._ai_committed(p_company uuid) RETURNS bigint
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RETURN app._ai_spent(p_company)
           + coalesce((SELECT sum(app._ai_worst_case(p.task, p.model)) FROM public.tender_ai_proposals p
                        WHERE p.company_id = p_company AND p.status = 'en_cours' AND p.created_at >= now() - interval '15 minutes'), 0)::bigint;
  END
  $$;
ALTER FUNCTION app._ai_committed(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_committed(uuid) FROM PUBLIC;

-- Any member. Amounts only for the owner (NULL otherwise); the flags for everyone. can_read /
-- can_advise: the task's switch is on AND the budget can take its worst case now (the button the
-- screen enables is the call the begin function accepts).
CREATE FUNCTION app.ai_budget_state()
  RETURNS TABLE (limit_micro_usd bigint, spent_micro_usd bigint, warn boolean, blocked boolean, can_read boolean, can_advise boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_limit bigint;
    v_spent bigint;
    v_committed bigint;
  BEGIN
    IF c IS NULL OR app.current_user_id() IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    v_limit := app._ai_limit(c);
    v_spent := app._ai_spent(c);
    v_committed := app._ai_committed(c);
    RETURN QUERY SELECT CASE WHEN app.is_owner() THEN v_limit END, CASE WHEN app.is_owner() THEN v_spent END,
                        v_spent * 5 >= v_limit * 4, v_spent >= v_limit,
                        coalesce((SELECT v_committed + app._ai_worst_case('tender_read', s.model) <= v_limit
                                    FROM public.ai_doc_switches s WHERE s.company_id = c AND s.doc_type = 'marches_lecture' AND s.enabled), false),
                        coalesce((SELECT v_committed + app._ai_worst_case('tender_go', s.model) <= v_limit
                                    FROM public.ai_doc_switches s WHERE s.company_id = c AND s.doc_type = 'marches_avis' AND s.enabled), false);
  END
  $$;
ALTER FUNCTION app.ai_budget_state() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.ai_budget_state() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ai_budget_state() TO app_user;

-- Internal (begin functions of 0141). Spent + runs in flight + the worst case of the next call.
CREATE FUNCTION app._ai_budget_reserve(p_task text, p_model text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
  BEGIN
    -- One budget check at a time per company: two clicks at once cannot both pass the last dollar.
    PERFORM pg_advisory_xact_lock(hashtextextended('ai_budget:' || c::text, 0));
    IF app._ai_committed(c) + app._ai_worst_case(p_task, p_model) > app._ai_limit(c) THEN
      RAISE EXCEPTION 'ai_budget_exceeded';
    END IF;
  END
  $$;
ALTER FUNCTION app._ai_budget_reserve(text, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_budget_reserve(text, text) FROM PUBLIC;

-- Owner only. This month and the 5 before (Casablanca months), per task and model, plus the last 50
-- calls (no content: task, model, tokens, cost, outcome, who, when).
CREATE FUNCTION app.ai_usage_summary() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_start timestamptz;
  BEGIN
    PERFORM app.require_owner();
    c := app.current_company_id();
    v_start := (date_trunc('month', now() AT TIME ZONE 'Africa/Casablanca') - interval '5 months') AT TIME ZONE 'Africa/Casablanca';
    RETURN jsonb_build_object(
      'limitMicroUsd', app._ai_limit(c),
      'spentMicroUsd', app._ai_spent(c),
      'months', coalesce((
        SELECT jsonb_agg(jsonb_build_object('month', x.month, 'task', x.task, 'model', x.model, 'calls', x.calls,
                                            'inputTokens', x.tin, 'outputTokens', x.tout, 'costMicroUsd', x.cost)
                         ORDER BY x.month DESC, x.task, x.model)
          FROM (SELECT to_char(u.created_at AT TIME ZONE 'Africa/Casablanca', 'YYYY-MM') AS month, u.task, u.model,
                       count(*)::int AS calls, sum(u.input_tokens + u.cache_write_tokens + u.cache_read_tokens)::bigint AS tin,
                       sum(u.output_tokens)::bigint AS tout, sum(u.cost_micro_usd)::bigint AS cost
                  FROM public.ai_usage u
                 WHERE u.company_id = c AND u.created_at >= v_start
                 GROUP BY 1, 2, 3) x), '[]'::jsonb),
      'recent', coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', r.id, 'task', r.task, 'model', r.model, 'proposalId', r.proposal_id,
                                            'inputTokens', r.input_tokens + r.cache_write_tokens + r.cache_read_tokens,
                                            'outputTokens', r.output_tokens, 'costMicroUsd', r.cost_micro_usd,
                                            'outcome', r.outcome, 'userName', r.display_name,
                                            'atLocal', app.casablanca_local(r.created_at))
                         ORDER BY r.created_at DESC, r.id)
          FROM (SELECT u.*, us.display_name FROM public.ai_usage u JOIN public.users us ON us.id = u.user_id
                 WHERE u.company_id = c ORDER BY u.created_at DESC, u.id LIMIT 50) r), '[]'::jsonb));
  END
  $$;
ALTER FUNCTION app.ai_usage_summary() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.ai_usage_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ai_usage_summary() TO app_user;

-- Admin login only (CLI). NULL limit = back to the default (row removed).
CREATE FUNCTION app.admin_set_ai_budget(p_company uuid, p_limit_micro_usd bigint) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = p_company) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_limit_micro_usd IS NULL THEN
      DELETE FROM public.ai_budgets WHERE company_id = p_company;
      RETURN;
    END IF;
    IF p_limit_micro_usd NOT BETWEEN 0 AND 1000000000000 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    INSERT INTO public.ai_budgets (company_id, monthly_limit_micro_usd) VALUES (p_company, p_limit_micro_usd)
      ON CONFLICT (company_id) DO UPDATE SET monthly_limit_micro_usd = EXCLUDED.monthly_limit_micro_usd, set_at = now();
  END
  $$;
ALTER FUNCTION app.admin_set_ai_budget(uuid, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.admin_set_ai_budget(uuid, bigint) FROM PUBLIC;

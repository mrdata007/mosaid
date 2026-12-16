-- New contracts use DH HT. Keep historical subscription and invoice snapshots and the
-- existing atelier foreign key intact. Only the commercial catalogue calls it basic.
ALTER TABLE public.companies ALTER COLUMN trial_ends_on SET DEFAULT (app._casablanca_day(now()) + 7);
ALTER TABLE public.plan_tiers ALTER COLUMN max_logins DROP NOT NULL;
UPDATE public.plan_tiers t SET price_month_dh=v.monthly, price_year_dh=v.annual,
  setup_fee_dh=0, max_logins=v.seats, monthly_ai_budget_micro_usd=v.credits::bigint*4000
FROM (VALUES ('atelier',299,2990,2,2000),('pro',799,7990,8,5500),('marches',1600,16000,NULL,11000))
  AS v(tier,monthly,annual,seats,credits) WHERE t.code=v.tier;

CREATE TABLE app.tenant_subscriptions (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id),
  billing_cycle text NOT NULL CHECK (billing_cycle IN ('monthly','annual')),
  payment_method text NOT NULL CHECK (payment_method IN ('cmi','virement')),
  prepaid_months integer NOT NULL,
  CHECK ((billing_cycle='monthly' AND prepaid_months IN (1,6)) OR (billing_cycle='annual' AND prepaid_months=12)),
  CHECK (payment_method <> 'virement' OR prepaid_months IN (6,12))
);
ALTER TABLE app.tenant_subscriptions OWNER TO app_owner;
REVOKE ALL ON app.tenant_subscriptions FROM PUBLIC, app_user;
INSERT INTO app.tenant_subscriptions(company_id,billing_cycle,payment_method,prepaid_months)
SELECT company_id,'annual','virement',12 FROM app.company_subscriptions WHERE status='active' AND period='yearly';

CREATE TABLE app.ai_credit_packs (
  event_id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id),
  pack text NOT NULL CHECK (pack IN ('pack_boost','pack_pro','pack_marches')),
  credits integer GENERATED ALWAYS AS (CASE pack WHEN 'pack_boost' THEN 1000 WHEN 'pack_pro' THEN 3000 ELSE 8000 END) STORED,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE app.ai_credit_packs OWNER TO app_owner;
REVOKE ALL ON app.ai_credit_packs FROM PUBLIC, app_user;
CREATE INDEX ai_credit_packs_company ON app.ai_credit_packs(company_id,created_at);

CREATE TABLE app.ai_credit_ledger (
  usage_id uuid PRIMARY KEY REFERENCES public.ai_usage(id),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  user_id uuid NOT NULL REFERENCES public.users(id),
  route_tag text NOT NULL,
  thinking_level text NOT NULL CHECK (thinking_level IN ('minimal','low','medium','high','xhigh')),
  prompt_tokens bigint NOT NULL CHECK (prompt_tokens >= 0),
  cached_tokens bigint NOT NULL CHECK (cached_tokens BETWEEN 0 AND prompt_tokens),
  output_tokens bigint NOT NULL CHECK (output_tokens >= 0),
  thoughts_tokens bigint NOT NULL CHECK (thoughts_tokens BETWEEN 0 AND output_tokens),
  actual_usd_cost_micro_usd bigint NOT NULL CHECK (actual_usd_cost_micro_usd >= 0),
  credits_deducted integer NOT NULL CHECK (credits_deducted IN (0,1,3,22)),
  created_at timestamptz NOT NULL
);
ALTER TABLE app.ai_credit_ledger OWNER TO app_owner;
REVOKE ALL ON app.ai_credit_ledger FROM PUBLIC, app_user;
CREATE INDEX ai_credit_ledger_period ON app.ai_credit_ledger(company_id,created_at);

ALTER TABLE public.ai_usage ADD COLUMN thoughts_tokens bigint NOT NULL DEFAULT 0 CHECK (thoughts_tokens BETWEEN 0 AND output_tokens);

-- The provider counts cache hits in the prompt and reasoning in the output. Split only
-- the input for _ai_cost_micro; keep output inclusive. Existing clients retain 5/6-arg overloads.
CREATE FUNCTION auth.text_chat_finish_by_token(
  p_token_hash text, p_model text, p_in bigint, p_out bigint, p_outcome text, p_turn uuid,
  p_cached bigint, p_written bigint, p_thoughts bigint
) RETURNS bigint LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = auth, app, public, pg_temp AS $$
DECLARE
  t auth.sessions%ROWTYPE;
  cost bigint;
  plain bigint;
BEGIN
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$'
     OR p_model IS NULL OR length(p_model) NOT BETWEEN 1 AND 100
     OR p_in IS NULL OR p_out IS NULL OR p_in NOT BETWEEN 0 AND 100000000 OR p_out NOT BETWEEN 0 AND 100000000
     OR p_cached IS NULL OR p_cached NOT BETWEEN 0 AND p_in
     OR p_written IS NULL OR p_written NOT BETWEEN 0 AND p_in - p_cached
     OR p_thoughts IS NULL OR p_thoughts NOT BETWEEN 0 AND p_out
     OR p_outcome IS NULL OR p_outcome NOT IN ('ok','echec') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  SELECT * INTO t FROM auth.sessions WHERE token_hash = p_token_hash;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  plain := p_in - p_cached - p_written;
  cost := app._ai_cost_micro(p_model, plain, p_out, p_written, p_cached);
  INSERT INTO public.ai_usage(company_id,task,model,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,
                              thoughts_tokens,cost_micro_usd,outcome,user_id,text_turn_id)
  VALUES(t.company_id,'text_chat',p_model,plain,p_out,p_cached,p_written,p_thoughts,cost,p_outcome,t.user_id,p_turn);
  RETURN cost;
END $$;
ALTER FUNCTION auth.text_chat_finish_by_token(text,text,bigint,bigint,text,uuid,bigint,bigint,bigint) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.text_chat_finish_by_token(text,text,bigint,bigint,text,uuid,bigint,bigint,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.text_chat_finish_by_token(text,text,bigint,bigint,text,uuid,bigint,bigint,bigint) TO app_auth;

-- Every settled attempt retains its own actual cost. The same logical text turn
-- (including a fallback) consumes the action fee only once.
CREATE FUNCTION app._credit_level(p_task text) RETURNS text LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog AS $$
  SELECT CASE p_task WHEN 'tender_read' THEN 'xhigh' WHEN 'text_chat' THEN 'low'
    WHEN 'tender_go' THEN 'high' ELSE 'medium' END
$$;
ALTER FUNCTION app._credit_level(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._credit_level(text) FROM PUBLIC;
CREATE FUNCTION app._credit_units(p_level text) RETURNS integer LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog AS $$
  SELECT CASE p_level WHEN 'minimal' THEN 1 WHEN 'low' THEN 1 WHEN 'medium' THEN 3 WHEN 'high' THEN 3 WHEN 'xhigh' THEN 22 END
$$;
ALTER FUNCTION app._credit_units(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._credit_units(text) FROM PUBLIC;

CREATE FUNCTION app._credit_record_usage() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = app, public, pg_temp AS $$
DECLARE
  lvl text := app._credit_level(NEW.task);
  units integer := app._credit_units(lvl);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('ai_budget:' || NEW.company_id::text, 0));
  IF (NEW.outcome='echec' AND NEW.cost_micro_usd=0) OR
    (NEW.text_turn_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.ai_usage a JOIN app.ai_credit_ledger l ON l.usage_id=a.id
      WHERE a.company_id=NEW.company_id AND a.user_id=NEW.user_id AND a.text_turn_id=NEW.text_turn_id
        AND l.credits_deducted>0)) THEN units := 0; END IF;
  INSERT INTO app.ai_credit_ledger(usage_id,company_id,user_id,route_tag,thinking_level,prompt_tokens,
    cached_tokens,output_tokens,thoughts_tokens,actual_usd_cost_micro_usd,credits_deducted,created_at)
  VALUES(NEW.id,NEW.company_id,NEW.user_id,NEW.task,lvl,NEW.input_tokens::bigint+NEW.cache_write_tokens+NEW.cache_read_tokens,
    NEW.cache_read_tokens,NEW.output_tokens,NEW.thoughts_tokens,NEW.cost_micro_usd,units,NEW.created_at);
  RETURN NEW;
END $$;
ALTER FUNCTION app._credit_record_usage() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._credit_record_usage() FROM PUBLIC;
CREATE TRIGGER ai_credit_settle AFTER INSERT ON public.ai_usage
  FOR EACH ROW EXECUTE FUNCTION app._credit_record_usage();

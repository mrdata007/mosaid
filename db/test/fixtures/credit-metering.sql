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
  period_start date NOT NULL,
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


-- One row per company and local calendar month. Trials use one bucket even
-- across a month boundary. Never carry forward already rolled credits.
CREATE TABLE app.ai_credit_periods (
  company_id uuid NOT NULL REFERENCES public.companies(id),
  starts_on date NOT NULL,
  is_trial boolean NOT NULL,
  base_credits integer NOT NULL,
  bonus_credits bigint NOT NULL DEFAULT 0,
  carry_credits integer NOT NULL DEFAULT 0,
  carry_expires_on date,
  annual boolean NOT NULL,
  PRIMARY KEY(company_id,starts_on,is_trial)
);
ALTER TABLE app.ai_credit_periods OWNER TO app_owner;
REVOKE ALL ON app.ai_credit_periods FROM PUBLIC,app_user;

CREATE FUNCTION app._credit_period(p_company uuid,p_persist boolean DEFAULT true) RETURNS app.ai_credit_periods
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE
  today date := app._casablanca_day(now());
  first_day date := date_trunc('month',today)::date;
  trial boolean;
  quota integer;
  yearly boolean;
  prior app.ai_credit_periods;
  period app.ai_credit_periods;
  spent bigint;
  spent_early bigint;
  old_carry_used bigint;
  old_base_used bigint;
  bonus bigint := 0;
  carry integer := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('ai_budget:' || p_company::text,0));
  SELECT c.plan_state='trial', CASE WHEN c.plan_state='trial' THEN 200 ELSE (t.monthly_ai_budget_micro_usd/4000)::int END,
         coalesce(s.billing_cycle='annual' AND c.plan_state<>'trial',false)
    INTO trial,quota,yearly FROM public.companies c
    JOIN public.plan_tiers t ON t.code=c.plan_tier
    LEFT JOIN app.tenant_subscriptions s ON s.company_id=c.id WHERE c.id=p_company;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  IF trial THEN first_day := DATE '1970-01-01'; END IF;
  SELECT * INTO period FROM app.ai_credit_periods WHERE company_id=p_company AND starts_on=first_day AND is_trial=trial;
  IF FOUND THEN
    IF NOT p_persist THEN
      period.base_credits := quota;
      period.annual := yearly;
      RETURN period;
    END IF;
    IF period.base_credits<>quota OR period.annual<>yearly THEN
      UPDATE app.ai_credit_periods SET base_credits=quota,annual=yearly
        WHERE company_id=p_company AND starts_on=first_day AND is_trial=trial RETURNING * INTO period;
    END IF;
    RETURN period;
  END IF;
  SELECT * INTO prior FROM app.ai_credit_periods WHERE company_id=p_company AND starts_on<first_day
    ORDER BY starts_on DESC LIMIT 1;
  IF FOUND THEN
    SELECT coalesce(sum(credits_deducted),0),coalesce(sum(credits_deducted) FILTER
      (WHERE app._casablanca_day(created_at)<prior.carry_expires_on),0)
      INTO spent,spent_early FROM app.ai_credit_ledger
      WHERE company_id=p_company AND period_start=prior.starts_on;
    old_carry_used := least(prior.carry_credits,spent_early);
    old_base_used := least(prior.base_credits,spent-old_carry_used);
    bonus := greatest(0,prior.bonus_credits-(spent-old_carry_used-old_base_used));
    IF yearly AND prior.annual AND NOT prior.is_trial THEN
      carry := CASE WHEN prior.starts_on=(first_day-interval '1 month')::date
                    THEN prior.base_credits-old_base_used ELSE prior.base_credits END;
    END IF;
  END IF;
  IF NOT p_persist THEN
    RETURN ROW(p_company,first_day,trial,quota,bonus,carry,first_day+30,yearly)::app.ai_credit_periods;
  END IF;
  INSERT INTO app.ai_credit_periods(company_id,starts_on,is_trial,base_credits,bonus_credits,carry_credits,carry_expires_on,annual)
    VALUES(p_company,first_day,trial,quota,bonus,carry,first_day+30,yearly) RETURNING * INTO period;
  RETURN period;
END $$;
ALTER FUNCTION app._credit_period(uuid,boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._credit_period(uuid,boolean) FROM PUBLIC;

CREATE FUNCTION app._credit_record_usage() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = app, public, pg_temp AS $$
DECLARE
  lvl text := app._credit_level(NEW.task);
  units integer := app._credit_units(lvl);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('ai_budget:' || NEW.company_id::text, 0));
  DELETE FROM app.ai_credit_holds WHERE id=(
    SELECT id FROM app.ai_credit_holds WHERE company_id=NEW.company_id AND user_id=NEW.user_id
      AND task=NEW.task AND model=NEW.model ORDER BY expires_at,id LIMIT 1);
  IF (NEW.outcome='echec' AND NEW.cost_micro_usd=0) OR
    (NEW.text_turn_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.ai_usage a JOIN app.ai_credit_ledger l ON l.usage_id=a.id
      WHERE a.company_id=NEW.company_id AND a.user_id=NEW.user_id AND a.text_turn_id=NEW.text_turn_id
        AND l.credits_deducted>0)) THEN units := 0; END IF;
  INSERT INTO app.ai_credit_ledger(usage_id,company_id,user_id,period_start,route_tag,thinking_level,prompt_tokens,
    cached_tokens,output_tokens,thoughts_tokens,actual_usd_cost_micro_usd,credits_deducted,created_at)
  VALUES(NEW.id,NEW.company_id,NEW.user_id,(app._credit_period(NEW.company_id)).starts_on,NEW.task,lvl,NEW.input_tokens::bigint+NEW.cache_write_tokens+NEW.cache_read_tokens,
    NEW.cache_read_tokens,NEW.output_tokens,NEW.thoughts_tokens,NEW.cost_micro_usd,units,NEW.created_at);
  RETURN NEW;
END $$;
ALTER FUNCTION app._credit_record_usage() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._credit_record_usage() FROM PUBLIC;
CREATE TRIGGER ai_credit_settle AFTER INSERT ON public.ai_usage
  FOR EACH ROW EXECUTE FUNCTION app._credit_record_usage();

CREATE FUNCTION app.admin_grant_credit_pack(p_company uuid,p_event uuid,p_pack text) RETURNS bigint
LANGUAGE plpgsql VOLATILE SET search_path=app,public,pg_temp AS $$
DECLARE
  current_period app.ai_credit_periods;
  added integer;
BEGIN
  IF p_event IS NULL OR p_pack IS NULL OR p_pack NOT IN ('pack_boost','pack_pro','pack_marches') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  current_period := app._credit_period(p_company);
  INSERT INTO app.ai_credit_packs(event_id,company_id,pack) VALUES(p_event,p_company,p_pack)
    ON CONFLICT DO NOTHING RETURNING credits INTO added;
  IF NOT FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM app.ai_credit_packs WHERE event_id=p_event AND company_id=p_company AND pack=p_pack) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN current_period.bonus_credits;
  END IF;
  UPDATE app.ai_credit_periods SET bonus_credits=bonus_credits+added
    WHERE company_id=p_company AND starts_on=current_period.starts_on AND is_trial=current_period.is_trial
    RETURNING bonus_credits INTO current_period.bonus_credits;
  RETURN current_period.bonus_credits;
END $$;
ALTER FUNCTION app.admin_grant_credit_pack(uuid,uuid,text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.admin_grant_credit_pack(uuid,uuid,text) FROM PUBLIC,app_user;

-- Never grant this internal cost breakdown to a tenant role. Explicit lower
-- staff caps and the no-spend default on cloned companies remain effective.
CREATE FUNCTION app._credit_balance(p_company uuid)
RETURNS TABLE(tier text, base bigint, bonus bigint, rollover bigint, used bigint,
              cap_micro bigint, spent_micro bigint, pct integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE
  period app.ai_credit_periods;
  prior_used bigint;
  custom_limit bigint;
  sandbox boolean;
BEGIN
  period := app._credit_period(p_company,false);
  SELECT CASE WHEN period.is_trial THEN 'trial' WHEN c.plan_tier='atelier' THEN 'basic' ELSE c.plan_tier END,
         b.monthly_limit_micro_usd, EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id=c.id)
    INTO tier,custom_limit,sandbox FROM public.companies c
    LEFT JOIN public.ai_budgets b ON b.company_id=c.id WHERE c.id=p_company;
  SELECT coalesce(sum(l.credits_deducted),0),
         coalesce(sum(l.credits_deducted) FILTER (WHERE app._casablanca_day(l.created_at)<period.carry_expires_on),0),
         coalesce(sum(l.actual_usd_cost_micro_usd),0)
    INTO used,prior_used,spent_micro FROM app.ai_credit_ledger l
    WHERE l.company_id=p_company AND l.period_start=period.starts_on;
  base := period.base_credits;
  bonus := period.bonus_credits;
  rollover := CASE WHEN app._casablanca_day(now())<period.carry_expires_on AND period.annual
    THEN period.carry_credits ELSE least(prior_used,period.carry_credits) END;
  cap_micro := (base + bonus) * 4000;
  IF sandbox THEN custom_limit := coalesce(custom_limit,0); END IF;
  cap_micro := least(cap_micro,custom_limit);
  pct := CASE WHEN cap_micro<=0 OR spent_micro>=cap_micro OR used>=base+bonus+rollover THEN 100
              ELSE floor(greatest(100.0*spent_micro/cap_micro,100.0*used/(base+bonus+rollover)))::int END;
  RETURN NEXT;
END $$;
ALTER FUNCTION app._credit_balance(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._credit_balance(uuid) FROM PUBLIC;

CREATE FUNCTION app.ai_credits_status() RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=app,public,pg_temp AS $$
DECLARE
  b record;
BEGIN
  PERFORM app.require_member();
  SELECT * INTO b FROM app._credit_balance(app.current_company_id());
  RETURN jsonb_build_object(
    'currentTier',b.tier,'baseCredits',b.base,'bonusCredits',b.bonus,'rolloverCredits',b.rollover,
    'usedCredits',b.used,'totalCredits',b.base+b.bonus+b.rollover,'pctUsed',b.pct,
    'throttleState',CASE WHEN b.pct>=100 THEN 'exhausted' WHEN b.pct>=80 THEN 'warning_80' ELSE 'ok' END,
    'xhighAllowed',b.tier IN ('pro','marches') AND b.pct<80,
    'multiUserRolesAllowed',b.tier IN ('pro','marches'));
END $$;
ALTER FUNCTION app.ai_credits_status() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.ai_credits_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ai_credits_status() TO app_user;

-- Serialize both limits under the same company lock as the legacy consent gate.
CREATE FUNCTION app._credit_guard(p_company uuid,p_level text,p_worst bigint,p_pending_units bigint,p_pending_cost bigint)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE b record;
BEGIN
  SELECT * INTO b FROM app._credit_balance(p_company);
  IF app._credit_units(p_level) IS NULL OR p_worst IS NULL OR p_worst<0
     OR p_pending_units IS NULL OR p_pending_units<0 OR p_pending_cost IS NULL OR p_pending_cost<0 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF b.pct>=100 OR b.used+p_pending_units+app._credit_units(p_level)>b.base+b.bonus+b.rollover
     OR b.spent_micro+p_pending_cost+p_worst>b.cap_micro THEN RAISE EXCEPTION 'ai_budget_exceeded'; END IF;
  IF p_level='xhigh' AND (b.tier IN ('basic','trial') OR b.pct>=80) THEN RAISE EXCEPTION 'ai_xhigh_disabled'; END IF;
  RETURN CASE WHEN b.pct>=80 THEN 'low' ELSE p_level END;
END $$;
ALTER FUNCTION app._credit_guard(uuid,text,bigint,bigint,bigint) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._credit_guard(uuid,text,bigint,bigint,bigint) FROM PUBLIC;

CREATE TABLE app.ai_credit_holds(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  user_id uuid NOT NULL REFERENCES public.users(id),
  task text NOT NULL, model text NOT NULL, level text NOT NULL,
  units integer NOT NULL CHECK(units>=0),
  worst_micro bigint NOT NULL CHECK(worst_micro>=0),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '15 minutes'
);
ALTER TABLE app.ai_credit_holds OWNER TO app_owner;
REVOKE ALL ON app.ai_credit_holds FROM PUBLIC,app_user;
CREATE INDEX ai_credit_holds_company_idx ON app.ai_credit_holds(company_id,expires_at);

CREATE OR REPLACE FUNCTION app._ai_budget_reserve(p_task text,p_model text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  worst bigint;
  held_units bigint;
  held_cost bigint;
  lvl text := app._credit_level(p_task);
BEGIN
  IF NOT app._terms_ai_data_ok(c) THEN RAISE EXCEPTION 'ai_data_not_accepted'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ai_budget:' || c::text,0));
  DELETE FROM app.ai_credit_holds WHERE company_id=c AND expires_at<=now();
  SELECT coalesce(sum(units),0),coalesce(sum(worst_micro),0) INTO held_units,held_cost
    FROM app.ai_credit_holds WHERE company_id=c;
  worst := app._ai_worst_case(p_task,p_model);
  PERFORM app._credit_guard(c,lvl,worst,held_units,held_cost);
  INSERT INTO app.ai_credit_holds(company_id,user_id,task,model,level,units,worst_micro)
    VALUES(c,app.current_user_id(),p_task,p_model,lvl,app._credit_units(lvl),worst);
END $$;

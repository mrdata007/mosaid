-- New contracts use DH HT. Keep historical subscription and invoice snapshots and the
-- existing atelier foreign key intact. Only the commercial catalogue calls it basic.
ALTER TABLE public.companies ALTER COLUMN trial_ends_on SET DEFAULT (app._casablanca_day(now()) + 7);
ALTER TABLE public.plan_tiers ALTER COLUMN max_logins DROP NOT NULL;
UPDATE public.plan_tiers t SET price_month_dh=v.monthly, price_year_dh=v.annual,
  setup_fee_dh=0, max_logins=v.seats, monthly_ai_budget_micro_usd=v.credits::bigint*4000
FROM (VALUES ('atelier',299,2990,2,2000),('pro',799,7990,8,5500),('marches',1600,16000,NULL,11000))
  AS v(tier,monthly,annual,seats,credits) WHERE t.code=v.tier;

CREATE TABLE IF NOT EXISTS app.tenant_subscriptions (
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
SELECT company_id,'annual','virement',12 FROM app.company_subscriptions WHERE status='active' AND period='yearly'
ON CONFLICT (company_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS app.ai_credit_packs (
  event_id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies(id),
  pack text NOT NULL CHECK (pack IN ('pack_boost','pack_pro','pack_marches')),
  credits integer GENERATED ALWAYS AS (CASE pack WHEN 'pack_boost' THEN 1000 WHEN 'pack_pro' THEN 3000 ELSE 8000 END) STORED,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE app.ai_credit_packs OWNER TO app_owner;
REVOKE ALL ON app.ai_credit_packs FROM PUBLIC, app_user;
CREATE INDEX IF NOT EXISTS ai_credit_packs_company ON app.ai_credit_packs(company_id,created_at);

CREATE TABLE IF NOT EXISTS app.ai_credit_ledger (
  -- Expired reservations are deleted and replaced by the real usage at settlement.
  usage_id uuid PRIMARY KEY REFERENCES public.ai_usage(id) ON DELETE CASCADE,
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
CREATE INDEX IF NOT EXISTS ai_credit_ledger_period ON app.ai_credit_ledger(company_id,created_at);

ALTER TABLE public.ai_usage ADD COLUMN IF NOT EXISTS thoughts_tokens bigint NOT NULL DEFAULT 0 CHECK (thoughts_tokens BETWEEN 0 AND output_tokens);

-- The provider counts cache hits in the prompt and reasoning in the output. Split only
-- the input for _ai_cost_micro; keep output inclusive. Existing clients retain 5/6-arg overloads.
CREATE OR REPLACE FUNCTION auth.text_chat_finish_by_token(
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
CREATE OR REPLACE FUNCTION app._credit_level(p_task text) RETURNS text LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog AS $$
  SELECT CASE p_task WHEN 'tender_read' THEN 'xhigh' WHEN 'text_chat' THEN 'low'
    WHEN 'tender_go' THEN 'high' ELSE 'medium' END
$$;
ALTER FUNCTION app._credit_level(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._credit_level(text) FROM PUBLIC;
CREATE OR REPLACE FUNCTION app._credit_units(p_level text) RETURNS integer LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog AS $$
  SELECT CASE p_level WHEN 'minimal' THEN 1 WHEN 'low' THEN 1 WHEN 'medium' THEN 3 WHEN 'high' THEN 3 WHEN 'xhigh' THEN 22 END
$$;
ALTER FUNCTION app._credit_units(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._credit_units(text) FROM PUBLIC;


-- One row per company and local calendar month. Trials use one bucket even
-- across a month boundary. Never carry forward already rolled credits.
CREATE TABLE IF NOT EXISTS app.ai_credit_periods (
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

CREATE OR REPLACE FUNCTION app._credit_period(p_company uuid,p_persist boolean DEFAULT true) RETURNS app.ai_credit_periods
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

-- Surface the new trial allowance and purchased credit packs in legacy
-- budget reads. A staff override is still recorded independently from the
-- hard commercial ceiling in _credit_balance.
CREATE OR REPLACE FUNCTION app._ai_limit(p_company uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = p_company)
      THEN coalesce(b.monthly_limit_micro_usd,0)
    ELSE coalesce(b.monthly_limit_micro_usd,
      CASE WHEN c.plan_state='trial' THEN 800000 ELSE t.monthly_ai_budget_micro_usd END
      + (app._credit_period(p_company,false)).bonus_credits * 4000)
      + app._plan_extra_ai_packs(p_company)::bigint * t.extra_pack_budget_micro_usd
    END
  FROM public.companies c
  JOIN public.plan_tiers t ON t.code=c.plan_tier
  LEFT JOIN public.ai_budgets b ON b.company_id=c.id
  WHERE c.id=p_company
$$;

CREATE OR REPLACE FUNCTION app._credit_record_usage() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = app, public, pg_temp AS $$
DECLARE
  lvl text := app._credit_level(NEW.task);
  units integer := app._credit_units(lvl);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('ai_budget:' || NEW.company_id::text, 0));
  DELETE FROM app.ai_credit_holds WHERE id=(
    SELECT id FROM app.ai_credit_holds WHERE company_id=NEW.company_id AND user_id=NEW.user_id
      AND task=NEW.task AND model=NEW.model AND turn_id IS NOT DISTINCT FROM NEW.text_turn_id
      ORDER BY expires_at,id LIMIT 1);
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
DROP TRIGGER IF EXISTS ai_credit_settle ON public.ai_usage;
CREATE TRIGGER ai_credit_settle AFTER INSERT ON public.ai_usage
  FOR EACH ROW EXECUTE FUNCTION app._credit_record_usage();

-- Preserve spend booked before 1560 without charging retrospective credits.
-- ai_usage.id is stable on replay and follows the normal late-settlement
-- deletion path. Existing post-upgrade entries retain their original period.
INSERT INTO app.ai_credit_ledger(usage_id,company_id,user_id,period_start,route_tag,
  thinking_level,prompt_tokens,cached_tokens,output_tokens,thoughts_tokens,
  actual_usd_cost_micro_usd,credits_deducted,created_at)
SELECT u.id,u.company_id,u.user_id,
       CASE WHEN c.plan_state='trial' THEN DATE '1970-01-01'
            ELSE date_trunc('month',app._casablanca_day(now()))::date END,
       u.task,app._credit_level(u.task),
       u.input_tokens::bigint+u.cache_read_tokens+u.cache_write_tokens,
       u.cache_read_tokens,u.output_tokens,u.thoughts_tokens,u.cost_micro_usd,0,u.created_at
FROM public.ai_usage u JOIN public.companies c ON c.id=u.company_id
WHERE u.created_at >= (date_trunc('month',now() AT TIME ZONE 'Africa/Casablanca') AT TIME ZONE 'Africa/Casablanca')
  AND u.created_at < ((date_trunc('month',now() AT TIME ZONE 'Africa/Casablanca') + interval '1 month') AT TIME ZONE 'Africa/Casablanca')
ON CONFLICT (usage_id) DO NOTHING;

CREATE OR REPLACE FUNCTION app.admin_grant_credit_pack(p_company uuid,p_event uuid,p_pack text) RETURNS bigint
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
CREATE OR REPLACE FUNCTION app._credit_balance(p_company uuid)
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

CREATE OR REPLACE FUNCTION app.ai_credits_status() RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER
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
CREATE OR REPLACE FUNCTION app._credit_guard(p_company uuid,p_level text,p_worst bigint,p_pending_units bigint,p_pending_cost bigint)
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

CREATE TABLE IF NOT EXISTS app.ai_credit_holds(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  user_id uuid NOT NULL REFERENCES public.users(id),
  task text NOT NULL, model text NOT NULL, level text NOT NULL,
  units integer NOT NULL CHECK(units>=0),
  worst_micro bigint NOT NULL CHECK(worst_micro>=0),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '15 minutes'
);
ALTER TABLE app.ai_credit_holds ADD COLUMN IF NOT EXISTS turn_id uuid;
ALTER TABLE app.ai_credit_holds OWNER TO app_owner;
REVOKE ALL ON app.ai_credit_holds FROM PUBLIC,app_user;
CREATE INDEX IF NOT EXISTS ai_credit_holds_company_idx ON app.ai_credit_holds(company_id,expires_at);

CREATE OR REPLACE FUNCTION app._ai_budget_reserve(p_task text,p_model text,p_turn uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  worst bigint;
  reserve_units integer;
  balance record;
  held_units bigint;
  held_cost bigint;
  lvl text := app._credit_level(p_task);
BEGIN
  IF NOT app._terms_ai_data_ok(c) THEN RAISE EXCEPTION 'ai_data_not_accepted'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ai_budget:' || c::text,0));
  DELETE FROM app.ai_credit_holds WHERE company_id=c AND expires_at<=now();
  SELECT coalesce(sum(units),0),coalesce(sum(worst_micro),0) INTO held_units,held_cost
    FROM app.ai_credit_holds WHERE company_id=c;
  -- These routes create their own in-flight row under this same company
  -- lock. Settlement or cancellation removes the reservation even when
  -- the provider received no tokens and no ai_usage row is written.
  SELECT held_units + coalesce(sum(app._credit_units(app._credit_level(r.task))),0),
         held_cost + coalesce(sum(app._ai_worst_case(r.task,r.model)),0)
    INTO held_units,held_cost
    FROM (
      SELECT p.task,p.model FROM public.tender_ai_proposals p
       WHERE p.company_id=c AND p.status='en_cours' AND p.created_at>=now()-interval '15 minutes'
      UNION ALL
      SELECT 'inbox_read',i.ai_reserved_model FROM public.inbox_items i
       WHERE i.company_id=c AND i.ai_reserved_at>=now()-interval '15 minutes'
      UNION ALL
      SELECT 'voice_chat',s.model FROM public.voice_chat_sessions s
       WHERE s.company_id=c AND s.ended_at IS NULL AND s.started_at>=now()-interval '15 minutes'
      UNION ALL
      SELECT CASE a.task WHEN 'prices' THEN 'calc_prices' ELSE 'calc_lines' END,a.model
        FROM public.calc_ai_runs a
       WHERE a.company_id=c AND a.status='en_cours' AND a.created_at>=now()-interval '15 minutes'
    ) r;
  worst := app._ai_worst_case(p_task,p_model);
  reserve_units := app._credit_units(lvl);
  IF p_task='text_chat' AND p_turn IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.ai_usage a JOIN app.ai_credit_ledger l ON l.usage_id=a.id
    WHERE a.company_id=c AND a.user_id=app.current_user_id() AND a.task='text_chat'
      AND a.text_turn_id=p_turn AND l.credits_deducted>0
  ) THEN
    -- A settled turn has paid its unit, but each provider attempt must fit the cost ceiling.
    reserve_units := 0;
    SELECT * INTO balance FROM app._credit_balance(c);
    IF worst IS NULL OR worst<0 OR balance.spent_micro>=balance.cap_micro
       OR balance.spent_micro+held_cost+worst>balance.cap_micro THEN
      RAISE EXCEPTION 'ai_budget_exceeded';
    END IF;
  ELSE
    PERFORM app._credit_guard(c,lvl,worst,held_units,held_cost);
  END IF;
  IF p_task IN ('tender_read','tender_go','voice_chat','inbox_read','calc_lines','calc_prices') THEN RETURN; END IF;
  INSERT INTO app.ai_credit_holds(company_id,user_id,task,model,level,units,worst_micro,turn_id)
    VALUES(c,app.current_user_id(),p_task,p_model,lvl,reserve_units,worst,p_turn);
END $$;
ALTER FUNCTION app._ai_budget_reserve(text,text,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ai_budget_reserve(text,text,uuid) FROM PUBLIC,app_user;

CREATE OR REPLACE FUNCTION app._ai_budget_reserve(p_task text,p_model text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
  SELECT app._ai_budget_reserve(p_task,p_model,NULL::uuid)
$$;

-- Keep the membership, device, plan and rate gates of 1542 and forward the server turn.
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
    PERFORM app._ai_budget_reserve('text_chat', p_model, p_turn);
    RETURN QUERY SELECT c, NULL::text;
  END
  $$;

-- A quarterly row remains a historical record. All new manual transfers
-- require an explicit six- or twelve-month choice.
ALTER TABLE app.company_subscriptions DROP CONSTRAINT IF EXISTS company_subscriptions_period_check;
ALTER TABLE app.company_subscriptions ADD CONSTRAINT company_subscriptions_period_check
  CHECK (period IN ('monthly','quarterly','semiannual','yearly'));
ALTER TABLE app.subscription_payments DROP CONSTRAINT IF EXISTS subscription_payments_period_check;
ALTER TABLE app.subscription_payments ADD CONSTRAINT subscription_payments_period_check
  CHECK (period IN ('monthly','quarterly','semiannual','yearly'));

CREATE OR REPLACE FUNCTION app._subscription_months(p_period text) RETURNS integer LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE p_period WHEN 'monthly' THEN 1 WHEN 'semiannual' THEN 6 WHEN 'quarterly' THEN 3 WHEN 'yearly' THEN 12 END
$$;

CREATE OR REPLACE FUNCTION app._subscription_price_centimes(p_tier text, p_period text) RETURNS bigint
  LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
    SELECT CASE p_period
             WHEN 'monthly' THEN t.price_month_dh::bigint * 100
             WHEN 'semiannual' THEN t.price_month_dh::bigint * 600
             WHEN 'quarterly' THEN t.price_month_dh::bigint * 300
             WHEN 'yearly' THEN t.price_year_dh::bigint * 100
           END
      FROM public.plan_tiers t WHERE t.code = p_tier
  $$;

CREATE OR REPLACE FUNCTION app._subscription_period_end(p_start date, p_period text) RETURNS date LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT (p_start + make_interval(months => CASE p_period WHEN 'monthly' THEN 1 WHEN 'semiannual' THEN 6 WHEN 'quarterly' THEN 3 WHEN 'yearly' THEN 12 END))::date - 1
$$;

CREATE OR REPLACE FUNCTION app._subscription_due_ht(p_company uuid) RETURNS bigint
  LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT s.amount_ht_centimes + app._subscription_due_setup(p_company)
      FROM app.company_subscriptions s WHERE s.company_id = p_company AND s.period IN ('semiannual', 'yearly')
  $$;

CREATE OR REPLACE FUNCTION app._subscription_next_options(p_company uuid) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT jsonb_build_array(app._subscription_option(s.company_id, s.plan_tier, 'semiannual'),
                             app._subscription_option(s.company_id, s.plan_tier, 'yearly'))
      FROM app.company_subscriptions s WHERE s.company_id = p_company AND s.period NOT IN ('semiannual', 'yearly')
  $$;

CREATE OR REPLACE FUNCTION staff.record_plan_choice_once(p_token_hash text, p_event uuid, p_company uuid, p_tier text, p_period text,
                                                         p_amount_ht_centimes bigint, p_discount_reason text, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'tier', p_tier, 'period', p_period, 'ht', p_amount_ht_centimes,
                                               'discount', p_discount_reason, 'reason', p_reason)::text);
    r jsonb;
    c public.companies;
    s app.company_subscriptions;
    v_had boolean;
    v_list bigint;
    v_ht bigint;
    v_setup bigint;
    v_vat bigint;
    v_ref text;
    v_why text := nullif(btrim(p_discount_reason), '');
    v_before jsonb;
    today date := app._casablanca_day(now());
  BEGIN
    r := staff._event_begin(p_event, 'record_plan_choice', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL OR p_tier IS NULL OR p_period IS NULL OR p_period NOT IN ('semiannual', 'yearly')
       OR NOT EXISTS (SELECT 1 FROM public.plan_tiers t WHERE t.code = p_tier) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF c.plan_state = 'locked' THEN
      RAISE EXCEPTION 'company_locked';
    END IF;
    v_list := app._subscription_price_centimes(p_tier, p_period);
    v_ht := coalesce(p_amount_ht_centimes, v_list);
    IF v_ht <= 0 OR v_ht > v_list THEN
      RAISE EXCEPTION 'invalid_input'; -- a discount only: never above the grid
    END IF;
    IF v_ht < v_list THEN
      IF v_why IS NULL OR length(v_why) NOT BETWEEN 3 AND 120 OR v_why ~ '[[:cntrl:]]' THEN
        RAISE EXCEPTION 'invalid_input'; -- the reason of a discount is printed on the invoice
      END IF;
    ELSE
      v_why := NULL;
    END IF;

    v_setup := app._subscription_setup_due_centimes(p_company, p_tier, p_period);
    v_vat := app._vat_centimes(v_ht + v_setup, app._platform_vat_bp());
    SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = p_company FOR UPDATE;
    v_had := FOUND;
    IF v_had THEN
      v_before := jsonb_build_object('planTier', s.plan_tier, 'period', s.period, 'amountHtCentimes', s.amount_ht_centimes,
                                     'listHtCentimes', s.list_ht_centimes, 'discountReason', s.discount_reason, 'paymentRef', s.payment_ref,
                                     'setupHtCentimes', s.setup_ht_centimes);
    END IF;

    v_ref := app._subscription_next_ref(p_company); -- review C: the same reference the owner and the e-mails of an old monthly row show
    INSERT INTO app.company_subscriptions (company_id, plan_tier, period, amount_ht_centimes, list_ht_centimes, discount_reason, payment_ref, status, chosen_by,
                                           setup_ht_centimes)
    VALUES (p_company, p_tier, p_period, v_ht, v_list, v_why, v_ref, 'pending', v, v_setup)
    ON CONFLICT (company_id) DO UPDATE
       SET plan_tier = excluded.plan_tier, period = excluded.period, amount_ht_centimes = excluded.amount_ht_centimes,
           list_ht_centimes = excluded.list_ht_centimes, discount_reason = excluded.discount_reason,
           payment_ref = excluded.payment_ref, chosen_at = clock_timestamp(), chosen_by = excluded.chosen_by,
           setup_ht_centimes = excluded.setup_ht_centimes;
    r := jsonb_build_object('companyId', p_company, 'planTier', p_tier, 'period', p_period, 'amountHtCentimes', v_ht, 'listHtCentimes', v_list,
                            'discountReason', v_why, 'setupHtCentimes', v_setup, 'vatCentimes', v_vat,
                            'amountTtcCentimes', v_ht + v_setup + v_vat, 'paymentRef', v_ref);
    PERFORM staff._audit('staff', v, 'company.record_plan_choice', p_company, NULL, p_reason, v_before, r, p_event);
    RETURN staff._event_done(p_event, 'record_plan_choice', h, v, r);
  END
  $$;

CREATE OR REPLACE FUNCTION staff.record_payment_once(p_token_hash text, p_event uuid, p_company uuid, p_received_on date, p_amount_ttc_centimes bigint,
                                                     p_reference text, p_seller jsonb, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'on', p_received_on, 'amount', p_amount_ttc_centimes, 'ref', p_reference,
                                               'seller', p_seller, 'reason', p_reason)::text);
    r jsonb;
    c public.companies;
    s app.company_subscriptions;
    t public.plan_tiers;
    today date := app._casablanca_day(now());
    v_given text := nullif(btrim(p_reference), '');
    v_ref text;
    v_setup bigint;
    v_ht bigint;
    v_vat bigint;
    v_start date;
    v_end date;
    v_grace date;
    v_year integer := extract(year FROM app._casablanca_day(now()))::integer;
    v_n integer;
    v_number text;
    v_buyer jsonb;
    v_id uuid;
    v_before jsonb;
    v_note text;
  BEGIN
    r := staff._event_begin(p_event, 'record_payment', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL OR p_received_on IS NULL OR p_amount_ttc_centimes IS NULL OR p_amount_ttc_centimes <= 0
       OR p_received_on > today OR p_received_on < today - 31
       OR (v_given IS NOT NULL AND v_given !~ '^[A-Za-z0-9][A-Za-z0-9 ._/-]{2,39}$') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    IF p_seller IS NULL OR jsonb_typeof(p_seller) <> 'object'
       OR nullif(btrim(p_seller->>'legal_name'), '') IS NULL OR nullif(btrim(p_seller->>'ice'), '') IS NULL
       OR nullif(btrim(p_seller->>'tax_id'), '') IS NULL OR nullif(btrim(p_seller->>'trade_register'), '') IS NULL THEN
      RAISE EXCEPTION 'seller_identity_incomplete';
    END IF;
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF c.plan_state = 'locked' THEN
      RAISE EXCEPTION 'company_locked';
    END IF;
    IF EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = p_company) THEN
      RAISE EXCEPTION 'test_company';
    END IF;
    SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = p_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'no_plan_choice';
    END IF;

    IF s.period NOT IN ('semiannual', 'yearly') THEN
      RAISE EXCEPTION 'monthly_closed';
    END IF;
    SELECT * INTO t FROM public.plan_tiers x WHERE x.code = s.plan_tier;

    v_setup := app._subscription_due_setup(p_company);
    v_ht := s.amount_ht_centimes + v_setup;
    v_vat := app._vat_centimes(v_ht, app._platform_vat_bp());
    IF p_amount_ttc_centimes <> v_ht + v_vat THEN
      RAISE EXCEPTION 'amount_mismatch';
    END IF;
    v_ref := coalesce(v_given, s.payment_ref);

    IF EXISTS (SELECT 1 FROM app.subscription_payments p
                WHERE p.company_id = p_company AND p.received_on = p_received_on
                  AND (v_given IS NULL OR p.reference = v_ref)) THEN
      RAISE EXCEPTION 'duplicate_payment';
    END IF;


    IF c.paid_until IS NOT NULL AND c.grace_until >= p_received_on THEN
      v_start := c.paid_until + 1;
    ELSIF c.plan_state = 'trial' AND c.trial_ends_on IS NOT NULL AND c.trial_ends_on > p_received_on THEN
      v_start := c.trial_ends_on;
    ELSE
      v_start := p_received_on;
    END IF;
    v_end := app._subscription_period_end(v_start, s.period);
    IF v_end < today THEN
      RAISE EXCEPTION 'invalid_input'; -- F2: never a period that is already over
    END IF;
    v_grace := v_end + app._subscription_grace_days();

    INSERT INTO app.platform_invoice_counters (year, last_number) VALUES (v_year, 1)
    ON CONFLICT (year) DO UPDATE SET last_number = app.platform_invoice_counters.last_number + 1
    RETURNING last_number INTO v_n;
    v_number := 'FAC-' || v_year::text || '-' || lpad(v_n::text, 4, '0');

    SELECT jsonb_strip_nulls(jsonb_build_object(
             'legal_name', nullif(btrim(d.legal_name), ''), 'legal_form', nullif(btrim(d.legal_form), ''),
             'capital_text', nullif(btrim(d.capital_text), ''), 'ice', nullif(btrim(d.ice), ''), 'tax_id', nullif(btrim(d.tax_id), ''),
             'trade_register', nullif(btrim(d.trade_register), ''), 'address', nullif(btrim(d.address), ''), 'city', nullif(btrim(d.city), ''),
             'phone', nullif(btrim(d.phone), ''), 'email', nullif(btrim(d.email), '')))
      INTO v_buyer FROM public.company_legal_details d WHERE d.company_id = p_company;
    v_buyer := coalesce(v_buyer, '{}'::jsonb) || jsonb_build_object('company_name', c.name);

    v_before := jsonb_build_object('planState', c.plan_state::text, 'planTier', c.plan_tier, 'paidUntil', c.paid_until, 'graceUntil', c.grace_until);
    v_note := left('Paiement ' || v_number, 500);
    IF c.plan_state = 'trial' THEN
      PERFORM app.admin_set_plan(p_company, 'active', NULL, v_note);
    END IF;
    IF c.plan_tier <> s.plan_tier THEN
      PERFORM app.admin_set_plan_tier(p_company, s.plan_tier, v_note, v);
    END IF;
    INSERT INTO app.tenant_subscriptions(company_id,billing_cycle,payment_method,prepaid_months)
      VALUES (p_company,CASE s.period WHEN 'yearly' THEN 'annual' ELSE 'monthly' END,'virement',app._subscription_months(s.period))
      ON CONFLICT (company_id) DO UPDATE SET billing_cycle=excluded.billing_cycle,
        payment_method=excluded.payment_method,prepaid_months=excluded.prepaid_months;
    UPDATE public.companies SET paid_until = v_end, grace_until = v_grace WHERE id = p_company;

    INSERT INTO app.subscription_payments (company_id, recorded_by, received_on, reference, plan_tier, plan_label, period, period_start, period_end,
                                           list_ht_centimes, discount_reason, ht_centimes, vat_bp, vat_centimes, ttc_centimes,
                                           invoice_number, invoice_date, buyer, seller, setup_ht_centimes)
    VALUES (p_company, v, p_received_on, v_ref, s.plan_tier, t.label_fr, s.period, v_start, v_end,
            s.list_ht_centimes + v_setup, s.discount_reason, v_ht, app._platform_vat_bp(), v_vat, v_ht + v_vat,
            v_number, today, v_buyer, p_seller, v_setup)
    RETURNING id INTO v_id;

    UPDATE app.company_subscriptions
       SET status = 'active', payment_ref = app._subscription_ref(p_company, to_char(v_end + 1, 'YYMM')), setup_ht_centimes = 0
     WHERE company_id = p_company;

    r := jsonb_build_object('companyId', p_company, 'paymentId', v_id, 'invoiceNumber', v_number, 'planTier', s.plan_tier, 'period', s.period,
                            'periodStart', v_start, 'paidUntil', v_end, 'graceUntil', v_grace,
                            'htCentimes', v_ht, 'setupHtCentimes', v_setup, 'vatCentimes', v_vat, 'ttcCentimes', v_ht + v_vat, 'reference', v_ref,
                            'nextPaymentRef', (SELECT x.payment_ref FROM app.company_subscriptions x WHERE x.company_id = p_company));
    PERFORM staff._audit('staff', v, 'company.record_payment', p_company, v_number, p_reason, v_before,
                         jsonb_build_object('planState', 'active', 'planTier', s.plan_tier, 'paidUntil', v_end, 'graceUntil', v_grace,
                                            'paymentId', v_id, 'invoiceNumber', v_number, 'ttcCentimes', v_ht + v_vat, 'reference', v_ref,
                                            'receivedOn', p_received_on, 'discountReason', s.discount_reason, 'setupHtCentimes', v_setup), p_event);
    RETURN staff._event_done(p_event, 'record_payment', h, v, r);
  END
  $$;

CREATE OR REPLACE FUNCTION staff.activate_virement_once(p_token_hash text, p_event uuid, p_company uuid, p_tier text, p_period text, p_received_on date,
                                                        p_amount_ttc_centimes bigint, p_reference text, p_seller jsonb, p_note text)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'tier', p_tier, 'period', p_period, 'on', p_received_on,
                                               'amount', p_amount_ttc_centimes, 'ref', p_reference,
                                               'seller', p_seller, 'note', p_note)::text);
    r jsonb;
    pay jsonb;
    c public.companies;
    s app.company_subscriptions;
    v_note text := nullif(btrim(coalesce(p_note, '')), '');
    v_reason text;
    v_due bigint;
    v_ttc bigint;
    v_choice uuid := md5(p_event::text || ':choice')::uuid;
    v_pay uuid := md5(p_event::text || ':pay')::uuid;
  BEGIN
    r := staff._event_begin(p_event, 'activate_virement', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL OR p_tier IS NULL OR p_period IS NULL OR p_period NOT IN ('semiannual', 'yearly') OR p_received_on IS NULL
       OR length(coalesce(v_note, '')) > 300 OR v_note ~ '[[:cntrl:]]' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_reason := 'Activation par virement' || coalesce(' : ' || v_note, '');
    SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = p_company FOR UPDATE;
    IF NOT FOUND OR s.plan_tier <> p_tier OR s.period <> p_period THEN
      PERFORM staff.record_plan_choice_once(p_token_hash, v_choice, p_company, p_tier, p_period, NULL, NULL, v_reason);
      SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = p_company;
    END IF;
    v_due := app._subscription_due_ht(p_company);
    v_ttc := v_due + app._vat_centimes(v_due, app._platform_vat_bp());
    pay := staff.record_payment_once(p_token_hash, v_pay, p_company, p_received_on, coalesce(p_amount_ttc_centimes, v_ttc), p_reference, p_seller, v_reason);
    IF pay->>'planTier' IS DISTINCT FROM p_tier OR pay->>'period' IS DISTINCT FROM p_period THEN
      RAISE EXCEPTION 'invalid_input'; -- the payment must be for the plan asked for: all rolled back
    END IF;
    r := pay;

    PERFORM staff._audit('staff', v, 'company.activate_virement', p_company, pay->>'invoiceNumber', v_reason, NULL,
                         jsonb_build_object('planTier', p_tier, 'period', p_period, 'paidUntil', pay->>'paidUntil', 'invoiceNumber', pay->>'invoiceNumber',
                                            'reference', pay->>'reference', 'ttcCentimes', (pay->>'ttcCentimes')::bigint), p_event);
    RETURN staff._event_done(p_event, 'activate_virement', h, v, r);
  END
  $$;

CREATE OR REPLACE FUNCTION staff.renewals_list(p_token_hash text, p_days integer)
  RETURNS TABLE (id uuid, name text, kind text, due_on date, days_left integer, grace_until date, status text, plan_tier text, city text,
                 owner_name text, owner_email_masked text, period text, amount_ttc_centimes bigint, last_payment_on date, total bigint,
                 monthly_closed boolean, yearly_ttc_centimes bigint)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    n integer := coalesce(p_days, 14);
    today date := app._casablanca_day(now());
  BEGIN
    IF n < 1 OR n > 90 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      WITH due AS (
        SELECT c.id, c.name,
               CASE WHEN c.plan_state = 'active' THEN 'paid' ELSE 'trial' END AS kind,
               CASE WHEN c.plan_state = 'active' THEN c.paid_until ELSE c.trial_ends_on END AS due_on,
               c.grace_until, c.plan_tier, c.plan_state, c.trial_ends_on
          FROM public.companies c
         WHERE NOT EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = c.id)
           AND ((c.plan_state = 'active' AND c.paid_until IS NOT NULL AND c.paid_until <= today + n)
             OR (c.plan_state = 'trial' AND c.trial_ends_on IS NOT NULL AND c.trial_ends_on <= today + n AND c.trial_ends_on >= today - 90))
      )
      SELECT x.id, x.name, x.kind, x.due_on, (x.due_on - today)::integer, x.grace_until,
             staff._tenant_status(staff._company_status(x.plan_state, x.trial_ends_on, x.grace_until)),
             x.plan_tier, nullif(btrim(d.city), ''), (SELECT o.owner_name FROM staff._tenant_owner(x.id) o),
             staff._mask_email((SELECT o.owner_email FROM staff._tenant_owner(x.id) o)),
             s.period,
             CASE WHEN s.company_id IS NULL THEN NULL
                  WHEN s.period NOT IN ('semiannual', 'yearly') THEN (app._subscription_next_options(x.id)->0->>'amountTtcCentimes')::bigint
                  ELSE app._subscription_due_ht(x.id) + app._vat_centimes(app._subscription_due_ht(x.id), app._platform_vat_bp()) END,
             (SELECT max(p.received_on) FROM app.subscription_payments p WHERE p.company_id = x.id),
             count(*) OVER (),
             coalesce(s.period NOT IN ('semiannual', 'yearly'), false),
             (app._subscription_next_options(x.id)->1->>'amountTtcCentimes')::bigint
        FROM due x
        LEFT JOIN public.company_legal_details d ON d.company_id = x.id
        LEFT JOIN app.company_subscriptions s ON s.company_id = x.id
       WHERE x.plan_state <> 'locked'
       ORDER BY x.due_on, lower(x.name), x.id
       LIMIT 200;
  END
  $$;

CREATE OR REPLACE FUNCTION staff._mrr_at(p_day date) RETURNS TABLE (mrr bigint, payers integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
    SELECT coalesce(sum(round(x.ht::numeric / x.months)), 0)::bigint, count(*)::integer
      FROM (SELECT DISTINCT ON (p.company_id) p.company_id, p.ht_centimes - p.setup_ht_centimes AS ht,
                   CASE p.period WHEN 'monthly' THEN 1 WHEN 'quarterly' THEN 3 WHEN 'semiannual' THEN 6 ELSE 12 END AS months
              FROM app.subscription_payments p
              JOIN public.companies c ON c.id = p.company_id
             WHERE p.period_start <= p_day AND p.received_on <= p_day
               AND c.plan_state <> 'locked'
               AND CASE WHEN p_day >= app._casablanca_day(now())
                        THEN c.plan_state = 'active' AND c.paid_until IS NOT NULL AND c.paid_until + app._subscription_grace_days() >= p_day
                        ELSE p.period_end + app._subscription_grace_days() >= p_day END
               AND NOT EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = p.company_id)
             ORDER BY p.company_id, p.period_start DESC, p.received_on DESC, p.recorded_at DESC) x
  $$;

CREATE OR REPLACE FUNCTION app.subscription_status() RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT jsonb_build_object(
             'phase', app._subscription_phase(c.plan_state, c.trial_ends_on, app._casablanca_day(now()), c.paid_until, c.grace_until, true),
             'paidUntil', c.paid_until,
             'graceUntil', c.grace_until,
             'daysToPaidUntil', CASE WHEN c.plan_state = 'active' AND c.paid_until IS NOT NULL THEN c.paid_until - app._casablanca_day(now()) END,
             'planTier', s.plan_tier,
             'period', s.period,


             'monthlyClosed', s.period NOT IN ('semiannual', 'yearly'),
             'nextOptions', app._subscription_next_options(c.id),
             'paymentRef', CASE WHEN s.period IN ('semiannual', 'yearly') THEN s.payment_ref ELSE app._subscription_next_ref(c.id) END,
             'amountHtCentimes', CASE WHEN s.period IN ('semiannual', 'yearly') THEN s.amount_ht_centimes END,
             'setupHtCentimes', CASE WHEN s.period IN ('semiannual', 'yearly') THEN app._subscription_due_setup(c.id) END,
             'amountTtcCentimes', app._subscription_due_ht(c.id) + app._vat_centimes(app._subscription_due_ht(c.id), app._platform_vat_bp()))
      FROM public.companies c
      JOIN app.company_subscriptions s ON s.company_id = c.id
     WHERE c.id = app.current_company_id() AND app.is_owner()
  $$;

CREATE OR REPLACE FUNCTION staff.subscription_get(p_token_hash text, p_company uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    c public.companies;
    s app.company_subscriptions;
    t public.plan_tiers;
    v_has boolean;
    today date := app._casablanca_day(now());
    v_setup bigint;
    v_vat bigint;
  BEGIN
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = p_company;
    v_has := FOUND;
    IF v_has THEN
      SELECT * INTO t FROM public.plan_tiers x WHERE x.code = s.plan_tier;
      v_setup := app._subscription_due_setup(p_company);
      v_vat := app._vat_centimes(s.amount_ht_centimes + v_setup, app._platform_vat_bp());
    END IF;
    RETURN jsonb_build_object(
      'companyId', c.id,
      'planState', c.plan_state::text,
      'access', app._plan_access(c.plan_state, c.trial_ends_on, today, c.grace_until),
      'paidUntil', c.paid_until,
      'graceUntil', c.grace_until,
      'billing', staff._billing(c.plan_state, c.paid_until, today),
      'phase', app._subscription_phase(c.plan_state, c.trial_ends_on, today, c.paid_until, c.grace_until, v_has),
      'buyerHasIce', EXISTS (SELECT 1 FROM public.company_legal_details d WHERE d.company_id = p_company AND nullif(btrim(d.ice), '') IS NOT NULL),
      'testCompany', EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = p_company),
      'setupDue', app._subscription_setup_due_centimes(p_company, 'atelier', 'quarterly') > 0,
      'priceGrid', (SELECT jsonb_agg(jsonb_build_object('planTier', g.code, 'quarterlyHtCentimes', app._subscription_price_centimes(g.code, 'quarterly'),
                                                         'yearlyHtCentimes', app._subscription_price_centimes(g.code, 'yearly'),
                                                         'setupHtCentimes', g.setup_fee_dh::bigint * 100) ORDER BY g.sort_order)
                      FROM public.plan_tiers g),
      'subscription', CASE WHEN v_has THEN jsonb_build_object(
          'planTier', s.plan_tier, 'planLabel', t.label_fr, 'period', s.period, 'status', s.status,
          'listHtCentimes', s.list_ht_centimes, 'discountReason', s.discount_reason,
          'amountHtCentimes', s.amount_ht_centimes, 'setupHtCentimes', v_setup, 'vatBp', app._platform_vat_bp(), 'vatCentimes', v_vat,
          'amountTtcCentimes', s.amount_ht_centimes + v_setup + v_vat,

          'paymentRef', CASE WHEN s.period IN ('semiannual', 'yearly') THEN s.payment_ref ELSE app._subscription_next_ref(p_company) END,
          'chosenAt', s.chosen_at,

          'monthlyClosed', s.period NOT IN ('semiannual', 'yearly'), 'nextOptions', app._subscription_next_options(p_company)) END,
      'payments', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'id', p.id, 'receivedOn', p.received_on, 'reference', p.reference, 'planTier', p.plan_tier, 'planLabel', p.plan_label,
                 'period', p.period, 'periodStart', p.period_start, 'periodEnd', p.period_end,
                 'listHtCentimes', p.list_ht_centimes, 'discountReason', p.discount_reason, 'setupHtCentimes', p.setup_ht_centimes,
                 'htCentimes', p.ht_centimes, 'vatCentimes', p.vat_centimes, 'ttcCentimes', p.ttc_centimes,
                 'invoiceNumber', p.invoice_number, 'invoiceDate', p.invoice_date, 'recordedAt', p.recorded_at)
               ORDER BY p.received_on DESC, p.recorded_at DESC, p.id)
          FROM (SELECT * FROM app.subscription_payments y WHERE y.company_id = p_company
                 ORDER BY y.received_on DESC, y.recorded_at DESC, y.id LIMIT 100) p), '[]'::jsonb)
    );
  END
  $$;

CREATE OR REPLACE FUNCTION staff.tenant_overview(p_token_hash text, p_company uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    c public.companies;
    t public.plan_tiers;
    d public.company_legal_details;
    o record;
    s app.company_subscriptions;
    today date := app._casablanca_day(now());
    v_tstatus text;
    v_setup bigint;
  BEGIN
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO t FROM public.plan_tiers x WHERE x.code = c.plan_tier;
    SELECT * INTO d FROM public.company_legal_details x WHERE x.company_id = c.id;
    SELECT * INTO o FROM staff._tenant_owner(c.id);
    SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = c.id;
    v_setup := coalesce(app._subscription_due_setup(c.id), 0);
    v_tstatus := staff._tenant_status(staff._company_status(c.plan_state, c.trial_ends_on, c.grace_until));
    RETURN jsonb_build_object(
      'id', c.id,
      'name', c.name,
      'status', v_tstatus,
      'planState', c.plan_state::text,
      'access', app._plan_access(c.plan_state, c.trial_ends_on, today, c.grace_until),
      'planTier', c.plan_tier,
      'planLabel', t.label_fr,
      'city', nullif(btrim(d.city), ''),
      'hasIce', nullif(btrim(d.ice), '') IS NOT NULL,
      'ownerName', o.owner_name,
      'ownerEmailMasked', staff._mask_email(o.owner_email),
      'createdAt', c.created_at,
      'lastActivityDay', (SELECT app._casablanca_day(max(x.created_at)) FROM auth.sessions x WHERE x.company_id = c.id),
      'testCompany', EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = c.id),
      'trialEndsOn', c.trial_ends_on,
      'paidUntil', c.paid_until,
      'graceUntil', c.grace_until,
      'billing', staff._billing(c.plan_state, c.paid_until, today),
      'seats', jsonb_build_object(
        'maxLogins', t.max_logins,
        'activeLogins', app._plan_active_logins(c.id),
        'activeUsers', (SELECT count(*)::integer FROM public.memberships m JOIN public.users u ON u.id = m.user_id
                         WHERE m.company_id = c.id AND m.active AND u.active),
        'totalUsers', (SELECT count(*)::integer FROM public.memberships m WHERE m.company_id = c.id),
        'byRole', coalesce((
          SELECT jsonb_agg(jsonb_build_object('role', z.name, 'owner', z.is_owner, 'active', z.n) ORDER BY z.is_owner DESC, z.name)
            FROM (SELECT r.name, r.is_owner, count(*)::integer AS n
                    FROM public.memberships m
                    JOIN public.users u ON u.id = m.user_id
                    JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
                   WHERE m.company_id = c.id AND m.active AND u.active
                   GROUP BY r.name, r.is_owner) z), '[]'::jsonb)),
      'modules', jsonb_build_object(
        'sectors', coalesce((SELECT jsonb_agg(x.sector ORDER BY x.sector) FROM public.company_sectors x WHERE x.company_id = c.id), '[]'::jsonb),
        'industries', coalesce((SELECT jsonb_agg(i.industry ORDER BY i.is_primary DESC, i.industry)
                                  FROM public.company_industries i WHERE i.company_id = c.id), '[]'::jsonb),
        'constructionPack', c.construction_pack,
        'extraAiDocs', app._plan_extra_ai_packs(c.id) * t.extra_pack_docs,
        'monthlyAiDocs', t.monthly_ai_docs,
        'usedAiDocs', app._plan_used_ai_docs(c.id),
        'aiSwitchesOn', (SELECT count(*)::integer FROM public.ai_doc_switches a WHERE a.company_id = c.id AND a.enabled),
        'aiSwitchesTotal', (SELECT count(*)::integer FROM public.ai_doc_switches a WHERE a.company_id = c.id)),
      'subscription', CASE WHEN s.company_id IS NULL THEN NULL ELSE jsonb_build_object(
        'planTier', s.plan_tier, 'period', s.period, 'status', s.status,

        'paymentRef', CASE WHEN s.period IN ('semiannual', 'yearly') THEN s.payment_ref ELSE app._subscription_next_ref(c.id) END,
        'amountHtCentimes', s.amount_ht_centimes,
        'setupHtCentimes', v_setup,
        'amountTtcCentimes', s.amount_ht_centimes + v_setup + app._vat_centimes(s.amount_ht_centimes + v_setup, app._platform_vat_bp()),
        'monthlyClosed', s.period NOT IN ('semiannual', 'yearly'), 'nextOptions', app._subscription_next_options(c.id)) END,
      'setupDue', app._subscription_setup_due_centimes(c.id, 'atelier', 'quarterly') > 0,
      'priceGrid', coalesce((
        SELECT jsonb_agg(jsonb_build_object('planTier', g.code, 'label', g.label_fr,
                                            'quarterlyHtCentimes', app._subscription_price_centimes(g.code, 'quarterly'),
                                            'yearlyHtCentimes', app._subscription_price_centimes(g.code, 'yearly'),
                                            'setupHtCentimes', g.setup_fee_dh::bigint * 100) ORDER BY g.sort_order)
          FROM public.plan_tiers g), '[]'::jsonb),
      'vatBp', app._platform_vat_bp(),
      'graceDays', app._subscription_grace_days(),
      'payments', coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', p.id, 'receivedOn', p.received_on, 'reference', p.reference, 'planTier', p.plan_tier,
                                            'period', p.period, 'periodStart', p.period_start, 'periodEnd', p.period_end,
                                            'ttcCentimes', p.ttc_centimes, 'invoiceNumber', p.invoice_number)
                         ORDER BY p.received_on DESC, p.recorded_at DESC)
          FROM (SELECT * FROM app.subscription_payments y WHERE y.company_id = c.id ORDER BY y.received_on DESC, y.recorded_at DESC LIMIT 20) p),
        '[]'::jsonb),
      'planEvents', coalesce((
        SELECT jsonb_agg(jsonb_build_object('at', e.at, 'fromState', e.from_state::text, 'toState', e.to_state::text, 'note', e.note)
                         ORDER BY e.at DESC, e.id)
          FROM (SELECT * FROM public.company_plan_events y WHERE y.company_id = c.id ORDER BY y.at DESC, y.id LIMIT 10) e), '[]'::jsonb)
    );
  END
  $$;

CREATE OR REPLACE FUNCTION staff.activation_ref_get(p_token_hash text, p_company uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    s app.company_subscriptions;
    v_has boolean;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.companies x WHERE x.id = p_company) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO s FROM app.company_subscriptions x WHERE x.company_id = p_company;
    v_has := FOUND;
    RETURN jsonb_build_object(
      'companyId', p_company,
      'planTier', CASE WHEN v_has THEN s.plan_tier END,
      'period', CASE WHEN v_has THEN s.period END,
      'paymentRef', CASE WHEN NOT v_has THEN NULL
                         WHEN s.period IN ('semiannual', 'yearly') THEN s.payment_ref
                         ELSE app._subscription_next_ref(p_company) END,
      'nextPaymentRef', app._subscription_next_ref(p_company),
      'amountHtCentimes', CASE WHEN v_has THEN s.amount_ht_centimes END,
      'listHtCentimes', CASE WHEN v_has THEN s.list_ht_centimes END,
      'discountReason', CASE WHEN v_has THEN s.discount_reason END);
  END
  $$;

-- Start an annual period even if the customer makes no requests in month one.
-- Otherwise the first read in month two has no unused base to carry forward.
CREATE OR REPLACE FUNCTION app._start_annual_credits() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.billing_cycle='annual' THEN
    PERFORM app._credit_period(NEW.company_id);
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION app._start_annual_credits() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._start_annual_credits() FROM PUBLIC;
DROP TRIGGER IF EXISTS start_annual_credits ON app.tenant_subscriptions;
CREATE TRIGGER start_annual_credits AFTER INSERT OR UPDATE OF billing_cycle ON app.tenant_subscriptions
  FOR EACH ROW EXECUTE FUNCTION app._start_annual_credits();

DO $$
DECLARE company uuid;
BEGIN
  FOR company IN SELECT company_id FROM app.tenant_subscriptions WHERE billing_cycle='annual' ORDER BY company_id LOOP
    PERFORM app._credit_period(company);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION app._lifecycle_on_plan_choice() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_owner uuid;
    v_lang text;
    v_ht bigint;
    v_vat bigint;
    pa app.platform_payment_account;
  BEGIN
    BEGIN
      v_owner := app._lifecycle_owner(NEW.company_id);
      IF v_owner IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.chosen_at IS DISTINCT FROM OLD.chosen_at) THEN
        v_lang := app._lifecycle_lang(v_owner);
        -- 1518: the transfer covers the plan and the setup fee still due, by the one rule (0 once paid, 0 for a pilot)
        v_ht := NEW.amount_ht_centimes
                + least(NEW.setup_ht_centimes, app._subscription_setup_due_centimes(NEW.company_id, NEW.plan_tier, NEW.period));
        v_vat := app._vat_centimes(v_ht, app._platform_vat_bp());
        SELECT * INTO pa FROM app.platform_payment_account x LIMIT 1;
        PERFORM app._lifecycle_enqueue(NEW.company_id, v_owner, 'plan_chosen_transfer',
          'plan_chosen_transfer:' || NEW.company_id::text || ':' || extract(epoch FROM NEW.chosen_at)::text,
          jsonb_strip_nulls(jsonb_build_object(
            'NOM', (SELECT u.display_name FROM public.users u WHERE u.id = v_owner),
            'ENTREPRISE', (SELECT c.name FROM public.companies c WHERE c.id = NEW.company_id),
            'PLAN', (SELECT t.label_fr FROM public.plan_tiers t WHERE t.code = NEW.plan_tier),
            'PERIODE', CASE NEW.period
                         WHEN 'yearly' THEN CASE WHEN v_lang = 'ar' THEN 'سنوية (12 شهرًا)' ELSE 'Annuelle (12 mois)' END
                         WHEN 'semiannual' THEN CASE WHEN v_lang = 'ar' THEN 'نصف سنوية (6 أشهر)' ELSE 'Semestrielle (6 mois)' END
                         WHEN 'quarterly' THEN CASE WHEN v_lang = 'ar' THEN 'فصلية (3 أشهر)' ELSE 'Trimestrielle (3 mois)' END
                         ELSE CASE WHEN v_lang = 'ar' THEN 'شهرية' ELSE 'Mensuelle' END END,
            'MONTANT_TTC', app._lifecycle_mad(v_ht + v_vat),
            'MONTANT_HT', app._lifecycle_mad(v_ht),
            'MONTANT_TVA', app._lifecycle_mad(v_vat),
            'PAYMENT_REF', NEW.payment_ref,
            'BENEFICIAIRE', coalesce(pa.account_holder, 'RISMA Technologies SASU'),
            'RIB', CASE WHEN pa.rib IS NOT NULL THEN
                     CASE WHEN pa.rib ~ '^[0-9]{24}$' THEN substr(pa.rib, 1, 3) || ' ' || substr(pa.rib, 4, 3) || ' ' || substr(pa.rib, 7, 16) || ' ' || substr(pa.rib, 23)
                          ELSE pa.rib END END,
            'BANQUE', CASE WHEN pa.rib IS NOT NULL THEN pa.bank_name END)));
      END IF;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
    RETURN NULL;
  END
  $$;

-- Only a cache miss requires a credit check. Preserve the caller's membership context.
CREATE OR REPLACE FUNCTION app.voice_name_credit_lookup(p_lang text, p_pack text, p_text text)
  RETURNS TABLE (status text, company_id uuid, voice text, name_hash text, file_path text, exhausted_tier text)
  LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = pg_catalog
  AS $$
    SELECT v.*, CASE WHEN v.status = 'missing' THEN
      (SELECT b->>'currentTier' FROM app.ai_credits_status() AS b WHERE b->>'throttleState' = 'exhausted')
    END FROM app.voice_name_lookup($1, $2, $3) AS v
  $$;
ALTER FUNCTION app.voice_name_credit_lookup(text,text,text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.voice_name_credit_lookup(text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.voice_name_credit_lookup(text,text,text) TO app_user;

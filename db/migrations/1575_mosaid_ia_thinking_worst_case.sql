-- 1575: Mosaid IA thinks by plan (Ali, 2026-12-18): Basic (atelier) low, Pro medium, Marchés medium, decided per request
-- in the API router (api/src/ai/router/routes.ts THINKING_BY_PLAN, THINKING_OUTPUT_CAP). REVIEW STOP: AI path (paid
-- calls), budget.
--
-- Why: Gemini counts thinking tokens inside maxOutputTokens and bills them as output, so the output cap of one call
-- grows with the level (1024 low, 2048 medium; the agent's plan step gets the same extra room on top of its 2048).
-- xhigh is not used by any plan (Marchés medium until an analysis test shows xhigh helps; measured 2026-12-18: xhigh 71 %
-- vs 95 % on tool choice). The text chat's worst case (0850: 120 000 in + 4 096 out = four rounds x 1024) no longer
-- covers a Pro or a Marchés turn, so a reservation could be smaller than what the turn may cost. This migration reserves each text chat
-- hold (the chat's turn and each agent model call: both go through text_chat_begin -> _ai_budget_reserve 'text_chat')
-- at the worst case of the company's tier:
--   trial, atelier (Basic): 120 000 in + 4 096 out  (4 x 1024, unchanged: 0.21072 USD on Helium)
--   pro:                    120 000 in + 8 192 out  (4 x 2048: 0.24144 USD)
--   marches:                120 000 in + 8 192 out  (4 x 2048, like Pro: 0.24144 USD)
-- The tier is read from the company at reservation time, so an upgrade or a downgrade applies on the next request.
-- Each tier's figure is the largest cap that tier can get over both workflow classes (tools, reasoning) of the API's
-- map; api/test/ai-thinking-by-plan.test.ts fails if the map ever asks for more than this reserves. Lowering a cell of
-- the map needs no migration (a larger reservation than needed is safe; the unused part is released at settlement);
-- RAISING one (e.g. Marchés to xhigh, 4 x 8192) needs a new migration first, and that test says so.
--
-- What does NOT change: credits (a text chat turn still deducts 1 credit, app._credit_level('text_chat') = 'low'),
-- prices, the cost cap, app._ai_worst_case (still read by text_chat_status and the other tasks), every other task.
-- app._ai_budget_reserve(text,text,uuid) is 1560's body restated with ONE line changed (the worst case of text_chat).
-- No table change. CREATE OR REPLACE keeps owner and rights; restated anyway.
--
-- Error codes: unchanged (ai_data_not_accepted, ai_budget_exceeded, ai_xhigh_disabled, invalid_input).

CREATE OR REPLACE FUNCTION app._text_chat_worst_case(p_company uuid, p_model text) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app._ai_cost_micro(p_model, 120000,
      4 * CASE WHEN c.plan_state = 'trial' THEN 1024
               WHEN c.plan_tier = 'marches' THEN 2048
               WHEN c.plan_tier = 'pro' THEN 2048
               ELSE 1024 END,
      0, 0)
    FROM (SELECT 1) one
    LEFT JOIN public.companies c ON c.id = p_company
  $$;
ALTER FUNCTION app._text_chat_worst_case(uuid, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._text_chat_worst_case(uuid, text) FROM PUBLIC, app_user;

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
  -- 1575: a text chat hold is reserved at the worst case of the company's tier (thinking by plan).
  worst := CASE WHEN p_task='text_chat' THEN app._text_chat_worst_case(c,p_model) ELSE app._ai_worst_case(p_task,p_model) END;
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

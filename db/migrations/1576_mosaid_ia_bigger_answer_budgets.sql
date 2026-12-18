-- 1576: Mosaid IA's output caps doubled by plan (Ali, 2026-12-18): Basic (atelier) and trial 2048 tokens per call (level
-- low), Pro and Marchés 4096 (level medium), in the API router (api/src/ai/router/routes.ts THINKING_OUTPUT_CAP).
-- REVIEW STOP: AI path (paid calls), budget.
--
-- Why: Gemini counts thinking tokens inside maxOutputTokens, and a tight cap cut answers short. Measured 2026-12-18 (real
-- run, Helium, 42 fictitious hard questions, docs/launch/ai-analysis-eval-REAL-2026-12-18.md): low with 1024 = 88 %,
-- low with 2048 = 93 %; medium with 2048 = 90 %, medium with 4096 = 93 %. The cap mattered more than the level.
--
-- 1575 reserves each text chat hold (the chat's turn and each agent model call) at 120 000 in + 4 rounds x the tier's
-- cap. With the new caps that no longer covers a turn, so this migration restates ONLY app._text_chat_worst_case with
-- the new per-round numbers (1575's body, the four numbers changed):
--   trial, atelier (Basic): 120 000 in + 8 192 out   (4 x 2048: 0.24144 USD on Helium; was 4 x 1024 = 0.21072)
--   pro:                    120 000 in + 16 384 out  (4 x 4096: 0.30288 USD; was 4 x 2048 = 0.24144)
--   marches:                120 000 in + 16 384 out  (4 x 4096, like Pro: 0.30288 USD; was 0.24144)
-- Helium price (1573): 1.50 USD in / 7.50 USD out per million tokens. The agent's plan step (agent_plan) gets 1024 more
-- than its class's cap (3072 Basic, 5120 Pro / Marchés): one agent call is reserved alone and fits in 4 x the cap.
-- api/test/ai-thinking-by-plan.test.ts fails if the map ever asks for more than this reserves.
--
-- What does NOT change: app._ai_budget_reserve (1575, calls this helper), credits (a text chat turn still deducts
-- 1 credit), prices, the monthly cost caps (Basic 8, Pro 22, Marchés 44, trial 0.80 USD), app._ai_worst_case (still read
-- by text_chat_status and the other tasks), every other task. No table change. CREATE OR REPLACE keeps owner and rights;
-- restated anyway.
--
-- Rollback: a new migration restating 1575's numbers (1024 / 2048 / 2048 / 1024). Only after the API's caps are back
-- down: a reservation larger than the caps is safe (the unused part is released at settlement), a smaller one is not.
--
-- Error codes: unchanged (ai_data_not_accepted, ai_budget_exceeded, ai_xhigh_disabled, invalid_input).

CREATE OR REPLACE FUNCTION app._text_chat_worst_case(p_company uuid, p_model text) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app._ai_cost_micro(p_model, 120000,
      4 * CASE WHEN c.plan_state = 'trial' THEN 2048
               WHEN c.plan_tier = 'marches' THEN 4096
               WHEN c.plan_tier = 'pro' THEN 4096
               ELSE 2048 END,
      0, 0)
    FROM (SELECT 1) one
    LEFT JOIN public.companies c ON c.id = p_company
  $$;
ALTER FUNCTION app._text_chat_worst_case(uuid, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._text_chat_worst_case(uuid, text) FROM PUBLIC, app_user;

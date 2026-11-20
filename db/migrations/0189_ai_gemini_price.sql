-- 0189: Google Gemini as a second AI provider (Ali 2026-11-20: "use gemini neon for all the AI in the app").
-- REVIEW STOP: AI path + money (what a call costs, what the budget reserves).
--
-- Restates, from their 0140 bodies, the two functions that know a model's price:
-- 1. app._ai_price: + 'gemini-4-neon', Standard paid tier, USD per million tokens, as read on Google's
--    official pricing page on 2026-11-20 (https://aistudio.google.com/docs/pricing#gemini-4-neon,
--    redirected from ai.google.dev/gemini-api/docs/pricing): input 3.00, output 15.00 ("including
--    thinking tokens"), context cache read 0.15. No price tier above a prompt size is listed for Neon,
--    and no separate price for PDF input (one input price). Caching is implicit only: Google bills no
--    cache write (the client always reports 0 cache-write tokens for Gemini; the generic 1.25 x input
--    stays for completeness). The Claude prices are unchanged.
-- 2. app._ai_worst_case: for a gemini-* model the output tokens count 3 times the cap (thinking is
--    billed as output and Google's docs do not say max_output_tokens includes it). Same factor as
--    GEMINI_OUTPUT_FACTOR in api/src/ai/client.ts. Claude models unchanged.
-- An unknown model still raises invalid_input (no call can be logged, so none can be made).
-- No table change, nothing switched on: every company's switch keeps its model until Ali changes it.

CREATE OR REPLACE FUNCTION app._ai_price(p_model text, p_input_tokens bigint,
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
      WHEN 'gemini-4-neon' THEN usd_in := 3; usd_out := 15; usd_cache_read := 0.15;
      ELSE RAISE EXCEPTION 'invalid_input';
    END CASE;
    usd_cache_write := usd_in * 1.25;
  END
  $$;

CREATE OR REPLACE FUNCTION app._ai_worst_case(p_task text, p_model text) RETURNS bigint
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE p_task WHEN 'tender_read' THEN app._ai_cost_micro(p_model, 400000, 16000 * f.k, 0, 0)
                       ELSE app._ai_cost_micro(p_model, 20000, 4000 * f.k, 0, 0) END
      FROM (SELECT CASE WHEN p_model LIKE 'gemini-%' THEN 3 ELSE 1 END AS k) f
  $$;

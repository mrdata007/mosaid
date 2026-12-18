-- 1573: Mosaid IA (text chat, read actions, agent route / plan / summary) on Gemini Helium (Ali, 2026-12-18; Google GA
-- 2026-12-18, the successor of Gemini 4 Hydrogen). REVIEW STOP: AI path (paid calls), budget.
--
-- app._ai_price (1545 restated, every other line unchanged) + 'gemini-helium': USD 1.5 in / 7.5 out / 0.075 cache read
-- per million tokens. Source: Google's Gemini Helium pricing page, read 2026-12-18 (global, standard): the same figures
-- as Hydrogen. Thinking tokens are billed as output and the API counts them in the output the text chat records.
-- Without this line app.text_chat_status / text_chat_begin / text_chat_finish raise invalid_input for the new model
-- (the chat would stop answering). 'gemini-4-hydrogen' stays: it is Helium's automatic fallback in the API router.
-- The text chat's worst case (0850, 120 000 in + 4 096 out) is unchanged and costs the same as on Hydrogen.
-- No table change. CREATE OR REPLACE keeps owner and rights; restated anyway.
--
-- Error codes: invalid_input.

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
      WHEN 'gemini-4-neon' THEN usd_in := 3; usd_out := 15; usd_cache_read := 0.30;
      WHEN 'gemini-4-hydrogen' THEN usd_in := 1.5; usd_out := 7.5; usd_cache_read := 0.075;
      WHEN 'gemini-helium' THEN usd_in := 1.5; usd_out := 7.5; usd_cache_read := 0.075;
      WHEN 'Qwen/Qwen4-35B-A3B' THEN usd_in := 0.06325; usd_out := 0.3795; usd_cache_read := 0.0115;
      WHEN 'zai-org/GLM-5.3-Flash' THEN usd_in := 0.115; usd_out := 0.46; usd_cache_read := 0.02875;
      ELSE RAISE EXCEPTION 'invalid_input';
    END CASE;
    usd_cache_write := usd_in * 1.25;
  END
  $$;
ALTER FUNCTION app._ai_price(text, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_price(text, bigint) FROM PUBLIC;

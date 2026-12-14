-- 1520: Mosaid IA text chat on Gemini 4 Hydrogen (Ali, 2026-12-14, after the made-up test set: Hydrogen 95 % pass
-- vs Neon 84 %, about half the latency; docs/reviews/ai-eval-2026-12-14.md).
-- REVIEW STOP: AI path (paid calls), budget.
--
-- app._ai_price (0219 restated) + 'gemini-4-hydrogen': USD 1.5 in / 7.5 out / 0.075 cache read per million tokens.
-- Source: third-party pricing pages, UNCONFIRMED against Google's page, 2026-12-14. Thinking tokens are billed as output
-- and the API counts them in the output the text chat records. Without this line app.text_chat_status / text_chat_begin /
-- text_chat_finish raise invalid_input for the new model (the chat would stop answering).
-- Every other model keeps its figures; 'gemini-4-neon' stays (the inbox reader still uses it, and an API rolled back to
-- Neon keeps working). The text chat's worst case (0850, 120 000 in + 4 096 out) is unchanged: on Hydrogen it is
-- about USD 0.21 instead of 0.42. No table change. CREATE OR REPLACE keeps owner and rights; restated anyway.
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
      ELSE RAISE EXCEPTION 'invalid_input';
    END CASE;
    usd_cache_write := usd_in * 1.25;
  END
  $$;
ALTER FUNCTION app._ai_price(text, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_price(text, bigint) FROM PUBLIC;

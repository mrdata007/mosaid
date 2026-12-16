-- 1545: Account model IDs verified via Hetzner /v1/models on 2026-12-16.
-- https://www.hetzner.com/ai/inference-api/ (2026-12-16, excl. VAT)
-- EUR per million input / output / cached input: Qwen 0.055 / 0.33 / 0.01,
-- GLM Flash 0.10 / 0.40 / 0.025. Internal metering uses 1.15 USD per EUR,
-- a lead-approved conservative buffer above the 1.0733 reference supplied by the lead.
-- The synthetic evaluation ceiling stays in native EUR. No traffic is enabled.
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
      WHEN 'Qwen/Qwen4-35B-A3B' THEN usd_in := 0.06325; usd_out := 0.3795; usd_cache_read := 0.0115;
      WHEN 'zai-org/GLM-5.3-Flash' THEN usd_in := 0.115; usd_out := 0.46; usd_cache_read := 0.02875;
      ELSE RAISE EXCEPTION 'invalid_input';
    END CASE;
    usd_cache_write := usd_in * 1.25;
  END
  $$;
ALTER FUNCTION app._ai_price(text, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_price(text, bigint) FROM PUBLIC;

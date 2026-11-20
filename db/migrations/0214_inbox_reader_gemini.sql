-- 0214: the inbox reader on Gemini 4 Neon first, Claude Opus as backup (Ali, 2026-11-20, after the
-- G-doc gate: Neon PASS at $0.030 a document vs Opus $0.045).
-- REVIEW STOP: AI path (paid calls), budget.
--
-- 1. app._ai_price (0140 restated) + 'gemini-4-neon': USD 3 in / 15 out per million tokens (Google AI
--    Studio paid tier, read 2026-11-20; thinking tokens are billed as output and the API counts them
--    in the output we record). No context cache is used: cache prices are a cautious 10% of input.
-- 2. app._ai_worst_case (0200 restated): an inbox reading on Gemini may answer up to 16 000 output
--    tokens (thinking included, the cap the reader sends), so its worst case is 120 000 in + 16 000
--    out (about $0.60). Claude stays 120 000 + 4 000 (about $0.56).
-- 3. intake._read_dead (0200 restated): the worst case booked for a dead reservation shows the same
--    token counts as the cost it books (16 000 out for a Gemini reservation).
-- 4. auth.report_server_flags (0206 restated): INBOX_READER may also be 'gemini' (stored as yes / no,
--    as before).
-- The worker makes one reservation per call: a Gemini reading that fails and goes to the Opus backup
-- reserves again (intake.read_usage cleared the first one), so each call is counted on its own.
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
      ELSE RAISE EXCEPTION 'invalid_input';
    END CASE;
    usd_cache_write := usd_in * 1.25;
  END
  $$;
ALTER FUNCTION app._ai_price(text, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_price(text, bigint) FROM PUBLIC;

-- Output tokens of an inbox reading's worst case: the reader's cap for that model.
CREATE FUNCTION app._ai_inbox_max_out(p_model text) RETURNS integer
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN p_model LIKE 'gemini-%' THEN 16000 ELSE 4000 END
  $$;
ALTER FUNCTION app._ai_inbox_max_out(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_inbox_max_out(text) FROM PUBLIC;

-- 0200 + the inbox output cap per model.
CREATE OR REPLACE FUNCTION app._ai_worst_case(p_task text, p_model text) RETURNS bigint
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE p_task WHEN 'tender_read' THEN app._ai_cost_micro(p_model, 400000, 16000, 0, 0)
                       WHEN 'inbox_read' THEN app._ai_cost_micro(p_model, 120000, app._ai_inbox_max_out(p_model), 0, 0)
                       ELSE app._ai_cost_micro(p_model, 20000, 4000, 0, 0) END
  $$;
ALTER FUNCTION app._ai_worst_case(text, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_worst_case(text, text) FROM PUBLIC;

-- 0200 + the output tokens of the model's worst case.
CREATE OR REPLACE FUNCTION intake._read_dead(p_item uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
  BEGIN
    SELECT * INTO r FROM public.inbox_items i WHERE i.id = p_item AND i.ai_reserve_id IS NOT NULL FOR UPDATE;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    INSERT INTO public.ai_usage (company_id, task, model, input_tokens, output_tokens, cost_micro_usd, outcome, user_id, inbox_reserve_id)
    VALUES (r.company_id, 'inbox_read', r.ai_reserved_model, 120000, app._ai_inbox_max_out(r.ai_reserved_model),
            app._ai_worst_case('inbox_read', r.ai_reserved_model), 'echec', r.sender_user_id, r.ai_reserve_id)
    ON CONFLICT (inbox_reserve_id) WHERE inbox_reserve_id IS NOT NULL DO NOTHING; -- the real tokens are already there
    UPDATE public.inbox_items SET ai_reserve_id = NULL, ai_reserved_at = NULL, ai_reserved_model = NULL WHERE id = r.id;
  END
  $$;
ALTER FUNCTION intake._read_dead(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION intake._read_dead(uuid) FROM PUBLIC;

-- 0206 + 'gemini' (CREATE OR REPLACE keeps the owner and the app_auth grant).
CREATE OR REPLACE FUNCTION auth.report_server_flags(p_sms boolean, p_email boolean, p_ai_client boolean, p_inbox_reader text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, pg_temp
  AS $$
  BEGIN
    IF p_sms IS NULL OR p_email IS NULL OR p_ai_client IS NULL OR p_inbox_reader IS NULL
       OR p_inbox_reader NOT IN ('off', 'fake', 'claude', 'gemini') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    INSERT INTO staff.server_flags (key, value, at)
    VALUES ('sms', CASE WHEN p_sms THEN 'yes' ELSE 'no' END, now()),
           ('email', CASE WHEN p_email THEN 'yes' ELSE 'no' END, now()),
           ('ai_client', CASE WHEN p_ai_client THEN 'yes' ELSE 'no' END, now()),
           ('inbox_reader', CASE WHEN p_inbox_reader = 'off' THEN 'no' ELSE 'yes' END, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, at = EXCLUDED.at;
  END
  $$;
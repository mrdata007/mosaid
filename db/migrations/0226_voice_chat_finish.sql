-- 0226: "Parler à Said": the server closes a conversation by the web session's token hash, and checks every
-- 10 s that a live conversation may go on (auth.voice_chat_alive, at the end of this file)
-- (lead, 2026-11-21, known issue 1 of the S3 report).
-- REVIEW STOP: money (one cost row per conversation) and company data.
--
-- Why: app.voice_chat_finish (0225) runs AS THE CALLER. When the owner logs out mid-conversation, the web
-- session is revoked before the bridge closes, so finish failed with no_session. The conversation then
-- stayed open, the company saw voice_chat_busy, and 10 minutes later the next begin booked the WORST
-- CASE ($0.21) instead of the real tokens.
--
-- auth.voice_chat_finish_by_token(token_hash, session, seconds, text_in, audio_in, text_out, audio_out,
-- reason), granted to app_auth only (the API's own login; no browser or phone reaches it). It finds the
-- web session by its token hash EVEN IF REVOKED OR EXPIRED: logout is exactly the case. The session must
-- be the user, company and device that began the conversation, else not_found. Then it books exactly as
-- app.voice_chat_finish:
--   - closes the row, seconds clamped to max_seconds;
--   - writes the one ai_usage row from the real tokens ('echec' when there are no tokens at all);
--   - a second call is a replay and changes nothing;
--   - a conversation closed as 'lost' by a later begin gets its real tokens, replacing the worst case,
--     never added to it.
-- The API calls this function for every end of a conversation; app.voice_chat_finish stays for the
-- internal op.
--
-- Error codes: invalid_input, not_found.

CREATE FUNCTION auth.voice_chat_finish_by_token(p_token_hash text, p_session uuid, p_seconds integer, p_text_in bigint, p_audio_in bigint,
                                                p_text_out bigint, p_audio_out bigint, p_reason text)
  RETURNS TABLE (cost_micro_usd bigint, replay boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    t auth.sessions%ROWTYPE;
    s public.voice_chat_sessions%ROWTYPE;
    v_cost bigint;
    v_seconds integer;
  BEGIN
    IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' OR p_session IS NULL
       OR p_seconds IS NULL OR p_seconds < 0
       OR p_text_in IS NULL OR p_audio_in IS NULL OR p_text_out IS NULL OR p_audio_out IS NULL
       OR least(p_text_in, p_audio_in, p_text_out, p_audio_out) < 0
       OR greatest(p_text_in, p_audio_in, p_text_out, p_audio_out) > 100000000
       OR p_reason IS NULL OR p_reason !~ '^[a-z_]{1,40}$' OR p_reason = 'lost' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- Revoked or expired on purpose: a logout must not stop the real cost from being booked.
    SELECT * INTO t FROM auth.sessions x WHERE x.token_hash = p_token_hash;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO s FROM public.voice_chat_sessions x
     WHERE x.id = p_session AND x.company_id = t.company_id AND x.user_id = t.user_id
       AND (x.device_id IS NULL OR x.device_id = t.device_id)
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.ended_at IS NOT NULL AND s.end_reason <> 'lost' THEN
      RETURN QUERY SELECT s.cost_micro_usd, true;
      RETURN;
    END IF;
    v_cost := app._ai_live_cost_micro(s.model, p_text_in, p_audio_in, p_text_out, p_audio_out);
    v_seconds := least(p_seconds, s.max_seconds);
    -- One row per conversation: a worst case booked by a later begin ('lost') is replaced, never added to.
    DELETE FROM public.ai_usage a WHERE a.company_id = s.company_id AND a.voice_session_id = s.id;
    UPDATE public.voice_chat_sessions
       SET ended_at = coalesce(ended_at, now()), seconds = v_seconds, end_reason = p_reason,
           text_in_tokens = p_text_in, audio_in_tokens = p_audio_in, text_out_tokens = p_text_out, audio_out_tokens = p_audio_out,
           cost_micro_usd = v_cost
     WHERE id = s.id;
    INSERT INTO public.ai_usage (company_id, task, model, input_tokens, output_tokens, cost_micro_usd, outcome, user_id, voice_session_id)
    VALUES (s.company_id, 'voice_chat', s.model, p_text_in + p_audio_in, p_text_out + p_audio_out, v_cost,
            CASE WHEN p_text_in + p_audio_in + p_text_out + p_audio_out > 0 THEN 'ok' ELSE 'echec' END, s.user_id, s.id);
    RETURN QUERY SELECT v_cost, false;
  END
  $$;
ALTER FUNCTION auth.voice_chat_finish_by_token(text, uuid, integer, bigint, bigint, bigint, bigint, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.voice_chat_finish_by_token(text, uuid, integer, bigint, bigint, bigint, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.voice_chat_finish_by_token(text, uuid, integer, bigint, bigint, bigint, bigint, text) TO app_auth;

-- auth.voice_chat_alive(token_hash, session) (app_auth only; security review 2026-11-21, must-fix 1): may this
-- live conversation go on? The API asks when the socket opens and every 10 s, and ends the conversation at
-- once on any answer but 'ok' (audio must not keep flowing to Google after a logout, a revoked device, a
-- dropped role or the switch turned off). Answers, in this order:
--   'session_invalid'  the web session is no longer valid (logout, expired, device revoked, user or
--                      membership inactive, locked), or it is the shop account;
--   'ended'            the conversation is not this session's user / company / device, or it is closed;
--   'forbidden_role'   the user is no longer the company's owner, or the device is a shop / connector one;
--   'voice_chat_off'   the company switch is off;
--   'ok'.
-- company_id is returned with 'ok' (the API ends a company's conversations when the switch goes off).
CREATE FUNCTION auth.voice_chat_alive(p_token_hash text, p_session uuid)
  RETURNS TABLE (state text, company_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c record;
    s public.voice_chat_sessions%ROWTYPE;
  BEGIN
    IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' OR p_session IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO c FROM auth.session_context(p_token_hash) x;
    IF NOT FOUND OR c.is_shop THEN
      RETURN QUERY SELECT 'session_invalid'::text, NULL::uuid;
      RETURN;
    END IF;
    SELECT * INTO s FROM public.voice_chat_sessions x
     WHERE x.id = p_session AND x.company_id = c.company_id AND x.user_id = c.user_id
       AND (x.device_id IS NULL OR x.device_id = c.device_id) AND x.ended_at IS NULL;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'ended'::text, NULL::uuid;
      RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.memberships m
                     JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
                    WHERE m.company_id = c.company_id AND m.user_id = c.user_id AND m.active AND r.active AND r.is_owner)
       OR EXISTS (SELECT 1 FROM public.enrolled_devices d WHERE d.id = c.device_id AND d.kind IN ('shop', 'connector')) THEN
      RETURN QUERY SELECT 'forbidden_role'::text, c.company_id;
      RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.companies co WHERE co.id = c.company_id AND co.voice_chat) THEN
      RETURN QUERY SELECT 'voice_chat_off'::text, c.company_id;
      RETURN;
    END IF;
    RETURN QUERY SELECT 'ok'::text, c.company_id;
  END
  $$;
ALTER FUNCTION auth.voice_chat_alive(text, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.voice_chat_alive(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.voice_chat_alive(text, uuid) TO app_auth;

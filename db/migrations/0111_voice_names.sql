-- 0111: names spoken at run time, with the voice budget guard (plan
-- docs/superpowers/plans/2026-11-18-voice-slice-6-names.md; spec
-- docs/superpowers/specs/2026-11-18-voice-elevenlabs-design.md §5, §6.4, §9, §10).
-- Used only by the API's route POST /v1/voice/name (api/src/voice/routes.ts), through internal ops.
--
-- The name text reaches these functions already normalised by the API (NFC, trimmed, one space
-- between words: contract normaliseVoiceName) and is checked again here; it is never stored. Only
-- its hash is: sha256 hex of '<voice>|<lang>|<pack>|<name>', the voice being the company's own.
--
-- 1. app.voice_name_lookup(lang, pack, text): any member (shop phone too). 'off' when the company's
--    "say names" switch is off; 'stored' (and last_used_at moved) when the clip exists; else
--    'missing'. The API runs it with writes allowed for a read-only company: a stored clip still
--    plays there (spec §5); the only write is last_used_at.
-- 2. app.voice_name_begin(lang, pack, text, cost, cap): any member. Under a per-company advisory
--    lock (two requests at once can never both pass the last cent): 'off'; 'stored' when the clip
--    appeared meanwhile; 'rate_minute' / 'rate_day' when the company already started 30 new names
--    in the last minute / 300 in the last 24 hours; 'budget' when this Casablanca month's tts + stt
--    spend (pending rows included) + cost > cap; else one ai_calls row (elevenlabs, tts, eleven_v4,
--    characters, outcome 'pending') and 'new' with its id. The cost and the cap come from the API
--    (the dated price and the contract's VOICE_MONTHLY_CAP_MICRO_USD). A read-only company's
--    transaction refuses the INSERT (25006 -> 403 account_read_only).
-- 3. app.voice_name_finish(call, ok): the caller's own pending name call only (else not_found),
--    once. ok: the clip row (file voice/<company>/<hash>.mp3, path built here, never from the text)
--    and outcome 'ok'. Not ok: cost 0, outcome 'provider_error'.
--
-- Error codes: invalid_input, not_found, not_member, forbidden_role.

-- Private: checks the name and the keys, returns the hash. Not granted to app_user.
CREATE FUNCTION app._voice_name_hash(p_voice text, p_lang text, p_pack text, p_text text) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_voice IS NULL OR p_voice NOT IN ('badr', 'ghalia')
       OR p_lang IS NULL OR p_lang NOT IN ('ary', 'fr')
       OR p_pack IS NULL OR p_pack !~ '^[a-z0-9_.-]{1,32}$'
       OR p_text IS NULL
       OR char_length(p_text) NOT BETWEEN 1 AND 60
       OR p_text <> btrim(p_text, ' ')
       OR position('  ' IN p_text) > 0
       OR p_text ~ '[[:cntrl:]]'
       OR p_text ~ '^[0-9 ]+$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN encode(sha256(convert_to(p_voice || '|' || p_lang || '|' || p_pack || '|' || p_text, 'UTF8')), 'hex');
  END
  $$;

CREATE FUNCTION app.voice_name_lookup(p_lang text, p_pack text, p_text text)
  RETURNS TABLE (status text, company_id uuid, voice text, name_hash text, file_path text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_voice text;
    v_names boolean;
    v_hash text;
    v_path text;
  BEGIN
    PERFORM app.require_member();
    v_company := app.current_company_id();
    SELECT c.voice, c.voice_names INTO v_voice, v_names FROM public.companies c WHERE c.id = v_company;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    v_hash := app._voice_name_hash(v_voice, p_lang, p_pack, p_text);
    IF NOT v_names THEN
      RETURN QUERY SELECT 'off'::text, v_company, v_voice, v_hash, NULL::text;
      RETURN;
    END IF;
    UPDATE public.voice_name_clips k SET last_used_at = now()
     WHERE k.company_id = v_company AND k.voice = v_voice AND k.lang = p_lang
       AND k.pack_version = p_pack AND k.name_hash = v_hash
     RETURNING k.file_path INTO v_path;
    RETURN QUERY SELECT CASE WHEN v_path IS NULL THEN 'missing' ELSE 'stored' END, v_company, v_voice, v_hash, v_path;
  END
  $$;

CREATE FUNCTION app.voice_name_begin(p_lang text, p_pack text, p_text text, p_cost bigint, p_cap bigint)
  RETURNS TABLE (status text, call_id uuid, company_id uuid, voice text, name_hash text, file_path text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_user uuid := app.current_user_id();
    v_voice text;
    v_names boolean;
    v_hash text;
    v_path text;
    v_month_local timestamp := date_trunc('month', now() AT TIME ZONE 'Africa/Casablanca');
    v_spent bigint;
    v_call uuid;
  BEGIN
    PERFORM app.require_member();
    v_company := app.current_company_id();
    IF p_cost IS NULL OR p_cost < 0 OR p_cap IS NULL OR p_cap <= 0 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- One new name at a time per company: the budget sum, the limits and the insert see each other.
    PERFORM pg_advisory_xact_lock(hashtext('voice_budget'), hashtext(v_company::text));
    SELECT c.voice, c.voice_names INTO v_voice, v_names FROM public.companies c WHERE c.id = v_company;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    v_hash := app._voice_name_hash(v_voice, p_lang, p_pack, p_text);
    IF NOT v_names THEN
      RETURN QUERY SELECT 'off'::text, NULL::uuid, v_company, v_voice, v_hash, NULL::text;
      RETURN;
    END IF;
    SELECT k.file_path INTO v_path FROM public.voice_name_clips k
     WHERE k.company_id = v_company AND k.voice = v_voice AND k.lang = p_lang
       AND k.pack_version = p_pack AND k.name_hash = v_hash;
    IF v_path IS NOT NULL THEN
      RETURN QUERY SELECT 'stored'::text, NULL::uuid, v_company, v_voice, v_hash, v_path;
      RETURN;
    END IF;
    -- A paid call for this very name not finished yet (being made, or its clip could not be saved): never pay
    -- for it twice. After 10 minutes it may be made again.
    IF EXISTS (SELECT 1 FROM public.ai_calls a
                WHERE a.company_id = v_company AND a.kind = 'tts' AND a.outcome = 'pending'
                  AND a.ref = 'voice_name:' || v_voice || ':' || p_lang || ':' || p_pack || ':' || v_hash
                  AND a.at > now() - interval '10 minutes') THEN
      RETURN QUERY SELECT 'busy'::text, NULL::uuid, v_company, v_voice, v_hash, NULL::text;
      RETURN;
    END IF;
    IF (SELECT count(*) FROM public.ai_calls a
         WHERE a.company_id = v_company AND a.kind = 'tts' AND a.ref LIKE 'voice\_name:%'
           AND a.at > now() - interval '1 minute') >= 30 THEN
      RETURN QUERY SELECT 'rate_minute'::text, NULL::uuid, v_company, v_voice, v_hash, NULL::text;
      RETURN;
    END IF;
    IF (SELECT count(*) FROM public.ai_calls a
         WHERE a.company_id = v_company AND a.kind = 'tts' AND a.ref LIKE 'voice\_name:%'
           AND a.at > now() - interval '1 day') >= 300 THEN
      RETURN QUERY SELECT 'rate_day'::text, NULL::uuid, v_company, v_voice, v_hash, NULL::text;
      RETURN;
    END IF;
    -- Same month and kinds as app.voice_status (0110).
    SELECT coalesce(sum(a.cost_micro_usd), 0)::bigint INTO v_spent FROM public.ai_calls a
     WHERE a.company_id = v_company AND a.kind IN ('tts', 'stt')
       AND a.at >= (v_month_local AT TIME ZONE 'Africa/Casablanca')
       AND a.at < ((v_month_local + interval '1 month') AT TIME ZONE 'Africa/Casablanca');
    IF v_spent + p_cost > p_cap THEN
      RETURN QUERY SELECT 'budget'::text, NULL::uuid, v_company, v_voice, v_hash, NULL::text;
      RETURN;
    END IF;
    INSERT INTO public.ai_calls (company_id, user_id, provider, kind, model, units, unit, cost_micro_usd, ref, outcome)
    VALUES (v_company, v_user, 'elevenlabs', 'tts', 'eleven_v4', char_length(p_text), 'characters', p_cost,
            'voice_name:' || v_voice || ':' || p_lang || ':' || p_pack || ':' || v_hash, 'pending')
    RETURNING id INTO v_call;
    RETURN QUERY SELECT 'new'::text, v_call, v_company, v_voice, v_hash, NULL::text;
  END
  $$;

CREATE FUNCTION app.voice_name_finish(p_call uuid, p_ok boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_user uuid := app.current_user_id();
    v_ref text;
    v_units integer;
    v_voice text;
    v_lang text;
    v_pack text;
    v_hash text;
  BEGIN
    PERFORM app.require_member();
    v_company := app.current_company_id();
    IF p_call IS NULL OR p_ok IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT a.ref, a.units INTO v_ref, v_units FROM public.ai_calls a
     WHERE a.id = p_call AND a.company_id = v_company AND a.user_id = v_user
       AND a.kind = 'tts' AND a.outcome = 'pending' AND a.ref LIKE 'voice\_name:%'
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT p_ok THEN
      UPDATE public.ai_calls SET cost_micro_usd = 0, outcome = 'provider_error' WHERE id = p_call;
      RETURN;
    END IF;
    v_voice := split_part(v_ref, ':', 2);
    v_lang := split_part(v_ref, ':', 3);
    v_pack := split_part(v_ref, ':', 4);
    v_hash := split_part(v_ref, ':', 5);
    INSERT INTO public.voice_name_clips (company_id, voice, lang, pack_version, name_hash, characters, file_path)
    VALUES (v_company, v_voice, v_lang, v_pack, v_hash, v_units, 'voice/' || v_company::text || '/' || v_hash || '.mp3')
    ON CONFLICT (company_id, voice, lang, pack_version, name_hash) DO UPDATE SET last_used_at = now();
    UPDATE public.ai_calls SET outcome = 'ok' WHERE id = p_call;
  END
  $$;

ALTER FUNCTION app._voice_name_hash(text, text, text, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._voice_name_hash(text, text, text, text) FROM PUBLIC;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.voice_name_lookup(text, text, text)',
    'app.voice_name_begin(text, text, text, bigint, bigint)',
    'app.voice_name_finish(uuid, boolean)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;

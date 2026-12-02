-- 1131: the 'ai_data' document is the company's AI / voice wall (1130 header 3). Until a current owner of the
-- company accepts the latest 'ai_data' version, nothing of the company leaves for an AI or voice provider:
--
-- 1. app._ai_budget_reserve (restated from 0140_ai_usage.sql, its only definition): raises ai_data_not_accepted
--    first. Every paid model call reserves through it: tender reading and advice (0141), the inbox reader
--    (0200 / 0422), "Parler à Said" (0225 / 0502) and the text chat (0850).
-- 2. intake.read_reserve (restated from 0422_plan_ai_quota_and_budget.sql, the latest): the inbox item is marked
--    not_read 'ai_data_off' (outcome not_read, no call), like the budget case, instead of failing the worker.
--    When the owner accepts, app.terms_accept (1130) puts those items back in the reading queue.
-- 3. auth._may_connect (restated from 0098_ai_connectors.sql, its only definition): an AI assistant connection
--    (Claude / ChatGPT connectors) is not live while the wall is closed: every call answers 401 / no token, the
--    connection itself stays, but once the owner accepts, the assistant may need to be re-authorised (its tokens
--    may have expired while the wall was closed).
-- 4. app.voice_name_begin (restated from 0111_voice_names.sql, its only definition): answers 'off' (the route's
--    403 voice_names_off) instead of sending a new name to the speech provider. Clips already stored still play
--    (nothing leaves the server for them).
-- The per-user voice consent (0110 voice_consents) is unchanged. Declining 'ai_data' changes nothing else.
--
-- Error codes: ai_data_not_accepted (+ those of the restated functions).

-- ---------------------------------------------------------------------------------------------
-- 1. 0140 + the wall
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app._ai_budget_reserve(p_task text, p_model text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
  BEGIN
    -- 1131: no paid AI call for a company whose owner has not accepted the latest 'ai_data' text.
    IF NOT app._terms_ai_data_ok(c) THEN
      RAISE EXCEPTION 'ai_data_not_accepted';
    END IF;
    -- One budget check at a time per company: two clicks at once cannot both pass the last dollar.
    PERFORM pg_advisory_xact_lock(hashtextextended('ai_budget:' || c::text, 0));
    IF app._ai_committed(c) + app._ai_worst_case(p_task, p_model) > app._ai_limit(c) THEN
      RAISE EXCEPTION 'ai_budget_exceeded';
    END IF;
  END
  $$;
ALTER FUNCTION app._ai_budget_reserve(text, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_budget_reserve(text, text) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 2. 0422 + the wall's not_read reason
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION intake.read_reserve(p_item uuid, p_model text, p_attempt integer) RETURNS TABLE (outcome text, reserve_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r public.inbox_items%ROWTYPE;
    v uuid;
    v_quota integer;
    v_used integer;
  BEGIN
    IF p_model IS NULL OR length(p_model) NOT BETWEEN 1 AND 100 OR p_attempt IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM app._ai_price(p_model, 0);
    SELECT * INTO r FROM public.inbox_items i WHERE i.id = p_item AND i.status = 'reading' FOR UPDATE;
    IF NOT FOUND OR r.attempts <> p_attempt OR r.next_attempt_at <= now() THEN
      RETURN QUERY SELECT 'stale'::text, NULL::uuid;
      RETURN;
    END IF;
    IF NOT intake._as_sender(r) THEN
      UPDATE public.inbox_items SET status = 'not_read', check_reason = 'sender_no_right', next_attempt_at = NULL WHERE id = r.id;
      RETURN QUERY SELECT 'not_read'::text, NULL::uuid;
      RETURN;
    END IF;
    PERFORM intake._read_dead(r.id);

    -- Enforce monthly AI document quota under a per-company advisory lock.
    PERFORM pg_advisory_xact_lock(hashtextextended('ai_doc_quota:' || r.company_id::text, 0));
    SELECT t.monthly_ai_docs + (app._plan_extra_ai_packs(r.company_id) * t.extra_pack_docs)
      INTO v_quota
      FROM public.companies c
      JOIN public.plan_tiers t ON t.code = c.plan_tier
     WHERE c.id = r.company_id;
    v_used := app._plan_used_ai_docs(r.company_id);
    IF v_used >= v_quota THEN
      UPDATE public.inbox_items SET status = 'not_read', check_reason = 'ai_doc_quota', next_attempt_at = NULL WHERE id = r.id;
      RETURN QUERY SELECT 'ai_doc_quota'::text, NULL::uuid;
      RETURN;
    END IF;

    BEGIN
      PERFORM app._ai_budget_reserve('inbox_read', p_model);
    EXCEPTION WHEN raise_exception THEN
      -- 1131: the owner has not accepted the 'ai_data' text: not read, no call (the person types it in).
      IF SQLERRM = 'ai_data_not_accepted' THEN
        UPDATE public.inbox_items SET status = 'not_read', check_reason = 'ai_data_off', next_attempt_at = NULL WHERE id = r.id;
        RETURN QUERY SELECT 'not_read'::text, NULL::uuid;
        RETURN;
      END IF;
      IF SQLERRM <> 'ai_budget_exceeded' THEN
        RAISE;
      END IF;
      UPDATE public.inbox_items SET status = 'not_read', check_reason = 'ai_budget', next_attempt_at = NULL WHERE id = r.id;
      RETURN QUERY SELECT 'ai_budget'::text, NULL::uuid;
      RETURN;
    END;
    v := gen_random_uuid();
    UPDATE public.inbox_items
       SET ai_reserve_id = v, ai_reserved_at = now(), ai_reserved_model = p_model, next_attempt_at = now() + interval '10 minutes'
     WHERE id = r.id;
    RETURN QUERY SELECT 'ok'::text, v;
  END
  $$;

ALTER FUNCTION intake.read_reserve(uuid, text, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION intake.read_reserve(uuid, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intake.read_reserve(uuid, text, integer) TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- 3. 0098 + the wall
-- ---------------------------------------------------------------------------------------------
-- The person may hold a connection now: active, not a shop account, PIN set and not locked, member,
-- role holds connectors.link, company switch on, vendor ticked ('inspector' = dev only, the API's call),
-- and (1131) the company's owner accepted the latest 'ai_data' text.
CREATE OR REPLACE FUNCTION auth._may_connect(p_company uuid, p_user uuid, p_vendor text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1
        FROM public.users u
        JOIN public.memberships m ON m.user_id = u.id AND m.company_id = p_company
        JOIN public.companies co ON co.id = p_company
        JOIN auth.credentials c ON c.user_id = u.id
       WHERE u.id = p_user
         AND u.active AND NOT u.is_shop_account AND m.active
         AND c.pin_hash IS NOT NULL AND c.locked_at IS NULL
         AND co.ai_connectors_allowed
         AND (p_vendor = ANY (co.ai_vendors) OR p_vendor = 'inspector'))
      AND auth._may_link(p_company, p_user)
      AND app._terms_ai_data_ok(p_company)
  $$;
ALTER FUNCTION auth._may_connect(uuid, uuid, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth._may_connect(uuid, uuid, text) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 4. 0111 + the wall
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.voice_name_begin(p_lang text, p_pack text, p_text text, p_cost bigint, p_cap bigint)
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
    -- 1131: no new name goes to the speech provider while the owner has not accepted the 'ai_data' text.
    IF NOT v_names OR NOT app._terms_ai_data_ok(v_company) THEN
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
ALTER FUNCTION app.voice_name_begin(text, text, text, bigint, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.voice_name_begin(text, text, text, bigint, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.voice_name_begin(text, text, text, bigint, bigint) TO app_user;

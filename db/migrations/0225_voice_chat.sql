-- 0225: "Parler à Said", a spoken conversation on Gemini Live (plan
-- docs/superpowers/plans/2026-11-21-voice-chat-gemini-live.md §3.3, §3.4; slice S1).
-- REVIEW STOP: AI path (paid calls), money (budget), company data (who may talk, who reads the log).
--
-- Nothing spoken is stored here: no audio, no text. Only who, when, how long, tokens, cost, codes.
--
-- 1. companies.voice_chat (default off) + voice_chat_notice (the version of the notice the owner read
--    when he turned it on), voice_chat_at / voice_chat_by (the last change). Set only by
--    app.set_company_voice_chat (owner only; the API asks a fresh PIN to turn it ON, none to turn it
--    OFF: two ops). companies is audited (0010 audit_row). app_user may read voice_chat only.
-- 2. voice_chat_sessions: one row per conversation (company, user, device, model, max_seconds,
--    started / ended, seconds, end_reason, the four token counts, cost). At most ONE open row per
--    company (unique index). Company RLS, read by the owner only; written only by the functions below.
-- 3. ai_usage.task + 'voice_chat'; ai_usage.voice_session_id = the conversation (unique when set, the
--    inbox_reserve_id pattern of 0200): ONE cost row per conversation.
-- 4. app._ai_live_cost_micro(model, text_in, audio_in, text_out, audio_out): micro-USD rounded UP.
--    'gemini-3.8-live' (Google AI Studio paid tier, read 2026-11-21): USD 0.75 text in / 3.00 audio in /
--    4.50 text out / 12.00 audio out per million tokens. Thinking tokens are billed as text out. Four
--    prices do not fit app._ai_price's two columns: voice has its own function. Unknown model ->
--    invalid_input (no call can be counted, so none is made). ai_usage.input_tokens / output_tokens hold
--    the sums (text + audio).
-- 5. app._ai_worst_case('voice_chat', model) (0219 restated + one branch) = 120 000 text in + 7 500
--    audio in + 2 000 text out + 7 500 audio out (5 minutes of audio both ways, 40 capped tool answers,
--    context billed twice): USD 0.2115 on gemini-3.8-live. app._ai_committed (0200 restated + one term)
--    counts every open conversation younger than 15 minutes at that worst case.
-- 6. app.voice_chat_begin(model, session_seconds, day_minutes, month_minutes) (as the caller; caps from
--    the API's env): owner, not the shop account, not a shop (shared) device (forbidden_role) · plan
--    'full' (account_read_only / account_blocked: we do not spend on an unpaid account; the API's plan
--    gate says the same first) · companies.voice_chat on (voice_chat_off) · under the company's budget
--    lock (0140's advisory lock): any conversation of the company open for more than 10 minutes is
--    closed at the worst case (server crash, the intake._read_dead rule) · no open conversation
--    (voice_chat_busy) · at least 10 seconds left this Casablanca month and today
--    (voice_minutes_reached) · app._ai_budget_reserve('voice_chat', model) (ai_budget_exceeded) ->
--    the session row; returns session_id and max_seconds = least(session cap, month left, day left).
-- 7. app.voice_chat_finish(session, seconds, text_in, audio_in, text_out, audio_out, reason): the
--    caller's own conversation only (else not_found). Closes the row (seconds clamped to 0..max_seconds)
--    and writes the ONE ai_usage row from the real tokens (outcome echec when no token at all). A
--    second call changes nothing (replay). A conversation closed at its worst case by a later begin
--    (end_reason 'lost') gets its real tokens instead (the 0141 late-finish rule: replaced, never added).
-- 8. app.voice_chat_status(model, day_minutes, month_minutes): any member. on, is_owner, seconds left
--    this month / today, busy (a conversation open less than 10 minutes), budget_blocked (the budget
--    cannot take one more conversation's worst case now).
-- 9. The voice tool log: auth.voice_tool_begin / auth.voice_tool_end (app_auth), shaped like
--    auth.connector_begin_call / end_call, into ai_tool_calls (+ voice_session_id). See section 9.
--
-- Minutes are counted from voice_chat_sessions.seconds (an open conversation at its max_seconds), by
-- the Casablanca day / month of started_at.
--
-- Error codes: invalid_input, not_found, not_member, forbidden_role, account_read_only, account_blocked,
-- voice_chat_off, voice_chat_busy, voice_minutes_reached, ai_budget_exceeded.

-- ---------------------------------------------------------------------------------------------
-- 1. The company switch
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.companies
  ADD COLUMN voice_chat        boolean NOT NULL DEFAULT false,
  ADD COLUMN voice_chat_notice text CHECK (voice_chat_notice IS NULL OR voice_chat_notice ~ '^[a-z0-9._-]{1,32}$'),
  ADD COLUMN voice_chat_at     timestamptz,
  ADD COLUMN voice_chat_by     uuid REFERENCES public.users (id),
  ADD CONSTRAINT companies_voice_chat_notice CHECK (NOT voice_chat OR voice_chat_notice IS NOT NULL);
GRANT SELECT (voice_chat) ON public.companies TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Conversations
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.voice_chat_sessions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL REFERENCES public.companies (id),
  user_id           uuid NOT NULL,
  device_id         uuid REFERENCES public.enrolled_devices (id),
  model             text NOT NULL CHECK (length(model) BETWEEN 1 AND 100),
  max_seconds       integer NOT NULL CHECK (max_seconds BETWEEN 1 AND 540),
  started_at        timestamptz NOT NULL DEFAULT now(),
  ended_at          timestamptz,
  seconds           integer CHECK (seconds IS NULL OR seconds BETWEEN 0 AND max_seconds),
  end_reason        text CHECK (end_reason IS NULL OR end_reason ~ '^[a-z_]{1,40}$'),
  text_in_tokens    integer NOT NULL DEFAULT 0 CHECK (text_in_tokens >= 0),
  audio_in_tokens   integer NOT NULL DEFAULT 0 CHECK (audio_in_tokens >= 0),
  text_out_tokens   integer NOT NULL DEFAULT 0 CHECK (text_out_tokens >= 0),
  audio_out_tokens  integer NOT NULL DEFAULT 0 CHECK (audio_out_tokens >= 0),
  cost_micro_usd    bigint CHECK (cost_micro_usd IS NULL OR cost_micro_usd >= 0),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id),
  CHECK ((ended_at IS NULL) = (seconds IS NULL) AND (ended_at IS NULL) = (end_reason IS NULL)
         AND (ended_at IS NULL) = (cost_micro_usd IS NULL))
);
-- One open conversation per company (the begin function checks it under the lock; this is the last word).
CREATE UNIQUE INDEX voice_chat_sessions_open_idx ON public.voice_chat_sessions (company_id) WHERE ended_at IS NULL;
CREATE INDEX voice_chat_sessions_month_idx ON public.voice_chat_sessions (company_id, started_at DESC);
ALTER TABLE public.voice_chat_sessions OWNER TO app_owner;

ALTER TABLE public.voice_chat_sessions ENABLE ROW LEVEL SECURITY;
CREATE POLICY voice_chat_sessions_select ON public.voice_chat_sessions FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.is_owner()));
REVOKE ALL ON public.voice_chat_sessions FROM PUBLIC;
GRANT SELECT ON public.voice_chat_sessions TO app_user;
-- Not audited by audit_row: like ai_usage, the rows are a cost log written only by the functions below.

-- ---------------------------------------------------------------------------------------------
-- 3. One cost row per conversation
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.ai_usage DROP CONSTRAINT ai_usage_task_check;
ALTER TABLE public.ai_usage ADD CONSTRAINT ai_usage_task_check CHECK (task IN ('tender_read', 'tender_go', 'inbox_read', 'voice_chat'));
ALTER TABLE public.ai_usage ADD COLUMN voice_session_id uuid REFERENCES public.voice_chat_sessions (id);
ALTER TABLE public.ai_usage ADD CONSTRAINT ai_usage_voice_session CHECK ((voice_session_id IS NOT NULL) = (task = 'voice_chat'));
CREATE UNIQUE INDEX ai_usage_voice_session_idx ON public.ai_usage (voice_session_id) WHERE voice_session_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- 4-5. Price, worst case, committed
-- ---------------------------------------------------------------------------------------------

-- micro-USD, rounded UP to the micro-dollar (as app._ai_cost_micro).
CREATE FUNCTION app._ai_live_cost_micro(p_model text, p_text_in bigint, p_audio_in bigint, p_text_out bigint, p_audio_out bigint) RETURNS bigint
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_text_in numeric;
    v_audio_in numeric;
    v_text_out numeric;
    v_audio_out numeric;
  BEGIN
    CASE p_model
      -- Google AI Studio pricing, paid tier, read 2026-11-21. Thinking tokens are billed as text out.
      WHEN 'gemini-3.8-live' THEN v_text_in := 0.75; v_audio_in := 3.00; v_text_out := 4.50; v_audio_out := 12.00;
      ELSE RAISE EXCEPTION 'invalid_input';
    END CASE;
    RETURN ceil(coalesce(p_text_in, 0) * v_text_in + coalesce(p_audio_in, 0) * v_audio_in
                + coalesce(p_text_out, 0) * v_text_out + coalesce(p_audio_out, 0) * v_audio_out)::bigint;
  END
  $$;
ALTER FUNCTION app._ai_live_cost_micro(text, bigint, bigint, bigint, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_live_cost_micro(text, bigint, bigint, bigint, bigint) FROM PUBLIC;

-- 0219 + voice_chat (the worst case of one conversation).
CREATE OR REPLACE FUNCTION app._ai_worst_case(p_task text, p_model text) RETURNS bigint
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE p_task WHEN 'tender_read' THEN app._ai_cost_micro(p_model, 400000, 16000, 0, 0)
                       WHEN 'inbox_read' THEN app._ai_cost_micro(p_model, 120000, app._ai_inbox_max_out(p_model), 0, 0)
                       WHEN 'voice_chat' THEN app._ai_live_cost_micro(p_model, 120000, 7500, 2000, 7500)
                       ELSE app._ai_cost_micro(p_model, 20000, 4000, 0, 0) END
  $$;
ALTER FUNCTION app._ai_worst_case(text, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_worst_case(text, text) FROM PUBLIC;

-- 0200 + the conversations in progress (open, started less than 15 minutes ago).
CREATE OR REPLACE FUNCTION app._ai_committed(p_company uuid) RETURNS bigint
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RETURN app._ai_spent(p_company)
           + coalesce((SELECT sum(app._ai_worst_case(p.task, p.model)) FROM public.tender_ai_proposals p
                        WHERE p.company_id = p_company AND p.status = 'en_cours' AND p.created_at >= now() - interval '15 minutes'), 0)::bigint
           + coalesce((SELECT sum(app._ai_worst_case('inbox_read', i.ai_reserved_model)) FROM public.inbox_items i
                        WHERE i.company_id = p_company AND i.ai_reserved_at >= now() - interval '15 minutes'), 0)::bigint
           + coalesce((SELECT sum(app._ai_worst_case('voice_chat', s.model)) FROM public.voice_chat_sessions s
                        WHERE s.company_id = p_company AND s.ended_at IS NULL AND s.started_at >= now() - interval '15 minutes'), 0)::bigint;
  END
  $$;
ALTER FUNCTION app._ai_committed(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_committed(uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 6-8. Helpers, begin, finish, status
-- ---------------------------------------------------------------------------------------------

-- Seconds of conversation of a company since a moment (by started_at; an open one at its max_seconds).
CREATE FUNCTION app._voice_chat_used(p_company uuid, p_since timestamptz) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(sum(coalesce(s.seconds, s.max_seconds)), 0)::integer FROM public.voice_chat_sessions s
     WHERE s.company_id = p_company AND s.started_at >= p_since
  $$;
ALTER FUNCTION app._voice_chat_used(uuid, timestamptz) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._voice_chat_used(uuid, timestamptz) FROM PUBLIC;

-- Today's start in Casablanca.
CREATE FUNCTION app._voice_chat_day_start() RETURNS timestamptz
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT date_trunc('day', now() AT TIME ZONE 'Africa/Casablanca') AT TIME ZONE 'Africa/Casablanca'
  $$;
ALTER FUNCTION app._voice_chat_day_start() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._voice_chat_day_start() FROM PUBLIC;

-- A conversation still open 10 minutes after it began cannot be running (the API ends every one at
-- max_seconds <= 540): the server died, Google may have billed it, the tokens never came back. It is
-- closed at its WORST CASE (counted as max_seconds, cost as a failed call under its id); a late
-- finish replaces that row with the real tokens.
CREATE FUNCTION app._voice_chat_dead(p_company uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    WITH dead AS (
      UPDATE public.voice_chat_sessions s
         SET ended_at = now(), seconds = s.max_seconds, end_reason = 'lost',
             text_in_tokens = 120000, audio_in_tokens = 7500, text_out_tokens = 2000, audio_out_tokens = 7500,
             cost_micro_usd = app._ai_worst_case('voice_chat', s.model)
       WHERE s.company_id = p_company AND s.ended_at IS NULL AND s.started_at < now() - interval '10 minutes'
      RETURNING s.*)
    INSERT INTO public.ai_usage (company_id, task, model, input_tokens, output_tokens, cost_micro_usd, outcome, user_id, voice_session_id)
    SELECT d.company_id, 'voice_chat', d.model, 127500, 9500, d.cost_micro_usd, 'echec', d.user_id, d.id FROM dead d
    ON CONFLICT (voice_session_id) WHERE voice_session_id IS NOT NULL DO NOTHING;
  END
  $$;
ALTER FUNCTION app._voice_chat_dead(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._voice_chat_dead(uuid) FROM PUBLIC;

-- Owner only. p_on true needs a notice version (the API asks a fresh PIN for that op); false needs nothing.
CREATE FUNCTION app.set_company_voice_chat(p_on boolean, p_notice text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
  BEGIN
    IF p_on IS NULL OR (p_on AND (p_notice IS NULL OR p_notice !~ '^[a-z0-9._-]{1,32}$')) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_on THEN
      UPDATE public.companies
         SET voice_chat = true, voice_chat_notice = p_notice, voice_chat_at = now(), voice_chat_by = app.current_user_id()
       WHERE id = v_company AND (NOT voice_chat OR voice_chat_notice IS DISTINCT FROM p_notice);
    ELSE
      UPDATE public.companies SET voice_chat = false, voice_chat_at = now(), voice_chat_by = app.current_user_id()
       WHERE id = v_company AND voice_chat;
    END IF;
  END
  $$;
ALTER FUNCTION app.set_company_voice_chat(boolean, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_company_voice_chat(boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_company_voice_chat(boolean, text) TO app_user;

-- Called by the API's POST /v1/voice-chat/start (internal op voice_chat.begin), as the caller.
CREATE FUNCTION app.voice_chat_begin(p_model text, p_session_seconds integer, p_day_minutes integer, p_month_minutes integer)
  RETURNS TABLE (session_id uuid, max_seconds integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid;
    u uuid := app.current_user_id();
    d uuid := app.current_device_id();
    v_access text;
    v_month_left integer;
    v_day_left integer;
    v_max integer;
    v uuid;
  BEGIN
    PERFORM app.require_member();
    c := app.current_company_id();
    IF p_model IS NULL OR length(p_model) NOT BETWEEN 1 AND 100
       OR p_session_seconds IS NULL OR p_session_seconds NOT BETWEEN 10 AND 540
       OR p_day_minutes IS NULL OR p_day_minutes NOT BETWEEN 1 AND 1440
       OR p_month_minutes IS NULL OR p_month_minutes NOT BETWEEN 1 AND 44640 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM app._ai_live_cost_micro(p_model, 0, 0, 0, 0); -- an unpriced model -> invalid_input
    -- Owner only (app.is_owner is false through a connector), never the shop account nor a shared device.
    IF NOT app.is_owner()
       OR EXISTS (SELECT 1 FROM public.users x WHERE x.id = u AND x.is_shop_account)
       OR EXISTS (SELECT 1 FROM public.enrolled_devices x WHERE x.id = d AND x.kind IN ('shop', 'connector')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    -- We do not spend on an unpaid account (the API's plan gate refuses it first).
    SELECT p.access INTO v_access FROM app.plan_status() p;
    IF v_access = 'read_only' THEN
      RAISE EXCEPTION 'account_read_only';
    ELSIF v_access IS DISTINCT FROM 'full' THEN
      RAISE EXCEPTION 'account_blocked';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.companies x WHERE x.id = c AND x.voice_chat) THEN
      RAISE EXCEPTION 'voice_chat_off';
    END IF;
    -- 0140's budget lock, taken now (app._ai_budget_reserve takes it again: same transaction, no wait):
    -- the busy check, the minutes and the reserve are one step per company.
    PERFORM pg_advisory_xact_lock(hashtextextended('ai_budget:' || c::text, 0));
    PERFORM app._voice_chat_dead(c);
    IF EXISTS (SELECT 1 FROM public.voice_chat_sessions s WHERE s.company_id = c AND s.ended_at IS NULL) THEN
      RAISE EXCEPTION 'voice_chat_busy';
    END IF;
    v_month_left := p_month_minutes * 60 - app._voice_chat_used(c, app._ai_month_start());
    v_day_left := p_day_minutes * 60 - app._voice_chat_used(c, app._voice_chat_day_start());
    v_max := least(p_session_seconds, v_month_left, v_day_left);
    IF v_max < 10 THEN
      RAISE EXCEPTION 'voice_minutes_reached';
    END IF;
    PERFORM app._ai_budget_reserve('voice_chat', p_model);
    INSERT INTO public.voice_chat_sessions (company_id, user_id, device_id, model, max_seconds)
    VALUES (c, u, d, p_model, v_max)
    RETURNING id INTO v;
    RETURN QUERY SELECT v, v_max;
  END
  $$;
ALTER FUNCTION app.voice_chat_begin(text, integer, integer, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.voice_chat_begin(text, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.voice_chat_begin(text, integer, integer, integer) TO app_user;

-- Called by the API on every end of a conversation (internal op voice_chat.finish), as the caller who
-- began it. Returns the conversation's cost and whether it was already closed (replay).
CREATE FUNCTION app.voice_chat_finish(p_session uuid, p_seconds integer, p_text_in bigint, p_audio_in bigint, p_text_out bigint,
                                      p_audio_out bigint, p_reason text)
  RETURNS TABLE (cost_micro_usd bigint, replay boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    s public.voice_chat_sessions%ROWTYPE;
    v_cost bigint;
    v_seconds integer;
  BEGIN
    PERFORM app.require_member();
    IF p_session IS NULL OR p_seconds IS NULL OR p_seconds < 0
       OR p_text_in IS NULL OR p_audio_in IS NULL OR p_text_out IS NULL OR p_audio_out IS NULL
       OR least(p_text_in, p_audio_in, p_text_out, p_audio_out) < 0
       OR greatest(p_text_in, p_audio_in, p_text_out, p_audio_out) > 100000000
       OR p_reason IS NULL OR p_reason !~ '^[a-z_]{1,40}$' OR p_reason = 'lost' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO s FROM public.voice_chat_sessions x
     WHERE x.company_id = app.current_company_id() AND x.id = p_session AND x.user_id = app.current_user_id()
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
ALTER FUNCTION app.voice_chat_finish(uuid, integer, bigint, bigint, bigint, bigint, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.voice_chat_finish(uuid, integer, bigint, bigint, bigint, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.voice_chat_finish(uuid, integer, bigint, bigint, bigint, bigint, text) TO app_user;

-- Any member (the shop phone too: it simply sees is_owner false). No amount, only flags and seconds.
CREATE FUNCTION app.voice_chat_status(p_model text, p_day_minutes integer, p_month_minutes integer)
  RETURNS TABLE (enabled boolean, is_owner boolean, month_seconds_left integer, day_seconds_left integer, busy boolean,
                 budget_blocked boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
  BEGIN
    PERFORM app.require_member();
    c := app.current_company_id();
    IF p_model IS NULL OR length(p_model) NOT BETWEEN 1 AND 100
       OR p_day_minutes IS NULL OR p_day_minutes NOT BETWEEN 1 AND 1440
       OR p_month_minutes IS NULL OR p_month_minutes NOT BETWEEN 1 AND 44640 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      SELECT x.voice_chat,
             app.is_owner(),
             greatest(0, p_month_minutes * 60 - app._voice_chat_used(c, app._ai_month_start())),
             greatest(0, p_day_minutes * 60 - app._voice_chat_used(c, app._voice_chat_day_start())),
             EXISTS (SELECT 1 FROM public.voice_chat_sessions s
                      WHERE s.company_id = c AND s.ended_at IS NULL AND s.started_at >= now() - interval '10 minutes'),
             app._ai_committed(c) + app._ai_worst_case('voice_chat', p_model) > app._ai_limit(c)
        FROM public.companies x WHERE x.id = c;
  END
  $$;
ALTER FUNCTION app.voice_chat_status(text, integer, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.voice_chat_status(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.voice_chat_status(text, integer, integer) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 9. The voice tool log (plan §3.2): every figure Said looks up, in the connector's ai_tool_calls
-- ---------------------------------------------------------------------------------------------
-- ai_tool_calls.voice_session_id = the conversation a voice tool call ran in (frozen by the guard,
-- restated from 0160). vendor 'mosaid_voice', client_name 'Parler à Said', device_id = the web device,
-- so the owner's AI log screen shows them beside the connector's. args_summary is NEVER stored for voice
-- (security review 2026-11-21: names said aloud must not be kept; "nothing spoken is stored" stays
-- true): only the tool, its ops and the arguments' fingerprint. p_summary is accepted and ignored.
--
-- auth.voice_tool_begin(token_hash, voice_session, tool, ops, fingerprint, summary, ip, per_minute,
-- per_conversation, company_per_day) (app_auth): the WEB session (auth.session_context of the token
-- hash: valid, not the shop account) and its open conversation (same company, user and device, not
-- ended). Either missing -> no row (the API ends the conversation). Under a row lock on the
-- conversation: per_minute calls already in the last minute, per_conversation in this conversation,
-- or company_per_day voice calls of the company this Casablanca day -> limited 'rate_limited'
-- (refused calls never count; at most one refused row per minute per (token, conversation)). Else
-- the 'pending' row BEFORE the work and its call_id. p_ip is accepted for the connector's shape and
-- not stored (the refusal key is token + conversation).
-- auth.voice_tool_end(token_hash, call_id, result, ops, rows, bytes, ms) (app_auth): the pending row of
-- a voice call of this token's user and device gets its result, once. false = not found.

ALTER TABLE public.ai_tool_calls ADD COLUMN voice_session_id uuid REFERENCES public.voice_chat_sessions (id);
ALTER TABLE public.ai_tool_calls ADD CONSTRAINT ai_tool_calls_voice_session
  CHECK (voice_session_id IS NULL OR (event = 'tool_call' AND vendor = 'mosaid_voice' AND draft_key IS NULL));
CREATE INDEX ai_tool_calls_voice_idx ON public.ai_tool_calls (voice_session_id, at) WHERE voice_session_id IS NOT NULL;

-- 0160's guard, plus voice_session_id frozen.
CREATE OR REPLACE FUNCTION app.tg_ai_tool_calls_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN
      IF OLD.at > now() - interval '12 months' THEN
        RAISE EXCEPTION 'immutable_row';
      END IF;
      RETURN OLD;
    END IF;
    IF OLD.result <> 'pending' OR NEW.result = 'pending'
       OR (NEW.id, NEW.company_id, NEW.user_id, NEW.device_id, NEW.event, NEW.tool, NEW.args_fingerprint, NEW.args_summary, NEW.at, NEW.draft_key,
           NEW.voice_session_id)
          IS DISTINCT FROM (OLD.id, OLD.company_id, OLD.user_id, OLD.device_id, OLD.event, OLD.tool, OLD.args_fingerprint, OLD.args_summary, OLD.at,
                            OLD.draft_key, OLD.voice_session_id) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;

CREATE FUNCTION auth.voice_tool_begin(p_token_hash text, p_voice_session uuid, p_tool text, p_ops text[], p_fingerprint text, p_summary text,
                                      p_ip text, p_per_minute integer, p_per_conversation integer, p_company_per_day integer)
  RETURNS TABLE (call_id bigint, limited text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c record;
    s public.voice_chat_sessions%ROWTYPE;
    v_id bigint;
    v_key text;
    v_day timestamptz := date_trunc('day', now() AT TIME ZONE 'Africa/Casablanca') AT TIME ZONE 'Africa/Casablanca';
  BEGIN
    IF p_tool IS NULL OR p_tool !~ '^[a-z_]{1,64}$' OR (p_fingerprint IS NOT NULL AND p_fingerprint !~ '^[0-9a-f]{64}$')
       OR p_per_minute IS NULL OR p_per_minute < 1 OR p_per_conversation IS NULL OR p_per_conversation < 1
       OR p_company_per_day IS NULL OR p_company_per_day < 1 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO c FROM auth.session_context(p_token_hash) x WHERE NOT x.is_shop;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    SELECT * INTO s FROM public.voice_chat_sessions v
     WHERE v.id = p_voice_session AND v.company_id = c.company_id AND v.user_id = c.user_id
       AND v.device_id IS NOT DISTINCT FROM c.device_id AND v.ended_at IS NULL
       FOR UPDATE;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    IF (SELECT count(*) FROM public.ai_tool_calls a
         WHERE a.voice_session_id = s.id AND a.result <> 'rate_limited' AND a.at > now() - interval '1 minute') >= p_per_minute
       OR (SELECT count(*) FROM public.ai_tool_calls a WHERE a.voice_session_id = s.id AND a.result <> 'rate_limited') >= p_per_conversation
       OR (SELECT count(*) FROM public.ai_tool_calls a
            WHERE a.company_id = s.company_id AND a.vendor = 'mosaid_voice' AND a.event = 'tool_call'
              AND a.result <> 'rate_limited' AND a.at >= v_day) >= p_company_per_day THEN
      v_key := encode(sha256(convert_to(p_token_hash || '|' || s.id::text, 'UTF8')), 'hex');
      IF NOT EXISTS (SELECT 1 FROM public.ai_tool_calls a WHERE a.limit_key = v_key AND a.at > now() - interval '1 minute') THEN
        INSERT INTO public.ai_tool_calls (company_id, user_id, device_id, vendor, client_name, event, tool, ops, args_fingerprint, args_summary,
                                          result, limit_key, finished_at, voice_session_id)
          VALUES (s.company_id, s.user_id, s.device_id, 'mosaid_voice', 'Parler à Said', 'tool_call', p_tool, coalesce(p_ops, '{}'),
                  p_fingerprint, NULL, 'rate_limited', v_key, now(), s.id)
          RETURNING id INTO v_id;
      END IF;
      RETURN QUERY SELECT v_id, 'rate_limited'::text;
      RETURN;
    END IF;
    INSERT INTO public.ai_tool_calls (company_id, user_id, device_id, vendor, client_name, event, tool, ops, args_fingerprint, args_summary,
                                      result, voice_session_id)
      VALUES (s.company_id, s.user_id, s.device_id, 'mosaid_voice', 'Parler à Said', 'tool_call', p_tool, coalesce(p_ops, '{}'),
              p_fingerprint, NULL, 'pending', s.id)
      RETURNING id INTO v_id;
    RETURN QUERY SELECT v_id, NULL::text;
  END
  $$;

CREATE FUNCTION auth.voice_tool_end(p_token_hash text, p_call_id bigint, p_result text, p_ops text[], p_rows integer, p_bytes integer,
                                    p_ms integer)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  BEGIN
    IF p_result IS NULL OR p_result !~ '^[a-z_]{1,40}$' OR p_result = 'pending' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE public.ai_tool_calls a
       SET result = p_result, ops = coalesce(p_ops, a.ops), row_count = p_rows, bytes = p_bytes, duration_ms = p_ms, finished_at = now()
      FROM auth.sessions t
     WHERE a.id = p_call_id AND a.result = 'pending' AND a.voice_session_id IS NOT NULL
       AND t.token_hash = p_token_hash AND t.user_id = a.user_id AND t.company_id = a.company_id AND t.device_id = a.device_id;
    RETURN FOUND;
  END
  $$;

ALTER FUNCTION auth.voice_tool_begin(text, uuid, text, text[], text, text, text, integer, integer, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.voice_tool_begin(text, uuid, text, text[], text, text, text, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.voice_tool_begin(text, uuid, text, text[], text, text, text, integer, integer, integer) TO app_auth;
ALTER FUNCTION auth.voice_tool_end(text, bigint, text, text[], integer, integer, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.voice_tool_end(text, bigint, text, text[], integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.voice_tool_end(text, bigint, text, text[], integer, integer, integer) TO app_auth;

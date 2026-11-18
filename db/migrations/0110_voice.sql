-- 0110: voice settings, the shared AI cost log, voice tables (plan
-- docs/superpowers/plans/2026-11-18-voice-slice-4-settings.md; spec
-- docs/superpowers/specs/2026-11-18-voice-elevenlabs-design.md §5, §8, §8b, §9, §10).
-- Numbered 0110 to leave room for 0098-0104 on other branches; renumber at merge if needed.
--
-- 1. companies.voice ('badr' / 'ghalia', default badr): one voice per company, the owner picks it
--    (app.set_company_voice, owner only, no PIN). companies.voice_listening (default off; its
--    switch, with a fresh PIN, comes with slice 9) and companies.voice_names (default on).
--    app_user may read the three columns; nobody writes them directly.
-- 2. memberships.voice_language ('ary' / 'fr', default ary): per user and per company. Set by the
--    user for themself (app.set_my_voice_language); the shop account cannot (forbidden_role).
-- 3. ai_calls: THE single AI spend ledger (tts, stt, vision, chat), one row per paid call, cost
--    in millionths of a USD. Written by server functions only (none granted to app_user here);
--    read by the owner of the company only.
-- 4. voice_name_clips: one stored clip per (company, voice, language, pack version, name hash).
--    A name is company data: company RLS, read by members, written by server functions only.
-- 5. voice_consents: one row per (company, user): "my voice may be sent". Written by functions
--    only (slice 9); a user reads only their own row. Audited (legal evidence).
-- 6. app.voice_status(): the caller's view. spent_micro_usd = this Casablanca calendar month's
--    ai_calls of kinds tts + stt, for the owner only (NULL for everyone else). The cap itself
--    is a contract constant (VOICE_MONTHLY_CAP_MICRO_USD), added by the API.
--
-- Error codes: invalid_input, not_member, forbidden_role.

-- ---------------------------------------------------------------------------------------------
-- 1-2. Columns
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.companies
  ADD COLUMN voice           text    NOT NULL DEFAULT 'badr' CHECK (voice IN ('badr', 'ghalia')),
  ADD COLUMN voice_listening boolean NOT NULL DEFAULT false,
  ADD COLUMN voice_names     boolean NOT NULL DEFAULT true;
GRANT SELECT (voice, voice_listening, voice_names) ON public.companies TO app_user;

ALTER TABLE public.memberships
  ADD COLUMN voice_language text NOT NULL DEFAULT 'ary' CHECK (voice_language IN ('ary', 'fr'));

-- ---------------------------------------------------------------------------------------------
-- 3-5. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.ai_calls (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  user_id        uuid,
  at             timestamptz NOT NULL DEFAULT now(),
  provider       text NOT NULL CHECK (length(btrim(provider)) BETWEEN 1 AND 40),
  kind           text NOT NULL CHECK (kind IN ('tts', 'stt', 'vision', 'chat')),
  model          text NOT NULL CHECK (length(btrim(model)) BETWEEN 1 AND 100),
  units          integer NOT NULL CHECK (units >= 0),
  unit           text NOT NULL CHECK (unit IN ('characters', 'seconds', 'tokens')),
  cost_micro_usd bigint NOT NULL CHECK (cost_micro_usd >= 0),
  ref            text CHECK (ref IS NULL OR length(ref) <= 200),
  outcome        text NOT NULL CHECK (outcome ~ '^[a-z_]{1,40}$'),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX ai_calls_month_idx ON public.ai_calls (company_id, at);
ALTER TABLE public.ai_calls OWNER TO app_owner;

CREATE TABLE public.voice_name_clips (
  company_id   uuid NOT NULL REFERENCES public.companies (id),
  voice        text NOT NULL CHECK (voice IN ('badr', 'ghalia')),
  lang         text NOT NULL CHECK (lang IN ('ary', 'fr')),
  pack_version text NOT NULL CHECK (length(btrim(pack_version)) BETWEEN 1 AND 32),
  name_hash    text NOT NULL CHECK (name_hash ~ '^[0-9a-f]{64}$'),
  characters   integer NOT NULL CHECK (characters > 0),
  file_path    text NOT NULL CHECK (length(btrim(file_path)) BETWEEN 1 AND 300),
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, voice, lang, pack_version, name_hash)
);
ALTER TABLE public.voice_name_clips OWNER TO app_owner;

CREATE TABLE public.voice_consents (
  company_id   uuid NOT NULL,
  user_id      uuid NOT NULL,
  text_version text NOT NULL CHECK (length(btrim(text_version)) BETWEEN 1 AND 32),
  agreed_at    timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  PRIMARY KEY (company_id, user_id),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id),
  CHECK (withdrawn_at IS NULL OR withdrawn_at >= agreed_at)
);
ALTER TABLE public.voice_consents OWNER TO app_owner;

ALTER TABLE public.ai_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_name_clips ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.voice_consents ENABLE ROW LEVEL SECURITY;

CREATE POLICY ai_calls_select ON public.ai_calls FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.is_owner()));
CREATE POLICY voice_name_clips_select ON public.voice_name_clips FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
CREATE POLICY voice_consents_select ON public.voice_consents FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND user_id = (SELECT app.current_user_id()));

REVOKE ALL ON public.ai_calls, public.voice_name_clips, public.voice_consents FROM PUBLIC;
GRANT SELECT ON public.ai_calls, public.voice_name_clips, public.voice_consents TO app_user;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.voice_consents
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('user_id');

-- ---------------------------------------------------------------------------------------------
-- 6. Functions
-- ---------------------------------------------------------------------------------------------

-- Owner only. 'badr' / 'ghalia'; anything else (or NULL) -> invalid_input. Same value again -> ok.
CREATE FUNCTION app.set_company_voice(p_voice text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
  BEGIN
    IF p_voice IS NULL OR p_voice NOT IN ('badr', 'ghalia') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE public.companies SET voice = p_voice WHERE id = v_company AND voice IS DISTINCT FROM p_voice;
  END
  $$;

-- The caller's own membership. 'ary' / 'fr'; anything else -> invalid_input. The shop account
-- -> forbidden_role (the API refuses it first: the op is not a shop op).
CREATE FUNCTION app.set_my_voice_language(p_language text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_user uuid := app.current_user_id();
  BEGIN
    PERFORM app.require_member();
    v_company := app.current_company_id();
    IF EXISTS (SELECT 1 FROM public.users u WHERE u.id = v_user AND u.is_shop_account) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_language IS NULL OR p_language NOT IN ('ary', 'fr') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE public.memberships SET voice_language = p_language
     WHERE company_id = v_company AND user_id = v_user AND voice_language IS DISTINCT FROM p_language;
  END
  $$;

-- Any member (shop account too). See the header (6).
CREATE FUNCTION app.voice_status()
  RETURNS TABLE (voice text, language text, names boolean, listening boolean, consented boolean, spent_micro_usd bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_user uuid := app.current_user_id();
    v_month_local timestamp := date_trunc('month', now() AT TIME ZONE 'Africa/Casablanca');
  BEGIN
    PERFORM app.require_member();
    v_company := app.current_company_id();
    RETURN QUERY
      SELECT c.voice,
             m.voice_language,
             c.voice_names,
             c.voice_listening,
             EXISTS (SELECT 1 FROM public.voice_consents vc
                      WHERE vc.company_id = v_company AND vc.user_id = v_user AND vc.withdrawn_at IS NULL),
             CASE WHEN app.is_owner() THEN
               (SELECT coalesce(sum(a.cost_micro_usd), 0)::bigint FROM public.ai_calls a
                 WHERE a.company_id = v_company AND a.kind IN ('tts', 'stt')
                   AND a.at >= (v_month_local AT TIME ZONE 'Africa/Casablanca')
                   AND a.at < ((v_month_local + interval '1 month') AT TIME ZONE 'Africa/Casablanca'))
             END
        FROM public.companies c
        JOIN public.memberships m ON m.company_id = c.id AND m.user_id = v_user
       WHERE c.id = v_company;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_member';
    END IF;
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.set_company_voice(text)',
    'app.set_my_voice_language(text)',
    'app.voice_status()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;

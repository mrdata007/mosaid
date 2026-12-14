-- 1522: Mosaid IA works from the first minute for a company created through SELF SIGN-UP (owner decision
-- 2026-12-14). Safe to run twice (every step is IF NOT EXISTS / CREATE OR REPLACE / idempotent grants).
--
-- 1. auth.self_signups gets the owner's 'ai_data' ("Données et IA") acceptance ticked on the sign-up form: the
--    version, the language read, the sha256 of the text shown (the published version's own hash), when, and the
--    keyed IP hash (computed by the API, never the IP itself). All four of version / lang / sha256 / at are set
--    together or not at all.
-- 2. auth.signup_ai_data_text() (app_auth): the latest published 'ai_data' version, fr + ar (title, summary,
--    checkbox label, pop-up, body, sha256, draft flag), for the public sign-up page, which shows ALL of it (the
--    sha256 covers all of it, 1130). Empty when no 'ai_data' text is published.
-- 3. auth.submit_self_signup, 17 arguments (app_auth): the 1480 13-argument function + the acceptance. When an
--    'ai_data' text is published the acceptance is REQUIRED: no box ticked (NULLs) -> ai_data_required; not the
--    latest version or not its exact text -> terms_outdated. Nothing is stored on a refusal. When none is
--    published there is nothing to accept (the acceptance must be NULL) and the wall stays closed as before.
--    The 1480 13-argument function becomes the internal helper auth._submit_self_signup_1480 (renamed, body
--    unchanged; internal auth helpers start with '_' and app_auth cannot call them, 0038 test), so the
--    acceptance cannot be skipped by calling it directly.
-- 4. auth._self_signup_create_company (restated from 1480, its only definition): on top of 1480, for the new
--    company only:
--      - "Écrire à Mosaid IA" (companies.text_chat) is ON, notice 'signup', at / by = now / the owner, ONLY when
--        the owner's 'ai_data' acceptance is written in this same call (lead 2026-12-14; no published text = no
--        acceptance = off, as for any company today).
--        "Parler à Mosaid IA" (voice_chat) stays OFF as today: it sends audio and has its own per-person
--        consent (lead 2026-12-14). voice_names is unchanged (its 0110 column default);
--      - the owner's 'ai_data' acceptance ticked at sign-up is written to public.terms_acceptances exactly like
--        app.terms_accept writes it (company, owner, kind, version, lang, text sha256, device NULL: no device yet,
--        IP hash, accepted_at = when the box was ticked), so the 1130 audit_row trigger records it with the owner
--        as the actor. Then the AI wall of 1131 is open only if that version is still the latest.
--      - only when that acceptance was written in this same call: the calculator's Mosaid IA help switch
--        calc_lines (ai_doc_switches, 1440) is ON with model claude-haiku-5-5 (owner decision 2026-12-14), written
--        by the same writer as the CLI set-ai-switch (app.set_ai_doc_switch, 0697: pack version 'calc-ai-1',
--        pack sector 'commun'), so set_by and the audit_row actor are the owner. No staff journal row (the CLI's
--        staff.audit_cli would say actor 'cli', which is not what happened). calc_prices stays off. Runs still
--        go through the plan quota, the monthly AI budget and the 'ai_data' wall (app._ai_budget_reserve, 1131).
--    Used by the automatic verify path and by staff.approve_signup_once (a reviewed self sign-up: the owner ticked
--    the box too). Companies created by staff/admin any other way (app.admin_create_company_one_seat directly,
--    demo conversions, seeds) are untouched: switches off, no acceptance recorded on the owner's behalf.
-- 5. Existing companies: NOTHING changes (no backfill of switches or acceptances; no column default changes).
--
-- The per-user voice consent (0110 voice_consents) is unchanged: "Parler à Mosaid IA" still asks each person.
-- Error codes: ai_data_required, terms_outdated (+ those of 1480).

-- ---------------------------------------------------------------------------------------------
-- 1. The acceptance ticked on the form
-- ---------------------------------------------------------------------------------------------

ALTER TABLE auth.self_signups
  ADD COLUMN IF NOT EXISTS ai_data_version     integer,
  ADD COLUMN IF NOT EXISTS ai_data_lang        text,
  ADD COLUMN IF NOT EXISTS ai_data_sha256      text,
  ADD COLUMN IF NOT EXISTS ai_data_accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS ai_data_ip_hash     text;

ALTER TABLE auth.self_signups DROP CONSTRAINT IF EXISTS self_signups_ai_data_check;
ALTER TABLE auth.self_signups ADD CONSTRAINT self_signups_ai_data_check CHECK (
  (ai_data_version IS NULL AND ai_data_lang IS NULL AND ai_data_sha256 IS NULL AND ai_data_accepted_at IS NULL
     AND ai_data_ip_hash IS NULL)
  OR (ai_data_version BETWEEN 1 AND 9999 AND ai_data_lang IN ('fr', 'ar') AND ai_data_sha256 ~ '^[0-9a-f]{64}$'
      AND ai_data_accepted_at IS NOT NULL AND (ai_data_ip_hash IS NULL OR ai_data_ip_hash ~ '^[0-9a-f]{64}$')));

-- ---------------------------------------------------------------------------------------------
-- 2. The text shown on the public sign-up page
-- ---------------------------------------------------------------------------------------------

DROP FUNCTION IF EXISTS auth.signup_ai_data_text();
CREATE FUNCTION auth.signup_ai_data_text()
  RETURNS TABLE (version integer, lang text, title text, summary text, checkbox_label text, popup text, body text,
                 body_sha256 text, draft boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
    SELECT d.version, d.lang, d.title, d.summary, d.checkbox_label, d.popup, d.body, d.body_sha256, d.draft
      FROM public.terms_documents d
     WHERE d.kind = 'ai_data' AND d.version = app._terms_latest('ai_data')
     ORDER BY d.lang DESC
  $$;
ALTER FUNCTION auth.signup_ai_data_text() OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.signup_ai_data_text() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.signup_ai_data_text() TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- 3. Submission with the acceptance
-- ---------------------------------------------------------------------------------------------

-- The 1480 function becomes the internal helper (called by the definer below only). Renamed once (safe to run twice).
DO $$
BEGIN
  IF to_regprocedure('auth.submit_self_signup(text, text, text, text, text, text, text, text, boolean, text, text, integer, integer)') IS NOT NULL THEN
    ALTER FUNCTION auth.submit_self_signup(text, text, text, text, text, text, text, text, boolean, text, text, integer, integer)
      RENAME TO _submit_self_signup_1480;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION auth._submit_self_signup_1480(text, text, text, text, text, text, text, text, boolean, text, text, integer, integer) FROM PUBLIC, app_auth;

CREATE OR REPLACE FUNCTION auth.submit_self_signup(
  p_company_name text,
  p_ice text,
  p_trade text,
  p_city text,
  p_owner_name text,
  p_owner_email text,
  p_owner_phone text,
  p_lang text,
  p_cgu_accepted boolean,
  p_token_hash text,
  p_verify_url text,
  p_daily_max integer,
  p_pending_max integer,
  p_ai_data_version integer,
  p_ai_data_lang text,
  p_ai_data_sha256 text,
  p_ip_hash text
) RETURNS TABLE (outcome text, reason text, signup_id uuid, dedupe_key text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_latest integer := app._terms_latest('ai_data');
    r record;
  BEGIN
    IF p_ip_hash IS NOT NULL AND p_ip_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF v_latest IS NULL THEN
      -- Nothing published: nothing to accept (and nothing may be claimed as accepted).
      IF p_ai_data_version IS NOT NULL OR p_ai_data_lang IS NOT NULL OR p_ai_data_sha256 IS NOT NULL THEN
        RAISE EXCEPTION 'terms_outdated';
      END IF;
    ELSE
      IF p_ai_data_version IS NULL OR p_ai_data_lang IS NULL OR p_ai_data_sha256 IS NULL THEN
        RAISE EXCEPTION 'ai_data_required';
      END IF;
      IF p_ai_data_version <> v_latest
         OR NOT EXISTS (SELECT 1 FROM public.terms_documents d
                         WHERE d.kind = 'ai_data' AND d.version = p_ai_data_version AND d.lang = p_ai_data_lang
                           AND d.body_sha256 = p_ai_data_sha256) THEN
        RAISE EXCEPTION 'terms_outdated';
      END IF;
    END IF;

    SELECT * INTO r
      FROM auth._submit_self_signup_1480(p_company_name, p_ice, p_trade, p_city, p_owner_name, p_owner_email, p_owner_phone,
                                   p_lang, p_cgu_accepted, p_token_hash, p_verify_url, p_daily_max, p_pending_max) s;

    IF r.signup_id IS NOT NULL AND v_latest IS NOT NULL THEN
      UPDATE auth.self_signups ss
         SET ai_data_version = p_ai_data_version, ai_data_lang = p_ai_data_lang, ai_data_sha256 = p_ai_data_sha256,
             ai_data_accepted_at = now(), ai_data_ip_hash = p_ip_hash
       WHERE ss.id = r.signup_id;
    END IF;

    RETURN QUERY SELECT r.outcome, r.reason, r.signup_id, r.dedupe_key;
  END
  $$;
ALTER FUNCTION auth.submit_self_signup(text, text, text, text, text, text, text, text, boolean, text, text, integer, integer, integer, text, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.submit_self_signup(text, text, text, text, text, text, text, text, boolean, text, text, integer, integer, integer, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.submit_self_signup(text, text, text, text, text, text, text, text, boolean, text, text, integer, integer, integer, text, text, text) TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- 4. Company creation: 1480 + Mosaid IA on + the acceptance
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION auth._self_signup_create_company(
  s auth.self_signups,
  p_activation_hash text,
  p_activation_sealed text,
  p_activation_days integer
) RETURNS TABLE (company_id uuid, owner_user_id uuid, trial_ends_on date, activation_expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    x record;
    v_sector text;
    v_link_id uuid := gen_random_uuid();
    v_link_until timestamptz;
    v_prev_user text := current_setting('app.user_id', true);
  BEGIN
    -- Reuse the EXISTING company-creation path (1380: NULL pw_hash = link mode, 30-day trial by column defaults).
    SELECT * INTO x FROM app.admin_create_company_one_seat(s.company_name, s.owner_name, s.owner_phone, NULL, p_activation_days);

    -- Apply trade sector (same mapping as 1360 / 1380) and owner preferred language.
    v_sector := CASE s.trade WHEN 'btp' THEN 'btp' WHEN 'negoce' THEN 'negoce' WHEN 'atelier' THEN 'fabrication' END;
    IF v_sector IS NOT NULL THEN
      PERFORM app.admin_add_company_sector(x.company_id, v_sector);
    END IF;
    UPDATE public.users u SET preferred_language = s.lang WHERE u.id = x.owner_user_id;

    -- The owner verified this mailbox: record it as verified on auth.credentials so 1457 lifecycle events fire.
    UPDATE auth.credentials cr
       SET email = s.owner_email, email_verified_at = now()
     WHERE cr.user_id = x.owner_user_id;

    -- 1522: the owner's own steps, audited with the owner as the actor (this transaction only, restored below).
    PERFORM set_config('app.user_id', x.owner_user_id::text, true);

    -- 1522: the 'ai_data' acceptance ticked on the sign-up form, written like app.terms_accept (1130).
    IF s.ai_data_version IS NOT NULL THEN
      INSERT INTO public.terms_acceptances (company_id, user_id, kind, version, lang, text_sha256, device_id, ip_hash, accepted_at)
      SELECT x.company_id, x.owner_user_id, d.kind, d.version, d.lang, d.body_sha256, NULL, s.ai_data_ip_hash, s.ai_data_accepted_at
        FROM public.terms_documents d
       WHERE d.kind = 'ai_data' AND d.version = s.ai_data_version AND d.lang = s.ai_data_lang
         AND d.body_sha256 = s.ai_data_sha256
      ON CONFLICT (company_id, user_id, kind, version) DO NOTHING;
      IF FOUND THEN
        -- Mosaid IA on from the first minute, only with the acceptance just written (voice stays off; the owner may
        -- turn text chat off in Paramètres).
        UPDATE public.companies c
           SET text_chat = true, text_chat_notice = 'signup', text_chat_at = now(), text_chat_by = x.owner_user_id
         WHERE c.id = x.company_id;
        PERFORM app.set_ai_doc_switch(x.company_id, 'calc_lines', true, 'claude-haiku-5-5', 'calc-ai-1', 'commun', false, NULL);
      END IF;
    END IF;

    PERFORM set_config('app.user_id', coalesce(v_prev_user, ''), true);

    -- Mint the existing 1380 activation link AND queue its sealed token in auth.activation_outbox (retrying sender).
    v_link_until := now() + make_interval(days => p_activation_days);
    INSERT INTO auth.activation_links (id, chain_id, kind, token_hash, company_id, user_id, email, expires_at, made_by)
      VALUES (v_link_id, v_link_id, 'first', p_activation_hash, x.company_id, x.owner_user_id, s.owner_email, v_link_until, NULL);
    INSERT INTO auth.activation_outbox (kind, link_id, sealed_token)
      VALUES ('link', v_link_id, p_activation_sealed);

    UPDATE auth.self_signups ss
       SET status = 'verified',
           verified_at = coalesce(ss.verified_at, now()),
           company_id = x.company_id,
           owner_user_id = x.owner_user_id
     WHERE ss.id = s.id;

    RETURN QUERY SELECT x.company_id, x.owner_user_id, x.trial_ends_on, v_link_until;
  END
  $$;
ALTER FUNCTION auth._self_signup_create_company(auth.self_signups, text, text, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth._self_signup_create_company(auth.self_signups, text, text, integer) FROM PUBLIC;

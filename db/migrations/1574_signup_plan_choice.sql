-- 1574: the public self sign-up form lets the visitor CHOOSE the plan (Basic / Pro / Marchés), and the new company starts
-- its free trial ON THAT PLAN, for 7 days (Ali 2026-12-18). Safe to run twice (IF NOT EXISTS / DROP ... IF EXISTS /
-- CREATE OR REPLACE / idempotent grants).
--
-- 1. public.companies.trial_ends_on default = Casablanca-today + 7. Already set by 1560 (hybrid credits); re-asserted here
--    so the 7-day trial promised on the site, the pricing page, the sign-up page and the subscription page is pinned by the
--    migration that ships the sign-up plan choice. Existing companies keep their dates (a column default touches no row).
-- 2. auth.self_signups.plan_tier: the plan chosen on the form, NOT NULL DEFAULT 'pro', one of the three commercial plans
--    (CHECK) and a real tier (FK public.plan_tiers). Rows already there (pending or not) get 'pro', the default plan of a
--    new company since 0420: an old pending sign-up verified after the deploy opens on Pro, exactly as before.
-- 3. auth.submit_self_signup_plan (app_auth), 18 arguments = the 17 of auth.submit_self_signup (1523, unchanged, still
--    granted: an API still on the old code keeps working during a deploy, its sign-ups get 'pro') + p_plan_tier. Refuses
--    anything but 'atelier' / 'pro' / 'marches' (invalid_input, nothing stored), calls auth.submit_self_signup, then
--    writes the plan on the row that call has JUST inserted (signup_id is returned only for a new row; duplicates, caps
--    and refusals return none, so no other sign-up can be touched). A new name, not an overload: two functions named
--    auth.submit_self_signup would make a 17-argument call depend on overload resolution.
-- 4. auth._self_signup_create_company (restated from 1522, its latest definition): ONE new statement right after the
--    company is created: plan_tier := the sign-up's plan. A plain column update, as the column default would have been:
--    no company_plan_tier_events row (the company is born on that plan; an event would send a 'plan_changed' mail, 1457).
--    Everything the tier means (modules, seats, payroll by plan 0972, AI quota) is read live from plan_tier, as for any
--    company. The 7-day trial comes from the column default (1). Used by auth.verify_self_signup (automatic path) and
--    staff.approve_signup_once (reviewed path), both unchanged.
--
-- Unchanged: app.admin_create_company_one_seat (1380) and every other way to create a company (demo conversions, admin
-- console, CLI): they keep plan_tier's own default 'pro' and the column's trial default. No grant, role or permission
-- changes beyond the new function's EXECUTE for app_auth.

-- ---------------------------------------------------------------------------------------------
-- 1. 7-day trial for new companies
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.companies ALTER COLUMN trial_ends_on SET DEFAULT (app._casablanca_day(now()) + 7);

-- ---------------------------------------------------------------------------------------------
-- 2. The plan chosen on the form
-- ---------------------------------------------------------------------------------------------
ALTER TABLE auth.self_signups ADD COLUMN IF NOT EXISTS plan_tier text NOT NULL DEFAULT 'pro';
ALTER TABLE auth.self_signups DROP CONSTRAINT IF EXISTS self_signups_plan_tier_check;
ALTER TABLE auth.self_signups ADD CONSTRAINT self_signups_plan_tier_check CHECK (plan_tier IN ('atelier', 'pro', 'marches'));
ALTER TABLE auth.self_signups DROP CONSTRAINT IF EXISTS self_signups_plan_tier_fkey;
ALTER TABLE auth.self_signups ADD CONSTRAINT self_signups_plan_tier_fkey FOREIGN KEY (plan_tier) REFERENCES public.plan_tiers (code);

-- ---------------------------------------------------------------------------------------------
-- 3. Submission with the plan
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION auth.submit_self_signup_plan(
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
  p_ip_hash text,
  p_plan_tier text
) RETURNS TABLE (outcome text, reason text, signup_id uuid, dedupe_key text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r record;
  BEGIN
    IF p_plan_tier IS NULL OR p_plan_tier NOT IN ('atelier', 'pro', 'marches') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    SELECT * INTO r
      FROM auth.submit_self_signup(p_company_name, p_ice, p_trade, p_city, p_owner_name, p_owner_email, p_owner_phone,
                                   p_lang, p_cgu_accepted, p_token_hash, p_verify_url, p_daily_max, p_pending_max,
                                   p_ai_data_version, p_ai_data_lang, p_ai_data_sha256, p_ip_hash) s;

    -- signup_id is set only for the row this call inserted (never for a duplicate, a cap or a refusal).
    IF r.signup_id IS NOT NULL THEN
      UPDATE auth.self_signups ss
         SET plan_tier = p_plan_tier
       WHERE ss.id = r.signup_id AND ss.verified_at IS NULL AND ss.company_id IS NULL;
    END IF;

    RETURN QUERY SELECT r.outcome, r.reason, r.signup_id, r.dedupe_key;
  END
  $$;
ALTER FUNCTION auth.submit_self_signup_plan(text, text, text, text, text, text, text, text, boolean, text, text, integer, integer, integer, text, text, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.submit_self_signup_plan(text, text, text, text, text, text, text, text, boolean, text, text, integer, integer, integer, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.submit_self_signup_plan(text, text, text, text, text, text, text, text, boolean, text, text, integer, integer, integer, text, text, text, text) TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- 4. Company creation: 1522 + the chosen plan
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
    -- Reuse the EXISTING company-creation path (1380: NULL pw_hash = link mode; 7-day trial by the column default, 1560 / 1574).
    SELECT * INTO x FROM app.admin_create_company_one_seat(s.company_name, s.owner_name, s.owner_phone, NULL, p_activation_days);

    -- 1574: the plan chosen on the form (CHECK: atelier / pro / marches). Born on it: no tier event, no 'plan_changed' mail.
    UPDATE public.companies c SET plan_tier = s.plan_tier WHERE c.id = x.company_id AND c.plan_tier IS DISTINCT FROM s.plan_tier;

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

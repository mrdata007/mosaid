-- 1480: Self-service company sign-up (30-day free trial via existing account-creation & activation-link outbox path).
-- REVIEW STOP: public unauthenticated write, personal data (law 09-08), company creation.
--
-- 1. ICE validation:
--    - app._ice_checksum_ok(text): true iff 15 digits, not all same digit, and whole 15-digit integer % 97 = 0
--      (string kept so leading zeros are preserved). Granted to app_user.
--    - app.is_valid_ice(text) (0774): format check (15 digits, not all same digit), granted to app_user.
--      Failing mod-97 does NOT hard-reject real companies; self-signup routes mod-97 failures to manual review ('to_review').
-- 2. auth.self_signups: pending / to_review / verified / blocked / rejected / expired sign-ups. Token stored hashed
--    (SHA-256) only, single use, expires in 24 h. Owner app_owner, forced RLS, owner policy only, zero table grants.
-- 3. app.lifecycle_event_outbox (1457): extended with 'signup_verify' (to N8N_LIFECYCLE_URL) and 'self_signup'
--    (to N8N_DEMO_LEAD_URL, optional review:true). Scrubs plaintext VERIFY_URL from params once done/failed/expired.
-- 4. auth.submit_self_signup (app_auth): validates fields, checks verified daily cap (SELF_SIGNUP_DAILY_MAX) and
--    pending submission cap (SELF_SIGNUP_PENDING_MAX), blocks only on VERIFIED or LIVE pending (< 24 h) rows,
--    routes mod-97 failures to status 'to_review', and enqueues 'signup_verify'.
-- 5. auth.verify_self_signup (app_auth): consumes token once (within 24 h, unverified only).
--    - status 'pending': creates company + owner via app.admin_create_company_one_seat (1380, NULL pw_hash -> 30-day trial),
--      sets trade sector, language, verified e-mail, mints auth.activation_links + auth.activation_outbox (sealed token,
--      retried by 1380 sender), and enqueues 'self_signup'.
--    - status 'to_review': marks verified_at without creating company and enqueues 'self_signup' with "review": true.
-- 6. Staff functions (app_staff): staff.self_signup_list (lecture), staff.self_signup_block_once,
--    staff.approve_signup_once (same creation + activation outbox path), staff.reject_signup_once (exploitation).
-- 7. app.purge_pending_self_signups (admin login only): purges unverified sign-ups older than 7 days (law 09-08),
--    run by the existing nightly purge-demo-requests job.

-- ---------------------------------------------------------------------------------------------
-- 1. ICE mod-97 checksum & format check (granted to app_user)
-- ---------------------------------------------------------------------------------------------

-- Moroccan ICE check-digit rule (research 2026-12-06): 15 digits, not all same digit, whole number % 97 = 0.
-- Kept as text so leading zeros are preserved.
CREATE FUNCTION app._ice_checksum_ok(p_ice text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
    SELECT p_ice IS NOT NULL
       AND p_ice ~ '^[0-9]{15}$'
       AND p_ice !~ '^([0-9])\1{14}$'
       AND (p_ice::bigint % 97) = 0
  $$;
ALTER FUNCTION app._ice_checksum_ok(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ice_checksum_ok(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._ice_checksum_ok(text) TO app_user;

-- Restated from 0774_ice_repeated_digit_and_legal_pin.sql:7-16 (format check: 15 digits, not all same digit).
-- Soft mod-97 routing for self-signup calls app._ice_checksum_ok explicitly so partners/invoices never hard-reject.
CREATE OR REPLACE FUNCTION app.is_valid_ice(p_ice text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT p_ice ~ '^[0-9]{15}$' AND p_ice !~ '^([0-9])\1{14}$'
  $$;
ALTER FUNCTION app.is_valid_ice(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.is_valid_ice(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.is_valid_ice(text) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Pending sign-ups table (auth.self_signups)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE auth.self_signups (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  company_name    text NOT NULL CHECK (length(company_name) BETWEEN 2 AND 120
                                       AND company_name = btrim(company_name)
                                       AND company_name !~ '[[:cntrl:]]'),
  ice             text NOT NULL CHECK (ice ~ '^[0-9]{15}$'),
  trade           text NOT NULL CHECK (trade IN ('negoce', 'btp', 'atelier', 'services', 'autre')),
  city            text NOT NULL CHECK (length(city) BETWEEN 1 AND 80
                                       AND city = btrim(city)
                                       AND city !~ '[[:cntrl:]]'),
  owner_name      text NOT NULL CHECK (length(owner_name) BETWEEN 1 AND 80
                                       AND owner_name = btrim(owner_name)
                                       AND owner_name !~ '[[:cntrl:]]'),
  owner_email     text NOT NULL CHECK (length(owner_email) BETWEEN 3 AND 254
                                       AND owner_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
                                       AND owner_email = lower(owner_email)),
  owner_phone     text NOT NULL CHECK (owner_phone ~ '^\+212[5-7][0-9]{8}$'),
  lang            text NOT NULL DEFAULT 'fr' CHECK (lang IN ('fr', 'ar')),
  cgu_accepted_at timestamptz NOT NULL DEFAULT now(),
  token_hash      text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at      timestamptz NOT NULL,
  status          text NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'to_review', 'verified', 'blocked', 'rejected', 'expired')),
  verified_at     timestamptz,
  company_id      uuid REFERENCES public.companies (id),
  owner_user_id   uuid REFERENCES public.users (id),
  blocked_at      timestamptz,
  blocked_by      uuid REFERENCES staff.staff_users (id),
  blocked_reason  text CHECK (blocked_reason IS NULL OR length(blocked_reason) <= 300),
  CHECK (expires_at > created_at),
  CHECK ((status = 'verified') = (company_id IS NOT NULL AND owner_user_id IS NOT NULL)),
  CHECK (status <> 'verified' OR verified_at IS NOT NULL),
  CHECK ((status IN ('blocked', 'rejected')) = (blocked_at IS NOT NULL))
);

CREATE INDEX self_signups_ice_idx ON auth.self_signups (ice, created_at DESC);
CREATE INDEX self_signups_email_idx ON auth.self_signups (owner_email, created_at DESC);
CREATE INDEX self_signups_phone_idx ON auth.self_signups (owner_phone, created_at DESC);
CREATE INDEX self_signups_created_idx ON auth.self_signups (created_at DESC);
CREATE INDEX self_signups_status_idx ON auth.self_signups (status, created_at DESC);

ALTER TABLE auth.self_signups OWNER TO app_owner;
REVOKE ALL ON TABLE auth.self_signups FROM PUBLIC, app_user, app_auth, app_staff, app_mailer;
ALTER TABLE auth.self_signups ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth.self_signups FORCE ROW LEVEL SECURITY;
CREATE POLICY self_signups_owner ON auth.self_signups FOR ALL TO app_owner USING (true) WITH CHECK (true);

-- ---------------------------------------------------------------------------------------------
-- 3. Extend lifecycle_event_outbox (1457) for 'signup_verify' and 'self_signup' + scrub VERIFY_URL
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.conname
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = 'app' AND t.relname = 'lifecycle_event_outbox' AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%demo_lead%'
  LOOP
    EXECUTE format('ALTER TABLE app.lifecycle_event_outbox DROP CONSTRAINT %I', r.conname);
  END LOOP;
END
$$;

ALTER TABLE app.lifecycle_event_outbox
  ADD CONSTRAINT lifecycle_event_outbox_event_check
    CHECK (event IN ('welcome_first_login', 'trial_started', 'team_invite', 'payment_received', 'plan_changed',
                     'plan_chosen_transfer', 'new_device_login', 'pin_locked', 'trial_lock_7d', 'demo_lead',
                     'signup_verify', 'self_signup')),
  ADD CONSTRAINT lifecycle_event_outbox_target_check
    CHECK (event IN ('demo_lead', 'signup_verify', 'self_signup') OR (company_id IS NOT NULL AND user_id IS NOT NULL));

-- Restated from 1457_lifecycle_events.sql:73-93 with 'signup_verify' and 'self_signup' allowlists.
CREATE OR REPLACE FUNCTION app._lifecycle_params_allowed(p_event text) RETURNS text[]
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
    SELECT CASE p_event
      WHEN 'welcome_first_login' THEN ARRAY['ENTREPRISE', 'NOM']
      WHEN 'trial_started' THEN ARRAY['ENTREPRISE', 'NOM', 'GUIDE_URL', 'TIP1_TITLE', 'TIP1_TEXT', 'TIP2_TITLE', 'TIP2_TEXT', 'TIP3_TITLE', 'TIP3_TEXT']
      WHEN 'team_invite' THEN ARRAY['COMPANY_NAME', 'INVITER_NAME', 'MEMBER_NAME', 'ROLE_NAME']
      WHEN 'payment_received' THEN ARRAY['ENTREPRISE', 'NOM', 'PLAN', 'PAID_UNTIL', 'MONTANT_TTC', 'MONTANT_HT', 'MONTANT_TVA', 'PAYMENT_REF']
      WHEN 'plan_changed' THEN ARRAY['ENTREPRISE', 'NOM', 'OLD_PLAN', 'NEW_PLAN', 'NEW_PRICE_MONTH_TTC', 'NEW_PRICE_MONTH_HT', 'NEW_PRICE_MONTH_TVA',
                                     'NEW_MAX_LOGINS', 'NEW_AI_DOCS', 'EFFECTIVE_DATE', 'IS_DOWNGRADE']
      WHEN 'plan_chosen_transfer' THEN ARRAY['ENTREPRISE', 'NOM', 'PLAN', 'PERIODE', 'MONTANT_TTC', 'MONTANT_HT', 'MONTANT_TVA', 'PAYMENT_REF',
                                             'BENEFICIAIRE', 'BANQUE', 'RIB']
      WHEN 'new_device_login' THEN ARRAY['ENTREPRISE', 'NOM', 'QUAND', 'APPAREIL']
      WHEN 'pin_locked' THEN ARRAY['NOM', 'LOCK_MINUTES']
      WHEN 'trial_lock_7d' THEN ARRAY['ENTREPRISE', 'NOM', 'LOCK_DATE', 'READONLY_LAST_DAY']
      -- the prospect's own file, as the lead asked (phone included): posted to the demo-lead webhook as the body itself
      WHEN 'demo_lead' THEN ARRAY['request_id', 'created_at', 'company', 'name', 'phone', 'email', 'city', 'trade']
      -- 1480: self-signup verification e-mail (N8N_LIFECYCLE_URL) and verified/review self-signup alert (N8N_DEMO_LEAD_URL)
      WHEN 'signup_verify' THEN ARRAY['LANG', 'OWNER_NAME', 'COMPANY_NAME', 'VERIFY_URL']
      WHEN 'self_signup' THEN ARRAY['request_id', 'created_at', 'company', 'name', 'phone', 'email', 'city', 'trade',
                                    'source', 'ice', 'verified', 'company_id', 'review']
      ELSE ARRAY[]::text[]
    END
  $$;
ALTER FUNCTION app._lifecycle_params_allowed(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._lifecycle_params_allowed(text) FROM PUBLIC;

-- Restated from 1457_lifecycle_events.sql:142-175:
--   - accepts boolean param values (for self_signup verified:true / review:true);
--   - accepts optional p_recipient / p_recipient_name / p_lang for pre-company 'signup_verify' and review 'self_signup' rows.
DROP FUNCTION app._lifecycle_enqueue(uuid, uuid, text, text, jsonb);

CREATE FUNCTION app._lifecycle_enqueue(
  p_company uuid, p_user uuid, p_event text, p_dedupe text, p_params jsonb,
  p_recipient text DEFAULT NULL, p_recipient_name text DEFAULT NULL, p_lang text DEFAULT NULL
) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_email text;
    v_name text;
    v_lang text;
    v_clean jsonb;
  BEGIN
    IF p_event IS NULL OR p_dedupe IS NULL THEN
      RETURN false;
    END IF;
    SELECT coalesce(jsonb_object_agg(x.k, x.v), '{}'::jsonb) INTO v_clean
      FROM jsonb_each(coalesce(p_params, '{}'::jsonb)) AS x (k, v)
     WHERE x.k = ANY (app._lifecycle_params_allowed(p_event)) AND jsonb_typeof(x.v) IN ('string', 'number', 'boolean');

    IF p_event = 'signup_verify' OR (p_event = 'self_signup' AND p_company IS NULL AND p_user IS NULL) THEN
      IF p_company IS NOT NULL OR p_user IS NOT NULL OR p_recipient IS NULL OR length(btrim(p_recipient)) NOT BETWEEN 3 AND 254 THEN
        RETURN false;
      END IF;
      v_email := lower(btrim(p_recipient));
      v_name := left(coalesce(btrim(p_recipient_name), ''), 200);
      v_lang := CASE WHEN p_lang = 'ar' THEN 'ar' ELSE 'fr' END;
      INSERT INTO app.lifecycle_event_outbox (company_id, user_id, event, recipient, recipient_name, lang, params, dedupe_key)
      VALUES (NULL, NULL, p_event, v_email, v_name, v_lang, v_clean, p_dedupe)
      ON CONFLICT (dedupe_key) DO NOTHING;
      RETURN FOUND;
    END IF;

    IF p_company IS NULL OR p_user IS NULL THEN
      RETURN false;
    END IF;
    IF EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = p_company) THEN
      RETURN false;
    END IF;
    SELECT cr.email, u.display_name INTO v_email, v_name
      FROM public.users u
      JOIN auth.credentials cr ON cr.user_id = u.id
     WHERE u.id = p_user AND u.active AND NOT u.is_shop_account
       AND cr.email IS NOT NULL AND cr.email_verified_at IS NOT NULL;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    INSERT INTO app.lifecycle_event_outbox (company_id, user_id, event, recipient, recipient_name, lang, params, dedupe_key)
    VALUES (p_company, p_user, p_event, v_email, left(v_name, 200), app._lifecycle_lang(p_user), v_clean, p_dedupe)
    ON CONFLICT (dedupe_key) DO NOTHING;
    RETURN FOUND;
  END
  $$;
ALTER FUNCTION app._lifecycle_enqueue(uuid, uuid, text, text, jsonb, text, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._lifecycle_enqueue(uuid, uuid, text, text, jsonb, text, text, text) FROM PUBLIC;

-- Scrub plaintext VERIFY_URL token from outbox params as soon as the row is done, failed, or expired.
CREATE FUNCTION app._lifecycle_scrub_signup_verify() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog
  AS $$
  BEGIN
    IF NEW.event = 'signup_verify'
       AND NEW.status IN ('done', 'failed', 'expired')
       AND NEW.params ? 'VERIFY_URL' THEN
      NEW.params := NEW.params - 'VERIFY_URL';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app._lifecycle_scrub_signup_verify() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._lifecycle_scrub_signup_verify() FROM PUBLIC;
CREATE TRIGGER lifecycle_scrub_signup_verify
  BEFORE UPDATE ON app.lifecycle_event_outbox
  FOR EACH ROW EXECUTE FUNCTION app._lifecycle_scrub_signup_verify();

-- ---------------------------------------------------------------------------------------------
-- 4. Shared internal helper: create company + owner + 1380 sealed activation outbox
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION auth._self_signup_create_company(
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

-- ---------------------------------------------------------------------------------------------
-- 5. Public submission: auth.submit_self_signup (app_auth only)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION auth.submit_self_signup(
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
  p_daily_max integer DEFAULT 20,
  p_pending_max integer DEFAULT 200
) RETURNS TABLE (outcome text, reason text, signup_id uuid, dedupe_key text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  DECLARE
    v_company text := btrim(coalesce(p_company_name, ''));
    v_ice text := btrim(coalesce(p_ice, ''));
    v_trade text := btrim(coalesce(p_trade, ''));
    v_city text := btrim(coalesce(p_city, ''));
    v_owner text := btrim(coalesce(p_owner_name, ''));
    v_email text := lower(btrim(coalesce(p_owner_email, '')));
    v_phone text := btrim(coalesce(p_owner_phone, ''));
    v_lang text := btrim(coalesce(p_lang, ''));
    v_url text := btrim(coalesce(p_verify_url, ''));
    v_verified_today integer;
    v_pending_today integer;
    v_status text;
    v_id uuid;
    v_dedupe text;
  BEGIN
    -- Format check: 15 digits, not repeated. Failing mod-97 is soft-routed to 'to_review' below.
    IF length(v_company) NOT BETWEEN 2 AND 120 OR v_company ~ '[[:cntrl:]]'
       OR NOT app.is_valid_ice(v_ice)
       OR v_trade NOT IN ('negoce', 'btp', 'atelier', 'services', 'autre')
       OR length(v_city) NOT BETWEEN 1 AND 80 OR v_city ~ '[[:cntrl:]]'
       OR length(v_owner) NOT BETWEEN 1 AND 80 OR v_owner ~ '[[:cntrl:]]'
       OR length(v_email) NOT BETWEEN 3 AND 254 OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
       OR v_phone !~ '^\+212[5-7][0-9]{8}$'
       OR v_lang NOT IN ('fr', 'ar')
       OR p_cgu_accepted IS NOT TRUE
       OR p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$'
       OR length(v_url) NOT BETWEEN 10 AND 500 OR v_url ~ '[[:cntrl:]]'
       OR p_daily_max IS NULL OR p_daily_max < 1 OR p_daily_max > 10000
       OR p_pending_max IS NULL OR p_pending_max < 1 OR p_pending_max > 100000 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    -- Consistent lock order prevents deadlocks across concurrent sign-ups.
    PERFORM pg_advisory_xact_lock(hashtext('self_signup:daily'));
    PERFORM pg_advisory_xact_lock(hashtext('self_signup:ice:' || v_ice));
    PERFORM pg_advisory_xact_lock(hashtext('self_signup:email:' || v_email));
    PERFORM pg_advisory_xact_lock(hashtext('self_signup:phone:' || v_phone));

    -- Verified companies daily cap (Casablanca calendar day)
    SELECT count(*)::int INTO v_verified_today
      FROM auth.self_signups s
     WHERE s.status = 'verified' AND app._casablanca_day(s.verified_at) = app._casablanca_day(now());
    IF v_verified_today >= p_daily_max THEN
      RETURN QUERY SELECT 'daily_limit'::text, 'daily_max_reached'::text, NULL::uuid, NULL::text;
      RETURN;
    END IF;

    -- Separate, higher cap for pending submissions today (so junk submits cannot exhaust SELF_SIGNUP_DAILY_MAX)
    SELECT count(*)::int INTO v_pending_today
      FROM auth.self_signups s
     WHERE app._casablanca_day(s.created_at) = app._casablanca_day(now());
    IF v_pending_today >= p_pending_max THEN
      RETURN QUERY SELECT 'daily_limit'::text, 'pending_max_reached'::text, NULL::uuid, NULL::text;
      RETURN;
    END IF;

    -- One trial per ICE: existing company legal card, converted demo request, VERIFIED sign-up,
    -- or LIVE pending/to_review sign-up (< 24 h, or already verified waiting review). Expired unverified rows do NOT block.
    IF EXISTS (SELECT 1 FROM public.company_legal_details cld WHERE cld.ice = v_ice)
       OR EXISTS (SELECT 1 FROM public.demo_requests dr WHERE dr.ice = v_ice AND dr.company_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM auth.self_signups s
                   WHERE s.ice = v_ice
                     AND (s.company_id IS NOT NULL
                          OR (s.status IN ('pending', 'to_review') AND (s.expires_at > now() OR s.verified_at IS NOT NULL))
                          OR (s.status IN ('blocked', 'rejected') AND s.blocked_at > now() - interval '90 days'))) THEN
      RETURN QUERY SELECT 'duplicate'::text, 'ice_taken'::text, NULL::uuid, NULL::text;
      RETURN;
    END IF;

    -- One trial per e-mail: existing account, live activation link, VERIFIED sign-up, or LIVE pending/to_review sign-up.
    IF EXISTS (SELECT 1 FROM auth.credentials c WHERE c.email = v_email)
       OR EXISTS (SELECT 1 FROM auth.activation_links l
                   WHERE l.email = v_email AND l.used_at IS NULL AND l.revoked_at IS NULL AND l.expires_at > now())
       OR EXISTS (SELECT 1 FROM auth.self_signups s
                   WHERE s.owner_email = v_email
                     AND (s.company_id IS NOT NULL
                          OR (s.status IN ('pending', 'to_review') AND (s.expires_at > now() OR s.verified_at IS NOT NULL))
                          OR (s.status IN ('blocked', 'rejected') AND s.blocked_at > now() - interval '90 days'))) THEN
      RETURN QUERY SELECT 'duplicate'::text, 'email_taken'::text, NULL::uuid, NULL::text;
      RETURN;
    END IF;

    -- One trial per phone: existing account, VERIFIED sign-up, or LIVE pending/to_review sign-up.
    IF EXISTS (SELECT 1 FROM auth.credentials c WHERE c.phone_e164 = v_phone)
       OR EXISTS (SELECT 1 FROM auth.self_signups s
                   WHERE s.owner_phone = v_phone
                     AND (s.company_id IS NOT NULL
                          OR (s.status IN ('pending', 'to_review') AND (s.expires_at > now() OR s.verified_at IS NOT NULL))
                          OR (s.status IN ('blocked', 'rejected') AND s.blocked_at > now() - interval '90 days'))) THEN
      RETURN QUERY SELECT 'duplicate'::text, 'phone_taken'::text, NULL::uuid, NULL::text;
      RETURN;
    END IF;

    -- Mod-97 checksum passes -> automatic ('pending'); fails -> manual review ('to_review'). Public answer identical.
    v_status := CASE WHEN app._ice_checksum_ok(v_ice) THEN 'pending' ELSE 'to_review' END;

    INSERT INTO auth.self_signups (
      company_name, ice, trade, city, owner_name, owner_email, owner_phone, lang,
      cgu_accepted_at, token_hash, expires_at, status
    ) VALUES (
      v_company, v_ice, v_trade, v_city, v_owner, v_email, v_phone, v_lang,
      now(), p_token_hash, now() + interval '24 hours', v_status
    ) RETURNING id INTO v_id;

    v_dedupe := 'signup_verify:' || v_id::text;
    PERFORM app._lifecycle_enqueue(
      NULL, NULL, 'signup_verify', v_dedupe,
      jsonb_build_object(
        'LANG', v_lang,
        'OWNER_NAME', v_owner,
        'COMPANY_NAME', v_company,
        'VERIFY_URL', v_url
      ),
      v_email, v_owner, v_lang
    );

    RETURN QUERY SELECT 'pending'::text, NULL::text, v_id, v_dedupe;
  END
  $$;
ALTER FUNCTION auth.submit_self_signup(text, text, text, text, text, text, text, text, boolean, text, text, integer, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.submit_self_signup(text, text, text, text, text, text, text, text, boolean, text, text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.submit_self_signup(text, text, text, text, text, text, text, text, boolean, text, text, integer, integer) TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- 6. Verification & company creation (or manual review routing): auth.verify_self_signup (app_auth only)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION auth.verify_self_signup(
  p_token_hash text,
  p_activation_hash text,
  p_activation_sealed text,
  p_activation_days integer DEFAULT 7,
  p_daily_max integer DEFAULT 20
) RETURNS TABLE (
  outcome text,
  company_id uuid,
  owner_user_id uuid,
  company_name text,
  owner_name text,
  owner_email text,
  lang text,
  trial_ends_on date,
  activation_expires_at timestamptz
)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    s auth.self_signups;
    x record;
    v_verified_today integer;
  BEGIN
    IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$'
       OR p_activation_hash IS NULL OR p_activation_hash !~ '^[0-9a-f]{64}$'
       OR p_activation_sealed IS NULL OR length(p_activation_sealed) NOT BETWEEN 100 AND 1000
       OR p_activation_sealed !~ '^[A-Za-z0-9+/]+={0,2}$'
       OR p_activation_days IS NULL OR p_activation_days < 1 OR p_activation_days > 7
       OR p_daily_max IS NULL OR p_daily_max < 1 OR p_daily_max > 10000 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    SELECT * INTO s FROM auth.self_signups ss WHERE ss.token_hash = p_token_hash FOR UPDATE;
    IF NOT FOUND OR s.status NOT IN ('pending', 'to_review') OR s.verified_at IS NOT NULL THEN
      RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, NULL::date, NULL::timestamptz;
      RETURN;
    END IF;

    IF s.expires_at <= now() THEN
      UPDATE auth.self_signups ss SET status = 'expired' WHERE ss.id = s.id;
      RETURN QUERY SELECT 'expired'::text, NULL::uuid, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, NULL::date, NULL::timestamptz;
      RETURN;
    END IF;

    -- Mod-97 failed -> do NOT create company automatically; mark e-mail verified and queue 'self_signup' with review:true.
    IF s.status = 'to_review' THEN
      UPDATE auth.self_signups ss SET verified_at = now() WHERE ss.id = s.id;
      PERFORM app._lifecycle_enqueue(
        NULL,
        NULL,
        'self_signup',
        'self_signup:' || s.id::text,
        jsonb_build_object(
          'request_id', s.id::text,
          'created_at', to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'company', s.company_name,
          'name', s.owner_name,
          'phone', s.owner_phone,
          'email', s.owner_email,
          'city', s.city,
          'trade', s.trade,
          'source', 'self_signup',
          'ice', s.ice,
          'verified', true,
          'review', true
        ),
        s.owner_email,
        s.owner_name,
        s.lang
      );
      -- Public answer stays identical ('verified').
      RETURN QUERY SELECT 'verified'::text, NULL::uuid, NULL::uuid, s.company_name, s.owner_name, s.owner_email, s.lang, NULL::date, NULL::timestamptz;
      RETURN;
    END IF;

    -- Consistent lock order for daily cap + uniqueness re-check.
    PERFORM pg_advisory_xact_lock(hashtext('self_signup:daily'));
    PERFORM pg_advisory_xact_lock(hashtext('self_signup:ice:' || s.ice));
    PERFORM pg_advisory_xact_lock(hashtext('self_signup:email:' || s.owner_email));
    PERFORM pg_advisory_xact_lock(hashtext('self_signup:phone:' || s.owner_phone));

    SELECT count(*)::int INTO v_verified_today
      FROM auth.self_signups ss
     WHERE ss.status = 'verified' AND app._casablanca_day(ss.verified_at) = app._casablanca_day(now());
    IF v_verified_today >= p_daily_max THEN
      RETURN QUERY SELECT 'daily_limit'::text, NULL::uuid, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, NULL::date, NULL::timestamptz;
      RETURN;
    END IF;

    IF EXISTS (SELECT 1 FROM public.company_legal_details cld WHERE cld.ice = s.ice)
       OR EXISTS (SELECT 1 FROM public.demo_requests dr WHERE dr.ice = s.ice AND dr.company_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM auth.self_signups o WHERE o.ice = s.ice AND o.id <> s.id AND o.company_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM auth.credentials c WHERE c.email = s.owner_email)
       OR EXISTS (SELECT 1 FROM auth.credentials c WHERE c.phone_e164 = s.owner_phone) THEN
      RETURN QUERY SELECT 'conflict'::text, NULL::uuid, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, NULL::date, NULL::timestamptz;
      RETURN;
    END IF;

    SELECT * INTO x FROM auth._self_signup_create_company(s, p_activation_hash, p_activation_sealed, p_activation_days);

    -- Queue 'self_signup' alert to N8N_DEMO_LEAD_URL through app._lifecycle_enqueue (once, at verification).
    PERFORM app._lifecycle_enqueue(
      x.company_id,
      x.owner_user_id,
      'self_signup',
      'self_signup:' || s.id::text,
      jsonb_build_object(
        'request_id', s.id::text,
        'created_at', to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'company', s.company_name,
        'name', s.owner_name,
        'phone', s.owner_phone,
        'email', s.owner_email,
        'city', s.city,
        'trade', s.trade,
        'source', 'self_signup',
        'ice', s.ice,
        'verified', true,
        'company_id', x.company_id::text
      )
    );

    RETURN QUERY SELECT 'verified'::text, x.company_id, x.owner_user_id, s.company_name, s.owner_name, s.owner_email, s.lang, x.trial_ends_on, x.activation_expires_at;
  END
  $$;
ALTER FUNCTION auth.verify_self_signup(text, text, text, integer, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.verify_self_signup(text, text, text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.verify_self_signup(text, text, text, integer, integer) TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- 7. Staff read, block, approve & reject (same access rules as demo_requests: lecture / exploitation)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION staff.self_signup_list(p_token_hash text, p_status text DEFAULT NULL, p_page integer DEFAULT 1)
  RETURNS TABLE (
    id uuid, created_at timestamptz, company_name text, ice text, trade text, city text,
    owner_name text, owner_email text, owner_phone text, lang text,
    expires_at timestamptz, status text, verified_at timestamptz,
    company_id uuid, blocked_at timestamptz, blocked_by_name text, blocked_reason text, total bigint
  )
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    pg integer := coalesce(p_page, 1);
  BEGIN
    IF pg < 1 OR pg > 10000
       OR (p_status IS NOT NULL AND p_status NOT IN ('pending', 'to_review', 'verified', 'blocked', 'rejected', 'expired')) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      SELECT s.id, s.created_at, s.company_name, s.ice, s.trade, s.city,
             s.owner_name, s.owner_email, s.owner_phone, s.lang,
             s.expires_at, s.status, s.verified_at,
             s.company_id, s.blocked_at, u.display_name, s.blocked_reason, count(*) OVER ()
        FROM auth.self_signups s
        LEFT JOIN staff.staff_users u ON u.id = s.blocked_by
       WHERE (p_status IS NULL OR s.status = p_status)
       ORDER BY s.created_at DESC, s.id
       LIMIT 50 OFFSET (pg - 1) * 50;
  END
  $$;
ALTER FUNCTION staff.self_signup_list(text, text, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.self_signup_list(text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.self_signup_list(text, text, integer) TO app_staff;

CREATE FUNCTION staff.self_signup_block_once(p_token_hash text, p_event uuid, p_id uuid, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, auth, public, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
    v_reason text := staff._clean_reason(p_reason);
    h text := staff._sha256(jsonb_build_object('id', p_id, 'reason', p_reason)::text);
    r jsonb;
    s auth.self_signups;
  BEGIN
    r := staff._event_begin(p_event, 'self_signup_block', h, v);
    IF r IS NOT NULL THEN
      RETURN r || jsonb_build_object('replay', true);
    END IF;
    IF p_id IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO s FROM auth.self_signups x WHERE x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status NOT IN ('pending', 'to_review') THEN
      RAISE EXCEPTION 'invalid_state';
    END IF;
    UPDATE auth.self_signups x
       SET status = 'blocked', blocked_at = now(), blocked_by = v, blocked_reason = left(v_reason, 300)
     WHERE x.id = p_id;
    PERFORM staff._audit('staff', v, 'self_signup.block', NULL, p_id::text, p_reason,
                         jsonb_build_object('status', s.status),
                         jsonb_build_object('status', 'blocked'), p_event);
    r := jsonb_build_object('id', p_id, 'status', 'blocked');
    PERFORM staff._event_done(p_event, 'self_signup_block', h, v, r);
    RETURN r || jsonb_build_object('replay', false);
  END
  $$;
ALTER FUNCTION staff.self_signup_block_once(text, uuid, uuid, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.self_signup_block_once(text, uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.self_signup_block_once(text, uuid, uuid, text) TO app_staff;

-- Staff approve a 'to_review' sign-up (same access rules as block; runs the normal creation + 1380 activation outbox path).
CREATE FUNCTION staff.approve_signup_once(
  p_token_hash text,
  p_event uuid,
  p_id uuid,
  p_reason text,
  p_activation_hash text,
  p_activation_sealed text,
  p_activation_days integer DEFAULT 7
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, auth, app, public, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
    h text := staff._sha256(jsonb_build_object('id', p_id, 'reason', p_reason, 'days', p_activation_days)::text);
    r jsonb;
    s auth.self_signups;
    x record;
  BEGIN
    r := staff._event_begin(p_event, 'self_signup_approve', h, v);
    IF r IS NOT NULL THEN
      RETURN r || jsonb_build_object('replay', true);
    END IF;
    IF p_id IS NULL
       OR p_activation_hash IS NULL OR p_activation_hash !~ '^[0-9a-f]{64}$'
       OR p_activation_sealed IS NULL OR length(p_activation_sealed) NOT BETWEEN 100 AND 1000
       OR p_activation_sealed !~ '^[A-Za-z0-9+/]+={0,2}$'
       OR p_activation_days IS NULL OR p_activation_days < 1 OR p_activation_days > 7 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO s FROM auth.self_signups ss WHERE ss.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status <> 'to_review' OR s.verified_at IS NULL THEN
      RAISE EXCEPTION 'invalid_state';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('self_signup:ice:' || s.ice));
    PERFORM pg_advisory_xact_lock(hashtext('self_signup:email:' || s.owner_email));
    PERFORM pg_advisory_xact_lock(hashtext('self_signup:phone:' || s.owner_phone));

    IF EXISTS (SELECT 1 FROM public.company_legal_details cld WHERE cld.ice = s.ice)
       OR EXISTS (SELECT 1 FROM public.demo_requests dr WHERE dr.ice = s.ice AND dr.company_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM auth.self_signups o WHERE o.ice = s.ice AND o.id <> s.id AND o.company_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM auth.credentials c WHERE c.email = s.owner_email)
       OR EXISTS (SELECT 1 FROM auth.credentials c WHERE c.phone_e164 = s.owner_phone) THEN
      RAISE EXCEPTION 'already_exists';
    END IF;

    SELECT * INTO x FROM auth._self_signup_create_company(s, p_activation_hash, p_activation_sealed, p_activation_days);

    PERFORM staff._audit('staff', v, 'self_signup.approve', x.company_id, p_id::text, p_reason,
                         jsonb_build_object('status', s.status),
                         jsonb_build_object('status', 'verified', 'companyId', x.company_id, 'ownerUserId', x.owner_user_id),
                         p_event);
    r := jsonb_build_object('id', p_id, 'status', 'verified', 'companyId', x.company_id,
                            'ownerUserId', x.owner_user_id, 'trialEndsOn', x.trial_ends_on);
    PERFORM staff._event_done(p_event, 'self_signup_approve', h, v, r);
    RETURN r || jsonb_build_object('replay', false);
  END
  $$;
ALTER FUNCTION staff.approve_signup_once(text, uuid, uuid, text, text, text, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.approve_signup_once(text, uuid, uuid, text, text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.approve_signup_once(text, uuid, uuid, text, text, text, integer) TO app_staff;

-- Staff reject a 'to_review' (or 'pending') sign-up: owner gets nothing more. Same access rules as block.
CREATE FUNCTION staff.reject_signup_once(p_token_hash text, p_event uuid, p_id uuid, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, auth, public, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
    v_reason text := staff._clean_reason(p_reason);
    h text := staff._sha256(jsonb_build_object('id', p_id, 'reason', p_reason)::text);
    r jsonb;
    s auth.self_signups;
  BEGIN
    r := staff._event_begin(p_event, 'self_signup_reject', h, v);
    IF r IS NOT NULL THEN
      RETURN r || jsonb_build_object('replay', true);
    END IF;
    IF p_id IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO s FROM auth.self_signups ss WHERE ss.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status NOT IN ('pending', 'to_review') THEN
      RAISE EXCEPTION 'invalid_state';
    END IF;
    UPDATE auth.self_signups ss
       SET status = 'rejected', blocked_at = now(), blocked_by = v, blocked_reason = left(v_reason, 300)
     WHERE ss.id = p_id;
    PERFORM staff._audit('staff', v, 'self_signup.reject', NULL, p_id::text, p_reason,
                         jsonb_build_object('status', s.status),
                         jsonb_build_object('status', 'rejected'), p_event);
    r := jsonb_build_object('id', p_id, 'status', 'rejected');
    PERFORM staff._event_done(p_event, 'self_signup_reject', h, v, r);
    RETURN r || jsonb_build_object('replay', false);
  END
  $$;
ALTER FUNCTION staff.reject_signup_once(text, uuid, uuid, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.reject_signup_once(text, uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.reject_signup_once(text, uuid, uuid, text) TO app_staff;

-- ---------------------------------------------------------------------------------------------
-- 8. Purge personal data of sign-ups that never became a company (law 09-08; admin / migration login only):
--    unverified > 7 days, blocked/rejected > 90 days (the 90-day resubmit block ends with it),
--    verified but never decided (to_review) > 30 days. Audit rows hold only the sign-up id and reason.
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.purge_pending_self_signups(p_dry_run boolean DEFAULT true, p_now timestamptz DEFAULT now()) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, auth, public, pg_temp
  AS $$
  DECLARE
    v_cut timestamptz := coalesce(p_now, now()) - interval '7 days';
    v_cut_blocked timestamptz := coalesce(p_now, now()) - interval '90 days';
    v_cut_review timestamptz := coalesce(p_now, now()) - interval '30 days';
    v_n integer;
  BEGIN
    IF coalesce(p_dry_run, true) THEN
      SELECT count(*)::int INTO v_n
        FROM auth.self_signups s
       WHERE (s.status IN ('pending', 'to_review', 'expired') AND s.verified_at IS NULL AND s.created_at < v_cut)
          OR (s.status IN ('blocked', 'rejected') AND s.blocked_at < v_cut_blocked)
          OR (s.status = 'to_review' AND s.verified_at IS NOT NULL AND s.verified_at < v_cut_review);
      RETURN v_n;
    END IF;
    DELETE FROM auth.self_signups s
     WHERE (s.status IN ('pending', 'to_review', 'expired') AND s.verified_at IS NULL AND s.created_at < v_cut)
          OR (s.status IN ('blocked', 'rejected') AND s.blocked_at < v_cut_blocked)
          OR (s.status = 'to_review' AND s.verified_at IS NOT NULL AND s.verified_at < v_cut_review);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN v_n;
  END
  $$;
ALTER FUNCTION app.purge_pending_self_signups(boolean, timestamptz) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.purge_pending_self_signups(boolean, timestamptz) FROM PUBLIC;

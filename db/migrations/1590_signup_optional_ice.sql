-- 1590: Optional ICE at public self-signup (Ali decision #4 / A8).
--
-- Visitors may submit the signup form without an ICE ("Je le donnerai plus tard") and still start their
-- free trial immediately. When an ICE IS provided, the exact same format check (15 digits, not all same),
-- duplicate check, and mod-97 routing ('to_review' on checksum failure) remain active.
-- Official posted invoices continue to require seller ICE via app._missing_mentions('invoice', ...) and
-- company_legal approval (1570_deposit_invoices.sql:1018-1028).
--
-- Safe to run twice (DROP CONSTRAINT IF EXISTS, CREATE OR REPLACE).

ALTER TABLE auth.self_signups ALTER COLUMN ice DROP NOT NULL;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.conname
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = 'auth'
       AND t.relname = 'self_signups'
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) ILIKE '%ice%'
  LOOP
    EXECUTE format('ALTER TABLE auth.self_signups DROP CONSTRAINT %I', r.conname);
  END LOOP;
END
$$;

ALTER TABLE auth.self_signups
  ADD CONSTRAINT self_signups_ice_check CHECK (ice IS NULL OR ice ~ '^[0-9]{15}$');

-- Internal helper renamed from 1480 by 1522; restated with NULL ICE allowed.
CREATE OR REPLACE FUNCTION auth._submit_self_signup_1480(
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
    v_ice text := nullif(btrim(coalesce(p_ice, '')), '');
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
    -- Format check when ICE is provided: 15 digits, not repeated. Failing mod-97 is soft-routed to 'to_review' below.
    IF length(v_company) NOT BETWEEN 2 AND 120 OR v_company ~ '[[:cntrl:]]'
       OR (v_ice IS NOT NULL AND NOT app.is_valid_ice(v_ice))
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
    IF v_ice IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtext('self_signup:ice:' || v_ice));
    END IF;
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

    -- One trial per ICE (only when provided).
    IF v_ice IS NOT NULL AND (
      EXISTS (SELECT 1 FROM public.company_legal_details cld WHERE cld.ice = v_ice)
      OR EXISTS (SELECT 1 FROM public.demo_requests dr WHERE dr.ice = v_ice AND dr.company_id IS NOT NULL)
      OR EXISTS (SELECT 1 FROM auth.self_signups s
                  WHERE s.ice = v_ice
                    AND (s.company_id IS NOT NULL
                         OR (s.status IN ('pending', 'to_review') AND (s.expires_at > now() OR s.verified_at IS NOT NULL))
                         OR (s.status IN ('blocked', 'rejected') AND s.blocked_at > now() - interval '90 days')))
    ) THEN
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

    -- No ICE ("Je le donnerai plus tard") or valid mod-97 -> automatic ('pending'); bad mod-97 -> manual review ('to_review').
    v_status := CASE WHEN v_ice IS NULL OR app._ice_checksum_ok(v_ice) THEN 'pending' ELSE 'to_review' END;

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
ALTER FUNCTION auth._submit_self_signup_1480(text, text, text, text, text, text, text, text, boolean, text, text, integer, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth._submit_self_signup_1480(text, text, text, text, text, text, text, text, boolean, text, text, integer, integer) FROM PUBLIC, app_auth;

-- Restated from 1480_self_signup.sql; only change is guarding advisory lock and duplicate checks when s.ice IS NULL.
CREATE OR REPLACE FUNCTION auth.verify_self_signup(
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
    IF s.ice IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtext('self_signup:ice:' || s.ice));
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('self_signup:email:' || s.owner_email));
    PERFORM pg_advisory_xact_lock(hashtext('self_signup:phone:' || s.owner_phone));

    SELECT count(*)::int INTO v_verified_today
      FROM auth.self_signups ss
     WHERE ss.status = 'verified' AND app._casablanca_day(ss.verified_at) = app._casablanca_day(now());
    IF v_verified_today >= p_daily_max THEN
      RETURN QUERY SELECT 'daily_limit'::text, NULL::uuid, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::text, NULL::date, NULL::timestamptz;
      RETURN;
    END IF;

    IF (s.ice IS NOT NULL AND (
         EXISTS (SELECT 1 FROM public.company_legal_details cld WHERE cld.ice = s.ice)
         OR EXISTS (SELECT 1 FROM public.demo_requests dr WHERE dr.ice = s.ice AND dr.company_id IS NOT NULL)
         OR EXISTS (SELECT 1 FROM auth.self_signups o WHERE o.ice = s.ice AND o.id <> s.id AND o.company_id IS NOT NULL)
       ))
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

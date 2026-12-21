-- 1591: leads of the free guide « Le guide 2027 du dirigeant de PME marocaine » (ad funnel, 2026-12-21).
-- REVIEW STOP: public unauthenticated write, personal data (law 09-08).
--
-- 1. auth.guide_leads: one row per e-mail (lower-cased, unique). We keep our own copy of the list; Brevo holds the
--    double opt-in. No company_id (a lead is not a tenant), no raw IP, no token. Auth-schema rule: owner app_owner,
--    RLS on, NO policy, zero table grants: reached only through the SECURITY DEFINER functions below (app_auth).
--    consent_at = when the unticked-by-default box was ticked on the form (the API refuses a form without it).
--    confirmed_at / unsubscribed_at: left NULL by this migration. Brevo keeps the double opt-in and the
--    unsubscribe state; a later Brevo webhook may fill them. Nothing reads them today.
--    brevo_*: the sync state of the Brevo double opt-in call (POST /v3/contacts/doubleOptinConfirmation sends ONE
--    confirmation e-mail, counted on the free plan's daily quota):
--      brevo_synced_at   Brevo answered 2xx: never called again for this e-mail (no double send).
--      brevo_claimed_at  a sender took the row (route or retry job); another sender waits 15 minutes before retrying.
--      brevo_attempts    calls made; 5 = given up (permanent errors jump straight to 5).
--      brevo_error       a short code only (brevo_400, network, not_configured ...), never a message or an address.
-- 2. auth.submit_guide_lead (app_auth): idempotent upsert by e-mail (same e-mail twice = one row, first answers kept),
--    a daily cap on NEW rows (bots), and an atomic claim for the Brevo call (daily cap on Brevo calls, so the free
--    plan's quota is never exhausted by this form; over the cap the lead waits for the next day's retry job).
-- 3. auth.guide_lead_claim_batch (app_auth): the retry job's claim (same rules, FOR UPDATE SKIP LOCKED).
-- 4. auth.guide_lead_brevo_result (app_auth): records the outcome of one Brevo call.

-- ---------------------------------------------------------------------------------------------
-- 1. Table
-- ---------------------------------------------------------------------------------------------

CREATE TABLE auth.guide_leads (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email            text NOT NULL UNIQUE CHECK (length(email) BETWEEN 6 AND 254
                                               AND email = lower(btrim(email))
                                               AND email ~ '^[^[:space:]@<>(),;:"\\]+@[^[:space:]@<>(),;:"\\]+\.[a-z]{2,}$'),
  first_name       text NOT NULL CHECK (length(first_name) BETWEEN 1 AND 60
                                        AND first_name = btrim(first_name)
                                        AND first_name !~ '[[:cntrl:]]'),
  sector           text NOT NULL CHECK (sector IN ('btp', 'atelier', 'negoce', 'marches', 'autre')),
  language         text NOT NULL CHECK (language IN ('fr', 'ar')),
  source           text CHECK (source IS NULL OR (length(source) BETWEEN 1 AND 60 AND source !~ '[[:cntrl:]]')),
  utm_source       text CHECK (utm_source IS NULL OR (length(utm_source) BETWEEN 1 AND 100 AND utm_source !~ '[[:cntrl:]]')),
  utm_medium       text CHECK (utm_medium IS NULL OR (length(utm_medium) BETWEEN 1 AND 100 AND utm_medium !~ '[[:cntrl:]]')),
  utm_campaign     text CHECK (utm_campaign IS NULL OR (length(utm_campaign) BETWEEN 1 AND 100 AND utm_campaign !~ '[[:cntrl:]]')),
  utm_content      text CHECK (utm_content IS NULL OR (length(utm_content) BETWEEN 1 AND 100 AND utm_content !~ '[[:cntrl:]]')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  consent_at       timestamptz NOT NULL DEFAULT now(),
  confirmed_at     timestamptz,
  unsubscribed_at  timestamptz,
  brevo_synced_at  timestamptz,
  brevo_claimed_at timestamptz,
  brevo_attempts   integer NOT NULL DEFAULT 0 CHECK (brevo_attempts BETWEEN 0 AND 5),
  brevo_error      text CHECK (brevo_error IS NULL OR brevo_error ~ '^[a-z0-9_]{1,40}$'),
  CHECK (brevo_synced_at IS NULL OR brevo_error IS NULL)
);

CREATE INDEX guide_leads_created_idx ON auth.guide_leads (created_at DESC);
CREATE INDEX guide_leads_claimed_idx ON auth.guide_leads (brevo_claimed_at DESC);
CREATE INDEX guide_leads_pending_idx ON auth.guide_leads (created_at) WHERE brevo_synced_at IS NULL;

ALTER TABLE auth.guide_leads OWNER TO app_owner;
REVOKE ALL ON TABLE auth.guide_leads FROM PUBLIC, app_user, app_auth, app_staff, app_mailer;
ALTER TABLE auth.guide_leads ENABLE ROW LEVEL SECURITY;
-- Auth-schema rule: RLS on, NO policy, owned by app_owner; reached only through SECURITY DEFINER functions.

-- ---------------------------------------------------------------------------------------------
-- 2. Submit (idempotent upsert + claim of the Brevo call)
-- ---------------------------------------------------------------------------------------------

-- An optional short text: NULL when empty after trim; refused (invalid_input) when too long or with control characters.
CREATE FUNCTION auth._guide_lead_opt(p_value text, p_max integer) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
  DECLARE v text := nullif(btrim(coalesce(p_value, '')), '');
  BEGIN
    IF v IS NOT NULL AND (length(v) > p_max OR v ~ '[[:cntrl:]]') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN v;
  END
  $$;
ALTER FUNCTION auth._guide_lead_opt(text, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth._guide_lead_opt(text, integer) FROM PUBLIC;

-- Claims the row for ONE Brevo call when allowed: not synced, not given up, not unsubscribed, no live claim
-- (15 minutes), and under the daily cap of Brevo calls (Casablanca day). Caller holds the daily advisory lock.
CREATE FUNCTION auth._guide_lead_try_claim(p_id uuid, p_brevo_daily_max integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  DECLARE
    v_today integer;
    v_id uuid;
  BEGIN
    SELECT count(*)::int INTO v_today
      FROM auth.guide_leads g
     WHERE g.brevo_claimed_at IS NOT NULL
       AND app._casablanca_day(g.brevo_claimed_at) = app._casablanca_day(now());
    IF v_today >= p_brevo_daily_max THEN
      RETURN false;
    END IF;
    UPDATE auth.guide_leads g
       SET brevo_claimed_at = now(), brevo_attempts = g.brevo_attempts + 1
     WHERE g.id = p_id
       AND g.brevo_synced_at IS NULL
       AND g.unsubscribed_at IS NULL
       AND g.brevo_attempts < 5
       AND (g.brevo_claimed_at IS NULL OR g.brevo_claimed_at < now() - interval '15 minutes')
    RETURNING g.id INTO v_id;
    RETURN v_id IS NOT NULL;
  END
  $$;
ALTER FUNCTION auth._guide_lead_try_claim(uuid, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth._guide_lead_try_claim(uuid, integer) FROM PUBLIC;

-- outcome: 'new' | 'existing' | 'daily_limit' (too many NEW rows today: nothing stored).
-- claimed: true = the caller must make the Brevo call now, then report it with auth.guide_lead_brevo_result.
-- p_brevo_ready false (Brevo not configured on this server) = never claims; a new row gets brevo_error 'not_configured'
-- and waits for the retry job.
CREATE FUNCTION auth.submit_guide_lead(
  p_email           text,
  p_first_name      text,
  p_sector          text,
  p_language        text,
  p_source          text,
  p_utm_source      text,
  p_utm_medium      text,
  p_utm_campaign    text,
  p_utm_content     text,
  p_brevo_ready     boolean,
  p_brevo_daily_max integer,
  p_new_daily_max   integer
) RETURNS TABLE (outcome text, lead_id uuid, claimed boolean, email text, first_name text, sector text, language text, source text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_email   text := lower(btrim(coalesce(p_email, '')));
    v_name    text := btrim(coalesce(p_first_name, ''));
    v_id      uuid;
    v_new     boolean := false;
    v_today   integer;
    v_claimed boolean := false;
    v_row     auth.guide_leads;
  BEGIN
    IF length(v_email) NOT BETWEEN 6 AND 254
       OR v_email !~ '^[^[:space:]@<>(),;:"\\]+@[^[:space:]@<>(),;:"\\]+\.[a-z]{2,}$'
       OR length(v_name) NOT BETWEEN 1 AND 60 OR v_name ~ '[[:cntrl:]]'
       OR coalesce(p_sector, '') NOT IN ('btp', 'atelier', 'negoce', 'marches', 'autre')
       OR coalesce(p_language, '') NOT IN ('fr', 'ar')
       OR p_brevo_ready IS NULL
       OR coalesce(p_brevo_daily_max, 0) < 0 OR coalesce(p_new_daily_max, 0) < 1 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    -- One lock for the daily counters (new rows and Brevo calls), then one per e-mail.
    PERFORM pg_advisory_xact_lock(hashtext('guide_leads:daily'));
    PERFORM pg_advisory_xact_lock(hashtext('guide_leads:email:' || v_email));

    SELECT g.id INTO v_id FROM auth.guide_leads g WHERE g.email = v_email;
    IF v_id IS NULL THEN
      SELECT count(*)::int INTO v_today
        FROM auth.guide_leads g
       WHERE app._casablanca_day(g.created_at) = app._casablanca_day(now());
      IF v_today >= p_new_daily_max THEN
        RETURN QUERY SELECT 'daily_limit'::text, NULL::uuid, false, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text;
        RETURN;
      END IF;
      INSERT INTO auth.guide_leads AS g (email, first_name, sector, language, source,
                                         utm_source, utm_medium, utm_campaign, utm_content, brevo_error)
      VALUES (v_email, v_name, p_sector, p_language,
              auth._guide_lead_opt(p_source, 60),
              auth._guide_lead_opt(p_utm_source, 100), auth._guide_lead_opt(p_utm_medium, 100),
              auth._guide_lead_opt(p_utm_campaign, 100), auth._guide_lead_opt(p_utm_content, 100),
              CASE WHEN p_brevo_ready THEN NULL ELSE 'not_configured' END)
      ON CONFLICT ON CONSTRAINT guide_leads_email_key DO NOTHING
      RETURNING g.id INTO v_id;
      v_new := v_id IS NOT NULL;
      IF v_id IS NULL THEN
        SELECT g.id INTO v_id FROM auth.guide_leads g WHERE g.email = v_email;
      END IF;
    END IF;
    -- An existing e-mail keeps its first answers (a stranger cannot rewrite someone's name or sector).

    IF p_brevo_ready THEN
      v_claimed := auth._guide_lead_try_claim(v_id, p_brevo_daily_max);
    END IF;

    SELECT * INTO v_row FROM auth.guide_leads g WHERE g.id = v_id;
    RETURN QUERY SELECT CASE WHEN v_new THEN 'new' ELSE 'existing' END, v_id, v_claimed,
                        v_row.email, v_row.first_name, v_row.sector, v_row.language, v_row.source;
  END
  $$;
ALTER FUNCTION auth.submit_guide_lead(text, text, text, text, text, text, text, text, text, boolean, integer, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.submit_guide_lead(text, text, text, text, text, text, text, text, text, boolean, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.submit_guide_lead(text, text, text, text, text, text, text, text, text, boolean, integer, integer) TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- 3. Retry job: claim a batch (oldest first) under the same rules
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION auth.guide_lead_claim_batch(p_limit integer, p_brevo_daily_max integer)
  RETURNS TABLE (lead_id uuid, email text, first_name text, sector text, language text, source text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r record;
    v_n integer := 0;
  BEGIN
    IF coalesce(p_limit, 0) NOT BETWEEN 1 AND 500 OR coalesce(p_brevo_daily_max, -1) < 0 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('guide_leads:daily'));
    FOR r IN
      SELECT g.id FROM auth.guide_leads g
       WHERE g.brevo_synced_at IS NULL
         AND g.unsubscribed_at IS NULL
         AND g.brevo_attempts < 5
         AND (g.brevo_claimed_at IS NULL OR g.brevo_claimed_at < now() - interval '15 minutes')
       ORDER BY g.created_at
       LIMIT p_limit
       FOR UPDATE SKIP LOCKED
    LOOP
      EXIT WHEN NOT auth._guide_lead_try_claim(r.id, p_brevo_daily_max);
      v_n := v_n + 1;
      RETURN QUERY SELECT g.id, g.email, g.first_name, g.sector, g.language, g.source FROM auth.guide_leads g WHERE g.id = r.id;
    END LOOP;
  END
  $$;
ALTER FUNCTION auth.guide_lead_claim_batch(integer, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.guide_lead_claim_batch(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.guide_lead_claim_batch(integer, integer) TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- 4. Outcome of one Brevo call
-- ---------------------------------------------------------------------------------------------

-- p_ok: Brevo answered 2xx -> synced (final). Else p_error (a code) is kept; p_retry false = permanent (given up).
-- Only a CLAIMED, not yet synced row changes (a late or repeated report is a no-op: replay-safe).
CREATE FUNCTION auth.guide_lead_brevo_result(p_id uuid, p_ok boolean, p_error text, p_retry boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  DECLARE v_id uuid;
  BEGIN
    IF p_id IS NULL OR p_ok IS NULL OR (NOT p_ok AND (p_error IS NULL OR p_error !~ '^[a-z0-9_]{1,40}$' OR p_retry IS NULL)) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE auth.guide_leads g
       SET brevo_synced_at = CASE WHEN p_ok THEN now() ELSE NULL END,
           brevo_error     = CASE WHEN p_ok THEN NULL ELSE p_error END,
           brevo_attempts  = CASE WHEN p_ok OR p_retry THEN g.brevo_attempts ELSE 5 END
     WHERE g.id = p_id AND g.brevo_synced_at IS NULL AND g.brevo_claimed_at IS NOT NULL
    RETURNING g.id INTO v_id;
    RETURN v_id IS NOT NULL;
  END
  $$;
ALTER FUNCTION auth.guide_lead_brevo_result(uuid, boolean, text, boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.guide_lead_brevo_result(uuid, boolean, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.guide_lead_brevo_result(uuid, boolean, text, boolean) TO app_auth;

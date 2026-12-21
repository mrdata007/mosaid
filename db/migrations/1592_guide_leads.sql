-- 1592: leads of the free guide « Le guide 2027 du dirigeant de PME marocaine » (ad funnel, 2026-12-21).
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
--      brevo_synced_at    Brevo answered 2xx: never called again for this e-mail (no double send).
--      brevo_claimed_at   a sender took the row (route or retry job): a lease of 15 minutes against a second sender.
--      brevo_next_at      after a failure that may pass (Brevo down, 429, network): not before this time. Growing
--                         delays 15 min, 1 h, 3 h, 6 h, 12 h, 24 h, 24 h, 24 h (9 calls over about 4 days).
--      brevo_attempts     calls made.
--      brevo_given_up_at  9 calls failed, or Brevo refused for good (4xx): left alone until `guide-leads-requeue`.
--      brevo_error        a short code only (brevo_400, network, not_configured ...), never a message or an address.
--    auth.guide_brevo_calls: Brevo calls per day (Casablanca day), counted at each claim (retries included), so the
--    daily cap GUIDE_BREVO_DAILY_MAX is the real number of confirmation e-mails asked from Brevo that day.
-- 2. auth.submit_guide_lead (app_auth): idempotent upsert by e-mail (same e-mail twice = one row, first answers kept)
--    and an atomic claim for the Brevo call under the daily cap. Every accepted form is stored (no cap on rows: the
--    Brevo cap protects the quota); new_today lets the API alert Ali on an unusual day.
-- 3. auth.guide_lead_claim_batch (app_auth): the retry job's claim, NEWEST first (a burst of junk yesterday cannot
--    starve the people who just signed up; old rows are served when the day's cap leaves room).
-- 4. auth.guide_lead_brevo_result (app_auth): records the outcome of one Brevo call (synced / retry later / given up).
-- 5. Ops (app_auth, through the CLI): auth.guide_lead_status (counts only), auth.guide_lead_requeue (re-arms the
--    given-up rows), auth.guide_brevo_cap_alert_once (true once a day when the cap is reached), and
--    auth.guide_leads_purge: retention, rows older than 24 months are deleted (run by every guide-leads-sync).

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE auth.guide_leads (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email             text NOT NULL UNIQUE CHECK (length(email) BETWEEN 6 AND 254
                                                AND email = lower(btrim(email))
                                                AND email ~ '^[^[:space:]@<>(),;:"\\]+@[^[:space:]@<>(),;:"\\]+\.[a-z]{2,}$'),
  first_name        text NOT NULL CHECK (length(first_name) BETWEEN 1 AND 40
                                         AND first_name = btrim(first_name)
                                         AND first_name !~ '[[:cntrl:][:digit:].:/@<>{}]'),
  sector            text NOT NULL CHECK (sector IN ('btp', 'atelier', 'negoce', 'marches', 'autre')),
  language          text NOT NULL CHECK (language IN ('fr', 'ar')),
  source            text CHECK (source IS NULL OR (length(source) BETWEEN 1 AND 60 AND source !~ '[[:cntrl:]]')),
  utm_source        text CHECK (utm_source IS NULL OR (length(utm_source) BETWEEN 1 AND 100 AND utm_source !~ '[[:cntrl:]]')),
  utm_medium        text CHECK (utm_medium IS NULL OR (length(utm_medium) BETWEEN 1 AND 100 AND utm_medium !~ '[[:cntrl:]]')),
  utm_campaign      text CHECK (utm_campaign IS NULL OR (length(utm_campaign) BETWEEN 1 AND 100 AND utm_campaign !~ '[[:cntrl:]]')),
  utm_content       text CHECK (utm_content IS NULL OR (length(utm_content) BETWEEN 1 AND 100 AND utm_content !~ '[[:cntrl:]]')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  consent_at        timestamptz NOT NULL DEFAULT now(),
  confirmed_at      timestamptz,
  unsubscribed_at   timestamptz,
  brevo_synced_at   timestamptz,
  brevo_claimed_at  timestamptz,
  brevo_next_at     timestamptz,
  brevo_attempts    integer NOT NULL DEFAULT 0 CHECK (brevo_attempts BETWEEN 0 AND 50),
  brevo_given_up_at timestamptz,
  brevo_error       text CHECK (brevo_error IS NULL OR brevo_error ~ '^[a-z0-9_]{1,40}$'),
  CHECK (brevo_synced_at IS NULL OR (brevo_error IS NULL AND brevo_given_up_at IS NULL))
);

CREATE INDEX guide_leads_created_idx ON auth.guide_leads (created_at DESC);
CREATE INDEX guide_leads_waiting_idx ON auth.guide_leads (created_at DESC)
  WHERE brevo_synced_at IS NULL AND brevo_given_up_at IS NULL;

ALTER TABLE auth.guide_leads OWNER TO app_owner;
REVOKE ALL ON TABLE auth.guide_leads FROM PUBLIC, app_user, app_auth, app_staff, app_mailer;
ALTER TABLE auth.guide_leads ENABLE ROW LEVEL SECURITY;
-- Auth-schema rule: RLS on, NO policy, owned by app_owner; reached only through SECURITY DEFINER functions.

CREATE TABLE auth.guide_brevo_calls (
  day         date PRIMARY KEY,
  calls       integer NOT NULL DEFAULT 0 CHECK (calls >= 0),
  cap_alerted boolean NOT NULL DEFAULT false
);
ALTER TABLE auth.guide_brevo_calls OWNER TO app_owner;
REVOKE ALL ON TABLE auth.guide_brevo_calls FROM PUBLIC, app_user, app_auth, app_staff, app_mailer;
ALTER TABLE auth.guide_brevo_calls ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------------------------
-- 2. Helpers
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

-- Wait after the n-th failed call (that may pass): 15 min, 1 h, 3 h, 6 h, 12 h, then 24 h. NULL = give up (9 calls made).
CREATE FUNCTION auth._guide_lead_delay(p_attempts integer) RETURNS interval
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
    SELECT CASE
      WHEN p_attempts >= 9 THEN NULL
      WHEN p_attempts <= 1 THEN interval '15 minutes'
      WHEN p_attempts = 2 THEN interval '1 hour'
      WHEN p_attempts = 3 THEN interval '3 hours'
      WHEN p_attempts = 4 THEN interval '6 hours'
      WHEN p_attempts = 5 THEN interval '12 hours'
      ELSE interval '24 hours'
    END
  $$;
ALTER FUNCTION auth._guide_lead_delay(integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth._guide_lead_delay(integer) FROM PUBLIC;

-- Claims the row for ONE Brevo call when allowed: not synced, not given up, not unsubscribed, past its retry time, no
-- live lease (15 minutes), and under the daily cap of Brevo calls (each claim = one call, counted at once).
-- 'claimed' | 'cap' (the row could go but the day is full) | 'no'. Caller holds the daily advisory lock.
CREATE FUNCTION auth._guide_lead_try_claim(p_id uuid, p_brevo_daily_max integer) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  DECLARE
    v_ok    boolean;
    v_day   date := app._casablanca_day(now());
    v_calls integer;
  BEGIN
    SELECT true INTO v_ok
      FROM auth.guide_leads g
     WHERE g.id = p_id
       AND g.brevo_synced_at IS NULL
       AND g.brevo_given_up_at IS NULL
       AND g.unsubscribed_at IS NULL
       AND (g.brevo_next_at IS NULL OR g.brevo_next_at <= now())
       AND (g.brevo_claimed_at IS NULL OR g.brevo_claimed_at < now() - interval '15 minutes')
     FOR UPDATE;
    IF v_ok IS NULL THEN
      RETURN 'no';
    END IF;
    SELECT c.calls INTO v_calls FROM auth.guide_brevo_calls c WHERE c.day = v_day;
    IF coalesce(v_calls, 0) >= p_brevo_daily_max THEN
      RETURN 'cap';
    END IF;
    INSERT INTO auth.guide_brevo_calls AS c (day, calls) VALUES (v_day, 1)
      ON CONFLICT (day) DO UPDATE SET calls = c.calls + 1;
    UPDATE auth.guide_leads g
       SET brevo_claimed_at = now(), brevo_attempts = g.brevo_attempts + 1
     WHERE g.id = p_id;
    RETURN 'claimed';
  END
  $$;
ALTER FUNCTION auth._guide_lead_try_claim(uuid, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth._guide_lead_try_claim(uuid, integer) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 3. Submit (idempotent upsert + claim of the Brevo call)
-- ---------------------------------------------------------------------------------------------

-- outcome: 'new' | 'existing'. claimed: true = the caller must make the Brevo call now, then report it with
-- auth.guide_lead_brevo_result. cap_hit: the row waits because today's Brevo cap is reached. new_today: rows created
-- today (for an alert on an unusual day). p_brevo_ready false (Brevo not configured on this server) = never claims;
-- a new row gets brevo_error 'not_configured' and waits for the retry job.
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
  p_brevo_daily_max integer
) RETURNS TABLE (outcome text, lead_id uuid, claimed boolean, cap_hit boolean, new_today integer,
                 email text, first_name text, sector text, language text, source text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_email   text := lower(btrim(coalesce(p_email, '')));
    v_name    text := btrim(coalesce(p_first_name, ''));
    v_id      uuid;
    v_new     boolean := false;
    v_claim   text := 'no';
    v_today   integer;
    v_row     auth.guide_leads;
  BEGIN
    IF length(v_email) NOT BETWEEN 6 AND 254
       OR v_email !~ '^[^[:space:]@<>(),;:"\\]+@[^[:space:]@<>(),;:"\\]+\.[a-z]{2,}$'
       OR length(v_name) NOT BETWEEN 1 AND 40 OR v_name ~ '[[:cntrl:][:digit:].:/@<>{}]'
       OR coalesce(p_sector, '') NOT IN ('btp', 'atelier', 'negoce', 'marches', 'autre')
       OR coalesce(p_language, '') NOT IN ('fr', 'ar')
       OR p_brevo_ready IS NULL
       OR coalesce(p_brevo_daily_max, -1) < 0 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    -- One lock for the daily counter, then one per e-mail.
    PERFORM pg_advisory_xact_lock(hashtext('guide_leads:daily'));
    PERFORM pg_advisory_xact_lock(hashtext('guide_leads:email:' || v_email));

    SELECT g.id INTO v_id FROM auth.guide_leads g WHERE g.email = v_email;
    IF v_id IS NULL THEN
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
      v_claim := auth._guide_lead_try_claim(v_id, p_brevo_daily_max);
    END IF;

    SELECT count(*)::int INTO v_today
      FROM auth.guide_leads g
     WHERE app._casablanca_day(g.created_at) = app._casablanca_day(now());

    SELECT * INTO v_row FROM auth.guide_leads g WHERE g.id = v_id;
    RETURN QUERY SELECT CASE WHEN v_new THEN 'new' ELSE 'existing' END, v_id, v_claim = 'claimed', v_claim = 'cap', v_today,
                        v_row.email, v_row.first_name, v_row.sector, v_row.language, v_row.source;
  END
  $$;
ALTER FUNCTION auth.submit_guide_lead(text, text, text, text, text, text, text, text, text, boolean, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.submit_guide_lead(text, text, text, text, text, text, text, text, text, boolean, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.submit_guide_lead(text, text, text, text, text, text, text, text, text, boolean, integer) TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- 4. Retry job: claim a batch (newest first) under the same rules
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION auth.guide_lead_claim_batch(p_limit integer, p_brevo_daily_max integer)
  RETURNS TABLE (lead_id uuid, email text, first_name text, sector text, language text, source text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r record;
    v_claim text;
  BEGIN
    IF coalesce(p_limit, 0) NOT BETWEEN 1 AND 500 OR coalesce(p_brevo_daily_max, -1) < 0 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('guide_leads:daily'));
    FOR r IN
      SELECT g.id FROM auth.guide_leads g
       WHERE g.brevo_synced_at IS NULL
         AND g.brevo_given_up_at IS NULL
         AND g.unsubscribed_at IS NULL
         AND (g.brevo_next_at IS NULL OR g.brevo_next_at <= now())
         AND (g.brevo_claimed_at IS NULL OR g.brevo_claimed_at < now() - interval '15 minutes')
       ORDER BY g.created_at DESC
       LIMIT p_limit
       FOR UPDATE SKIP LOCKED
    LOOP
      v_claim := auth._guide_lead_try_claim(r.id, p_brevo_daily_max);
      EXIT WHEN v_claim = 'cap';
      CONTINUE WHEN v_claim <> 'claimed';
      RETURN QUERY SELECT g.id, g.email, g.first_name, g.sector, g.language, g.source FROM auth.guide_leads g WHERE g.id = r.id;
    END LOOP;
  END
  $$;
ALTER FUNCTION auth.guide_lead_claim_batch(integer, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.guide_lead_claim_batch(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.guide_lead_claim_batch(integer, integer) TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- 5. Outcome of one Brevo call
-- ---------------------------------------------------------------------------------------------

-- p_ok: Brevo answered 2xx -> 'synced' (final). Else p_error (a code) is kept; p_retry true -> 'retry' (next try after
-- the growing delay) or 'given_up' after 9 calls; p_retry false (Brevo refused for good) -> 'given_up'.
-- Only a CLAIMED, not yet synced, not given-up row changes; anything else -> 'noop' (a late or repeated report).
CREATE FUNCTION auth.guide_lead_brevo_result(p_id uuid, p_ok boolean, p_error text, p_retry boolean) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  DECLARE
    v_attempts integer;
    v_delay    interval;
  BEGIN
    IF p_id IS NULL OR p_ok IS NULL OR (NOT p_ok AND (p_error IS NULL OR p_error !~ '^[a-z0-9_]{1,40}$' OR p_retry IS NULL)) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT g.brevo_attempts INTO v_attempts
      FROM auth.guide_leads g
     WHERE g.id = p_id AND g.brevo_synced_at IS NULL AND g.brevo_given_up_at IS NULL AND g.brevo_claimed_at IS NOT NULL
     FOR UPDATE;
    IF v_attempts IS NULL THEN
      RETURN 'noop';
    END IF;
    IF p_ok THEN
      UPDATE auth.guide_leads g SET brevo_synced_at = now(), brevo_error = NULL, brevo_next_at = NULL WHERE g.id = p_id;
      RETURN 'synced';
    END IF;
    v_delay := CASE WHEN p_retry THEN auth._guide_lead_delay(v_attempts) ELSE NULL END;
    IF v_delay IS NULL THEN
      UPDATE auth.guide_leads g SET brevo_error = p_error, brevo_next_at = NULL, brevo_given_up_at = now() WHERE g.id = p_id;
      RETURN 'given_up';
    END IF;
    UPDATE auth.guide_leads g SET brevo_error = p_error, brevo_next_at = now() + v_delay WHERE g.id = p_id;
    RETURN 'retry';
  END
  $$;
ALTER FUNCTION auth.guide_lead_brevo_result(uuid, boolean, text, boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.guide_lead_brevo_result(uuid, boolean, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.guide_lead_brevo_result(uuid, boolean, text, boolean) TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- 6. Ops: counts, re-arm, daily cap alert, retention
-- ---------------------------------------------------------------------------------------------

-- Counts only (no address, no name).
CREATE FUNCTION auth.guide_lead_status()
  RETURNS TABLE (total integer, synced integer, waiting integer, given_up integer, calls_today integer)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
    SELECT count(*)::int,
           count(*) FILTER (WHERE g.brevo_synced_at IS NOT NULL)::int,
           count(*) FILTER (WHERE g.brevo_synced_at IS NULL AND g.brevo_given_up_at IS NULL AND g.unsubscribed_at IS NULL)::int,
           count(*) FILTER (WHERE g.brevo_given_up_at IS NOT NULL)::int,
           coalesce((SELECT c.calls FROM auth.guide_brevo_calls c WHERE c.day = app._casablanca_day(now())), 0)
      FROM auth.guide_leads g
  $$;
ALTER FUNCTION auth.guide_lead_status() OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.guide_lead_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.guide_lead_status() TO app_auth;

-- Re-arms every given-up row (not synced, not unsubscribed): the next sync run tries it again from the start.
CREATE FUNCTION auth.guide_lead_requeue() RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  DECLARE v_n integer;
  BEGIN
    UPDATE auth.guide_leads g
       SET brevo_given_up_at = NULL, brevo_attempts = 0, brevo_next_at = NULL, brevo_claimed_at = NULL
     WHERE g.brevo_given_up_at IS NOT NULL AND g.brevo_synced_at IS NULL AND g.unsubscribed_at IS NULL;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN v_n;
  END
  $$;
ALTER FUNCTION auth.guide_lead_requeue() OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.guide_lead_requeue() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.guide_lead_requeue() TO app_auth;

-- True ONCE per day, when today's Brevo calls reached p_brevo_daily_max (the caller then sends one alert).
CREATE FUNCTION auth.guide_brevo_cap_alert_once(p_brevo_daily_max integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  DECLARE v_day date := app._casablanca_day(now());
  BEGIN
    IF coalesce(p_brevo_daily_max, -1) < 0 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    INSERT INTO auth.guide_brevo_calls (day) VALUES (v_day) ON CONFLICT (day) DO NOTHING;
    UPDATE auth.guide_brevo_calls c SET cap_alerted = true
     WHERE c.day = v_day AND NOT c.cap_alerted AND c.calls >= p_brevo_daily_max;
    RETURN FOUND;
  END
  $$;
ALTER FUNCTION auth.guide_brevo_cap_alert_once(integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.guide_brevo_cap_alert_once(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.guide_brevo_cap_alert_once(integer) TO app_auth;

-- Retention: leads created more than p_months ago (24 by default, at least 1) are deleted; day counters older than
-- 90 days too. p_dry_run = count only. Returns the number of leads (to be) deleted.
CREATE FUNCTION auth.guide_leads_purge(p_months integer, p_dry_run boolean) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  DECLARE v_n integer;
  BEGIN
    IF coalesce(p_months, 0) < 1 OR p_dry_run IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_dry_run THEN
      SELECT count(*)::int INTO v_n FROM auth.guide_leads g WHERE g.created_at < now() - make_interval(months => p_months);
      RETURN v_n;
    END IF;
    DELETE FROM auth.guide_leads g WHERE g.created_at < now() - make_interval(months => p_months);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    DELETE FROM auth.guide_brevo_calls c WHERE c.day < app._casablanca_day(now()) - 90;
    RETURN v_n;
  END
  $$;
ALTER FUNCTION auth.guide_leads_purge(integer, boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.guide_leads_purge(integer, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.guide_leads_purge(integer, boolean) TO app_auth;

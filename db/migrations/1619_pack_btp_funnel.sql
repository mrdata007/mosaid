-- 1619: BTP & Marchés publics ad funnel — multi-offer guide_leads ('guide-2027' | 'pack-btp'),
--       first-party UTM / source attribution on auth.self_signups, and a zero-PII funnel summary RPC.
-- REVIEW STOP: public unauthenticated writes, personal data (law 09-08). Safe to run twice.
--
-- 1. auth.guide_leads: add `offer` ('guide-2027' default for existing rows, 'pack-btp' for the new
--    Excel & tools pack funnel) and replace UNIQUE (email) with UNIQUE (email, offer) so a visitor
--    who already downloaded Guide 2027 can also request the Pack BTP. Shared auth.guide_brevo_calls
--    keeps the single Brevo Free daily cap (GUIDE_BREVO_DAILY_MAX) across every offer.
-- 2. auth.submit_guide_lead_offer (12 args, app_auth): multi-offer submit + claim. Existing 11-arg
--    auth.submit_guide_lead delegates to it with 'guide-2027' (100% backward compatible).
-- 3. auth.guide_lead_claim_batch_offers (3 args, app_auth): claims waiting leads only for the offers
--    currently configured with Brevo on this server, newest first. Existing 2-arg claim_batch kept.
-- 4. auth.self_signups: add optional nullable attribution columns (source, utm_source, utm_medium,
--    utm_campaign, utm_content) + auth.submit_self_signup_attributed (23 args, app_auth). Existing
--    18-arg auth.submit_self_signup_plan is untouched.
-- 5. auth.funnel_attribution_summary (app_auth): counts-only aggregate report by offer/plan and UTM
--    (zero PII — no email, name, phone, company name, or IP).

-- ---------------------------------------------------------------------------------------------
-- 1. Multi-offer guide_leads
-- ---------------------------------------------------------------------------------------------

ALTER TABLE auth.guide_leads ADD COLUMN IF NOT EXISTS offer text NOT NULL DEFAULT 'guide-2027';
ALTER TABLE auth.guide_leads DROP CONSTRAINT IF EXISTS guide_leads_offer_check;
ALTER TABLE auth.guide_leads ADD CONSTRAINT guide_leads_offer_check CHECK (offer IN ('guide-2027', 'pack-btp'));

ALTER TABLE auth.guide_leads DROP CONSTRAINT IF EXISTS guide_leads_email_key;
ALTER TABLE auth.guide_leads DROP CONSTRAINT IF EXISTS guide_leads_email_offer_key;
ALTER TABLE auth.guide_leads ADD CONSTRAINT guide_leads_email_offer_key UNIQUE (email, offer);

-- ---------------------------------------------------------------------------------------------
-- 2. Multi-offer submit + backward-compatible 11-arg wrapper
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION auth.submit_guide_lead_offer(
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
  p_offer           text
) RETURNS TABLE (outcome text, lead_id uuid, claimed boolean, cap_hit boolean, new_today integer,
                 offer text, email text, first_name text, sector text, language text, source text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_email   text := lower(btrim(coalesce(p_email, '')));
    v_name    text := btrim(coalesce(p_first_name, ''));
    v_offer   text := btrim(coalesce(p_offer, ''));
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
       OR v_offer NOT IN ('guide-2027', 'pack-btp')
       OR p_brevo_ready IS NULL
       OR coalesce(p_brevo_daily_max, -1) < 0 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    -- One lock for the daily counter, then one per (e-mail, offer).
    PERFORM pg_advisory_xact_lock(hashtext('guide_leads:daily'));
    PERFORM pg_advisory_xact_lock(hashtext('guide_leads:email:' || v_email || ':' || v_offer));

    SELECT g.id INTO v_id FROM auth.guide_leads g WHERE g.email = v_email AND g.offer = v_offer;
    IF v_id IS NULL THEN
      INSERT INTO auth.guide_leads AS g (offer, email, first_name, sector, language, source,
                                         utm_source, utm_medium, utm_campaign, utm_content, brevo_error)
      VALUES (v_offer, v_email, v_name, p_sector, p_language,
              auth._guide_lead_opt(p_source, 60),
              auth._guide_lead_opt(p_utm_source, 100), auth._guide_lead_opt(p_utm_medium, 100),
              auth._guide_lead_opt(p_utm_campaign, 100), auth._guide_lead_opt(p_utm_content, 100),
              CASE WHEN p_brevo_ready THEN NULL ELSE 'not_configured' END)
      ON CONFLICT ON CONSTRAINT guide_leads_email_offer_key DO NOTHING
      RETURNING g.id INTO v_id;
      v_new := v_id IS NOT NULL;
      IF v_id IS NULL THEN
        SELECT g.id INTO v_id FROM auth.guide_leads g WHERE g.email = v_email AND g.offer = v_offer;
      END IF;
    END IF;
    -- An existing (e-mail, offer) keeps its first answers (a stranger cannot rewrite someone's name or sector).

    IF p_brevo_ready THEN
      v_claim := auth._guide_lead_try_claim(v_id, p_brevo_daily_max);
    END IF;

    SELECT count(*)::int INTO v_today
      FROM auth.guide_leads g
     WHERE app._casablanca_day(g.created_at) = app._casablanca_day(now());

    SELECT * INTO v_row FROM auth.guide_leads g WHERE g.id = v_id;
    RETURN QUERY SELECT CASE WHEN v_new THEN 'new' ELSE 'existing' END, v_id, v_claim = 'claimed', v_claim = 'cap', v_today,
                        v_row.offer, v_row.email, v_row.first_name, v_row.sector, v_row.language, v_row.source;
  END
  $$;
ALTER FUNCTION auth.submit_guide_lead_offer(text, text, text, text, text, text, text, text, text, boolean, integer, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.submit_guide_lead_offer(text, text, text, text, text, text, text, text, text, boolean, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.submit_guide_lead_offer(text, text, text, text, text, text, text, text, text, boolean, integer, text) TO app_auth;

-- Keep the original 11-arg function pointing to 'guide-2027' (uses the new unique constraint cleanly).
CREATE OR REPLACE FUNCTION auth.submit_guide_lead(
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
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
    SELECT outcome, lead_id, claimed, cap_hit, new_today, email, first_name, sector, language, source
      FROM auth.submit_guide_lead_offer(
        p_email, p_first_name, p_sector, p_language, p_source,
        p_utm_source, p_utm_medium, p_utm_campaign, p_utm_content,
        p_brevo_ready, p_brevo_daily_max, 'guide-2027'
      )
  $$;
ALTER FUNCTION auth.submit_guide_lead(text, text, text, text, text, text, text, text, text, boolean, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.submit_guide_lead(text, text, text, text, text, text, text, text, text, boolean, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.submit_guide_lead(text, text, text, text, text, text, text, text, text, boolean, integer) TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- 3. Multi-offer retry batch claim
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION auth.guide_lead_claim_batch_offers(
  p_limit           integer,
  p_brevo_daily_max integer,
  p_offers          text[]
) RETURNS TABLE (lead_id uuid, offer text, email text, first_name text, sector text, language text, source text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r record;
    v_claim text;
  BEGIN
    IF coalesce(p_limit, 0) NOT BETWEEN 1 AND 500
       OR coalesce(p_brevo_daily_max, -1) < 0
       OR p_offers IS NULL
       OR coalesce(array_length(p_offers, 1), 0) = 0
       OR EXISTS (SELECT 1 FROM unnest(p_offers) AS o WHERE o IS NULL OR o NOT IN ('guide-2027', 'pack-btp')) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('guide_leads:daily'));
    FOR r IN
      SELECT g.id FROM auth.guide_leads g
       WHERE g.offer = ANY (p_offers)
         AND g.brevo_synced_at IS NULL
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
      RETURN QUERY SELECT g.id, g.offer, g.email, g.first_name, g.sector, g.language, g.source
                     FROM auth.guide_leads g WHERE g.id = r.id;
    END LOOP;
  END
  $$;
ALTER FUNCTION auth.guide_lead_claim_batch_offers(integer, integer, text[]) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.guide_lead_claim_batch_offers(integer, integer, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.guide_lead_claim_batch_offers(integer, integer, text[]) TO app_auth;

-- Scope the legacy 2-arg function to 'guide-2027' so an older ops container cannot claim 'pack-btp' rows.
CREATE OR REPLACE FUNCTION auth.guide_lead_claim_batch(p_limit integer, p_brevo_daily_max integer)
  RETURNS TABLE (lead_id uuid, email text, first_name text, sector text, language text, source text)
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
    SELECT lead_id, email, first_name, sector, language, source
      FROM auth.guide_lead_claim_batch_offers(p_limit, p_brevo_daily_max, ARRAY['guide-2027']::text[])
  $$;
ALTER FUNCTION auth.guide_lead_claim_batch(integer, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.guide_lead_claim_batch(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.guide_lead_claim_batch(integer, integer) TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- 4. First-party attribution on auth.self_signups
-- ---------------------------------------------------------------------------------------------

ALTER TABLE auth.self_signups ADD COLUMN IF NOT EXISTS source text;
ALTER TABLE auth.self_signups DROP CONSTRAINT IF EXISTS self_signups_source_check;
ALTER TABLE auth.self_signups ADD CONSTRAINT self_signups_source_check
  CHECK (source IS NULL OR (length(source) BETWEEN 1 AND 60 AND source !~ '[[:cntrl:]]'));

ALTER TABLE auth.self_signups ADD COLUMN IF NOT EXISTS utm_source text;
ALTER TABLE auth.self_signups DROP CONSTRAINT IF EXISTS self_signups_utm_source_check;
ALTER TABLE auth.self_signups ADD CONSTRAINT self_signups_utm_source_check
  CHECK (utm_source IS NULL OR (length(utm_source) BETWEEN 1 AND 100 AND utm_source !~ '[[:cntrl:]]'));

ALTER TABLE auth.self_signups ADD COLUMN IF NOT EXISTS utm_medium text;
ALTER TABLE auth.self_signups DROP CONSTRAINT IF EXISTS self_signups_utm_medium_check;
ALTER TABLE auth.self_signups ADD CONSTRAINT self_signups_utm_medium_check
  CHECK (utm_medium IS NULL OR (length(utm_medium) BETWEEN 1 AND 100 AND utm_medium !~ '[[:cntrl:]]'));

ALTER TABLE auth.self_signups ADD COLUMN IF NOT EXISTS utm_campaign text;
ALTER TABLE auth.self_signups DROP CONSTRAINT IF EXISTS self_signups_utm_campaign_check;
ALTER TABLE auth.self_signups ADD CONSTRAINT self_signups_utm_campaign_check
  CHECK (utm_campaign IS NULL OR (length(utm_campaign) BETWEEN 1 AND 100 AND utm_campaign !~ '[[:cntrl:]]'));

ALTER TABLE auth.self_signups ADD COLUMN IF NOT EXISTS utm_content text;
ALTER TABLE auth.self_signups DROP CONSTRAINT IF EXISTS self_signups_utm_content_check;
ALTER TABLE auth.self_signups ADD CONSTRAINT self_signups_utm_content_check
  CHECK (utm_content IS NULL OR (length(utm_content) BETWEEN 1 AND 100 AND utm_content !~ '[[:cntrl:]]'));

CREATE OR REPLACE FUNCTION auth.submit_self_signup_attributed(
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
  p_plan_tier text,
  p_source text,
  p_utm_source text,
  p_utm_medium text,
  p_utm_campaign text,
  p_utm_content text
) RETURNS TABLE (outcome text, reason text, signup_id uuid, dedupe_key text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r          record;
    v_source   text := auth._guide_lead_opt(p_source, 60);
    v_utm_src  text := auth._guide_lead_opt(p_utm_source, 100);
    v_utm_med  text := auth._guide_lead_opt(p_utm_medium, 100);
    v_utm_camp text := auth._guide_lead_opt(p_utm_campaign, 100);
    v_utm_cont text := auth._guide_lead_opt(p_utm_content, 100);
  BEGIN
    SELECT * INTO r
      FROM auth.submit_self_signup_plan(
        p_company_name, p_ice, p_trade, p_city, p_owner_name, p_owner_email, p_owner_phone,
        p_lang, p_cgu_accepted, p_token_hash, p_verify_url, p_daily_max, p_pending_max,
        p_ai_data_version, p_ai_data_lang, p_ai_data_sha256, p_ip_hash, p_plan_tier
      ) s;

    IF r.signup_id IS NOT NULL THEN
      UPDATE auth.self_signups ss
         SET source = v_source,
             utm_source = v_utm_src,
             utm_medium = v_utm_med,
             utm_campaign = v_utm_camp,
             utm_content = v_utm_cont
       WHERE ss.id = r.signup_id AND ss.verified_at IS NULL AND ss.company_id IS NULL;
    END IF;

    RETURN QUERY SELECT r.outcome, r.reason, r.signup_id, r.dedupe_key;
  END
  $$;
ALTER FUNCTION auth.submit_self_signup_attributed(
  text, text, text, text, text, text, text, text, boolean, text, text, integer, integer,
  integer, text, text, text, text, text, text, text, text, text
) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.submit_self_signup_attributed(
  text, text, text, text, text, text, text, text, boolean, text, text, integer, integer,
  integer, text, text, text, text, text, text, text, text, text
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.submit_self_signup_attributed(
  text, text, text, text, text, text, text, text, boolean, text, text, integer, integer,
  integer, text, text, text, text, text, text, text, text, text
) TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- 5. Zero-PII aggregate funnel attribution report
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION auth.funnel_attribution_summary(p_days integer DEFAULT 30)
  RETURNS TABLE (
    kind text,
    offer_or_plan text,
    language text,
    source text,
    utm_source text,
    utm_campaign text,
    total integer
  )
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  BEGIN
    IF coalesce(p_days, 0) NOT BETWEEN 1 AND 365 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      SELECT 'lead'::text, g.offer, g.language,
             coalesce(g.source, ''), coalesce(g.utm_source, ''), coalesce(g.utm_campaign, ''),
             count(*)::int
        FROM auth.guide_leads g
       WHERE g.created_at >= now() - make_interval(days => p_days)
       GROUP BY g.offer, g.language, coalesce(g.source, ''), coalesce(g.utm_source, ''), coalesce(g.utm_campaign, '')
      UNION ALL
      SELECT 'signup'::text, ss.plan_tier, ss.lang,
             coalesce(ss.source, ''), coalesce(ss.utm_source, ''), coalesce(ss.utm_campaign, ''),
             count(*)::int
        FROM auth.self_signups ss
       WHERE ss.created_at >= now() - make_interval(days => p_days)
       GROUP BY ss.plan_tier, ss.lang, coalesce(ss.source, ''), coalesce(ss.utm_source, ''), coalesce(ss.utm_campaign, '')
      ORDER BY 1, 2, 7 DESC;
  END
  $$;
ALTER FUNCTION auth.funnel_attribution_summary(integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.funnel_attribution_summary(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.funnel_attribution_summary(integer) TO app_auth;

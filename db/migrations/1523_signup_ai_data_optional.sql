-- 1523: the "Données et IA" box on the self sign-up form is OPTIONAL (lead 2026-12-14). 1522 made it required when an
-- 'ai_data' text is published; the published text itself says these functions are optional and that Mosaid works
-- normally without them, and consent must be free. Safe to run twice (CREATE OR REPLACE + idempotent grants).
--
-- Only auth.submit_self_signup (17 arguments, 1522) is restated, with the same owner, grants, SECURITY DEFINER and
-- search_path. What changes:
--   - box not ticked (version / lang / sha256 all NULL): the sign-up goes through. Nothing is stored about 'ai_data'
--     (the four columns stay NULL, valid under the 1522 all-or-nothing CHECK, which is unchanged), so at creation
--     auth._self_signup_create_company (1522, unchanged) writes no acceptance, text_chat and calc_lines stay OFF and the
--     AI wall stays closed. The owner can accept later in the app like any company. A p_ip_hash sent without a ticked
--     box is ignored (never stored on its own).
--   - box ticked: unchanged from 1522. Not the latest version or not its exact text -> terms_outdated, nothing stored.
--   - only part of version / lang / sha256 given: invalid_input (was ai_data_required).
--   - no text published: unchanged (nothing to accept; a claimed acceptance -> terms_outdated).
-- The error code ai_data_required is no longer raised.
-- Everything else from 1522 (columns, CHECK, auth.signup_ai_data_text, auth._submit_self_signup_1480,
-- auth._self_signup_create_company) is unchanged and not restated.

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
    v_ticked boolean := p_ai_data_version IS NOT NULL OR p_ai_data_lang IS NOT NULL OR p_ai_data_sha256 IS NOT NULL;
    r record;
  BEGIN
    IF p_ip_hash IS NOT NULL AND p_ip_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF v_ticked THEN
      -- Ticked: all three parts or none.
      IF p_ai_data_version IS NULL OR p_ai_data_lang IS NULL OR p_ai_data_sha256 IS NULL THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      -- Nothing published (nothing may be claimed as accepted), or not the latest version / not its exact text.
      IF v_latest IS NULL
         OR p_ai_data_version <> v_latest
         OR NOT EXISTS (SELECT 1 FROM public.terms_documents d
                         WHERE d.kind = 'ai_data' AND d.version = p_ai_data_version AND d.lang = p_ai_data_lang
                           AND d.body_sha256 = p_ai_data_sha256) THEN
        RAISE EXCEPTION 'terms_outdated';
      END IF;
    END IF;
    -- Not ticked: the sign-up goes on without any 'ai_data' acceptance (optional, 1523).

    SELECT * INTO r
      FROM auth._submit_self_signup_1480(p_company_name, p_ice, p_trade, p_city, p_owner_name, p_owner_email, p_owner_phone,
                                   p_lang, p_cgu_accepted, p_token_hash, p_verify_url, p_daily_max, p_pending_max) s;

    IF r.signup_id IS NOT NULL AND v_ticked THEN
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

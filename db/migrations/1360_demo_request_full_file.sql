-- 1360 (S2 onboarding, Ali 2026-12-05): one-click demo conversion. A demo request holds the prospect's whole
-- file, and the back office turns it into a company without retyping anything, with ONE person by default.
--
-- 1. public.demo_requests (0190 / 0208) gets the rest of the file. Every new column is NULLABLE: the rows
--    already stored stay valid, and the site form that sends only the 0190 fields keeps working.
--      company : city (1-80), trade ('negoce','btp','atelier','services','autre'), charges_vat (boolean)
--      person  : phone (E.164, the API normalises it as the admin seat does: contract adminPhone), lang ('fr','ar')
--      start   : start_mode ('zero','import'), import_from (1-120, only with start_mode 'import')
--      owner   : requester_is_owner (boolean, "Vous êtes le gérant ?"; null = not asked)
--      setup   : setup_self (boolean), setup_name (1-80) + setup_phone (E.164): both present exactly when
--                setup_self = false, never otherwise; setup_phone differs from phone.
--    The CHECKs repeat the writer's rules (as 0190 does), so a wrong value cannot be stored by mistake.
-- 2. auth.submit_demo_request (0191, latest, no later redefinition) is restated with eleven new arguments, all
--    DEFAULT NULL (an 8-argument call is still valid). Same checks, same duplicate rule (same e-mail + ICE in
--    24 h -> 'already_received'), same lock, same owner and grant (app_auth only). The 8-argument signature
--    is dropped (two overloads would make the 8-argument call ambiguous).
-- 3. app.admin_create_company_one_seat(name, owner name, owner phone, pw hash, days): the 0194
--    app.admin_create_company_with_seats for ONE person — the owner (template owner role, which holds every
--    right, users.manage included) is also the person who sets Mosaid up and gets the access sheet at once
--    (the 0193 core app._issue_credentials, as issue_sheet_once does for an owner seat). Same checks and codes
--    (invalid_event, invalid_phone, phone_taken), the same 30-day trial, the template roles, the
--    member_created event. Owner app_owner, EXECUTE revoked from PUBLIC, granted to nobody.
-- 4. staff.create_company_once (0759, latest) restated with the same signature: p_admin SQL NULL = one person
--    (3. above); the answer then has adminUserId = ownerUserId and the login of the owner's sheet. A jsonb
--    admin = the two-person path, byte for byte as before (the same request hash, so replays stay replays).
--    From a demo request, in the same transaction: its trade becomes a company sector when one matches
--    (btp -> btp, negoce -> negoce, atelier -> fabrication; services / autre -> none) and its language
--    becomes the requester's users.preferred_language (0450): the owner's, or the set-up person's when the request
--    says the requester is not the owner. The journal adds onePerson / sector / language,
--    never a phone or a name.
--    Warnings that need the written reason to say so (Fable plan 2026-12-05 §4), checked HERE too, not only on
--    the screen: the request's ICE is already on another CONVERTED request -> the reason must contain "ICE";
--    its e-mail is already an account's e-mail (auth.credentials.email) -> the reason must contain "e-mail" / "email".
--    Whole words only (Fable F1).
--    Otherwise 'reason_must_mention' (nothing made). ICE itself is NOT stored on the company: no company
--    column holds it (company_legal_details.ice belongs to the Checker-approved legal card).
-- 5. staff.demo_list (0208, latest) returns the new columns (DROP + CREATE: the row type changes).
-- 6. staff.demo_review(token, id) (admin, read only): what the review screen must block or warn about —
--    the request's phone / set-up phone already a login (company name + masked phone), other converted
--    requests with the same ICE, the e-mail already on an account, and the sibling requests (same e-mail,
--    ICE or phone) with their status. Never told to the public.

-- ---------------------------------------------------------------------------------------------
-- 1. The rest of the file
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.demo_requests
  ADD COLUMN city        text CHECK (city IS NULL OR (length(city) BETWEEN 1 AND 80 AND city = btrim(city) AND city !~ '[[:cntrl:]]')),
  ADD COLUMN trade       text CHECK (trade IS NULL OR trade IN ('negoce', 'btp', 'atelier', 'services', 'autre')),
  ADD COLUMN charges_vat boolean,
  ADD COLUMN phone       text CHECK (phone IS NULL OR phone ~ '^\+[1-9][0-9]{7,14}$'),
  ADD COLUMN lang        text CHECK (lang IS NULL OR lang IN ('fr', 'ar')),
  ADD COLUMN start_mode  text CHECK (start_mode IS NULL OR start_mode IN ('zero', 'import')),
  ADD COLUMN import_from text CHECK (import_from IS NULL OR (length(import_from) BETWEEN 1 AND 120 AND import_from = btrim(import_from)
                                                             AND import_from !~ '[[:cntrl:]]')),
  ADD COLUMN requester_is_owner boolean,
  ADD COLUMN setup_self  boolean,
  ADD COLUMN setup_name  text CHECK (setup_name IS NULL OR (length(setup_name) BETWEEN 1 AND 80 AND setup_name = btrim(setup_name)
                                                            AND setup_name !~ '[[:cntrl:]]')),
  ADD COLUMN setup_phone text CHECK (setup_phone IS NULL OR setup_phone ~ '^\+[1-9][0-9]{7,14}$'),
  ADD CONSTRAINT demo_requests_import_from CHECK (import_from IS NULL OR start_mode = 'import'),
  ADD CONSTRAINT demo_requests_setup CHECK (
    (setup_self IS DISTINCT FROM false AND setup_name IS NULL AND setup_phone IS NULL)
    OR (setup_self = false AND setup_name IS NOT NULL AND setup_phone IS NOT NULL)),
  ADD CONSTRAINT demo_requests_setup_phone CHECK (setup_phone IS NULL OR phone IS NULL OR setup_phone <> phone);

-- ---------------------------------------------------------------------------------------------
-- 2. The public writer (0191 restated)
-- ---------------------------------------------------------------------------------------------

DROP FUNCTION auth.submit_demo_request(text, text, text, text, text, text, text, text);

CREATE FUNCTION auth.submit_demo_request(
  p_first_name text, p_last_name text, p_email text, p_company_size text,
  p_company_name text, p_ice text, p_job_role text, p_heard_from text,
  p_city text DEFAULT NULL, p_trade text DEFAULT NULL, p_charges_vat boolean DEFAULT NULL, p_phone text DEFAULT NULL,
  p_lang text DEFAULT NULL, p_start_mode text DEFAULT NULL, p_import_from text DEFAULT NULL,
  p_setup_self boolean DEFAULT NULL, p_setup_name text DEFAULT NULL, p_setup_phone text DEFAULT NULL,
  p_requester_is_owner boolean DEFAULT NULL
) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    v_first text := btrim(coalesce(p_first_name, ''));
    v_last text := btrim(coalesce(p_last_name, ''));
    v_email text := lower(btrim(coalesce(p_email, '')));
    v_company text := btrim(coalesce(p_company_name, ''));
    v_ice text := btrim(coalesce(p_ice, ''));
    v_role text := nullif(btrim(coalesce(p_job_role, '')), '');
    v_heard text := nullif(btrim(coalesce(p_heard_from, '')), '');
    v_city text := nullif(btrim(coalesce(p_city, '')), '');
    v_trade text := nullif(btrim(coalesce(p_trade, '')), '');
    v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
    v_lang text := nullif(btrim(coalesce(p_lang, '')), '');
    v_start text := nullif(btrim(coalesce(p_start_mode, '')), '');
    v_import text := nullif(btrim(coalesce(p_import_from, '')), '');
    v_setup_name text := nullif(btrim(coalesce(p_setup_name, '')), '');
    v_setup_phone text := nullif(btrim(coalesce(p_setup_phone, '')), '');
  BEGIN
    IF length(v_first) NOT BETWEEN 1 AND 80 OR length(v_last) NOT BETWEEN 1 AND 80
       OR length(v_email) NOT BETWEEN 3 AND 254 OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
       OR p_company_size IS NULL OR p_company_size NOT IN ('1-10', '11-50', '51-200', '200+')
       OR length(v_company) NOT BETWEEN 2 AND 160
       OR v_ice !~ '^[0-9]{15}$'
       OR (v_role IS NOT NULL AND length(v_role) > 120)
       OR (v_heard IS NOT NULL AND length(v_heard) > 200) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- 1360: the rest of the file, every part optional
    IF (v_city IS NOT NULL AND (length(v_city) > 80 OR v_city ~ '[[:cntrl:]]'))
       OR (v_trade IS NOT NULL AND v_trade NOT IN ('negoce', 'btp', 'atelier', 'services', 'autre'))
       OR (v_phone IS NOT NULL AND v_phone !~ '^\+[1-9][0-9]{7,14}$')
       OR (v_lang IS NOT NULL AND v_lang NOT IN ('fr', 'ar'))
       OR (v_start IS NOT NULL AND v_start NOT IN ('zero', 'import'))
       OR (v_import IS NOT NULL AND (length(v_import) > 120 OR v_import ~ '[[:cntrl:]]' OR v_start IS DISTINCT FROM 'import'))
       OR (v_setup_name IS NOT NULL AND (length(v_setup_name) > 80 OR v_setup_name ~ '[[:cntrl:]]'))
       OR (v_setup_phone IS NOT NULL AND v_setup_phone !~ '^\+[1-9][0-9]{7,14}$')
       -- a second person only when the requester does not set Mosaid up himself, and then both name and phone
       OR (p_setup_self IS DISTINCT FROM false AND (v_setup_name IS NOT NULL OR v_setup_phone IS NOT NULL))
       OR (p_setup_self = false AND (v_setup_name IS NULL OR v_setup_phone IS NULL))
       OR (v_setup_phone IS NOT NULL AND v_setup_phone = v_phone) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    -- Two identical requests at the same moment: the second waits here, then sees the first.
    PERFORM pg_advisory_xact_lock(hashtext('demo_request:' || v_email || ':' || v_ice));

    IF EXISTS (
      SELECT 1 FROM public.demo_requests d
       WHERE d.email = v_email AND d.ice = v_ice AND d.created_at > now() - interval '24 hours'
    ) THEN
      RETURN 'already_received';
    END IF;

    INSERT INTO public.demo_requests (first_name, last_name, email, company_size, company_name, ice, job_role, heard_from,
                                      city, trade, charges_vat, phone, lang, start_mode, import_from,
                                      setup_self, setup_name, setup_phone, requester_is_owner)
    VALUES (v_first, v_last, v_email, p_company_size, v_company, v_ice, v_role, v_heard,
            v_city, v_trade, p_charges_vat, v_phone, v_lang, v_start, v_import,
            p_setup_self, v_setup_name, v_setup_phone, p_requester_is_owner);
    RETURN 'received';
  END;
  $$;

ALTER FUNCTION auth.submit_demo_request(text, text, text, text, text, text, text, text, text, text, boolean, text, text, text, text, boolean, text, text, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.submit_demo_request(text, text, text, text, text, text, text, text, text, text, boolean, text, text, text, text, boolean, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.submit_demo_request(text, text, text, text, text, text, text, text, text, text, boolean, text, text, text, text, boolean, text, text, boolean) TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- 3. A company with ONE seat: the owner sets Mosaid up himself
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.admin_create_company_one_seat(
    p_name text, p_owner_name text, p_owner_phone text, p_pw_hash text, p_days integer)
  RETURNS TABLE (company_id uuid, owner_user_id uuid, admin_user_id uuid, admin_login text,
                 expires_at timestamptz, trial_ends_on date)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_name text := btrim(p_name);
    v_owner_name text := btrim(p_owner_name);
    v_company uuid;
    v_trial date;
    v_owner_role uuid;
    v_owner uuid;
    v_login text;
    v_until timestamptz;
  BEGIN
    IF v_name IS NULL OR v_name = '' OR length(v_name) > 120
       OR v_owner_name IS NULL OR v_owner_name = '' OR length(v_owner_name) > 80
       OR v_name ~ '[[:cntrl:]]' OR v_owner_name ~ '[[:cntrl:]]'
       OR p_days IS NULL OR p_days < 1 OR p_days > 7 OR NOT auth._pw_hash_ok(p_pw_hash) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_owner_phone IS NULL OR p_owner_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
      RAISE EXCEPTION 'invalid_phone';
    END IF;
    IF EXISTS (SELECT 1 FROM auth.credentials c WHERE c.phone_e164 = p_owner_phone) THEN
      RAISE EXCEPTION 'phone_taken';
    END IF;

    -- 0060: the column defaults start the 30-day trial.
    INSERT INTO public.companies (name) VALUES (v_name) RETURNING id, companies.trial_ends_on INTO v_company, v_trial;
    PERFORM app.create_template_roles(v_company);
    SELECT r.id INTO v_owner_role FROM public.company_roles r WHERE r.company_id = v_company AND r.is_owner;
    IF v_owner_role IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    INSERT INTO public.users (display_name) VALUES (v_owner_name) RETURNING id INTO v_owner;
    INSERT INTO public.memberships (company_id, user_id, role_id) VALUES (v_company, v_owner, v_owner_role);
    BEGIN
      INSERT INTO auth.credentials (user_id, phone_e164) VALUES (v_owner, p_owner_phone);
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'phone_taken';
    END;
    INSERT INTO auth.events (company_id, user_id, kind, by_user_id, role_id)
      VALUES (v_company, v_owner, 'member_created', NULL, v_owner_role);

    -- The owner's own access sheet at once: the 0193 core (event credentials_issued by NULL = Mosaid staff).
    SELECT x.phone_e164, x.expires_at INTO v_login, v_until
      FROM app._issue_credentials(v_company, v_owner, p_pw_hash, p_days, NULL) x;

    RETURN QUERY SELECT v_company, v_owner, v_owner, v_login, v_until, v_trial;
  END
  $$;

ALTER FUNCTION app.admin_create_company_one_seat(text, text, text, text, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.admin_create_company_one_seat(text, text, text, text, integer) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 4. staff.create_company_once (0759 restated): p_admin NULL = one person; the demo file's trade and language
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION staff.create_company_once(p_token_hash text, p_event uuid, p_name text, p_owner jsonb, p_admin jsonb,
                                                     p_pw_hash text, p_days integer, p_demo_request uuid, p_reason text,
                                                     p_outside_vat boolean DEFAULT false) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    -- the content of the request WITHOUT the password hash (a retry makes a new password); the 9-argument call
    -- (outside VAT false) hashes exactly as 0209 did, so a replay across the two stays a replay. 1360: a one-person
    -- request hashes with "admin": null, so it can never replay a two-person one (or the reverse).
    h text := staff._sha256((jsonb_build_object('name', p_name, 'owner', p_owner, 'admin', p_admin, 'days', p_days,
                                                'demoRequest', p_demo_request, 'reason', p_reason)
                             || CASE WHEN coalesce(p_outside_vat, false) THEN jsonb_build_object('outsideVat', true)
                                     ELSE '{}'::jsonb END)::text);
    r jsonb;
    x record;
    d_status text;
    d_company uuid;
    d_trade text;
    d_lang text;
    d_is_owner boolean;
    d_ice text;
    d_email text;
    v_sector text;
    v_at timestamptz;
    v_outside boolean := coalesce(p_outside_vat, false);
    v_one boolean := p_admin IS NULL;
  BEGIN
    r := staff._event_begin(p_event, 'create_company', h, v);
    IF r IS NOT NULL THEN
      RETURN r || jsonb_build_object('replay', true);
    END IF;
    IF jsonb_typeof(p_owner) IS DISTINCT FROM 'object'
       OR jsonb_typeof(p_owner->'name') IS DISTINCT FROM 'string' OR jsonb_typeof(p_owner->'phone') IS DISTINCT FROM 'string'
       OR (NOT v_one AND (jsonb_typeof(p_admin) IS DISTINCT FROM 'object'
                          OR jsonb_typeof(p_admin->'name') IS DISTINCT FROM 'string'
                          OR jsonb_typeof(p_admin->'phone') IS DISTINCT FROM 'string')) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF NOT (staff._name_ok(p_name) AND staff._name_ok(p_owner->>'name') AND (v_one OR staff._name_ok(p_admin->>'name'))) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_demo_request IS NOT NULL THEN
      SELECT d.status, d.company_id, d.trade, d.lang, d.ice, d.email, d.requester_is_owner
        INTO d_status, d_company, d_trade, d_lang, d_ice, d_email, d_is_owner
        FROM public.demo_requests d WHERE d.id = p_demo_request FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF d_company IS NOT NULL THEN
        RAISE EXCEPTION 'already_converted';
      END IF;
      -- 1360: a known ICE or e-mail goes through only when the written reason says so, as a WHOLE word (Fable F1:
      -- the prefilled reason carries the company name, and "Services" / "Office" must not count as "ICE")
      IF EXISTS (SELECT 1 FROM public.demo_requests o WHERE o.ice = d_ice AND o.id <> p_demo_request AND o.company_id IS NOT NULL)
         AND coalesce(p_reason, '') !~* '\mICE\M' THEN
        RAISE EXCEPTION 'reason_must_mention';
      END IF;
      -- e-mails are stored lower-case on both sides (0156 / 0190 CHECKs): the plain comparison uses the index
      IF EXISTS (SELECT 1 FROM auth.credentials c WHERE c.email = d_email)
         AND coalesce(p_reason, '') !~* '\me-?mails?\M' THEN
        RAISE EXCEPTION 'reason_must_mention';
      END IF;
    END IF;
    BEGIN
      IF v_one THEN
        SELECT * INTO x FROM app.admin_create_company_one_seat(p_name, p_owner->>'name', p_owner->>'phone', p_pw_hash, p_days);
      ELSE
        SELECT * INTO x FROM app.admin_create_company_with_seats(p_name, p_owner->>'name', p_owner->>'phone',
                                                                 p_admin->>'name', p_admin->>'phone', p_pw_hash, p_days);
      END IF;
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM = 'invalid_event' THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      RAISE;
    END;
    IF v_outside THEN
      -- a brand-new company has no movement and no ledger: the basis can be set without the 0017 / 0727 guards
      UPDATE public.companies c SET cost_basis = 'ttc' WHERE c.id = x.company_id;
    END IF;
    IF p_demo_request IS NOT NULL THEN
      -- 1360: the file's trade -> a sector of the company (0097) when one matches; its language -> the owner's
      v_sector := CASE d_trade WHEN 'btp' THEN 'btp' WHEN 'negoce' THEN 'negoce' WHEN 'atelier' THEN 'fabrication' END;
      IF v_sector IS NOT NULL THEN
        PERFORM app.admin_add_company_sector(x.company_id, v_sector);
      END IF;
      IF d_lang IS NOT NULL THEN
        -- the form's language is the requester's: the set-up person when the requester is not the owner (F3)
        UPDATE public.users u SET preferred_language = d_lang
         WHERE u.id = CASE WHEN d_is_owner IS FALSE THEN x.admin_user_id ELSE x.owner_user_id END;
      END IF;
      v_at := clock_timestamp();
      UPDATE public.demo_requests d
         SET status = 'converted', status_at = v_at, status_by = v, company_id = x.company_id,
             status_note = left(coalesce(staff._clean_reason(p_reason), ''), 300)
       WHERE d.id = p_demo_request;
    END IF;
    PERFORM staff._audit('staff', v, 'company.create', x.company_id, p_demo_request::text, p_reason,
                         CASE WHEN p_demo_request IS NOT NULL THEN jsonb_build_object('demoStatus', d_status) END,
                         jsonb_build_object('companyId', x.company_id, 'name', btrim(p_name), 'ownerUserId', x.owner_user_id,
                                            'adminUserId', x.admin_user_id, 'trialEndsOn', x.trial_ends_on,
                                            'sheetExpiresAt', x.expires_at, 'demoRequestId', p_demo_request,
                                            'costBasis', CASE WHEN v_outside THEN 'ttc' ELSE 'ht' END)
                         || CASE WHEN v_one THEN jsonb_build_object('onePerson', true) ELSE '{}'::jsonb END
                         || CASE WHEN v_sector IS NOT NULL THEN jsonb_build_object('sector', v_sector) ELSE '{}'::jsonb END
                         || CASE WHEN p_demo_request IS NOT NULL AND d_lang IS NOT NULL THEN jsonb_build_object('language', d_lang)
                                 ELSE '{}'::jsonb END,
                         p_event);
    r := jsonb_build_object('companyId', x.company_id, 'ownerUserId', x.owner_user_id, 'adminUserId', x.admin_user_id,
                            'trialEndsOn', x.trial_ends_on, 'demoRequestId', p_demo_request);
    PERFORM staff._event_done(p_event, 'create_company', h, v, r);
    RETURN r || jsonb_build_object('login', x.admin_login, 'expiresAt', x.expires_at, 'replay', false);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. staff.demo_list (0208 restated) with the whole file
-- ---------------------------------------------------------------------------------------------

DROP FUNCTION staff.demo_list(text, text, date, integer);

CREATE FUNCTION staff.demo_list(p_token_hash text, p_status text, p_since date, p_page integer)
  RETURNS TABLE (id uuid, created_at timestamptz, first_name text, last_name text, email text, company_size text,
                 company_name text, ice text, job_role text, heard_from text, status text, status_at timestamptz,
                 status_by_name text, status_note text, company_id uuid, total bigint,
                 city text, trade text, charges_vat boolean, phone text, lang text, start_mode text, import_from text,
                 setup_self boolean, setup_name text, setup_phone text, requester_is_owner boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    pg integer := coalesce(p_page, 1);
  BEGIN
    IF pg < 1 OR pg > 10000 OR (p_status IS NOT NULL AND p_status NOT IN ('new', 'contacted', 'converted', 'rejected')) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      SELECT d.id, d.created_at, d.first_name, d.last_name, d.email, d.company_size, d.company_name, d.ice, d.job_role,
             d.heard_from, d.status, d.status_at, u.display_name, d.status_note, d.company_id, count(*) OVER (),
             d.city, d.trade, d.charges_vat, d.phone, d.lang, d.start_mode, d.import_from,
             d.setup_self, d.setup_name, d.setup_phone, d.requester_is_owner
        FROM public.demo_requests d
        LEFT JOIN staff.staff_users u ON u.id = d.status_by
       WHERE (p_status IS NULL OR d.status = p_status)
         AND (p_since IS NULL OR d.created_at >= p_since::timestamp AT TIME ZONE 'Africa/Casablanca')
       ORDER BY d.created_at DESC, d.id
       LIMIT 50 OFFSET (pg - 1) * 50;
  END
  $$;

ALTER FUNCTION staff.demo_list(text, text, date, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.demo_list(text, text, date, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.demo_list(text, text, date, integer) TO app_staff;
-- CREATE OR REPLACE keeps the owner and the grant of 0759; restated for clarity.
ALTER FUNCTION staff.create_company_once(text, uuid, text, jsonb, jsonb, text, integer, uuid, text, boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.create_company_once(text, uuid, text, jsonb, jsonb, text, integer, uuid, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.create_company_once(text, uuid, text, jsonb, jsonb, text, integer, uuid, text, boolean) TO app_staff;

-- ---------------------------------------------------------------------------------------------
-- 6. staff.demo_review: what the review screen blocks or warns about (admin, read only)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION staff._login_company(p_phone text) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
    SELECT CASE WHEN p_phone IS NULL THEN NULL ELSE (
      SELECT jsonb_build_object('companyName', (SELECT co.name FROM public.memberships m JOIN public.companies co ON co.id = m.company_id
                                                 WHERE m.user_id = c.user_id ORDER BY m.active DESC, co.name LIMIT 1),
                                'phoneMasked', staff._mask_phone(c.phone_e164))
        FROM auth.credentials c WHERE c.phone_e164 = p_phone) END
  $$;

CREATE FUNCTION staff.demo_review(p_token_hash text, p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    d public.demo_requests%ROWTYPE;
  BEGIN
    SELECT * INTO d FROM public.demo_requests x WHERE x.id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN jsonb_build_object(
      'phoneTaken', staff._login_company(d.phone),
      'setupPhoneTaken', staff._login_company(d.setup_phone),
      'iceConverted', coalesce((
        SELECT jsonb_agg(jsonb_build_object('requestId', o.id, 'companyId', o.company_id, 'companyName', co.name,
                                            'convertedAt', o.status_at) ORDER BY o.status_at DESC NULLS LAST)
          FROM public.demo_requests o JOIN public.companies co ON co.id = o.company_id
         WHERE o.ice = d.ice AND o.id <> d.id), '[]'::jsonb),
      'emailOnAccount', EXISTS (SELECT 1 FROM auth.credentials c WHERE c.email = d.email),
      'siblings', coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', s.id, 'createdAt', s.created_at, 'status', s.status, 'companyName', s.company_name,
                                            'sameEmail', s.email = d.email, 'sameIce', s.ice = d.ice,
                                            'samePhone', coalesce(s.phone = d.phone, false)) ORDER BY s.created_at DESC)
          FROM (SELECT * FROM public.demo_requests o
                 WHERE o.id <> d.id AND (o.email = d.email OR o.ice = d.ice OR (d.phone IS NOT NULL AND o.phone = d.phone))
                 ORDER BY o.created_at DESC LIMIT 20) s), '[]'::jsonb));
  END
  $$;

ALTER FUNCTION staff._login_company(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff._login_company(text) FROM PUBLIC;
ALTER FUNCTION staff.demo_review(text, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.demo_review(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.demo_review(text, uuid) TO app_staff;

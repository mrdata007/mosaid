-- 0194: credential onboarding, part S3 (company creation with two seats; plan
-- docs/superpowers/plans/2026-11-20-credential-onboarding.md §3.2, §3.5, §6, §10 T11). Slice S4 (e-mail
-- for everyone, change password, password reset) adds its own part to this file later.
--
-- 1. app.admin_create_company_with_seats(name, owner name, owner phone, admin name, admin phone,
--    admin password hash, days): what the create-company CLI did with raw inserts (the company with its
--    30-day trial, app.create_template_roles, the owner: user + owner membership + credentials with his
--    phone, NO device, NO password: his seat sleeps until Mosaid gives him his own sheet after a
--    call-back) PLUS the set-up person as an ADMIN (template role 'admin', which holds users.manage) with
--    his phone and his access sheet, made by the 0193 core app._issue_credentials (no rule copied). One
--    transaction: any refusal leaves nothing. Refusals: invalid_event (empty / too long name, a control
--    character such as a newline in a name, bad hash,
--    days outside 1-7), invalid_phone, same_phone (owner and admin with one number: the owner number
--    comes from the signed order, never the employee's), phone_taken.
--    Only the hash of the admin's temporary password comes here (the API / CLI makes the password).
--    Caller: the create-company CLI as the admin (migration) login; later a back-office definer wrapper.
--    Owner app_owner, EXECUTE revoked from PUBLIC, granted to nobody.
-- 2. The sleeping owner (plan §6: no countdown, no loss of rights, only a reminder after 30 days):
--    app.owner_not_activated()          app_user; owner / admin of the session's company: the owners of
--                                       that company who never activated their seat, 30 days or more
--                                       after their membership began ("le propriétaire n'a pas encore
--                                       activé son compte").
--    app.admin_owners_not_activated(d)  granted to nobody: the same across companies for Mosaid staff
--                                       (npm run issue-credentials -- --sleeping).
--    "Activated" = the owner has ever had a device in that company, or has a PIN or an e-mail.
-- 3. The owner's first-connection notice (plan §6: "who holds an admin role and since when"). S1's
--    account_activated path does NOT cover it: it notifies the owner and the admins about the person who
--    activated, never the activating owner about the admins. Added here as a READ, not as a stored notice
--    of a new kind, so no 0193 function is restated (0193 is still being changed at REVIEW STOP 1) and
--    the notices.mine answer (contract NoticeKind, checked on output) keeps its kinds:
--    app.owner_admins_notice()          app_user; for an owner whose first activation by an access sheet
--                                       (auth.events 'account_activated') is less than 30 days old: every
--                                       other active person of the company holding an admin role (owner or
--                                       users.manage), with his role and since when (the later of his
--                                       membership start and his last role change). Empty otherwise.
--    The op and the screen that show it are wired by the API / web slices (contract files not in S3).
-- 4. REVIEW STOP 2 fix: a sleeping owner seat does not wake through owner recovery (0156 / 0157). Ali's
--    rule: the seat sleeps until Mosaid gives the owner his sheet after a call-back. A seat that was
--    never activated (app._seat_activated false) is not "an owner's contact": auth.start_owner_recovery
--    then answers exactly as for an unknown contact (no row, nothing stored, same work), and
--    auth.finish_owner_recovery refuses such a seat too (a recovery row made before this migration).
--
-- Restated functions (each from its latest CREATE OR REPLACE; body identical except the line named):
--   auth._owner_by_contact     from 0157: + AND app._seat_activated(m.company_id, c.user_id).
--   auth.finish_owner_recovery from 0156: + AND app._seat_activated(m.company_id, m.user_id) in the
--                                         "still an active owner" check.

-- ---------------------------------------------------------------------------------------------
-- 1. Company creation with two seats (Mosaid staff only)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.admin_create_company_with_seats(
    p_name text, p_owner_name text, p_owner_phone text,
    p_admin_name text, p_admin_phone text, p_admin_pw_hash text, p_days integer)
  RETURNS TABLE (company_id uuid, owner_user_id uuid, admin_user_id uuid, admin_login text,
                 expires_at timestamptz, trial_ends_on date)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_name text := btrim(p_name);
    v_owner_name text := btrim(p_owner_name);
    v_admin_name text := btrim(p_admin_name);
    v_company uuid;
    v_trial date;
    v_owner_role uuid;
    v_admin_role uuid;
    v_owner uuid;
    v_admin uuid;
    v_login text;
    v_until timestamptz;
  BEGIN
    IF v_name IS NULL OR v_name = '' OR length(v_name) > 120
       OR v_owner_name IS NULL OR v_owner_name = '' OR length(v_owner_name) > 80
       OR v_admin_name IS NULL OR v_admin_name = '' OR length(v_admin_name) > 80
       OR v_name ~ '[[:cntrl:]]' OR v_owner_name ~ '[[:cntrl:]]' OR v_admin_name ~ '[[:cntrl:]]'
       OR p_days IS NULL OR p_days < 1 OR p_days > 7 OR NOT auth._pw_hash_ok(p_admin_pw_hash) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_owner_phone IS NULL OR p_owner_phone !~ '^\+[1-9][0-9]{7,14}$'
       OR p_admin_phone IS NULL OR p_admin_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
      RAISE EXCEPTION 'invalid_phone';
    END IF;
    IF p_owner_phone = p_admin_phone THEN
      RAISE EXCEPTION 'same_phone';
    END IF;
    IF EXISTS (SELECT 1 FROM auth.credentials c WHERE c.phone_e164 IN (p_owner_phone, p_admin_phone)) THEN
      RAISE EXCEPTION 'phone_taken';
    END IF;

    -- 0060: the column defaults start the 30-day trial.
    INSERT INTO public.companies (name) VALUES (v_name) RETURNING id, companies.trial_ends_on INTO v_company, v_trial;
    PERFORM app.create_template_roles(v_company);
    SELECT r.id INTO v_owner_role FROM public.company_roles r WHERE r.company_id = v_company AND r.is_owner;
    SELECT r.id INTO v_admin_role FROM public.company_roles r WHERE r.company_id = v_company AND r.template_key = 'admin';
    IF v_owner_role IS NULL OR v_admin_role IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    INSERT INTO public.users (display_name) VALUES (v_owner_name) RETURNING id INTO v_owner;
    INSERT INTO public.memberships (company_id, user_id, role_id) VALUES (v_company, v_owner, v_owner_role);
    INSERT INTO public.users (display_name) VALUES (v_admin_name) RETURNING id INTO v_admin;
    INSERT INTO public.memberships (company_id, user_id, role_id) VALUES (v_company, v_admin, v_admin_role);
    BEGIN
      INSERT INTO auth.credentials (user_id, phone_e164) VALUES (v_owner, p_owner_phone);
      INSERT INTO auth.credentials (user_id, phone_e164) VALUES (v_admin, p_admin_phone);
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'phone_taken';
    END;
    INSERT INTO auth.events (company_id, user_id, kind, by_user_id, role_id)
      VALUES (v_company, v_owner, 'member_created', NULL, v_owner_role),
             (v_company, v_admin, 'member_created', NULL, v_admin_role);

    -- The admin's access sheet: the 0193 core (event credentials_issued by NULL = Mosaid staff).
    SELECT x.phone_e164, x.expires_at INTO v_login, v_until
      FROM app._issue_credentials(v_company, v_admin, p_admin_pw_hash, p_days, NULL) x;

    RETURN QUERY SELECT v_company, v_owner, v_admin, v_login, v_until, v_trial;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. The sleeping owner
-- ---------------------------------------------------------------------------------------------

-- Has this person ever set foot in this company: a device (even revoked), a PIN, or an e-mail (only
-- ever written by the person himself, signed in: app.set_recovery_email, auth.finish_setup).
CREATE FUNCTION app._seat_activated(p_company uuid, p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.enrolled_devices d WHERE d.company_id = p_company AND d.user_id = p_user)
        OR EXISTS (SELECT 1 FROM auth.credentials c WHERE c.user_id = p_user AND (c.pin_hash IS NOT NULL OR c.email IS NOT NULL))
  $$;

-- For the owner / admins of the session's company: its owners still asleep 30 days after they joined.
CREATE FUNCTION app.owner_not_activated()
  RETURNS TABLE (owner_user_id uuid, owner_name text, member_since timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT m.user_id, u.display_name, m.created_at
      FROM public.memberships m
      JOIN public.users u ON u.id = m.user_id
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
     WHERE m.company_id = app.current_company_id()
       AND auth._is_admin(m.company_id, app.current_user_id())
       AND r.is_owner AND m.active AND u.active
       AND m.created_at <= now() - interval '30 days'
       AND NOT app._seat_activated(m.company_id, m.user_id)
     ORDER BY m.created_at, m.user_id
  $$;

-- For Mosaid staff (admin login): every company whose owner is still asleep p_days (default 30) after
-- he joined, oldest first, with the owner's number to call back.
CREATE FUNCTION app.admin_owners_not_activated(p_days integer)
  RETURNS TABLE (company_id uuid, company_name text, owner_user_id uuid, owner_name text,
                 owner_phone text, member_since timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT m.company_id, co.name, m.user_id, u.display_name, c.phone_e164, m.created_at
      FROM public.memberships m
      JOIN public.companies co ON co.id = m.company_id
      JOIN public.users u ON u.id = m.user_id
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
      LEFT JOIN auth.credentials c ON c.user_id = m.user_id
     WHERE r.is_owner AND m.active AND u.active
       AND m.created_at <= now() - make_interval(days => greatest(coalesce(p_days, 30), 0))
       AND NOT app._seat_activated(m.company_id, m.user_id)
     ORDER BY m.created_at, m.company_id
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. The owner's first-connection notice: who holds an admin role, and since when
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.owner_admins_notice()
  RETURNS TABLE (user_id uuid, display_name text, role_name text, is_owner boolean, since timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH me AS (
      SELECT app.current_company_id() AS company_id, app.current_user_id() AS user_id
    )
    SELECT m.user_id, u.display_name, r.name, r.is_owner,
           greatest(m.created_at,
                    coalesce((SELECT max(e.at) FROM auth.events e
                               WHERE e.company_id = m.company_id AND e.user_id = m.user_id AND e.kind = 'role_assigned'),
                             m.created_at))
      FROM me
      JOIN public.memberships m ON m.company_id = me.company_id
      JOIN public.users u ON u.id = m.user_id
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
     WHERE m.user_id <> me.user_id
       AND m.active AND u.active AND NOT u.is_shop_account
       AND auth._is_admin(m.company_id, m.user_id)
       -- The caller is an owner of this company...
       AND EXISTS (SELECT 1 FROM public.memberships mm
                     JOIN public.company_roles rr ON rr.company_id = mm.company_id AND rr.id = mm.role_id
                    WHERE mm.company_id = me.company_id AND mm.user_id = me.user_id AND mm.active AND rr.is_owner)
       -- ... whose first activation by an access sheet is less than 30 days old.
       AND (SELECT min(e.at) FROM auth.events e
             WHERE e.company_id = me.company_id AND e.user_id = me.user_id AND e.kind = 'account_activated')
           > now() - interval '30 days'
     ORDER BY 5, 1
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Owner recovery never wakes a sleeping seat (REVIEW STOP 2)
-- ---------------------------------------------------------------------------------------------

-- 0157's body + the seat must have been activated (a device ever, or a PIN). A sleeping seat is not an
-- owner's contact: start_owner_recovery answers as for an unknown contact.
CREATE OR REPLACE FUNCTION auth._owner_by_contact(p_contact text) RETURNS TABLE (user_id uuid, company_id uuid, channel text, destination text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT c.user_id, m.company_id, c.recovery_channel,
           CASE WHEN c.recovery_channel = 'sms' THEN c.phone_e164 ELSE c.email END
      FROM auth.credentials c
      JOIN public.users u ON u.id = c.user_id
      JOIN public.memberships m ON m.user_id = u.id
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
     WHERE ((c.recovery_channel = 'sms' AND c.phone_e164 = p_contact)
            OR (c.recovery_channel = 'email' AND c.email = p_contact AND c.email_verified_at IS NOT NULL))
       AND u.active AND NOT u.is_shop_account
       AND m.active AND r.active AND r.is_owner
       AND app._seat_activated(m.company_id, c.user_id)
     ORDER BY m.created_at, m.company_id
     LIMIT 1
  $$;

-- 0156's body + the "still an active owner" check also needs an activated seat.
CREATE OR REPLACE FUNCTION auth.finish_owner_recovery(p_request_hash text, p_code_hash text, p_secret_hash text)
  RETURNS TABLE (device_id uuid, needs_pin boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    rc auth.recoveries;
    v_enrol text;
    v_dev uuid;
  BEGIN
    SELECT * INTO rc FROM auth.recoveries r WHERE r.request_hash = p_request_hash FOR UPDATE;
    IF NOT FOUND OR rc.used_at IS NOT NULL OR rc.expires_at <= now() OR rc.attempts >= 5 THEN
      RETURN;
    END IF;
    UPDATE auth.recoveries r SET attempts = r.attempts + 1 WHERE r.id = rc.id;
    IF p_code_hash IS DISTINCT FROM rc.code_hash THEN
      RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.memberships m
                     JOIN public.users u ON u.id = m.user_id
                     JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
                    WHERE m.company_id = rc.company_id AND m.user_id = rc.user_id
                      AND m.active AND u.active AND NOT u.is_shop_account AND r.active AND r.is_owner
                      AND app._seat_activated(m.company_id, m.user_id)) THEN
      RETURN;
    END IF;
    IF p_secret_hash IS NULL OR p_secret_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- A one-time enrolment made and redeemed here (never shown to anyone).
    v_enrol := encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')), 'hex');
    INSERT INTO auth.enrolments (company_id, code_hash, for_user_id, is_shop, device_label, created_by, expires_at)
      VALUES (rc.company_id, v_enrol, rc.user_id, false, 'Récupération', rc.user_id, now() + interval '1 minute');
    SELECT x.device_id INTO v_dev FROM auth.redeem_web_enrolment(v_enrol, p_secret_hash) x;
    IF v_dev IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE auth.recoveries r SET used_at = now(), device_id = v_dev WHERE r.id = rc.id;
    PERFORM auth._event(rc.company_id, rc.user_id, v_dev, 'recovered', NULL);
    PERFORM auth._notify_admins(rc.company_id, rc.user_id, 'owner_recovered', NULL);
    -- The owner himself too (a sole owner sees that a recovery happened, on any of his devices).
    INSERT INTO auth.account_notices (company_id, user_id, kind, subject_user_id) VALUES (rc.company_id, rc.user_id, 'owner_recovered', rc.user_id);
    RETURN QUERY SELECT v_dev, true;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- Ownership and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app.admin_create_company_with_seats(text, text, text, text, text, text, integer) OWNER TO app_owner;
ALTER FUNCTION app._seat_activated(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.owner_not_activated() OWNER TO app_owner;
ALTER FUNCTION app.admin_owners_not_activated(integer) OWNER TO app_owner;
ALTER FUNCTION app.owner_admins_notice() OWNER TO app_owner;
ALTER FUNCTION auth._owner_by_contact(text) OWNER TO app_owner;
ALTER FUNCTION auth.finish_owner_recovery(text, text, text) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.admin_create_company_with_seats(text, text, text, text, text, text, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._seat_activated(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.owner_not_activated() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.admin_owners_not_activated(integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.owner_admins_notice() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.owner_not_activated() TO app_user;
GRANT EXECUTE ON FUNCTION app.owner_admins_notice() TO app_user;

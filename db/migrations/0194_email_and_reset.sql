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

-- =============================================================================================
-- Part S4: e-mail for everyone, change password, password reset (built, switched off), owner
-- notices (plan §4.1, §5 decision 8, §7, §9 0194, §10 T14). REVIEW STOP 3.
-- =============================================================================================
--
-- 5. Every person's own e-mail (app.set_my_email): written on the CALLER's own credential row only (his
--    session: app.current_user_id()), never by an admin for someone else, never by the reset flow; a
--    sleeping owner seat has no session, so nobody can give it an e-mail (app._seat_activated stays
--    false; STOP 2 constraint). Recorded unconfirmed, as auth.finish_setup does.
--    "A confirmed claim beats an unconfirmed one" (plan §4.1.5). The address stays unique (0156 index,
--    kept): when another account holds it UNCONFIRMED, the caller's address goes to a new column
--    email_claim instead (his own row) and the e-mail check code goes there; when he types the code
--    back (auth.finish_email_check), the other account's unconfirmed copy is cleared (only cleared,
--    never set) and that person gets a notice email_cleared asking for another address; the address
--    becomes the caller's, confirmed. Held CONFIRMED by another account -> email_taken, as before.
--    The 0156 / 0157 code check is opened to every person (it was owners only).
--    An owner's change still tells the other owners and admins (recovery_email_set, as 0156).
-- 6. Change password, signed in (POST /v1/web/account/password; session + fresh PIN checked by the API):
--    auth.password_change_context (nothing counted: the API checks the new password's rules first),
--    then auth.begin_password_change counts the try on the PASSWORD counters (0193, never the PIN's)
--    and hands the hash to the API; auth.change_password records the result (5 wrong -> the 0193 lock).
--    Right: the new hash, counters cleared, the person's UNCONFIRMED browsers end (a browser an old
--    password made, still waiting for its PIN); confirmed devices and sessions keep working (plan
--    §5.8); event password_changed + notice to the person. Personal sessions only (not a face login on
--    the shared device). A person with no password of his own (only a sheet, or none) cannot.
-- 7. Password reset by e-mail (plan §7), the same shape as owner recovery (0156) so it is one mechanism:
--    auth.recoveries.purpose 'owner_pin' (0156 rows, the default) | 'password'. Limits SHARED with owner
--    recovery (they count every row of the person): 3 codes an hour, 6 a day, none after 10 wrong in a
--    day. Only a CONFIRMED e-mail gets a code (never a phone, never SMS), only for a person who may log
--    in with a password (auth._password_person of 0193: active, not a shop account, one company).
--    auth.start_password_reset -> the address, or no row (the API answers { ok: true } either way).
--    auth.check_password_reset (request cookie hash + code hash): counted, then compared (5 tries, 10
--    minutes); right -> marks the request checked and returns what the API needs to check the new
--    password (name, phone, e-mail, company): only to the holder of a right code.
--    auth.finish_password_reset: a checked request, same code, not used: the new hash, password
--    counters cleared, the person's unconfirmed browsers end, the request used, his other open reset
--    codes end; event password_reset; notice password_changed to the person and the owner / admins.
--    Touches neither the PIN, nor the confirmed devices, nor their sessions. No device, no session:
--    the person then signs in with the password + his PIN (0193).
--    An owner_pin request never finishes a reset and a password request never finishes an owner
--    recovery (purpose checked on both sides).
-- 8. app.my_notices: a person also sees the notices about himself (new_browser, password_changed,
--    email_cleared, ...). Owners / admins: unchanged.
-- 9. app.my_account(): the caller's own e-mail, whether confirmed, his open claim, whether he has a
--    password of his own (op account.get).
-- 10. REVIEW STOP 3 fixes: (1) a per-company cap on codes sent, 30 a day (password reset and e-mail
--    checks together, auth._company_code_cap; owner recovery is neither counted nor capped), on top of
--    the per-person limits, so a stranger cannot flood a company's mailboxes; over it the API answers the
--    same, nothing is sent.
--    (3) auth.finish_setup: an unconfirmed holder elsewhere -> claim, not email_taken. (4) a right reset
--    code is not counted as a wrong try. (5) auth.finish_email_check locks the two credential rows in
--    user_id order (two crossed claims cannot deadlock). (6) app.set_recovery_email clears email_claim.
--
-- Restated functions (each from its latest CREATE OR REPLACE; body identical except the lines named):
--   auth.start_email_check     from 0156: - the owner-only condition (any person, not a shop session);
--                                         + the code goes to the open claim (email_claim) when there is
--                                         one, else to the unconfirmed e-mail as before.
--   auth.finish_email_check    from 0157: + a confirmed claim clears the other account's unconfirmed copy
--                                         (+ notice email_cleared) and becomes the caller's e-mail; a
--                                         claim whose address got confirmed elsewhere meanwhile ends
--                                         (false); an owner's claim -> recovery_email_set notices.
--                                         The path without a claim is unchanged.
--   auth.finish_owner_recovery from 0194 (S3 part above): + OR rc.purpose <> 'owner_pin' in the first check.
--   app.my_notices             from 0156: + OR n.subject_user_id = n.user_id (his own notices).
--   auth.start_owner_recovery  from 0156 (STOP 3 fix 4): the 10-wrong sum counts a used PASSWORD request's
--                                         attempts in full (a right reset code is never counted). Not under
--                                         the company cap (an owner's recovery is never blocked by others).
--   auth.finish_setup          from 0193 (STOP 3 fix 3): an address held UNCONFIRMED by another account
--                                         no longer blocks the first login: it becomes this person's
--                                         email_claim (his own row; email unchanged); held CONFIRMED
--                                         elsewhere -> email_taken as before.
--   app.set_recovery_email     from 0157 (STOP 3 fix 6): + email_claim = NULL when the address changes.
--   auth.events kind CHECK     from 0193: + email_set, email_cleared, password_changed,
--                                         password_reset_requested, password_reset.
--   auth.account_notices kind CHECK from 0193: + email_cleared.

-- ---------------------------------------------------------------------------------------------
-- 5. Columns and kinds
-- ---------------------------------------------------------------------------------------------

-- An address the person typed that another account holds unconfirmed: his once he confirms it by code.
ALTER TABLE auth.credentials ADD COLUMN email_claim text
  CHECK (email_claim IS NULL OR (email_claim = lower(btrim(email_claim)) AND length(email_claim) <= 254
                                 AND email_claim ~ '^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$'));

ALTER TABLE auth.recoveries ADD COLUMN purpose text NOT NULL DEFAULT 'owner_pin' CHECK (purpose IN ('owner_pin', 'password'));
-- A password reset whose code was typed right (auth.check_password_reset); the finish needs it.
ALTER TABLE auth.recoveries ADD COLUMN checked_at timestamptz;
ALTER TABLE auth.recoveries ADD CONSTRAINT recoveries_checked_check CHECK (checked_at IS NULL OR purpose = 'password');

ALTER TABLE auth.events DROP CONSTRAINT events_kind_check;
ALTER TABLE auth.events ADD CONSTRAINT events_kind_check CHECK (kind IN (
  'enrolment_created', 'device_enrolled', 'pin_set', 'locked', 'unlocked', 'device_revoked',
  'member_created', 'shop_account_created', 'member_deactivated', 'member_reactivated', 'pin_reset', 'role_assigned',
  'member_renamed', 'face_changed', 'enrolment_cancelled',
  'recovery_requested', 'recovered', 'recovery_email_set', 'recovery_email_code', 'recovery_email_verified',
  'recovery_channel_set',
  'credentials_issued', 'account_activated', 'password_set', 'password_locked', 'web_device_by_password',
  'email_set', 'email_cleared', 'password_changed', 'password_reset_requested', 'password_reset'));

ALTER TABLE auth.account_notices DROP CONSTRAINT account_notices_kind_check;
ALTER TABLE auth.account_notices ADD CONSTRAINT account_notices_kind_check
  CHECK (kind IN ('member_locked', 'owner_recovered', 'recovery_email_set', 'recovery_channel_set',
                  'account_activated', 'new_browser', 'password_locked', 'password_changed',
                  'email_cleared'));

-- ---------------------------------------------------------------------------------------------
-- 6. Every person's own e-mail
-- ---------------------------------------------------------------------------------------------

-- STOP 3 fix 1: true when the company already had 30 codes sent in the last 24 h (password reset
-- requests: one auth.recoveries row each; e-mail checks: one recovery_email_code event each). Then no
-- more reset or e-mail check code for anyone of that company that day. Owner recovery (owner_pin) is
-- neither counted nor capped: a stranger must never block the owner's own way back.
CREATE FUNCTION auth._company_code_cap(p_company uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT (SELECT count(*) FROM auth.recoveries r WHERE r.company_id = p_company AND r.purpose = 'password'
              AND r.created_at > now() - interval '1 day')
         + (SELECT count(*) FROM auth.events e WHERE e.company_id = p_company AND e.kind = 'recovery_email_code'
              AND e.at > now() - interval '1 day') >= 30
  $$;

-- The caller sets his own e-mail (the login identifier and, once confirmed, the reset address). Only
-- his own row: no parameter names a person. 'recorded' = his e-mail now, unconfirmed; 'claim' = another
-- account holds it unconfirmed: kept in email_claim until he confirms it by code; 'same' = already his
-- (an open claim is dropped). email_taken: held confirmed by another account.
CREATE FUNCTION app.set_my_email(p_email text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_user uuid := app.current_user_id();
    v_company uuid := app.current_company_id();
    v_email text := lower(btrim(p_email));
    c auth.credentials;
    o auth.credentials;
  BEGIN
    IF v_user IS NULL OR v_company IS NULL
       OR EXISTS (SELECT 1 FROM public.users u WHERE u.id = v_user AND u.is_shop_account) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF v_email IS NULL OR length(v_email) > 254 OR v_email !~ '^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO auth.credentials (user_id) VALUES (v_user) ON CONFLICT (user_id) DO NOTHING;
    SELECT * INTO c FROM auth.credentials cr WHERE cr.user_id = v_user FOR UPDATE;
    IF c.email IS NOT DISTINCT FROM v_email THEN
      IF c.email_claim IS NOT NULL THEN
        UPDATE auth.credentials cr SET email_claim = NULL, email_code_hash = NULL, email_code_until = NULL, email_code_tries = 0
         WHERE cr.user_id = v_user;
      END IF;
      RETURN 'same';
    END IF;
    SELECT * INTO o FROM auth.credentials cr WHERE cr.email = v_email AND cr.user_id <> v_user;
    IF FOUND AND o.email_verified_at IS NOT NULL THEN
      RAISE EXCEPTION 'email_taken';
    END IF;
    IF FOUND THEN
      -- Held unconfirmed by another account: a claim on his own row; his current e-mail stays.
      UPDATE auth.credentials cr SET email_claim = v_email, email_code_hash = NULL, email_code_until = NULL, email_code_tries = 0
       WHERE cr.user_id = v_user;
      PERFORM auth._event(v_company, v_user, NULL, 'email_set', v_user);
      RETURN 'claim';
    END IF;
    BEGIN
      -- Unconfirmed now: e-mail can no longer be the recovery route; SMS it is (as 0157).
      UPDATE auth.credentials cr
         SET email = v_email, email_verified_at = NULL, email_code_hash = NULL, email_code_until = NULL, email_code_tries = 0,
             email_claim = NULL, recovery_channel = 'sms'
       WHERE cr.user_id = v_user;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'email_taken';
    END;
    PERFORM auth._event(v_company, v_user, NULL, 'email_set', v_user);
    -- An owner's e-mail is his recovery e-mail: the other owners and admins are told (as 0156).
    IF app.is_owner() THEN
      PERFORM auth._event_by(v_company, v_user, NULL, 'recovery_email_set', NULL);
      PERFORM auth._notify_admins(v_company, v_user, 'recovery_email_set', NULL);
    END IF;
    RETURN 'recorded';
  END
  $$;

-- The caller's own account: his e-mail, confirmed or not, an open claim, a password of his own.
CREATE FUNCTION app.my_account()
  RETURNS TABLE (email text, email_verified boolean, email_claim text, has_password boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT c.email, coalesce(c.email_verified_at IS NOT NULL, false), c.email_claim,
           coalesce(c.pw_hash IS NOT NULL AND NOT c.pw_temporary, false)
      FROM (SELECT app.current_user_id() AS id) me
      LEFT JOIN auth.credentials c ON c.user_id = me.id
     WHERE me.id IS NOT NULL
  $$;

-- 0156's body - the owner-only condition; + the code goes to the open claim when there is one; + the
-- company cap (STOP 3).
CREATE OR REPLACE FUNCTION auth.start_email_check(p_token_hash text, p_code_hash text) RETURNS TABLE (destination text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    s record;
    c auth.credentials;
  BEGIN
    IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO s FROM auth.session_context(p_token_hash);
    IF NOT FOUND OR s.is_shop THEN
      RETURN;
    END IF;
    SELECT * INTO c FROM auth.credentials cr WHERE cr.user_id = s.user_id FOR UPDATE;
    IF NOT FOUND OR (c.email_claim IS NULL AND (c.email IS NULL OR c.email_verified_at IS NOT NULL)) THEN
      RETURN;
    END IF;
    IF (SELECT count(*) FROM auth.events e WHERE e.user_id = s.user_id AND e.kind = 'recovery_email_code'
          AND e.at > now() - interval '1 hour') >= 3
       OR auth._company_code_cap(s.company_id) THEN
      RETURN;
    END IF;
    UPDATE auth.credentials cr SET email_code_hash = p_code_hash, email_code_until = now() + interval '10 minutes', email_code_tries = 0
     WHERE cr.user_id = s.user_id;
    PERFORM auth._event(s.company_id, s.user_id, s.device_id, 'recovery_email_code', NULL);
    RETURN QUERY SELECT coalesce(c.email_claim, c.email);
  END
  $$;

-- 0157's body + a confirmed claim takes the address from the account holding it unconfirmed; both rows
-- locked in user_id order first (STOP 3).
CREATE OR REPLACE FUNCTION auth.finish_email_check(p_token_hash text, p_code_hash text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    s record;
    c auth.credentials;
    o auth.credentials;
    m record;
    v_other uuid;
  BEGIN
    SELECT * INTO s FROM auth.session_context(p_token_hash);
    IF NOT FOUND OR s.is_shop THEN
      RETURN false;
    END IF;
    -- STOP 3: the caller's row and the claimed address's holder are locked together in user_id order
    -- (two people claiming each other's address at once never deadlock).
    SELECT o2.user_id INTO v_other
      FROM auth.credentials c2 JOIN auth.credentials o2 ON o2.email = c2.email_claim AND o2.user_id <> c2.user_id
     WHERE c2.user_id = s.user_id;
    PERFORM 1 FROM auth.credentials cr WHERE cr.user_id IN (s.user_id, v_other) ORDER BY cr.user_id FOR UPDATE;
    SELECT * INTO c FROM auth.credentials cr WHERE cr.user_id = s.user_id FOR UPDATE;
    IF NOT FOUND OR c.email_code_hash IS NULL OR c.email_code_until <= now() OR c.email_code_tries >= 5 THEN
      RETURN false;
    END IF;
    UPDATE auth.credentials cr SET email_code_tries = cr.email_code_tries + 1 WHERE cr.user_id = s.user_id;
    IF p_code_hash IS DISTINCT FROM c.email_code_hash THEN
      RETURN false;
    END IF;
    IF c.email_claim IS NOT NULL THEN
      SELECT * INTO o FROM auth.credentials cr WHERE cr.email = c.email_claim AND cr.user_id <> s.user_id;
      IF FOUND AND o.user_id IS DISTINCT FROM v_other THEN
        -- The holder changed between the read and the locks (rare): refused this time, the claim stays.
        RETURN false;
      END IF;
      IF FOUND AND o.email_verified_at IS NOT NULL THEN
        -- Confirmed by its holder meanwhile: the claim ends.
        UPDATE auth.credentials cr SET email_claim = NULL, email_code_hash = NULL, email_code_until = NULL, email_code_tries = 0
         WHERE cr.user_id = s.user_id;
        RETURN false;
      END IF;
      IF FOUND THEN
        -- Only cleared, never set: the unconfirmed copy goes; that person is asked for another address.
        -- His open code stays when it is for a claim of his own (it is not for this address).
        UPDATE auth.credentials cr
           SET email = NULL, email_verified_at = NULL,
               email_code_hash = CASE WHEN cr.email_claim IS NULL THEN NULL ELSE cr.email_code_hash END,
               email_code_until = CASE WHEN cr.email_claim IS NULL THEN NULL ELSE cr.email_code_until END,
               email_code_tries = CASE WHEN cr.email_claim IS NULL THEN 0 ELSE cr.email_code_tries END
         WHERE cr.user_id = o.user_id AND cr.email_verified_at IS NULL;
        FOR m IN SELECT mm.company_id FROM public.memberships mm WHERE mm.user_id = o.user_id AND mm.active LOOP
          PERFORM auth._event(m.company_id, o.user_id, NULL, 'email_cleared', s.user_id);
          INSERT INTO auth.account_notices (company_id, user_id, kind, subject_user_id) VALUES (m.company_id, o.user_id, 'email_cleared', o.user_id);
        END LOOP;
      END IF;
      BEGIN
        UPDATE auth.credentials cr
           SET email = c.email_claim, email_claim = NULL, email_verified_at = now(),
               email_code_hash = NULL, email_code_until = NULL, email_code_tries = 0,
               recovery_channel = CASE WHEN cr.phone_e164 IS NULL THEN 'email' ELSE 'sms' END
         WHERE cr.user_id = s.user_id;
      EXCEPTION WHEN unique_violation THEN
        -- Taken by a third account in the meantime: refused (the try stays counted).
        RETURN false;
      END;
      PERFORM auth._event(s.company_id, s.user_id, s.device_id, 'recovery_email_verified', NULL);
      IF EXISTS (SELECT 1 FROM public.memberships mm JOIN public.company_roles r ON r.company_id = mm.company_id AND r.id = mm.role_id
                  WHERE mm.company_id = s.company_id AND mm.user_id = s.user_id AND r.active AND r.is_owner) THEN
        PERFORM auth._notify_admins(s.company_id, s.user_id, 'recovery_email_set', NULL);
      END IF;
      RETURN true;
    END IF;
    UPDATE auth.credentials cr
       SET email_verified_at = now(), email_code_hash = NULL, email_code_until = NULL, email_code_tries = 0,
           recovery_channel = CASE WHEN cr.phone_e164 IS NULL THEN 'email' ELSE cr.recovery_channel END
     WHERE cr.user_id = s.user_id;
    PERFORM auth._event(s.company_id, s.user_id, s.device_id, 'recovery_email_verified', NULL);
    RETURN true;
  END
  $$;

-- 0156's body + a person also sees the notices about himself.
CREATE OR REPLACE FUNCTION app.my_notices()
  RETURNS TABLE (id uuid, kind text, subject_user_id uuid, subject_name text, lock_minutes integer,
                 created_at timestamptz, is_read boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT n.id, n.kind, n.subject_user_id, u.display_name, n.lock_minutes, n.created_at, n.read_at IS NOT NULL
      FROM auth.account_notices n
      JOIN public.users u ON u.id = n.subject_user_id
     WHERE n.company_id = app.current_company_id()
       AND n.user_id = app.current_user_id()
       AND (auth._is_admin(n.company_id, n.user_id) OR n.subject_user_id = n.user_id)
       AND n.created_at > now() - interval '60 days'
     ORDER BY n.created_at DESC, n.id
     LIMIT 30
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Change password, signed in
-- ---------------------------------------------------------------------------------------------

-- The personal session behind a token (not a shop phone, not a face login on the shared device).
CREATE FUNCTION auth._personal_session(p_token_hash text) RETURNS TABLE (user_id uuid, company_id uuid, device_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT s.user_id, s.company_id, s.device_id
      FROM auth.session_context(p_token_hash) s
      JOIN auth.sessions x ON x.token_hash = p_token_hash
     WHERE NOT s.is_shop AND NOT x.shared
  $$;

-- The person's unconfirmed browsers end, with their sessions (the statements of app._issue_credentials, 0193).
CREATE FUNCTION auth._end_unconfirmed(p_user uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    UPDATE auth.sessions s SET revoked_at = now()
      FROM auth.device_secrets ds, public.enrolled_devices d
     WHERE ds.device_id = s.device_id AND d.id = ds.device_id AND d.user_id = p_user
       AND ds.confirm_until IS NOT NULL AND s.revoked_at IS NULL;
    UPDATE public.enrolled_devices d SET revoked_at = now()
      FROM auth.device_secrets ds
     WHERE ds.device_id = d.id AND d.user_id = p_user AND d.revoked_at IS NULL AND ds.confirm_until IS NOT NULL;
  $$;

-- What the API needs to check the new password BEFORE anything is counted (a weak new password never
-- costs a try): the caller's own name, phone, e-mail, company name, and whether he has a password of his
-- own. No row = not a personal session.
CREATE FUNCTION auth.password_change_context(p_token_hash text)
  RETURNS TABLE (display_name text, phone_e164 text, email text, company_name text, has_password boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT u.display_name, c.phone_e164, c.email, co.name, coalesce(c.pw_hash IS NOT NULL AND NOT c.pw_temporary, false)
      FROM auth._personal_session(p_token_hash) s
      JOIN public.users u ON u.id = s.user_id
      JOIN public.companies co ON co.id = s.company_id
      LEFT JOIN auth.credentials c ON c.user_id = s.user_id
  $$;

-- Step 1: count the try on the password counters (as auth.begin_password_login, 0193), then hand the
-- hash to the API. usable = false (locked, or only an access sheet): the API compares nothing and
-- reports a wrong password. No row = no personal session, no password.
CREATE FUNCTION auth.begin_password_change(p_token_hash text)
  RETURNS TABLE (pw_hash text, usable boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    s record;
    c auth.credentials;
  BEGIN
    SELECT * INTO s FROM auth._personal_session(p_token_hash);
    IF NOT FOUND THEN
      RETURN;
    END IF;
    SELECT * INTO c FROM auth.credentials cr WHERE cr.user_id = s.user_id AND cr.pw_hash IS NOT NULL FOR UPDATE;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    IF c.pw_locked_until IS NOT NULL AND c.pw_locked_until <= now() THEN
      c.pw_locked_until := NULL;
      c.pw_failed_count := 0;
    END IF;
    c.pw_failed_count := c.pw_failed_count + 1;
    IF c.pw_locked_until IS NULL AND c.pw_failed_count > 5 THEN
      c := auth._apply_pw_lock(c, s.company_id);
    END IF;
    UPDATE auth.credentials cr
       SET pw_failed_count = c.pw_failed_count, pw_locked_until = c.pw_locked_until, pw_lock_count = c.pw_lock_count
     WHERE cr.user_id = s.user_id;
    RETURN QUERY SELECT c.pw_hash, c.pw_locked_until IS NULL AND NOT c.pw_temporary;
  END
  $$;

-- Step 2: the API's comparison of the current password (p_old_hash = the hash step 1 gave). Wrong: locks
-- once 5 tries are counted. Right (counted, not locked, the same hash still stored, his own password):
-- the new hash; counters cleared; his unconfirmed browsers end; confirmed devices and sessions stay.
CREATE FUNCTION auth.change_password(p_token_hash text, p_ok boolean, p_old_hash text, p_new_hash text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    s record;
    c auth.credentials;
  BEGIN
    SELECT * INTO s FROM auth._personal_session(p_token_hash);
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    SELECT * INTO c FROM auth.credentials cr WHERE cr.user_id = s.user_id AND cr.pw_hash IS NOT NULL FOR UPDATE;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    IF p_ok IS NOT TRUE THEN
      IF c.pw_locked_until IS NULL AND c.pw_failed_count >= 5 THEN
        c := auth._apply_pw_lock(c, s.company_id);
        UPDATE auth.credentials cr SET pw_locked_until = c.pw_locked_until, pw_lock_count = c.pw_lock_count
         WHERE cr.user_id = s.user_id;
      END IF;
      RETURN false;
    END IF;
    IF c.pw_locked_until IS NOT NULL OR c.pw_failed_count < 1 OR c.pw_temporary
       OR p_old_hash IS DISTINCT FROM c.pw_hash THEN
      RETURN false;
    END IF;
    IF NOT auth._pw_hash_ok(p_new_hash) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE auth.credentials cr
       SET pw_hash = p_new_hash, pw_set_at = now(), pw_temporary = false, pw_expires_at = NULL,
           pw_failed_count = 0, pw_locked_until = NULL, pw_lock_count = 0
     WHERE cr.user_id = s.user_id;
    PERFORM auth._end_unconfirmed(s.user_id);
    PERFORM auth._event(s.company_id, s.user_id, s.device_id, 'password_changed', s.user_id);
    INSERT INTO auth.account_notices (company_id, user_id, kind, subject_user_id) VALUES (s.company_id, s.user_id, 'password_changed', s.user_id);
    RETURN true;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Password reset by a confirmed e-mail (switched off until a provider is set: the API answers 503)
-- ---------------------------------------------------------------------------------------------

-- 0194 S3's body + only an owner_pin request finishes an owner recovery.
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
    IF NOT FOUND OR rc.used_at IS NOT NULL OR rc.expires_at <= now() OR rc.attempts >= 5 OR rc.purpose <> 'owner_pin' THEN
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

-- Step 1. A reset code for the person behind a CONFIRMED e-mail (never a phone). Returns the address, or
-- no row (unknown, unconfirmed, a phone, two companies, shop account, inactive, or the limits SHARED
-- with owner recovery: 3 an hour, 6 a day, none after 10 wrong codes in a day). Earlier open codes stay
-- valid (nobody can kill a person's code by asking for another one).
CREATE FUNCTION auth.start_password_reset(p_contact text, p_request_hash text, p_code_hash text)
  RETURNS TABLE (destination text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    p record;
  BEGIN
    IF p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$' OR p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT x.user_id, x.company_id, c.email INTO p
      FROM auth._password_person(p_contact) x
      JOIN auth.credentials c ON c.user_id = x.user_id
     WHERE c.email = p_contact AND c.email_verified_at IS NOT NULL;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    PERFORM 1 FROM auth.credentials c WHERE c.user_id = p.user_id FOR UPDATE;
    IF (SELECT count(*) FROM auth.recoveries r WHERE r.user_id = p.user_id AND r.created_at > now() - interval '1 hour') >= 3
       OR (SELECT count(*) FROM auth.recoveries r WHERE r.user_id = p.user_id AND r.created_at > now() - interval '1 day') >= 6
       OR (SELECT coalesce(sum(CASE WHEN r.used_at IS NULL OR r.purpose = 'password' THEN r.attempts ELSE r.attempts - 1 END), 0)
             FROM auth.recoveries r WHERE r.user_id = p.user_id AND r.created_at > now() - interval '1 day') >= 10
       OR auth._company_code_cap(p.company_id) THEN
      RETURN;
    END IF;
    INSERT INTO auth.recoveries (company_id, user_id, channel, request_hash, code_hash, expires_at, purpose)
      VALUES (p.company_id, p.user_id, 'email', p_request_hash, p_code_hash, now() + interval '10 minutes', 'password');
    PERFORM auth._event(p.company_id, p.user_id, NULL, 'password_reset_requested', NULL);
    RETURN QUERY SELECT p.email;
  END
  $$;

-- Step 2. The browser holding the request types the code: counted first (5 tries, 10 minutes), then
-- compared. Right -> the request is checked (the count taken back: only wrong codes count), and the API
-- gets what the password rules need (only the holder of a right code ever sees it). No row = refused.
CREATE FUNCTION auth.check_password_reset(p_request_hash text, p_code_hash text)
  RETURNS TABLE (display_name text, phone_e164 text, email text, company_name text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    rc auth.recoveries;
  BEGIN
    SELECT * INTO rc FROM auth.recoveries r WHERE r.request_hash = p_request_hash FOR UPDATE;
    IF NOT FOUND OR rc.purpose <> 'password' OR rc.used_at IS NOT NULL OR rc.expires_at <= now() OR rc.attempts >= 5 THEN
      RETURN;
    END IF;
    UPDATE auth.recoveries r SET attempts = r.attempts + 1 WHERE r.id = rc.id;
    IF p_code_hash IS DISTINCT FROM rc.code_hash THEN
      RETURN;
    END IF;
    -- A right code is not a wrong try (STOP 3): the count goes back; a retry after weak_password costs nothing.
    UPDATE auth.recoveries r SET checked_at = now(), attempts = r.attempts - 1 WHERE r.id = rc.id;
    RETURN QUERY
      SELECT u.display_name, c.phone_e164, c.email, co.name
        FROM public.users u
        JOIN auth.credentials c ON c.user_id = u.id
        JOIN public.companies co ON co.id = rc.company_id
       WHERE u.id = rc.user_id;
  END
  $$;

-- Step 3. A checked request, the same code, not used, not past: the person's new password (hash made
-- by the API). Still a person who may log in with a password, with that confirmed e-mail. Counters
-- cleared, unconfirmed browsers end, his other open reset codes end. PIN, confirmed devices and their
-- sessions untouched. false = refused.
CREATE FUNCTION auth.finish_password_reset(p_request_hash text, p_code_hash text, p_pw_hash text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    rc auth.recoveries;
    c auth.credentials;
  BEGIN
    SELECT * INTO rc FROM auth.recoveries r WHERE r.request_hash = p_request_hash FOR UPDATE;
    IF NOT FOUND OR rc.purpose <> 'password' OR rc.used_at IS NOT NULL OR rc.expires_at <= now()
       OR rc.checked_at IS NULL OR p_code_hash IS DISTINCT FROM rc.code_hash THEN
      RETURN false;
    END IF;
    SELECT * INTO c FROM auth.credentials cr WHERE cr.user_id = rc.user_id FOR UPDATE;
    IF NOT FOUND OR c.email IS NULL OR c.email_verified_at IS NULL
       OR NOT EXISTS (SELECT 1 FROM auth._password_person(c.email) x WHERE x.user_id = rc.user_id AND x.company_id = rc.company_id) THEN
      RETURN false;
    END IF;
    IF NOT auth._pw_hash_ok(p_pw_hash) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE auth.credentials cr
       SET pw_hash = p_pw_hash, pw_set_at = now(), pw_temporary = false, pw_expires_at = NULL,
           pw_failed_count = 0, pw_locked_until = NULL, pw_lock_count = 0
     WHERE cr.user_id = rc.user_id;
    PERFORM auth._end_unconfirmed(rc.user_id);
    UPDATE auth.recoveries r SET used_at = now() WHERE r.id = rc.id;
    UPDATE auth.recoveries r SET expires_at = now()
     WHERE r.user_id = rc.user_id AND r.purpose = 'password' AND r.used_at IS NULL AND r.expires_at > now();
    PERFORM auth._event(rc.company_id, rc.user_id, NULL, 'password_reset', NULL);
    PERFORM auth._notify_admins(rc.company_id, rc.user_id, 'password_changed', NULL);
    INSERT INTO auth.account_notices (company_id, user_id, kind, subject_user_id) VALUES (rc.company_id, rc.user_id, 'password_changed', rc.user_id);
    RETURN true;
  END
  $$;


-- ---------------------------------------------------------------------------------------------
-- 9. REVIEW STOP 3 restatements
-- ---------------------------------------------------------------------------------------------

-- 0156's body; the 10-wrong sum counts a used password request in full (a right reset code is never
-- counted). NOT the company cap: strangers must never be able to block the owner's own recovery.
CREATE OR REPLACE FUNCTION auth.start_owner_recovery(p_contact text, p_request_hash text, p_code_hash text)
  RETURNS TABLE (channel text, destination text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    o record;
  BEGIN
    IF p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$' OR p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO o FROM auth._owner_by_contact(p_contact);
    IF NOT FOUND THEN
      RETURN;
    END IF;
    PERFORM 1 FROM auth.credentials c WHERE c.user_id = o.user_id FOR UPDATE;
    IF (SELECT count(*) FROM auth.recoveries r WHERE r.user_id = o.user_id AND r.created_at > now() - interval '1 hour') >= 3
       OR (SELECT count(*) FROM auth.recoveries r WHERE r.user_id = o.user_id AND r.created_at > now() - interval '1 day') >= 6
       OR (SELECT coalesce(sum(CASE WHEN r.used_at IS NULL OR r.purpose = 'password' THEN r.attempts ELSE r.attempts - 1 END), 0)
             FROM auth.recoveries r WHERE r.user_id = o.user_id AND r.created_at > now() - interval '1 day') >= 10 THEN
      RETURN;
    END IF;
    INSERT INTO auth.recoveries (company_id, user_id, channel, request_hash, code_hash, expires_at)
      VALUES (o.company_id, o.user_id, o.channel, p_request_hash, p_code_hash, now() + interval '10 minutes');
    PERFORM auth._event(o.company_id, o.user_id, NULL, 'recovery_requested', NULL);
    RETURN QUERY SELECT o.channel, o.destination;
  END
  $$;

-- 0193's body + an address held UNCONFIRMED by another account becomes this person's claim (his own row,
-- his e-mail unchanged until he confirms it by code) instead of email_taken; held CONFIRMED -> email_taken.
CREATE OR REPLACE FUNCTION auth.finish_setup(p_secret_hash text, p_email text, p_pw_hash text)
  RETURNS TABLE (needs_pin boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    d record;
    c auth.credentials;
    v_email text := lower(btrim(p_email));
    v_confirmed boolean;
  BEGIN
    SELECT x.user_id, x.company_id, x.device_id INTO d
      FROM auth._personal_device(p_secret_hash) x
      JOIN auth.device_secrets ds ON ds.device_id = x.device_id
     WHERE ds.must_setup;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    IF v_email IS NULL OR length(v_email) > 254 OR v_email !~ '^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$'
       OR NOT auth._pw_hash_ok(p_pw_hash) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- Lock order as auth.set_pin: the credential first, then the device row.
    SELECT * INTO c FROM auth.credentials cr WHERE cr.user_id = d.user_id FOR UPDATE;
    PERFORM 1 FROM auth.device_secrets ds WHERE ds.device_id = d.device_id AND ds.must_setup FOR UPDATE;
    IF NOT FOUND OR c.user_id IS NULL OR NOT c.pw_temporary THEN
      RETURN;
    END IF;
    SELECT o.email_verified_at IS NOT NULL INTO v_confirmed FROM auth.credentials o WHERE o.email = v_email AND o.user_id <> d.user_id;
    IF v_confirmed THEN
      RAISE EXCEPTION 'email_taken';
    END IF;
    IF v_confirmed IS NOT NULL THEN
      -- Held unconfirmed elsewhere: a claim on HIS row only; the other account is not touched.
      UPDATE auth.credentials cr
         SET email_claim = v_email, email_code_hash = NULL, email_code_until = NULL, email_code_tries = 0,
             pw_hash = p_pw_hash, pw_set_at = now(), pw_temporary = false, pw_expires_at = NULL,
             pw_failed_count = 0, pw_locked_until = NULL, pw_lock_count = 0
       WHERE cr.user_id = d.user_id;
    ELSE
    BEGIN
      UPDATE auth.credentials cr
         SET email = v_email,
             email_verified_at = CASE WHEN cr.email IS NOT DISTINCT FROM v_email THEN cr.email_verified_at END,
             email_code_hash = CASE WHEN cr.email IS NOT DISTINCT FROM v_email THEN cr.email_code_hash END,
             email_code_until = CASE WHEN cr.email IS NOT DISTINCT FROM v_email THEN cr.email_code_until END,
             email_code_tries = CASE WHEN cr.email IS NOT DISTINCT FROM v_email THEN cr.email_code_tries ELSE 0 END,
             recovery_channel = CASE WHEN cr.email IS NOT DISTINCT FROM v_email THEN cr.recovery_channel ELSE 'sms' END,
             email_claim = NULL,
             pw_hash = p_pw_hash, pw_set_at = now(), pw_temporary = false, pw_expires_at = NULL,
             pw_failed_count = 0, pw_locked_until = NULL, pw_lock_count = 0
       WHERE cr.user_id = d.user_id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'email_taken';
    END;
    END IF;
    UPDATE auth.device_secrets ds SET must_setup = false WHERE ds.device_id = d.device_id;
    PERFORM auth._event(d.company_id, d.user_id, d.device_id, 'password_set', NULL);
    RETURN QUERY SELECT ds.may_set_pin AND coalesce(ds.may_set_pin_until > now(), false)
                   FROM auth.device_secrets ds WHERE ds.device_id = d.device_id;
  END
  $$;

-- 0157's body + a new address also drops an open claim.
CREATE OR REPLACE FUNCTION app.set_recovery_email(p_email text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_user uuid := app.current_user_id();
    v_company uuid := app.current_company_id();
    v_email text := nullif(lower(btrim(p_email)), '');
  BEGIN
    IF v_user IS NULL OR NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF v_email IS NOT NULL AND v_email !~ '^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_email IS NOT NULL AND EXISTS (SELECT 1 FROM auth.credentials c WHERE c.email = v_email AND c.user_id <> v_user) THEN
      RAISE EXCEPTION 'email_taken';
    END IF;
    INSERT INTO auth.credentials (user_id) VALUES (v_user) ON CONFLICT (user_id) DO NOTHING;
    BEGIN
      -- Unverified now: e-mail can no longer be the route; SMS it is (CHECK ..._ready_check).
      UPDATE auth.credentials c
         SET email = v_email, email_verified_at = NULL, email_code_hash = NULL, email_code_until = NULL, email_code_tries = 0,
             recovery_channel = 'sms', email_claim = NULL
       WHERE c.user_id = v_user AND c.email IS DISTINCT FROM v_email;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'email_taken';
    END;
    IF FOUND THEN
      PERFORM auth._event_by(v_company, v_user, NULL, 'recovery_email_set', NULL);
      PERFORM auth._notify_admins(v_company, v_user, 'recovery_email_set', NULL);
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- S4 ownership and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION auth._company_code_cap(uuid) OWNER TO app_owner;
ALTER FUNCTION auth.start_owner_recovery(text, text, text) OWNER TO app_owner;
ALTER FUNCTION auth.finish_setup(text, text, text) OWNER TO app_owner;
ALTER FUNCTION app.set_recovery_email(text) OWNER TO app_owner;
ALTER FUNCTION app.set_my_email(text) OWNER TO app_owner;
ALTER FUNCTION app.my_account() OWNER TO app_owner;
ALTER FUNCTION auth.start_email_check(text, text) OWNER TO app_owner;
ALTER FUNCTION auth.finish_email_check(text, text) OWNER TO app_owner;
ALTER FUNCTION app.my_notices() OWNER TO app_owner;
ALTER FUNCTION auth._personal_session(text) OWNER TO app_owner;
ALTER FUNCTION auth._end_unconfirmed(uuid) OWNER TO app_owner;
ALTER FUNCTION auth.password_change_context(text) OWNER TO app_owner;
ALTER FUNCTION auth.begin_password_change(text) OWNER TO app_owner;
ALTER FUNCTION auth.change_password(text, boolean, text, text) OWNER TO app_owner;
ALTER FUNCTION auth.finish_owner_recovery(text, text, text) OWNER TO app_owner;
ALTER FUNCTION auth.start_password_reset(text, text, text) OWNER TO app_owner;
ALTER FUNCTION auth.check_password_reset(text, text) OWNER TO app_owner;
ALTER FUNCTION auth.finish_password_reset(text, text, text) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION auth._company_code_cap(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_my_email(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.my_account() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._personal_session(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._end_unconfirmed(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.password_change_context(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.begin_password_change(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.change_password(text, boolean, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.start_password_reset(text, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.check_password_reset(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.finish_password_reset(text, text, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.set_my_email(text) TO app_user;
GRANT EXECUTE ON FUNCTION app.my_account() TO app_user;
GRANT EXECUTE ON FUNCTION auth.password_change_context(text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.begin_password_change(text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.change_password(text, boolean, text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.start_password_reset(text, text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.check_password_reset(text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.finish_password_reset(text, text, text) TO app_auth;

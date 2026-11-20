-- 0193: password login on a new browser, access sheets, first-login set-up (credential onboarding S1,
-- plan docs/superpowers/plans/2026-11-20-credential-onboarding.md §3-§5, §9). REVIEW STOP 1.
--
-- 1. auth.credentials gets a password: pw_hash (argon2id, made by the API with PIN_PEPPER as secret;
--    the database never sees a password: only 'argon2id$m$t$p$<salt hex>$<hash hex>'), pw_temporary +
--    pw_expires_at (an access sheet: single use, 7 days), and its OWN wrong-try counters (pw_failed_count,
--    pw_locked_until, pw_lock_count). Wrong passwords never touch the PIN counters (failed_count,
--    locked_at): the identifier (phone, e-mail) is known to strangers, who must not be able to lock
--    anyone's PIN from the internet.
-- 2. Password tries are COUNTED BEFORE COMPARED, like the PIN (0038): auth.begin_password_login counts
--    under the credential's row lock and hands the hash to the API; auth.finish_password_login records
--    the result. More than 5 counted tries without success -> locked (20 parallel tries make at most 5
--    comparisons). 5 wrong -> 15 minutes, then 30, 60, ... at most 24 h (auth._lock_minutes of 0156),
--    for EVERYBODY (owner included), never "until unlocked": a password lock only stops new-browser
--    sign-ins; devices already set up keep working with the PIN. A right password starts the scale
--    again. Each lock: event + notice password_locked to the owner and admins.
-- 3. A right password does not open a session: it makes this browser a device of the person (an
--    internal one-time enrolment made and redeemed inside, as auth.finish_owner_recovery of 0156); the
--    6-digit PIN then opens the session (auth.begin_login / finish_login, unchanged counting). The new
--    device is UNCONFIRMED (device_secrets.confirm_until): 15 minutes for a password, 24 h for an access
--    sheet (the set-up right); the first right PIN confirms it (finish_login clears confirm_until and
--    leaves a new_browser notice for the person and for the owner / admins). Past confirm_until the
--    device is not a device (auth._personal_device). At most 3 unconfirmed devices per person (too_many).
--    The password never gives a PIN right over an existing PIN: an access sheet gives the new browser
--    the 24-hour right to choose the PIN only when the person has none; a permanent password never does
--    (a person with no PIN gets next = 'no_pin' and no device).
-- 4. An access sheet's browser carries must_setup: while set, auth.web_state answers needs_setup,
--    auth.pin_context / auth.set_pin refuse, auth.begin_login / auth.finish_login give nothing (no PIN,
--    no session, no op). auth.finish_setup writes the e-mail + the new password hash and clears it.
--    The sheet is consumed at its first right use (pw_expires_at = now()); its hash stays until the
--    set-up so the API can refuse the temporary password as the new one (auth.setup_context).
-- 5. app.issue_credentials(user, pw_hash, days): owner or users.manage within the 0039 / 0041 limits
--    (never an owner, never a stronger role, never a shop account, never a person of another company);
--    a new sheet replaces the previous one and ends the person's unconfirmed browsers. The API makes
--    the password; only its hash comes here (POST /v1/auth/credentials, op people.issue_credentials).
--    app.admin_issue_credentials(company, user, hash, days): the Mosaid staff path, no session, granted
--    to nobody (a back-office definer wrapper / the admin login), the owner seat included. Both use one
--    core, app._issue_credentials.
-- 6. People in two companies, shop accounts, inactive people / memberships: no password login (same
--    answer as a wrong password). A shared-device browser is refused by the API before anything is
--    counted (auth.shared_device).
--
-- Restated functions (each from its latest CREATE OR REPLACE; body identical except the lines named):
--   auth._personal_device   from 0038: + an unconfirmed device past confirm_until is not a device.
--   auth.web_state          from 0155: + WHEN ds.must_setup THEN 'needs_setup' (first, personal branch).
--   auth.pin_context        from 0041: + AND NOT ds.must_setup.
--   auth.set_pin            from 0156: + AND NOT ds.must_setup (first read and the re-read under lock).
--   auth.begin_login        from 0038: + a must_setup device returns no row (nothing counted).
--   auth.finish_login       from 0038: + a must_setup device returns NULL; after the session insert, the
--                                      first right PIN clears confirm_until + new_browser notices.
--   auth.revoke_web_device  from 0155: the personal device is looked up with the new
--                                      auth._personal_device_any (= 0038's _personal_device, no
--                                      confirm_until line), so an unconfirmed device past its time is
--                                      still revoked when its browser re-enrols / signs in (STOP 1 fix).
--   app.list_members        from 0156: + has_password, invited_until (DROP + CREATE: new columns).
--   auth.events kind CHECK  from 0157: + credentials_issued, account_activated, password_set,
--                                      password_locked, web_device_by_password.
--   auth.account_notices kind CHECK from 0157: + account_activated, new_browser, password_locked,
--                                      password_changed; the lock_minutes CHECK of 0156 (unnamed,
--                                      account_notices_check) also allows password_locked.
-- Migration range of this work: 0193-0194.

-- ---------------------------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------------------------

-- Exactly what api/src/auth/password.ts accepts (parseStored): argon2id, memory 19456-65536 KiB,
-- passes 2-10, parallelism 1, 16-byte salt, 32-byte tag, hex. Nothing else (a clear password can never
-- be stored here by mistake). CASE: the casts run only on a text that matched.
CREATE FUNCTION auth._pw_hash_ok(p text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT CASE WHEN p ~ '^argon2id\$[0-9]{5}\$[0-9]{1,2}\$1\$[0-9a-f]{32}\$[0-9a-f]{64}$'
                THEN split_part(p, '$', 2)::integer BETWEEN 19456 AND 65536
                 AND split_part(p, '$', 3)::integer BETWEEN 2 AND 10
                ELSE false END
  $$;

-- The same rule written out (a CHECK does not depend on the function).
ALTER TABLE auth.credentials ADD COLUMN pw_hash text
  CHECK (pw_hash IS NULL OR CASE WHEN pw_hash ~ '^argon2id\$[0-9]{5}\$[0-9]{1,2}\$1\$[0-9a-f]{32}\$[0-9a-f]{64}$'
                                 THEN split_part(pw_hash, '$', 2)::integer BETWEEN 19456 AND 65536
                                  AND split_part(pw_hash, '$', 3)::integer BETWEEN 2 AND 10
                                 ELSE false END);
ALTER TABLE auth.credentials ADD COLUMN pw_set_at timestamptz;
ALTER TABLE auth.credentials ADD COLUMN pw_temporary boolean NOT NULL DEFAULT false;
ALTER TABLE auth.credentials ADD COLUMN pw_expires_at timestamptz;
ALTER TABLE auth.credentials ADD COLUMN pw_failed_count integer NOT NULL DEFAULT 0 CHECK (pw_failed_count >= 0);
ALTER TABLE auth.credentials ADD COLUMN pw_locked_until timestamptz;
ALTER TABLE auth.credentials ADD COLUMN pw_lock_count integer NOT NULL DEFAULT 0 CHECK (pw_lock_count >= 0);
-- A temporary password always has its hash and its end.
ALTER TABLE auth.credentials ADD CONSTRAINT credentials_pw_temporary_check
  CHECK (NOT pw_temporary OR (pw_hash IS NOT NULL AND pw_expires_at IS NOT NULL));

-- must_setup: this browser came from an access sheet and has not finished the set-up.
-- confirm_until: NULL = confirmed (every device made before 0193, and any device once a right PIN
-- was typed on it); else the device lives until then.
ALTER TABLE auth.device_secrets ADD COLUMN must_setup boolean NOT NULL DEFAULT false;
ALTER TABLE auth.device_secrets ADD COLUMN confirm_until timestamptz;
ALTER TABLE auth.device_secrets ADD CONSTRAINT device_secrets_must_setup_check
  CHECK (NOT must_setup OR (NOT is_shop AND confirm_until IS NOT NULL));

-- ---------------------------------------------------------------------------------------------
-- 2. Event and notice kinds
-- ---------------------------------------------------------------------------------------------

ALTER TABLE auth.events DROP CONSTRAINT events_kind_check;
ALTER TABLE auth.events ADD CONSTRAINT events_kind_check CHECK (kind IN (
  'enrolment_created', 'device_enrolled', 'pin_set', 'locked', 'unlocked', 'device_revoked',
  'member_created', 'shop_account_created', 'member_deactivated', 'member_reactivated', 'pin_reset', 'role_assigned',
  'member_renamed', 'face_changed', 'enrolment_cancelled',
  'recovery_requested', 'recovered', 'recovery_email_set', 'recovery_email_code', 'recovery_email_verified',
  'recovery_channel_set',
  'credentials_issued', 'account_activated', 'password_set', 'password_locked', 'web_device_by_password'));

ALTER TABLE auth.account_notices DROP CONSTRAINT account_notices_kind_check;
ALTER TABLE auth.account_notices ADD CONSTRAINT account_notices_kind_check
  CHECK (kind IN ('member_locked', 'owner_recovered', 'recovery_email_set', 'recovery_channel_set',
                  'account_activated', 'new_browser', 'password_locked', 'password_changed'));
-- 0156's CHECK (kind = 'member_locked' OR lock_minutes IS NULL), now named, + password_locked.
ALTER TABLE auth.account_notices DROP CONSTRAINT account_notices_check;
ALTER TABLE auth.account_notices ADD CONSTRAINT account_notices_minutes_check
  CHECK (kind IN ('member_locked', 'password_locked') OR lock_minutes IS NULL);

-- ---------------------------------------------------------------------------------------------
-- 3. Restated: an unconfirmed device past its time is not a device (0038 body + one line)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION auth._personal_device(p_secret_hash text) RETURNS TABLE (user_id uuid, company_id uuid, device_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT d.user_id, d.company_id, d.id
      FROM auth.device_secrets ds
      JOIN public.enrolled_devices d ON d.id = ds.device_id
      JOIN public.users u ON u.id = d.user_id
      JOIN public.memberships m ON m.company_id = d.company_id AND m.user_id = d.user_id
     WHERE ds.secret_hash = p_secret_hash
       AND NOT ds.is_shop
       AND d.revoked_at IS NULL
       AND u.active AND NOT u.is_shop_account
       AND m.active
       AND (ds.confirm_until IS NULL OR ds.confirm_until > now())
  $$;

-- 0038's _personal_device without the confirm_until line: an active personal device whatever its
-- confirmation, for revoking only (STOP 1 fix: a browser holding an unconfirmed device past its time
-- must still revoke it when it re-enrols or signs in again).
CREATE FUNCTION auth._personal_device_any(p_secret_hash text) RETURNS TABLE (user_id uuid, company_id uuid, device_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT d.user_id, d.company_id, d.id
      FROM auth.device_secrets ds
      JOIN public.enrolled_devices d ON d.id = ds.device_id
      JOIN public.users u ON u.id = d.user_id
      JOIN public.memberships m ON m.company_id = d.company_id AND m.user_id = d.user_id
     WHERE ds.secret_hash = p_secret_hash
       AND NOT ds.is_shop
       AND d.revoked_at IS NULL
       AND u.active AND NOT u.is_shop_account
       AND m.active
  $$;

-- 0155's body; the personal device is looked up with _personal_device_any (one line).
CREATE OR REPLACE FUNCTION auth.revoke_web_device(p_secret_hash text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    d record;
  BEGIN
    SELECT p.user_id, p.company_id, p.device_id INTO d FROM auth._personal_device_any(p_secret_hash) p;
    IF NOT FOUND THEN
      SELECT s.shop_user_id AS user_id, s.company_id, s.device_id INTO d FROM auth._shared_device(p_secret_hash) s;
      IF NOT FOUND THEN
        RETURN false;
      END IF;
    END IF;
    UPDATE public.enrolled_devices SET revoked_at = now() WHERE id = d.device_id AND revoked_at IS NULL;
    UPDATE auth.sessions SET revoked_at = now() WHERE device_id = d.device_id AND revoked_at IS NULL;
    PERFORM auth._event(d.company_id, d.user_id, d.device_id, 'device_revoked', d.user_id);
    RETURN true;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Restated: must_setup blocks the PIN and the session
-- ---------------------------------------------------------------------------------------------

-- 0155's body + needs_setup first.
CREATE OR REPLACE FUNCTION auth.web_state(p_secret_hash text, p_token_hash text)
  RETURNS TABLE (state text, display_name text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT CASE
             WHEN ds.must_setup THEN 'needs_setup'
             WHEN ds.may_set_pin AND ds.may_set_pin_until > now() THEN 'needs_pin'
             WHEN EXISTS (SELECT 1 FROM auth.session_context(p_token_hash) s WHERE s.device_id = d.device_id) THEN 'signed_in'
             ELSE 'signed_out'
           END,
           u.display_name
      FROM auth._personal_device(p_secret_hash) d
      JOIN auth.device_secrets ds ON ds.device_id = d.device_id
      JOIN public.users u ON u.id = d.user_id
    UNION ALL
    SELECT CASE WHEN p.user_id IS NOT NULL THEN 'signed_in' ELSE 'shared' END,
           coalesce(pu.display_name, su.display_name)
      FROM auth._shared_device(p_secret_hash) d
      JOIN public.users su ON su.id = d.shop_user_id
      LEFT JOIN LATERAL (SELECT s.user_id FROM auth.session_context(p_token_hash) s
                          WHERE s.device_id = d.device_id AND NOT s.is_shop) p ON true
      LEFT JOIN public.users pu ON pu.id = p.user_id
  $$;

-- 0041's body + not while must_setup.
CREATE OR REPLACE FUNCTION auth.pin_context(p_secret_hash text) RETURNS TABLE (user_id uuid, phone_e164 text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT d.user_id, c.phone_e164
      FROM auth.device_secrets ds
      JOIN auth._personal_device(p_secret_hash) d ON d.device_id = ds.device_id
      LEFT JOIN auth.credentials c ON c.user_id = d.user_id
     WHERE ds.secret_hash = p_secret_hash AND ds.may_set_pin AND ds.may_set_pin_until > now()
       AND NOT ds.must_setup
  $$;

-- 0156's body + not while must_setup (first read and the re-read under the lock).
CREATE OR REPLACE FUNCTION auth.set_pin(p_device_secret_hash text, p_pin_hash text, p_pin_salt text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    v_user uuid;
    v_company uuid;
    v_device uuid;
    v_was_locked boolean;
  BEGIN
    SELECT d.user_id, d.company_id, d.device_id INTO v_user, v_company, v_device
      FROM auth._personal_device(p_device_secret_hash) d
      JOIN auth.device_secrets ds ON ds.device_id = d.device_id
     WHERE ds.may_set_pin AND ds.may_set_pin_until > now()
       AND NOT ds.must_setup;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    IF p_pin_hash IS NULL OR p_pin_salt IS NULL OR btrim(p_pin_hash) = '' OR btrim(p_pin_salt) = ''
       OR length(p_pin_hash) > 512 OR length(p_pin_salt) > 512 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    INSERT INTO auth.credentials (user_id) VALUES (v_user) ON CONFLICT (user_id) DO NOTHING;
    SELECT c.locked_at IS NOT NULL INTO v_was_locked FROM auth.credentials c WHERE c.user_id = v_user FOR UPDATE;
    -- Read again under the lock (a new statement sees what committed meanwhile).
    PERFORM 1 FROM auth.device_secrets ds
      WHERE ds.device_id = v_device AND ds.may_set_pin AND ds.may_set_pin_until > now()
        AND NOT ds.must_setup
      FOR UPDATE;
    IF NOT FOUND THEN
      RETURN false;
    END IF;

    UPDATE auth.credentials c
       SET pin_hash = p_pin_hash, pin_salt = p_pin_salt, pin_set_at = now(), failed_count = 0, locked_at = NULL,
           locked_until = NULL, lock_count = 0
     WHERE c.user_id = v_user;
    UPDATE auth.device_secrets ds SET may_set_pin = false, may_set_pin_until = NULL
      FROM public.enrolled_devices d
     WHERE d.id = ds.device_id AND d.user_id = v_user AND ds.may_set_pin;
    UPDATE auth.sessions s SET revoked_at = now() WHERE s.user_id = v_user AND s.revoked_at IS NULL;
    PERFORM auth._event(v_company, v_user, v_device, 'pin_set', NULL);
    IF v_was_locked THEN
      PERFORM auth._event(v_company, v_user, v_device, 'unlocked', NULL);
    END IF;
    RETURN true;
  END
  $$;

-- 0038's body + a must_setup device returns no row (nothing counted).
CREATE OR REPLACE FUNCTION auth.begin_login(p_secret_hash text)
  RETURNS TABLE (user_id uuid, pin_hash text, pin_salt text, locked boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    d record;
    c auth.credentials;
  BEGIN
    SELECT * INTO d FROM auth._personal_device(p_secret_hash);
    IF NOT FOUND THEN
      RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM auth.device_secrets ds WHERE ds.device_id = d.device_id AND ds.must_setup) THEN
      RETURN;
    END IF;
    c := auth._count_attempt(d.user_id, d.company_id, d.device_id);
    IF c.user_id IS NULL THEN
      RETURN;
    END IF;
    RETURN QUERY SELECT c.user_id, c.pin_hash, c.pin_salt, c.locked_at IS NOT NULL;
  END
  $$;

-- 0038's body + a must_setup device gets no session; the first right PIN confirms the device.
CREATE OR REPLACE FUNCTION auth.finish_login(p_secret_hash text, p_ok boolean, p_token_hash text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    d record;
    v_id uuid;
  BEGIN
    SELECT * INTO d FROM auth._personal_device(p_secret_hash);
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    IF EXISTS (SELECT 1 FROM auth.device_secrets ds WHERE ds.device_id = d.device_id AND ds.must_setup) THEN
      RETURN NULL;
    END IF;
    IF NOT auth._finish_attempt(d.user_id, d.company_id, d.device_id, p_ok) THEN
      RETURN NULL;
    END IF;
    IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at, pin_verified_at)
      VALUES (p_token_hash, d.user_id, d.company_id, d.device_id, now() + interval '12 hours', now())
      RETURNING id INTO v_id;
    UPDATE auth.device_secrets ds SET confirm_until = NULL WHERE ds.device_id = d.device_id AND ds.confirm_until IS NOT NULL;
    IF FOUND THEN
      PERFORM auth._notify_admins(d.company_id, d.user_id, 'new_browser', NULL);
      INSERT INTO auth.account_notices (company_id, user_id, kind, subject_user_id) VALUES (d.company_id, d.user_id, 'new_browser', d.user_id);
    END IF;
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Password login (EXECUTE: app_auth)
-- ---------------------------------------------------------------------------------------------

-- The person behind a login (phone E.164 or e-mail, the API normalises it): active, not a shop
-- account, an active membership, and a member of exactly one company. No row otherwise.
CREATE FUNCTION auth._password_person(p_login text) RETURNS TABLE (user_id uuid, company_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT c.user_id, m.company_id
      FROM auth.credentials c
      JOIN public.users u ON u.id = c.user_id
      JOIN public.memberships m ON m.user_id = c.user_id
     WHERE p_login IS NOT NULL
       AND (c.phone_e164 = p_login OR c.email = p_login)
       AND u.active AND NOT u.is_shop_account
       AND m.active
       AND NOT EXISTS (SELECT 1 FROM public.memberships o WHERE o.user_id = c.user_id AND o.company_id <> m.company_id)
  $$;

-- Locks the password (row already FOR UPDATE by the caller): 15, 30, 60, ... minutes, at most 24 h,
-- for everybody. Event + notices. Returns the row as it must be written.
CREATE FUNCTION auth._apply_pw_lock(c auth.credentials, p_company uuid) RETURNS auth.credentials
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    v_minutes integer;
  BEGIN
    c.pw_lock_count := c.pw_lock_count + 1;
    v_minutes := auth._lock_minutes(c.pw_lock_count);
    c.pw_locked_until := now() + make_interval(mins => v_minutes);
    PERFORM auth._event(p_company, c.user_id, NULL, 'password_locked', NULL);
    PERFORM auth._notify_admins(p_company, c.user_id, 'password_locked', v_minutes);
    RETURN c;
  END
  $$;

-- Step 1: count the try, then hand the stored hash to the API. usable = false (locked, or a sheet
-- used or past its 7 days): the API compares nothing and answers as for a wrong password. No row =
-- unknown login, no password, two companies, shop account, inactive (nothing counted).
CREATE FUNCTION auth.begin_password_login(p_login text)
  RETURNS TABLE (user_id uuid, pw_hash text, temporary boolean, usable boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    p record;
    c auth.credentials;
  BEGIN
    SELECT * INTO p FROM auth._password_person(p_login);
    IF NOT FOUND THEN
      RETURN;
    END IF;
    SELECT * INTO c FROM auth.credentials cr WHERE cr.user_id = p.user_id AND cr.pw_hash IS NOT NULL FOR UPDATE;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    -- A lock whose time is over: a fresh count of 5 (the scale is kept).
    IF c.pw_locked_until IS NOT NULL AND c.pw_locked_until <= now() THEN
      c.pw_locked_until := NULL;
      c.pw_failed_count := 0;
    END IF;
    c.pw_failed_count := c.pw_failed_count + 1;
    IF c.pw_locked_until IS NULL AND c.pw_failed_count > 5 THEN
      c := auth._apply_pw_lock(c, p.company_id);
    END IF;
    UPDATE auth.credentials cr
       SET pw_failed_count = c.pw_failed_count, pw_locked_until = c.pw_locked_until, pw_lock_count = c.pw_lock_count
     WHERE cr.user_id = p.user_id;
    RETURN QUERY SELECT c.user_id, c.pw_hash, c.pw_temporary,
                        c.pw_locked_until IS NULL AND (NOT c.pw_temporary OR c.pw_expires_at > now());
  END
  $$;

-- Step 2: the API's comparison of p_pw_hash (the hash step 1 gave). Wrong: locks once 5 tries are
-- counted. Right (a counted try, not locked, the same hash still stored, a sheet not used nor past):
-- the scale starts again and this browser (p_secret_hash, made by the API) becomes a device of the
-- person: next 'setup' (an access sheet: consumed now, must_setup, 24 h) or 'pin' (15 minutes to type
-- the PIN). 'too_many' = already 3 unconfirmed devices; 'no_pin' = a permanent password and no PIN
-- (no device: the password never sets a PIN). No row = refused.
CREATE FUNCTION auth.finish_password_login(p_login text, p_ok boolean, p_pw_hash text, p_secret_hash text)
  RETURNS TABLE (next_step text, device_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    p record;
    c auth.credentials;
    v_enrol text;
    v_dev uuid;
    v_pin_right boolean;
  BEGIN
    SELECT * INTO p FROM auth._password_person(p_login);
    IF NOT FOUND THEN
      RETURN;
    END IF;
    SELECT * INTO c FROM auth.credentials cr WHERE cr.user_id = p.user_id AND cr.pw_hash IS NOT NULL FOR UPDATE;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    IF p_ok IS NOT TRUE THEN
      IF c.pw_locked_until IS NULL AND c.pw_failed_count >= 5 THEN
        c := auth._apply_pw_lock(c, p.company_id);
        UPDATE auth.credentials cr SET pw_locked_until = c.pw_locked_until, pw_lock_count = c.pw_lock_count
         WHERE cr.user_id = p.user_id;
      END IF;
      RETURN;
    END IF;
    IF c.pw_locked_until IS NOT NULL OR c.pw_failed_count < 1
       OR p_pw_hash IS DISTINCT FROM c.pw_hash
       OR (c.pw_temporary AND c.pw_expires_at <= now()) THEN
      RETURN;
    END IF;
    IF p_secret_hash IS NULL OR p_secret_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE auth.credentials cr SET pw_failed_count = 0, pw_lock_count = 0 WHERE cr.user_id = p.user_id;
    IF NOT c.pw_temporary AND c.pin_hash IS NULL THEN
      RETURN QUERY SELECT 'no_pin'::text, NULL::uuid;
      RETURN;
    END IF;
    IF (SELECT count(*) FROM public.enrolled_devices d JOIN auth.device_secrets ds ON ds.device_id = d.id
         WHERE d.user_id = p.user_id AND d.revoked_at IS NULL AND ds.confirm_until > now()) >= 3 THEN
      RETURN QUERY SELECT 'too_many'::text, NULL::uuid;
      RETURN;
    END IF;
    -- A one-time enrolment made and redeemed here (never shown to anyone), as 0156's recovery.
    v_enrol := encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')), 'hex');
    INSERT INTO auth.enrolments (company_id, code_hash, for_user_id, is_shop, device_label, created_by, expires_at)
      VALUES (p.company_id, v_enrol, p.user_id, false, 'Navigateur', p.user_id, now() + interval '1 minute');
    SELECT x.device_id INTO v_dev FROM auth.redeem_web_enrolment(v_enrol, p_secret_hash) x;
    IF v_dev IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- The PIN right of the enrolment stays only for a sheet given to someone with no PIN yet.
    v_pin_right := c.pw_temporary AND c.pin_hash IS NULL;
    UPDATE auth.device_secrets ds
       SET must_setup = c.pw_temporary,
           confirm_until = now() + CASE WHEN c.pw_temporary THEN interval '24 hours' ELSE interval '15 minutes' END,
           may_set_pin = v_pin_right,
           may_set_pin_until = CASE WHEN v_pin_right THEN ds.may_set_pin_until END
     WHERE ds.device_id = v_dev;
    PERFORM auth._event(p.company_id, p.user_id, v_dev, 'web_device_by_password', NULL);
    IF c.pw_temporary THEN
      -- Works once.
      UPDATE auth.credentials cr SET pw_expires_at = now() WHERE cr.user_id = p.user_id;
      PERFORM auth._event(p.company_id, p.user_id, v_dev, 'account_activated', NULL);
      PERFORM auth._notify_admins(p.company_id, p.user_id, 'account_activated', NULL);
      RETURN QUERY SELECT 'setup'::text, v_dev;
    ELSE
      RETURN QUERY SELECT 'pin'::text, v_dev;
    END IF;
  END
  $$;

-- What the API needs to check the new password (name, phone, e-mail, company name, the sheet's hash).
-- Only for a live must_setup browser.
CREATE FUNCTION auth.setup_context(p_secret_hash text)
  RETURNS TABLE (user_id uuid, display_name text, phone_e164 text, email text, company_name text, temp_hash text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT d.user_id, u.display_name, c.phone_e164, c.email, co.name, CASE WHEN c.pw_temporary THEN c.pw_hash END
      FROM auth._personal_device(p_secret_hash) d
      JOIN auth.device_secrets ds ON ds.device_id = d.device_id
      JOIN public.users u ON u.id = d.user_id
      JOIN public.companies co ON co.id = d.company_id
      JOIN auth.credentials c ON c.user_id = d.user_id
     WHERE ds.must_setup
  $$;

-- The set-up: e-mail (recorded, not verified) + the person's own password hash, from the browser the
-- sheet made. Clears must_setup. needs_pin = this browser must still choose the PIN. No row = not
-- allowed (not that browser, done already, a newer sheet). email_taken: another person's address.
CREATE FUNCTION auth.finish_setup(p_secret_hash text, p_email text, p_pw_hash text)
  RETURNS TABLE (needs_pin boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    d record;
    c auth.credentials;
    v_email text := lower(btrim(p_email));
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
    IF EXISTS (SELECT 1 FROM auth.credentials o WHERE o.email = v_email AND o.user_id <> d.user_id) THEN
      RAISE EXCEPTION 'email_taken';
    END IF;
    BEGIN
      UPDATE auth.credentials cr
         SET email = v_email,
             email_verified_at = CASE WHEN cr.email IS NOT DISTINCT FROM v_email THEN cr.email_verified_at END,
             email_code_hash = CASE WHEN cr.email IS NOT DISTINCT FROM v_email THEN cr.email_code_hash END,
             email_code_until = CASE WHEN cr.email IS NOT DISTINCT FROM v_email THEN cr.email_code_until END,
             email_code_tries = CASE WHEN cr.email IS NOT DISTINCT FROM v_email THEN cr.email_code_tries ELSE 0 END,
             recovery_channel = CASE WHEN cr.email IS NOT DISTINCT FROM v_email THEN cr.recovery_channel ELSE 'sms' END,
             pw_hash = p_pw_hash, pw_set_at = now(), pw_temporary = false, pw_expires_at = NULL,
             pw_failed_count = 0, pw_locked_until = NULL, pw_lock_count = 0
       WHERE cr.user_id = d.user_id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'email_taken';
    END;
    UPDATE auth.device_secrets ds SET must_setup = false WHERE ds.device_id = d.device_id;
    PERFORM auth._event(d.company_id, d.user_id, d.device_id, 'password_set', NULL);
    RETURN QUERY SELECT ds.may_set_pin AND coalesce(ds.may_set_pin_until > now(), false)
                   FROM auth.device_secrets ds WHERE ds.device_id = d.device_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. The access sheet (EXECUTE: app_user; owner or users.manage within its limits)
-- ---------------------------------------------------------------------------------------------

-- The rules of an access sheet, one core for both paths (internal: no EXECUTE for anyone). A person of
-- p_company: membership and person active (not_found), never a shop account (invalid_event), never a
-- person of another company (other_company), his phone needed (phone_missing). p_days 1-7, the API's
-- hash format only (invalid_event). The previous sheet dies; so do the person's unconfirmed browsers.
-- Event credentials_issued by p_by (NULL = Mosaid staff). Returns the identifier and the end.
CREATE FUNCTION app._issue_credentials(p_company uuid, p_user_id uuid, p_pw_hash text, p_days integer, p_by uuid)
  RETURNS TABLE (phone_e164 text, expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_phone text;
    v_until timestamptz;
  BEGIN
    IF p_company IS NULL OR p_user_id IS NULL OR p_days IS NULL OR p_days < 1 OR p_days > 7 OR NOT auth._pw_hash_ok(p_pw_hash) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.memberships m JOIN public.users u ON u.id = m.user_id
                    WHERE m.company_id = p_company AND m.user_id = p_user_id AND m.active AND u.active) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user_id AND u.is_shop_account) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._refuse_other_company(p_company, p_user_id);
    SELECT c.phone_e164 INTO v_phone FROM auth.credentials c WHERE c.user_id = p_user_id FOR UPDATE;
    IF v_phone IS NULL THEN
      RAISE EXCEPTION 'phone_missing';
    END IF;
    v_until := now() + make_interval(days => p_days);
    UPDATE auth.credentials c
       SET pw_hash = p_pw_hash, pw_set_at = now(), pw_temporary = true, pw_expires_at = v_until,
           pw_failed_count = 0, pw_locked_until = NULL, pw_lock_count = 0
     WHERE c.user_id = p_user_id;
    -- Browsers of an earlier sheet or password, not confirmed by a PIN yet, end here.
    UPDATE auth.sessions s SET revoked_at = now()
      FROM auth.device_secrets ds, public.enrolled_devices d
     WHERE ds.device_id = s.device_id AND d.id = ds.device_id AND d.user_id = p_user_id
       AND ds.confirm_until IS NOT NULL AND s.revoked_at IS NULL;
    UPDATE public.enrolled_devices d SET revoked_at = now()
      FROM auth.device_secrets ds
     WHERE ds.device_id = d.id AND d.user_id = p_user_id AND d.revoked_at IS NULL AND ds.confirm_until IS NOT NULL;
    PERFORM auth._event(p_company, p_user_id, NULL, 'credentials_issued', p_by);
    RETURN QUERY SELECT v_phone, v_until;
  END
  $$;

-- The session path (op people.issue_credentials). Owner or users.manage within the 0039 / 0041 limits:
-- never an owner (Mosaid makes the owner's sheet, after a call-back: app.admin_issue_credentials), never a
-- stronger role (_guard_person), then the core.
CREATE FUNCTION app.issue_credentials(p_user_id uuid, p_pw_hash text, p_days integer)
  RETURNS TABLE (phone_e164 text, expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app._require_user_admin();
    v_role uuid;
  BEGIN
    IF p_user_id IS NULL OR p_days IS NULL OR p_days < 1 OR p_days > 7 OR NOT auth._pw_hash_ok(p_pw_hash) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_role := app._guard_person(v_company, p_user_id);
    IF EXISTS (SELECT 1 FROM public.company_roles r WHERE r.company_id = v_company AND r.id = v_role AND r.is_owner) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN QUERY SELECT x.phone_e164, x.expires_at
                   FROM app._issue_credentials(v_company, p_user_id, p_pw_hash, p_days, app.current_user_id()) x;
  END
  $$;

-- The Mosaid staff path, no session (the back office calls it through its own definer wrapper; the
-- issue-credentials CLI as the admin login): any person of p_company, the owner seat included (after a
-- call-back on the owner's known number). Same core, event by NULL. Granted to nobody.
CREATE FUNCTION app.admin_issue_credentials(p_company uuid, p_user uuid, p_pw_hash text, p_days integer)
  RETURNS TABLE (phone_e164 text, expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  BEGIN
    -- Lock the membership as _guard_person does (two sheets at once for one person: one after the other).
    PERFORM 1 FROM public.memberships m WHERE m.company_id = p_company AND m.user_id = p_user FOR UPDATE;
    RETURN QUERY SELECT x.phone_e164, x.expires_at FROM app._issue_credentials(p_company, p_user, p_pw_hash, p_days, NULL) x;
  END
  $$;

-- 0156's list + has_password (a password of his own) and invited_until (a sheet not used yet: its end).
DROP FUNCTION app.list_members();
CREATE FUNCTION app.list_members()
  RETURNS TABLE (user_id uuid, display_name text, face_photo_path text, is_shop_account boolean, role_id uuid,
                 role_name text, is_owner boolean, active boolean, has_pin boolean, locked boolean, phone_tail text,
                 manageable boolean, lock_minutes_left integer, has_password boolean, invited_until timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app._require_user_admin();
  BEGIN
    RETURN QUERY
      SELECT u.id, u.display_name, u.face_photo_path, u.is_shop_account, r.id, r.name, r.is_owner,
             m.active AND u.active, c.pin_hash IS NOT NULL,
             c.locked_at IS NOT NULL AND (c.locked_until IS NULL OR c.locked_until > now()),
             right(c.phone_e164, 4),
             app._covers_role(v_company, r.id),
             CASE WHEN c.locked_until > now()
                  THEN ceil(extract(epoch FROM (c.locked_until - now())) / 60)::integer END,
             coalesce(c.pw_hash IS NOT NULL AND NOT c.pw_temporary, false),
             CASE WHEN c.pw_temporary AND c.pw_expires_at > now() THEN c.pw_expires_at END
        FROM public.memberships m
        JOIN public.users u ON u.id = m.user_id
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        LEFT JOIN auth.credentials c ON c.user_id = u.id
       WHERE m.company_id = v_company
       ORDER BY r.is_owner DESC, u.display_name, u.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- Ownership and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION auth._pw_hash_ok(text) OWNER TO app_owner;
ALTER FUNCTION auth._personal_device(text) OWNER TO app_owner;
ALTER FUNCTION auth._personal_device_any(text) OWNER TO app_owner;
ALTER FUNCTION auth.revoke_web_device(text) OWNER TO app_owner;
ALTER FUNCTION auth.web_state(text, text) OWNER TO app_owner;
ALTER FUNCTION auth.pin_context(text) OWNER TO app_owner;
ALTER FUNCTION auth.set_pin(text, text, text) OWNER TO app_owner;
ALTER FUNCTION auth.begin_login(text) OWNER TO app_owner;
ALTER FUNCTION auth.finish_login(text, boolean, text) OWNER TO app_owner;
ALTER FUNCTION auth._password_person(text) OWNER TO app_owner;
ALTER FUNCTION auth._apply_pw_lock(auth.credentials, uuid) OWNER TO app_owner;
ALTER FUNCTION auth.begin_password_login(text) OWNER TO app_owner;
ALTER FUNCTION auth.finish_password_login(text, boolean, text, text) OWNER TO app_owner;
ALTER FUNCTION auth.setup_context(text) OWNER TO app_owner;
ALTER FUNCTION auth.finish_setup(text, text, text) OWNER TO app_owner;
ALTER FUNCTION app._issue_credentials(uuid, uuid, text, integer, uuid) OWNER TO app_owner;
ALTER FUNCTION app.issue_credentials(uuid, text, integer) OWNER TO app_owner;
ALTER FUNCTION app.admin_issue_credentials(uuid, uuid, text, integer) OWNER TO app_owner;
ALTER FUNCTION app.list_members() OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION auth._pw_hash_ok(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._personal_device_any(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._password_person(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._apply_pw_lock(auth.credentials, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.begin_password_login(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.finish_password_login(text, boolean, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.setup_context(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.finish_setup(text, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._issue_credentials(uuid, uuid, text, integer, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.issue_credentials(uuid, text, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.admin_issue_credentials(uuid, uuid, text, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.list_members() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION auth.begin_password_login(text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.finish_password_login(text, boolean, text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.setup_context(text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.finish_setup(text, text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION app.issue_credentials(uuid, text, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app.list_members() TO app_user;

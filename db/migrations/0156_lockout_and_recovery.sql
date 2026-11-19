-- 0156: lock-out, notices and owner recovery (Ali, 2026-11-19).
--
-- 1. The owner and the admins (owner role, or a role holding users.manage) are never on a shared
--    device's face tiles: they log in only on their own phone or browser (auth._shared_person).
-- 2. Lock-out after 5 wrong PINs (the counting order of 0038 is unchanged):
--      - a worker (anyone who is not owner or admin): locked for 15 minutes, then 30, 60, ... (doubled
--        each time it happens again, at most 24 hours). A good PIN starts the scale again at 15.
--        When the time is over the next attempt starts a fresh count of 5. An admin may unlock early
--        (app.unlock_member_now: the PIN is kept);
--      - the owner and the admins: locked until unlocked, as before (people.unlock for an admin; the
--        owner's own recovery, 4.).
--    A locked person's sessions stop while the lock lasts (auth.session_context).
-- 3. Every lock-out leaves a notice for each owner and admin of the company (not the locked person):
--    auth.account_notices, read with app.my_notices / app.read_notices. In-app only (no message is sent).
-- 4. Owner recovery without another admin: the owner types the phone number or the e-mail of his
--    account on the login screen; the API sends a 6-digit code there (auth.start_owner_recovery); the
--    same browser types the code (auth.finish_owner_recovery) and becomes a new device of the owner
--    that may choose a new PIN (24 h, as an enrolment). Choosing the PIN clears the lock (set_pin).
--    10 minutes, 5 tries per code, 3 codes an hour per owner; an unknown contact gets the same answer
--    as a known one. Only an owner can recover this way. The other owners and admins get a notice.
--    The recovery e-mail is set by the owner himself (app.set_recovery_email) and is used only once he
--    typed back a code sent to it (auth.start_email_check / auth.finish_email_check); a change is a
--    notice to the other owners and admins. Earlier open codes stay valid (a stranger who knows the
--    owner's contact cannot kill his code); at most 3 codes an hour and 6 a day per owner, and after 10
--    wrong codes in 24 h no new code that day. The owner himself also gets a notice after a recovery.
--    (QA 2026-11-19.)
-- Migration range of this work: 0155-0159.

-- ---------------------------------------------------------------------------------------------
-- 1. Owner or admin of a company
-- ---------------------------------------------------------------------------------------------

-- The person's role in the company is the owner role or holds users.manage (an "admin").
CREATE FUNCTION auth._is_admin(p_company uuid, p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1
        FROM public.memberships m
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
       WHERE m.company_id = p_company AND m.user_id = p_user
         AND (r.is_owner OR EXISTS (SELECT 1 FROM public.role_permissions rp
                                     WHERE rp.company_id = r.company_id AND rp.role_id = r.id
                                       AND rp.permission_code = 'users.manage')))
  $$;

-- Owner or admin in ANY company (a worker here who is an admin elsewhere is treated as an admin: off
-- the tiles, locked until unlocked).
CREATE FUNCTION auth._is_admin_anywhere(p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = p_user AND m.active AND auth._is_admin(m.company_id, p_user))
  $$;

-- 0155's body + never the owner or an admin (of any company).
CREATE OR REPLACE FUNCTION auth._shared_person(p_company uuid, p_user uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT auth._face_file_of(u.id, p_company)
      FROM public.users u
      JOIN public.memberships m ON m.user_id = u.id AND m.company_id = p_company
      JOIN auth.credentials c ON c.user_id = u.id
     WHERE u.id = p_user
       AND u.active AND NOT u.is_shop_account
       AND m.active
       AND c.pin_hash IS NOT NULL
       AND NOT auth._is_admin_anywhere(u.id)
       AND auth._face_file_of(u.id, p_company) IS NOT NULL
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Timed lock-out
-- ---------------------------------------------------------------------------------------------

-- locked_until NULL with locked_at set = locked until unlocked (owner, admin, and every lock made
-- before 0156). lock_count: how many timed locks since the last good PIN (the scale).
ALTER TABLE auth.credentials ADD COLUMN locked_until timestamptz;
ALTER TABLE auth.credentials ADD COLUMN lock_count integer NOT NULL DEFAULT 0 CHECK (lock_count >= 0);
ALTER TABLE auth.credentials ADD CONSTRAINT credentials_locked_until_check CHECK (locked_until IS NULL OR locked_at IS NOT NULL);

-- 15, 30, 60, ... minutes, at most 24 hours.
CREATE FUNCTION auth._lock_minutes(p_count integer) RETURNS integer
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT least(15 * power(2, least(greatest(p_count, 1) - 1, 10))::integer, 1440)
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Notices for the owner and the admins
-- ---------------------------------------------------------------------------------------------

CREATE TABLE auth.account_notices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  user_id         uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('member_locked', 'owner_recovered', 'recovery_email_set')),
  subject_user_id uuid NOT NULL,
  -- member_locked: the minutes of a timed lock; NULL = locked until unlocked.
  lock_minutes    integer CHECK (lock_minutes IS NULL OR lock_minutes > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  read_at         timestamptz,
  CHECK (kind = 'member_locked' OR lock_minutes IS NULL),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, subject_user_id) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX account_notices_mine_idx ON auth.account_notices (company_id, user_id, created_at DESC);
ALTER TABLE auth.account_notices OWNER TO app_owner;
ALTER TABLE auth.account_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON auth.account_notices FROM PUBLIC;

-- One notice per active owner / admin of the company (people, not shop accounts), never the subject.
CREATE FUNCTION auth._notify_admins(p_company uuid, p_subject uuid, p_kind text, p_minutes integer) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    INSERT INTO auth.account_notices (company_id, user_id, kind, subject_user_id, lock_minutes)
    SELECT m.company_id, m.user_id, p_kind, p_subject, p_minutes
      FROM public.memberships m
      JOIN public.users u ON u.id = m.user_id
     WHERE m.company_id = p_company AND m.active AND u.active AND NOT u.is_shop_account
       AND m.user_id <> p_subject
       AND auth._is_admin(p_company, m.user_id)
  $$;

-- Locks the credential row given (already FOR UPDATE by the caller): timed for a worker, until
-- unlocked for the owner or an admin. Event + notices. Returns the row as it must be written.
CREATE FUNCTION auth._apply_lock(c auth.credentials, p_company uuid, p_device uuid) RETURNS auth.credentials
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    v_minutes integer;
  BEGIN
    c.locked_at := now();
    IF auth._is_admin_anywhere(c.user_id) THEN
      c.locked_until := NULL;
    ELSE
      c.lock_count := c.lock_count + 1;
      v_minutes := auth._lock_minutes(c.lock_count);
      c.locked_until := now() + make_interval(mins => v_minutes);
    END IF;
    PERFORM auth._event(p_company, c.user_id, p_device, 'locked', NULL);
    PERFORM auth._notify_admins(p_company, c.user_id, 'member_locked', v_minutes);
    RETURN c;
  END
  $$;

-- 0038's body + a timed lock that has run out is lifted first (a fresh count of 5), and the lock is
-- auth._apply_lock.
CREATE OR REPLACE FUNCTION auth._count_attempt(p_user uuid, p_company uuid, p_device uuid) RETURNS auth.credentials
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    c auth.credentials;
  BEGIN
    SELECT * INTO c FROM auth.credentials cr WHERE cr.user_id = p_user AND cr.pin_hash IS NOT NULL FOR UPDATE;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    IF c.locked_at IS NOT NULL AND c.locked_until IS NOT NULL AND c.locked_until <= now() THEN
      c.locked_at := NULL;
      c.locked_until := NULL;
      c.failed_count := 0;
    END IF;
    c.failed_count := c.failed_count + 1;
    IF c.locked_at IS NULL AND c.failed_count > 5 THEN
      c := auth._apply_lock(c, p_company, p_device);
    END IF;
    UPDATE auth.credentials cr
       SET failed_count = c.failed_count, locked_at = c.locked_at, locked_until = c.locked_until, lock_count = c.lock_count
     WHERE cr.user_id = p_user;
    RETURN c;
  END
  $$;

-- 0038's body + a good PIN also starts the scale again; the lock is auth._apply_lock.
CREATE OR REPLACE FUNCTION auth._finish_attempt(p_user uuid, p_company uuid, p_device uuid, p_ok boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    c auth.credentials;
  BEGIN
    SELECT * INTO c FROM auth.credentials cr WHERE cr.user_id = p_user AND cr.pin_hash IS NOT NULL FOR UPDATE;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    IF p_ok IS TRUE THEN
      IF c.locked_at IS NOT NULL OR c.failed_count < 1 THEN
        RETURN false;
      END IF;
      UPDATE auth.credentials cr SET failed_count = 0, lock_count = 0 WHERE cr.user_id = p_user;
      RETURN true;
    END IF;
    IF c.locked_at IS NULL AND c.failed_count >= 5 THEN
      c := auth._apply_lock(c, p_company, p_device);
      UPDATE auth.credentials cr SET locked_at = c.locked_at, locked_until = c.locked_until, lock_count = c.lock_count
       WHERE cr.user_id = p_user;
    END IF;
    RETURN false;
  END
  $$;

-- 0155's body; a timed lock that has run out no longer stops the sessions.
CREATE OR REPLACE FUNCTION auth.session_context(p_token_hash text)
  RETURNS TABLE (user_id uuid, company_id uuid, device_id uuid, pin_verified_at timestamptz, is_shop boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT s.user_id, s.company_id, s.device_id, s.pin_verified_at, ds.is_shop AND NOT s.shared
      FROM auth.sessions s
      JOIN public.enrolled_devices d ON d.id = s.device_id AND d.company_id = s.company_id
      JOIN auth.device_secrets ds ON ds.device_id = d.id
      JOIN public.users u ON u.id = s.user_id
      JOIN public.memberships m ON m.company_id = s.company_id AND m.user_id = s.user_id
      LEFT JOIN auth.credentials c ON c.user_id = s.user_id
     WHERE s.token_hash = p_token_hash
       AND s.revoked_at IS NULL
       AND s.expires_at > now()
       AND d.revoked_at IS NULL
       AND u.active AND m.active
       AND ((NOT s.shared AND u.is_shop_account = ds.is_shop
             AND (ds.is_shop OR (c.user_id IS NOT NULL
                                 AND (c.locked_at IS NULL OR coalesce(c.locked_until <= now(), false)))))
            OR (s.shared AND ds.is_shop AND NOT u.is_shop_account
                AND c.user_id IS NOT NULL
                AND (c.locked_at IS NULL OR coalesce(c.locked_until <= now(), false))))
  $$;

-- 0041's body; also clears the timed lock and the scale (a new PIN = a fresh start).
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
     WHERE ds.may_set_pin AND ds.may_set_pin_until > now();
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

-- 0041's body; also clears the timed lock and the scale.
CREATE OR REPLACE FUNCTION app.unlock_member(p_user_id uuid, p_device_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
  BEGIN
    PERFORM app._guard_person(v_company, p_user_id);
    UPDATE auth.credentials c SET locked_at = NULL, locked_until = NULL, lock_count = 0, failed_count = 0
     WHERE c.user_id = p_user_id AND c.locked_at IS NOT NULL;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    PERFORM auth._event_by(v_company, p_user_id, p_device_id, 'unlocked', NULL);
    PERFORM app._forget_pin(v_company, p_user_id, p_device_id);
    RETURN true;
  END
  $$;

-- Early end of a TIMED lock by the owner or a users.manage holder (same limits as people.unlock).
-- The PIN is kept; the scale is kept too (the next lock is longer), a good PIN resets it.
-- true = was locked (timed, still running); false = nothing changed. A lock until unlocked (an admin)
-- is people.unlock.
CREATE FUNCTION app.unlock_member_now(p_user_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
  BEGIN
    PERFORM app._guard_person(v_company, p_user_id);
    UPDATE auth.credentials c SET locked_at = NULL, locked_until = NULL, failed_count = 0
     WHERE c.user_id = p_user_id AND c.locked_at IS NOT NULL AND c.locked_until > now();
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    PERFORM auth._event_by(v_company, p_user_id, NULL, 'unlocked', NULL);
    RETURN true;
  END
  $$;

-- 0039's list + lock_minutes_left (a timed lock still running: whole minutes, rounded up; NULL
-- otherwise). locked = a lock that still holds (a timed lock that has run out is not one).
DROP FUNCTION app.list_members();
CREATE FUNCTION app.list_members()
  RETURNS TABLE (user_id uuid, display_name text, face_photo_path text, is_shop_account boolean, role_id uuid,
                 role_name text, is_owner boolean, active boolean, has_pin boolean, locked boolean, phone_tail text,
                 manageable boolean, lock_minutes_left integer)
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
                  THEN ceil(extract(epoch FROM (c.locked_until - now())) / 60)::integer END
        FROM public.memberships m
        JOIN public.users u ON u.id = m.user_id
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        LEFT JOIN auth.credentials c ON c.user_id = u.id
       WHERE m.company_id = v_company
       ORDER BY r.is_owner DESC, u.display_name, u.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3b. Reading the notices (the caller's own)
-- ---------------------------------------------------------------------------------------------

-- The caller's last 30 notices (60 days), newest first. Anyone signed in may ask: only an owner or
-- an admin ever has any.
CREATE FUNCTION app.my_notices()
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
       AND auth._is_admin(n.company_id, n.user_id)
       AND n.created_at > now() - interval '60 days'
     ORDER BY n.created_at DESC, n.id
     LIMIT 30
  $$;

-- Marks the caller's own notices read (all of them when p_ids is NULL). Again = nothing more.
CREATE FUNCTION app.read_notices(p_ids uuid[]) RETURNS integer
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH u AS (
      UPDATE auth.account_notices n SET read_at = now()
       WHERE n.company_id = app.current_company_id()
         AND n.user_id = app.current_user_id()
         AND n.read_at IS NULL
         AND (p_ids IS NULL OR n.id = ANY (p_ids))
      RETURNING 1)
    SELECT count(*)::integer FROM u
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Owner recovery
-- ---------------------------------------------------------------------------------------------

ALTER TABLE auth.credentials ADD COLUMN email text
  CHECK (email IS NULL OR (email = lower(btrim(email)) AND length(email) <= 254 AND email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'));
CREATE UNIQUE INDEX credentials_email_key ON auth.credentials (email) WHERE email IS NOT NULL;
-- The e-mail is used for recovery only once verified (a code sent to it, typed back by the owner).
ALTER TABLE auth.credentials ADD COLUMN email_verified_at timestamptz;
ALTER TABLE auth.credentials ADD COLUMN email_code_hash text CHECK (email_code_hash IS NULL OR email_code_hash ~ '^[0-9a-f]{64}$');
ALTER TABLE auth.credentials ADD COLUMN email_code_until timestamptz;
ALTER TABLE auth.credentials ADD COLUMN email_code_tries integer NOT NULL DEFAULT 0 CHECK (email_code_tries >= 0);
ALTER TABLE auth.credentials ADD CONSTRAINT credentials_email_verified_check CHECK (email_verified_at IS NULL OR email IS NOT NULL);

CREATE TABLE auth.recoveries (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies (id),
  user_id      uuid NOT NULL,
  channel      text NOT NULL CHECK (channel IN ('sms', 'email')),
  -- SHA-256 of the browser's recovery token (an httpOnly cookie) and of token + ':' + code.
  request_hash text NOT NULL UNIQUE CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  code_hash    text NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  attempts     integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  used_at      timestamptz,
  device_id    uuid REFERENCES public.enrolled_devices (id),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX recoveries_user_idx ON auth.recoveries (user_id, created_at DESC);
ALTER TABLE auth.recoveries OWNER TO app_owner;
ALTER TABLE auth.recoveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON auth.recoveries FROM PUBLIC;

ALTER TABLE auth.events DROP CONSTRAINT events_kind_check;
ALTER TABLE auth.events ADD CONSTRAINT events_kind_check CHECK (kind IN (
  'enrolment_created', 'device_enrolled', 'pin_set', 'locked', 'unlocked', 'device_revoked',
  'member_created', 'shop_account_created', 'member_deactivated', 'member_reactivated', 'pin_reset', 'role_assigned',
  'member_renamed', 'face_changed', 'enrolment_cancelled',
  'recovery_requested', 'recovered', 'recovery_email_set', 'recovery_email_code', 'recovery_email_verified'));

-- The owner's own membership behind a contact (phone E.164 or e-mail, the API normalises it): an
-- active owner, person active, not a shop account. No row = not an owner's contact.
CREATE FUNCTION auth._owner_by_contact(p_contact text) RETURNS TABLE (user_id uuid, company_id uuid, channel text, destination text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT c.user_id, m.company_id,
           CASE WHEN c.phone_e164 = p_contact THEN 'sms' ELSE 'email' END,
           CASE WHEN c.phone_e164 = p_contact THEN c.phone_e164 ELSE c.email END
      FROM auth.credentials c
      JOIN public.users u ON u.id = c.user_id
      JOIN public.memberships m ON m.user_id = u.id
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
     WHERE (c.phone_e164 = p_contact OR (c.email = p_contact AND c.email_verified_at IS NOT NULL))
       AND u.active AND NOT u.is_shop_account
       AND m.active AND r.active AND r.is_owner
     ORDER BY m.created_at, m.company_id
     LIMIT 1
  $$;

-- Step 1. A code for the owner behind p_contact. Returns where to send it, or no row (unknown contact,
-- not an owner, 3 codes in the last hour, 6 in the last day, or 10 wrong codes in the last day): the
-- API answers the same either way. Earlier open codes stay valid (nobody can kill the owner's code by
-- asking for another one).
CREATE FUNCTION auth.start_owner_recovery(p_contact text, p_request_hash text, p_code_hash text)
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
       OR (SELECT coalesce(sum(CASE WHEN r.used_at IS NULL THEN r.attempts ELSE r.attempts - 1 END), 0)
             FROM auth.recoveries r WHERE r.user_id = o.user_id AND r.created_at > now() - interval '1 day') >= 10 THEN
      RETURN;
    END IF;
    INSERT INTO auth.recoveries (company_id, user_id, channel, request_hash, code_hash, expires_at)
      VALUES (o.company_id, o.user_id, o.channel, p_request_hash, p_code_hash, now() + interval '10 minutes');
    PERFORM auth._event(o.company_id, o.user_id, NULL, 'recovery_requested', NULL);
    RETURN QUERY SELECT o.channel, o.destination;
  END
  $$;

-- Step 2. The browser holding the request types the code: counted first (5 tries), then compared.
-- Right code, still an active owner -> this browser becomes a new device of the owner (kind web) that
-- may choose a new PIN within 24 h (the enrolment path of 0038 / 0155). No row = refused.
CREATE FUNCTION auth.finish_owner_recovery(p_request_hash text, p_code_hash text, p_secret_hash text)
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
                      AND m.active AND u.active AND NOT u.is_shop_account AND r.active AND r.is_owner) THEN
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

-- The owner sets (or clears, NULL) the e-mail his recovery code may go to. Owner only, his own.
-- 'email_taken' when another person already uses it. A new e-mail is NOT used before it is verified
-- (auth.start_email_check / finish_email_check); the other owners and admins get a notice.
CREATE FUNCTION app.set_recovery_email(p_email text) RETURNS void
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
    IF v_email IS NOT NULL AND EXISTS (SELECT 1 FROM auth.credentials c WHERE c.email = v_email AND c.user_id <> v_user) THEN
      RAISE EXCEPTION 'email_taken';
    END IF;
    INSERT INTO auth.credentials (user_id) VALUES (v_user) ON CONFLICT (user_id) DO NOTHING;
    BEGIN
      UPDATE auth.credentials c
         SET email = v_email, email_verified_at = NULL, email_code_hash = NULL, email_code_until = NULL, email_code_tries = 0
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

-- The owner's own recovery contacts (phone: last 4 digits only). Not an owner -> forbidden_role.
CREATE FUNCTION app.my_recovery() RETURNS TABLE (phone_tail text, email text, email_verified boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF app.current_user_id() IS NULL OR NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN QUERY
      SELECT right(c.phone_e164, 4), c.email, c.email_verified_at IS NOT NULL
        FROM (SELECT app.current_user_id() AS id) me
        LEFT JOIN auth.credentials c ON c.user_id = me.id;
  END
  $$;

-- The owner signed in (session token) asks for a code to his unverified recovery e-mail: 10 minutes,
-- 5 tries, at most 3 codes an hour. Returns the address to send it to, or no row.
CREATE FUNCTION auth.start_email_check(p_token_hash text, p_code_hash text) RETURNS TABLE (destination text)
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
    IF NOT FOUND OR s.is_shop OR NOT EXISTS (
         SELECT 1 FROM public.memberships m JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
          WHERE m.company_id = s.company_id AND m.user_id = s.user_id AND r.active AND r.is_owner) THEN
      RETURN;
    END IF;
    SELECT * INTO c FROM auth.credentials cr WHERE cr.user_id = s.user_id FOR UPDATE;
    IF NOT FOUND OR c.email IS NULL OR c.email_verified_at IS NOT NULL THEN
      RETURN;
    END IF;
    IF (SELECT count(*) FROM auth.events e WHERE e.user_id = s.user_id AND e.kind = 'recovery_email_code'
          AND e.at > now() - interval '1 hour') >= 3 THEN
      RETURN;
    END IF;
    UPDATE auth.credentials cr SET email_code_hash = p_code_hash, email_code_until = now() + interval '10 minutes', email_code_tries = 0
     WHERE cr.user_id = s.user_id;
    PERFORM auth._event(s.company_id, s.user_id, s.device_id, 'recovery_email_code', NULL);
    RETURN QUERY SELECT c.email;
  END
  $$;

-- The code typed back: counted, then compared. true = the e-mail is verified now.
CREATE FUNCTION auth.finish_email_check(p_token_hash text, p_code_hash text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    s record;
    c auth.credentials;
  BEGIN
    SELECT * INTO s FROM auth.session_context(p_token_hash);
    IF NOT FOUND OR s.is_shop THEN
      RETURN false;
    END IF;
    SELECT * INTO c FROM auth.credentials cr WHERE cr.user_id = s.user_id FOR UPDATE;
    IF NOT FOUND OR c.email_code_hash IS NULL OR c.email_code_until <= now() OR c.email_code_tries >= 5 THEN
      RETURN false;
    END IF;
    UPDATE auth.credentials cr SET email_code_tries = cr.email_code_tries + 1 WHERE cr.user_id = s.user_id;
    IF p_code_hash IS DISTINCT FROM c.email_code_hash THEN
      RETURN false;
    END IF;
    UPDATE auth.credentials cr SET email_verified_at = now(), email_code_hash = NULL, email_code_until = NULL, email_code_tries = 0
     WHERE cr.user_id = s.user_id;
    PERFORM auth._event(s.company_id, s.user_id, s.device_id, 'recovery_email_verified', NULL);
    RETURN true;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- Ownership and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION auth._is_admin(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION auth._is_admin_anywhere(uuid) OWNER TO app_owner;
ALTER FUNCTION auth.start_email_check(text, text) OWNER TO app_owner;
ALTER FUNCTION auth.finish_email_check(text, text) OWNER TO app_owner;
ALTER FUNCTION auth._shared_person(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION auth._lock_minutes(integer) OWNER TO app_owner;
ALTER FUNCTION auth._notify_admins(uuid, uuid, text, integer) OWNER TO app_owner;
ALTER FUNCTION auth._apply_lock(auth.credentials, uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION auth._count_attempt(uuid, uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION auth._finish_attempt(uuid, uuid, uuid, boolean) OWNER TO app_owner;
ALTER FUNCTION auth.session_context(text) OWNER TO app_owner;
ALTER FUNCTION auth.set_pin(text, text, text) OWNER TO app_owner;
ALTER FUNCTION app.unlock_member(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.unlock_member_now(uuid) OWNER TO app_owner;
ALTER FUNCTION app.list_members() OWNER TO app_owner;
ALTER FUNCTION app.my_notices() OWNER TO app_owner;
ALTER FUNCTION app.read_notices(uuid[]) OWNER TO app_owner;
ALTER FUNCTION auth._owner_by_contact(text) OWNER TO app_owner;
ALTER FUNCTION auth.start_owner_recovery(text, text, text) OWNER TO app_owner;
ALTER FUNCTION auth.finish_owner_recovery(text, text, text) OWNER TO app_owner;
ALTER FUNCTION app.set_recovery_email(text) OWNER TO app_owner;
ALTER FUNCTION app.my_recovery() OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION auth._is_admin(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._is_admin_anywhere(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.start_email_check(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.finish_email_check(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._lock_minutes(integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._notify_admins(uuid, uuid, text, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._apply_lock(auth.credentials, uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.unlock_member_now(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.list_members() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.my_notices() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.read_notices(uuid[]) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._owner_by_contact(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.start_owner_recovery(text, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.finish_owner_recovery(text, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_recovery_email(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.my_recovery() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.unlock_member_now(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.list_members() TO app_user;
GRANT EXECUTE ON FUNCTION app.my_notices() TO app_user;
GRANT EXECUTE ON FUNCTION app.read_notices(uuid[]) TO app_user;
GRANT EXECUTE ON FUNCTION auth.start_owner_recovery(text, text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.finish_owner_recovery(text, text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.start_email_check(text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.finish_email_check(text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION app.set_recovery_email(text) TO app_user;
GRANT EXECUTE ON FUNCTION app.my_recovery() TO app_user;

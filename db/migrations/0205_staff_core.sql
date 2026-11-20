-- 0205: Mosaid staff (back office) — staff accounts, sessions, append-only journal.
-- Plan: docs/superpowers/plans/2026-11-20-admin-dashboard.md §3 D1-bis (e-mail + password only, Ali
-- 2026-11-20) / D1 / D3 / D6, §4 (REVIEW STOP: auth).
--
-- Who:
--   app_staff (new NOLOGIN role): the admin program's login erp_admin (NOINHERIT, member of
--            app_staff only, deploy/admin-login.sql) switches to it in every transaction
--            (SET LOCAL ROLE app_staff). It holds NO privilege on any table: only EXECUTE on the
--            staff.* functions granted below, which are SECURITY DEFINER (owner app_owner, pinned
--            search_path). erp_api is not a member: the customer API can never SET ROLE app_staff.
--   app_user / app_auth / PUBLIC: no USAGE on schema staff, no EXECUTE on any staff function.
--   The migration login (owner side): staff.create_staff / reset_staff / disable_staff /
--            enable_staff / audit_cli, granted to nobody (npm run staff, the other CLIs).
--
-- Login (D1-bis): e-mail + password, nothing else. The password (12-128 characters after NFKC,
-- checked by the admin program) is hashed there (scrypt over password || STAFF_PEPPER; the pepper
-- never reaches the database). The database stores the hash and its salt, never a password; the
-- session token is stored as SHA-256 hex.
--
-- Every staff.* function except begin_login / finish_login takes the session token hash first and
-- starts with staff._require(token_hash, min_role, allow_temporary_password):
--   - no_session: unknown, revoked, older than 7 days, idle more than 12 hours, staff disabled;
--   - password_change_required: after a temporary password (made by the server CLI), until it is
--     changed; except session / logout / begin_password_change / finish_password_change;
--   - forbidden_role: lecture < exploitation < admin.
-- Every write takes a written reason (10-500 characters, staff._audit) and a client event id
-- (replay-safe, staff._event_begin). A refused call (forbidden_role) rolls its own transaction back;
-- the admin program then records it in a second transaction with staff.note_refused.
--
-- Lock-out (counted BEFORE compared, under a row lock). Two counters:
--   - login (begin_login / finish_login, staff_users.failed_count): more than 5 counted tries without
--     a success -> no new login for 15 minutes, doubling at each new lock, CAPPED AT 1 HOUR (a
--     stranger who knows the e-mail cannot shut Ali out for long). Anybody who knows an e-mail can
--     cause this lock, so it NEVER ends a session already open;
--   - password change (begin_password_change / finish_password_change, sessions.pw_tries): inside a
--     session; more than 5 counted tries of the current password without a success -> the account is
--     locked the same way AND all its sessions end.
-- A success resets its counter (a login success also resets the doubling).
--
-- Journal (D6): staff.audit_log, one row per action, written by staff._audit in the same
-- transaction as the change (no row = no change); a trigger refuses UPDATE / DELETE / TRUNCATE for
-- every role. Limit (as for any PostgreSQL table): a superuser, or the table owner, can still
-- disable the trigger or set session_replication_role = replica; the admin program's login can do
-- neither. staff.admin_events: replay-safe writes (same client event id + same content
-- -> the first result; other content -> invalid_event), as public.client_events (0047).

-- ---------------------------------------------------------------------------------------------
-- 1. Role app_staff (cluster-wide; same advisory key as 0038, 0135 and the test harness).
--    erp_migrator has no CREATEROLE: on a real cluster deploy/admin-login.sql (superuser) makes it
--    first. The test harness migrates as a superuser and makes it here.
-- ---------------------------------------------------------------------------------------------

SELECT pg_advisory_xact_lock(hashtext('erp_test_roles'));
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_staff') THEN
    IF (SELECT r.rolsuper OR r.rolcreaterole FROM pg_roles r WHERE r.rolname = current_user) THEN
      CREATE ROLE app_staff NOLOGIN NOBYPASSRLS;
    ELSE
      RAISE EXCEPTION 'app_staff_missing: run deploy/admin-login.sql';
    END IF;
  END IF;
END $$;

CREATE SCHEMA staff AUTHORIZATION app_owner;
REVOKE ALL ON SCHEMA staff FROM PUBLIC;
GRANT USAGE ON SCHEMA staff TO app_staff;

-- ---------------------------------------------------------------------------------------------
-- 2. Tables (owner app_owner, RLS enabled + forced, one policy TO app_owner, no grant to anyone)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE staff.staff_users (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- lower-case; a simple shape check (the program checks the same shape)
  email        text NOT NULL UNIQUE CHECK (length(email) <= 254 AND email = lower(email) AND email ~ '^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  display_name text NOT NULL CHECK (btrim(display_name) <> '' AND length(display_name) <= 80),
  role         text NOT NULL CHECK (role IN ('lecture', 'exploitation', 'admin')),
  pw_hash      text NOT NULL CHECK (length(pw_hash) BETWEEN 1 AND 512),
  pw_salt      text NOT NULL CHECK (length(pw_salt) BETWEEN 1 AND 512),
  pw_temporary boolean NOT NULL DEFAULT true,
  pw_set_at    timestamptz NOT NULL DEFAULT now(),
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  locked_until timestamptz,
  lock_count   integer NOT NULL DEFAULT 0 CHECK (lock_count >= 0),
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE staff.sessions (
  token_hash   text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  staff_id     uuid NOT NULL REFERENCES staff.staff_users (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  -- current-password tries counted in this session since its last success (lock: see the header)
  pw_tries     integer NOT NULL DEFAULT 0 CHECK (pw_tries >= 0),
  revoked_at   timestamptz,
  ip           text CHECK (length(ip) <= 64)
);
CREATE INDEX sessions_staff_idx ON staff.sessions (staff_id) WHERE revoked_at IS NULL;

CREATE TABLE staff.auth_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  staff_id    uuid REFERENCES staff.staff_users (id),
  email_tried text CHECK (length(email_tried) <= 254),
  kind        text NOT NULL CHECK (kind IN ('login_ok', 'login_failed', 'locked', 'logout', 'refused', 'password_changed', 'password_failed')),
  -- 'refused': what was refused; 'locked': login / password; never a secret.
  detail      text CHECK (length(detail) <= 60),
  ip          text CHECK (length(ip) <= 64)
);
CREATE INDEX auth_events_at_idx ON staff.auth_events (at DESC);

-- at = clock_timestamp() (the moment of the row, not the transaction start): two writes on the same
-- company wait for each other (FOR UPDATE), so their journal times follow the real order (QA STOP 2 F3).
CREATE TABLE staff.audit_log (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at              timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor           text NOT NULL CHECK (actor IN ('staff', 'cli')),
  staff_id        uuid REFERENCES staff.staff_users (id),
  action          text NOT NULL CHECK (action ~ '^[a-z_]+(\.[a-z_]+)*$' AND length(action) <= 60),
  company_id      uuid,
  target          text CHECK (length(target) <= 200),
  -- the same edge set as staff._clean_reason and the contract's cleanReason (whitespace + zero-width marks)
  reason          text NOT NULL CHECK (length(regexp_replace(reason, '^[\u0009-\u000D\u0020\u0085\u00A0\u1680\u180E\u2000-\u200D\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF]+|[\u0009-\u000D\u0020\u0085\u00A0\u1680\u180E\u2000-\u200D\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF]+$', '', 'g')) BETWEEN 10 AND 500),
  before          jsonb,
  after           jsonb,
  client_event_id uuid,
  ip              text CHECK (length(ip) <= 64),
  result          text NOT NULL DEFAULT 'ok' CHECK (result IN ('ok')),
  CHECK ((actor = 'staff') = (staff_id IS NOT NULL))
);
CREATE INDEX audit_log_at_idx ON staff.audit_log (at DESC);
CREATE INDEX audit_log_company_idx ON staff.audit_log (company_id, at DESC) WHERE company_id IS NOT NULL;

CREATE TABLE staff.admin_events (
  client_event_id uuid PRIMARY KEY,
  kind            text NOT NULL CHECK (kind ~ '^[a-z_]+$' AND length(kind) <= 60),
  request_hash    text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  result          jsonb NOT NULL,
  staff_id        uuid NOT NULL REFERENCES staff.staff_users (id),
  at              timestamptz NOT NULL DEFAULT clock_timestamp()
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['staff_users', 'sessions', 'auth_events', 'audit_log', 'admin_events'] LOOP
    EXECUTE format('ALTER TABLE staff.%I OWNER TO app_owner', t);
    EXECUTE format('ALTER TABLE staff.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE staff.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON staff.%I FOR ALL TO app_owner USING (true) WITH CHECK (true)', t || '_owner', t);
    EXECUTE format('REVOKE ALL ON staff.%I FROM PUBLIC', t);
  END LOOP;
END $$;

-- Append-only journal: the trigger fires for every role (a superuser or the owner could still
-- disable it; the admin program's login cannot).
CREATE FUNCTION staff.tg_audit_immutable() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = staff, pg_temp
  AS $$
  BEGIN
    RAISE EXCEPTION 'immutable_row';
  END
  $$;
ALTER FUNCTION staff.tg_audit_immutable() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION staff.tg_audit_immutable() FROM PUBLIC;
CREATE TRIGGER audit_log_immutable BEFORE UPDATE OR DELETE ON staff.audit_log
  FOR EACH ROW EXECUTE FUNCTION staff.tg_audit_immutable();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON staff.audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION staff.tg_audit_immutable();
CREATE TRIGGER auth_events_immutable BEFORE UPDATE OR DELETE ON staff.auth_events
  FOR EACH ROW EXECUTE FUNCTION staff.tg_audit_immutable();
CREATE TRIGGER auth_events_no_truncate BEFORE TRUNCATE ON staff.auth_events
  FOR EACH STATEMENT EXECUTE FUNCTION staff.tg_audit_immutable();

-- ---------------------------------------------------------------------------------------------
-- 3. Internal helpers (no EXECUTE for anyone but their owner)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION staff._role_rank(p_role text) RETURNS integer
  LANGUAGE sql IMMUTABLE
  SET search_path = staff, pg_temp
  AS $$
    SELECT CASE p_role WHEN 'lecture' THEN 1 WHEN 'exploitation' THEN 2 WHEN 'admin' THEN 3 ELSE 99 END
  $$;

CREATE FUNCTION staff._sha256(p text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = staff, pg_catalog, pg_temp
  AS $$
    SELECT encode(sha256(convert_to(p, 'UTF8')), 'hex')
  $$;

-- A reason as stored: both ends stripped of whitespace (spaces, tabs, new lines, no-break and wide
-- spaces) AND invisible marks (zero-width space / joiners, word joiner, BOM, U+180E). btrim strips
-- spaces only; the contract's cleanReason strips this same set, so the API and the database agree
-- (QA STOP 2 F5).
CREATE FUNCTION staff._clean_reason(p text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = staff, pg_catalog, pg_temp
  AS $$
    SELECT regexp_replace(p, '^[\u0009-\u000D\u0020\u0085\u00A0\u1680\u180E\u2000-\u200D\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF]+|[\u0009-\u000D\u0020\u0085\u00A0\u1680\u180E\u2000-\u200D\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF]+$', '', 'g')
  $$;

-- Visible characters of a text: length without white space and invisible marks ANYWHERE in it (format
-- characters: zero-width, direction marks / overrides, soft hyphen, variation selectors, filler letters).
-- A reason needs 10 visible characters and a name at least one (QA STOP 5 N5-1). The contract's
-- visibleLength counts the same set.
CREATE FUNCTION staff._visible_length(p text) RETURNS integer
  LANGUAGE sql IMMUTABLE
  SET search_path = staff, pg_catalog, pg_temp
  AS $$
    SELECT length(regexp_replace(p, '[\u0009-\u000D\u0020\u0085\u00A0\u00AD\u034F\u061C\u115F\u1160\u1680\u17B4\u17B5\u180B-\u180F\u2000-\u200F\u2028-\u202F\u205F-\u206F\u3000\u3164\uFE00-\uFE0F\uFEFF\uFFA0]', '', 'g'))
  $$;

-- A name staff may type: at least one visible character and no direction mark or override (they can
-- make a name read as another one in a French / Arabic screen; QA STOP 5 N5-1).
CREATE FUNCTION staff._name_ok(p text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = staff, pg_catalog, pg_temp
  AS $$
    SELECT p IS NOT NULL AND staff._visible_length(p) > 0 AND p !~ '[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]'
  $$;

CREATE FUNCTION staff._auth_event(p_staff uuid, p_email text, p_kind text, p_detail text, p_ip text) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
    INSERT INTO staff.auth_events (staff_id, email_tried, kind, detail, ip)
    VALUES (p_staff, left(p_email, 254), p_kind, left(p_detail, 60), left(p_ip, 64))
  $$;

-- Locks a staff member's login now: 15 minutes x 2^(previous locks), at most 1 hour. Ends his
-- sessions only when asked (a password-change lock; never a lock caused by anonymous login failures).
CREATE FUNCTION staff._lock(p_staff uuid, p_ip text, p_end_sessions boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    n integer;
  BEGIN
    SELECT u.lock_count INTO n FROM staff.staff_users u WHERE u.id = p_staff;
    UPDATE staff.staff_users u
       SET locked_until = now() + least(interval '15 minutes' * power(2, least(n, 10)), interval '1 hour'),
           lock_count = n + 1
     WHERE u.id = p_staff;
    IF p_end_sessions THEN
      UPDATE staff.sessions s SET revoked_at = now() WHERE s.staff_id = p_staff AND s.revoked_at IS NULL;
    END IF;
    PERFORM staff._auth_event(p_staff, NULL, 'locked', CASE WHEN p_end_sessions THEN 'password' ELSE 'login' END, p_ip);
  END
  $$;

-- Counts one login try BEFORE any comparison, on a row already locked FOR UPDATE by the caller. A
-- lock that has run out restarts the count. Returns true when the login is locked (now, or by this
-- very try: more than 5 counted tries without a success).
CREATE FUNCTION staff._count_try(p_staff uuid, p_ip text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    u staff.staff_users;
  BEGIN
    SELECT * INTO u FROM staff.staff_users x WHERE x.id = p_staff;
    IF u.locked_until IS NOT NULL AND u.locked_until > now() THEN
      RETURN true;
    END IF;
    IF u.locked_until IS NOT NULL THEN
      u.failed_count := 0;
      u.locked_until := NULL;
    END IF;
    u.failed_count := u.failed_count + 1;
    UPDATE staff.staff_users x SET failed_count = u.failed_count, locked_until = u.locked_until WHERE x.id = p_staff;
    IF u.failed_count > 5 THEN
      PERFORM staff._lock(p_staff, p_ip, false);
      RETURN true;
    END IF;
    RETURN false;
  END
  $$;

-- The result of a login comparison (row already locked by the caller). Success counts only with a
-- counted try and no lock. Failure locks the login once 5 tries are counted (sessions already open
-- stay). Returns true for an accepted success.
CREATE FUNCTION staff._finish_try(p_staff uuid, p_ok boolean, p_ip text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    u staff.staff_users;
    locked boolean;
  BEGIN
    SELECT * INTO u FROM staff.staff_users x WHERE x.id = p_staff;
    locked := u.locked_until IS NOT NULL AND u.locked_until > now();
    IF p_ok IS TRUE AND NOT locked AND u.failed_count >= 1 THEN
      UPDATE staff.staff_users x SET failed_count = 0, lock_count = 0, locked_until = NULL WHERE x.id = p_staff;
      RETURN true;
    END IF;
    IF NOT locked AND u.failed_count >= 5 THEN
      PERFORM staff._lock(p_staff, p_ip, false);
    END IF;
    RETURN false;
  END
  $$;

-- The session check at the top of every staff function (see the header). Returns the staff id.
CREATE FUNCTION staff._require(p_token_hash text, p_min_role text, p_allow_temporary boolean DEFAULT false) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    s staff.sessions;
    u staff.staff_users;
  BEGIN
    IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'no_session';
    END IF;
    SELECT * INTO s FROM staff.sessions x WHERE x.token_hash = p_token_hash FOR UPDATE;
    IF NOT FOUND OR s.revoked_at IS NOT NULL OR s.expires_at <= now() OR s.last_seen_at <= now() - interval '12 hours' THEN
      RAISE EXCEPTION 'no_session';
    END IF;
    SELECT * INTO u FROM staff.staff_users x WHERE x.id = s.staff_id;
    -- A login lock does not end an open session; a password-change lock revokes the sessions itself.
    IF NOT u.active THEN
      RAISE EXCEPTION 'no_session';
    END IF;
    UPDATE staff.sessions x SET last_seen_at = now() WHERE x.token_hash = p_token_hash;
    PERFORM set_config('staff.ip', coalesce(s.ip, ''), true);
    IF u.pw_temporary AND NOT coalesce(p_allow_temporary, false) THEN
      RAISE EXCEPTION 'password_change_required';
    END IF;
    IF staff._role_rank(u.role) < staff._role_rank(p_min_role) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN u.id;
  END
  $$;

-- One journal row. reason: 10-500 characters (D6). Never a secret or a password in before/after.
CREATE FUNCTION staff._audit(p_actor text, p_staff uuid, p_action text, p_company uuid, p_target text, p_reason text,
                             p_before jsonb, p_after jsonb, p_event uuid) RETURNS bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v bigint;
    r text := staff._clean_reason(p_reason);
  BEGIN
    IF r IS NULL OR length(r) < 10 OR length(r) > 500 OR staff._visible_length(r) < 10 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    INSERT INTO staff.audit_log (actor, staff_id, action, company_id, target, reason, before, after, client_event_id, ip)
    VALUES (p_actor, p_staff, p_action, p_company, p_target, r, p_before, p_after, p_event,
            CASE WHEN p_actor = 'staff' THEN nullif(current_setting('staff.ip', true), '') END)
    RETURNING id INTO v;
    RETURN v;
  END
  $$;

-- Replay-safe writes (as app._event_begin, 0047, without a company): NULL = first time; the first
-- result for the same kind + content + staff member; invalid_event for anything else.
CREATE FUNCTION staff._event_begin(p_event uuid, p_kind text, p_hash text, p_staff uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    e staff.admin_events;
  BEGIN
    IF p_event IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('staff:' || p_event::text, 205));
    SELECT * INTO e FROM staff.admin_events x WHERE x.client_event_id = p_event;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    IF e.kind <> p_kind OR e.request_hash <> p_hash OR e.staff_id <> p_staff THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN e.result;
  END
  $$;

CREATE FUNCTION staff._event_done(p_event uuid, p_kind text, p_hash text, p_staff uuid, p_result jsonb) RETURNS jsonb
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
    INSERT INTO staff.admin_events (client_event_id, kind, request_hash, result, staff_id)
    VALUES (p_event, p_kind, p_hash, p_result, p_staff)
    RETURNING result
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Login, session, password (EXECUTE: app_staff)
-- ---------------------------------------------------------------------------------------------

-- Step 1 of a login: count the try, then hand the stored hash to the admin program. No row = unknown
-- or disabled e-mail (the program does the same hash work anyway). state 'locked': nothing to compare.
CREATE FUNCTION staff.begin_login(p_email text, p_ip text)
  RETURNS TABLE (email text, pw_hash text, pw_salt text, state text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    u staff.staff_users;
    v_email text := lower(btrim(coalesce(p_email, '')));
  BEGIN
    SELECT * INTO u FROM staff.staff_users x WHERE x.email = v_email AND x.active FOR UPDATE;
    IF NOT FOUND THEN
      PERFORM staff._auth_event(NULL, v_email, 'login_failed', NULL, p_ip);
      RETURN;
    END IF;
    IF staff._count_try(u.id, p_ip) THEN
      PERFORM staff._auth_event(u.id, v_email, 'login_failed', 'locked', p_ip);
      RETURN QUERY SELECT u.email, NULL::text, NULL::text, 'locked'::text;
      RETURN;
    END IF;
    RETURN QUERY SELECT u.email, u.pw_hash, u.pw_salt, 'ok'::text;
  END
  $$;

-- Step 2: the program's comparison. ok -> a new session (7 days at most, 12 hours idle); the staff
-- member's other sessions end (one live session). Returns no row on any refusal.
CREATE FUNCTION staff.finish_login(p_email text, p_ok boolean, p_token_hash text, p_ip text)
  RETURNS TABLE (staff_id uuid, must_change_password boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    u staff.staff_users;
    v_email text := lower(btrim(coalesce(p_email, '')));
  BEGIN
    SELECT * INTO u FROM staff.staff_users x WHERE x.email = v_email AND x.active FOR UPDATE;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    IF NOT staff._finish_try(u.id, p_ok, p_ip) THEN
      PERFORM staff._auth_event(u.id, v_email, 'login_failed', NULL, p_ip);
      RETURN;
    END IF;
    IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE staff.sessions s SET revoked_at = now() WHERE s.staff_id = u.id AND s.revoked_at IS NULL;
    INSERT INTO staff.sessions (token_hash, staff_id, expires_at, ip)
    VALUES (p_token_hash, u.id, now() + interval '7 days', left(p_ip, 64));
    PERFORM staff._auth_event(u.id, v_email, 'login_ok', NULL, p_ip);
    RETURN QUERY SELECT u.id, u.pw_temporary;
  END
  $$;

CREATE FUNCTION staff.session(p_token_hash text)
  RETURNS TABLE (staff_id uuid, email text, display_name text, role text, must_change_password boolean, expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture', true);
  BEGIN
    RETURN QUERY
      SELECT u.id, u.email, u.display_name, u.role, u.pw_temporary, s.expires_at
        FROM staff.staff_users u JOIN staff.sessions s ON s.staff_id = u.id
       WHERE u.id = v AND s.token_hash = p_token_hash;
  END
  $$;

CREATE FUNCTION staff.logout(p_token_hash text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture', true);
  BEGIN
    UPDATE staff.sessions s SET revoked_at = now() WHERE s.token_hash = p_token_hash;
    PERFORM staff._auth_event(v, NULL, 'logout', NULL, nullif(current_setting('staff.ip', true), ''));
  END
  $$;

-- Password change, step 1: count the try on the session (committed before the program compares the
-- current password), hand back the stored hash. More than 5 counted tries without a success -> the
-- account is locked and its sessions end; state 'locked', nothing returned to compare.
CREATE FUNCTION staff.begin_password_change(p_token_hash text)
  RETURNS TABLE (pw_hash text, pw_salt text, state text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture', true);
    u staff.staff_users;
    n integer;
    v_ip text := nullif(current_setting('staff.ip', true), '');
  BEGIN
    SELECT * INTO u FROM staff.staff_users x WHERE x.id = v FOR UPDATE;
    UPDATE staff.sessions s SET pw_tries = s.pw_tries + 1 WHERE s.token_hash = p_token_hash RETURNING s.pw_tries INTO n;
    IF n > 5 THEN
      PERFORM staff._lock(v, v_ip, true);
      PERFORM staff._auth_event(v, NULL, 'password_failed', 'locked', v_ip);
      RETURN QUERY SELECT NULL::text, NULL::text, 'locked'::text;
      RETURN;
    END IF;
    RETURN QUERY SELECT u.pw_hash, u.pw_salt, 'ok'::text;
  END
  $$;

-- Password change, step 2: ok = the current password matched (compared by the program). Success
-- needs a counted try in this session; it stores the new hash, ends the temporary state, resets the
-- counter, writes the journal. Failure at 5 counted tries locks the account and ends its sessions.
CREATE FUNCTION staff.finish_password_change(p_token_hash text, p_ok boolean, p_pw_hash text, p_pw_salt text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture', true);
    v_ip text := nullif(current_setting('staff.ip', true), '');
    n integer;
  BEGIN
    PERFORM 1 FROM staff.staff_users x WHERE x.id = v FOR UPDATE;
    SELECT s.pw_tries INTO n FROM staff.sessions s WHERE s.token_hash = p_token_hash;
    IF p_ok IS TRUE AND n >= 1 THEN
      IF p_pw_hash IS NULL OR p_pw_salt IS NULL OR btrim(p_pw_hash) = '' OR btrim(p_pw_salt) = ''
         OR length(p_pw_hash) > 512 OR length(p_pw_salt) > 512 THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      UPDATE staff.staff_users u SET pw_hash = p_pw_hash, pw_salt = p_pw_salt, pw_temporary = false, pw_set_at = now() WHERE u.id = v;
      UPDATE staff.sessions s SET pw_tries = 0 WHERE s.token_hash = p_token_hash;
      PERFORM staff._auth_event(v, NULL, 'password_changed', NULL, v_ip);
      PERFORM staff._audit('staff', v, 'staff.password_changed', NULL, v::text, 'changement du mot de passe', NULL, NULL, NULL);
      RETURN true;
    END IF;
    PERFORM staff._auth_event(v, NULL, 'password_failed', NULL, v_ip);
    IF n >= 5 THEN
      PERFORM staff._lock(v, v_ip, true);
    END IF;
    RETURN false;
  END
  $$;

-- A call refused by the database (forbidden_role) rolled back its own transaction; the program
-- records it here, in a new one. p_what: 'forbidden_role' only (nothing else is written here).
CREATE FUNCTION staff.note_refused(p_token_hash text, p_what text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture', true);
  BEGIN
    IF p_what IS NULL OR p_what <> 'forbidden_role' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM staff._auth_event(v, NULL, 'refused', p_what, nullif(current_setting('staff.ip', true), ''));
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Journal and staff list (EXECUTE: app_staff)
-- ---------------------------------------------------------------------------------------------

-- filters: { action?, staffId?, companyId?, since?: 'YYYY-MM-DD', until?: 'YYYY-MM-DD' }; 50 per page.
CREATE FUNCTION staff.audit_list(p_token_hash text, p_filters jsonb, p_page integer)
  RETURNS TABLE (id bigint, at timestamptz, actor text, staff_id uuid, staff_email text, action text, company_id uuid,
                 target text, reason text, before jsonb, after jsonb, client_event_id uuid, ip text, result text, total bigint)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    f jsonb := coalesce(p_filters, '{}'::jsonb);
    pg integer := coalesce(p_page, 1);
  BEGIN
    IF jsonb_typeof(f) <> 'object' OR pg < 1 OR pg > 10000 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      SELECT a.id, a.at, a.actor, a.staff_id, u.email, a.action, a.company_id, a.target, a.reason, a.before, a.after,
             a.client_event_id, a.ip, a.result, count(*) OVER ()
        FROM staff.audit_log a
        LEFT JOIN staff.staff_users u ON u.id = a.staff_id
       WHERE (f->>'action' IS NULL OR a.action = f->>'action')
         AND (f->>'staffId' IS NULL OR a.staff_id = (f->>'staffId')::uuid)
         AND (f->>'companyId' IS NULL OR a.company_id = (f->>'companyId')::uuid)
         AND (f->>'since' IS NULL OR a.at >= ((f->>'since')::date)::timestamp AT TIME ZONE 'Africa/Casablanca')
         AND (f->>'until' IS NULL OR a.at < (((f->>'until')::date + 1)::timestamp AT TIME ZONE 'Africa/Casablanca'))
       ORDER BY a.id DESC
       LIMIT 50 OFFSET (pg - 1) * 50;
  END
  $$;

CREATE FUNCTION staff.staff_list(p_token_hash text)
  RETURNS TABLE (id uuid, email text, display_name text, role text, active boolean, locked boolean,
                 must_change_password boolean, created_at timestamptz, last_login_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
  BEGIN
    RETURN QUERY
      SELECT u.id, u.email, u.display_name, u.role, u.active, (u.locked_until IS NOT NULL AND u.locked_until > now()),
             u.pw_temporary, u.created_at,
             (SELECT max(e.at) FROM staff.auth_events e WHERE e.staff_id = u.id AND e.kind = 'login_ok')
        FROM staff.staff_users u
       ORDER BY u.email;
  END
  $$;

-- Disable a staff member (admin, reason). Ends his sessions. Not oneself.
CREATE FUNCTION staff.staff_disable_once(p_token_hash text, p_event uuid, p_staff uuid, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    h text := staff._sha256(jsonb_build_object('staff', p_staff, 'reason', p_reason)::text);
    r jsonb;
    was boolean;
  BEGIN
    r := staff._event_begin(p_event, 'staff_disable', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_staff IS NULL OR p_staff = v THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT u.active INTO was FROM staff.staff_users u WHERE u.id = p_staff FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE staff.staff_users u SET active = false WHERE u.id = p_staff;
    UPDATE staff.sessions s SET revoked_at = now() WHERE s.staff_id = p_staff AND s.revoked_at IS NULL;
    PERFORM staff._audit('staff', v, 'staff.disable', NULL, p_staff::text, p_reason,
                         jsonb_build_object('active', was), jsonb_build_object('active', false), p_event);
    r := jsonb_build_object('staffId', p_staff, 'active', false);
    RETURN staff._event_done(p_event, 'staff_disable', h, v, r);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Migration login only (granted to nobody): npm run staff, and the other CLIs' journal rows
-- ---------------------------------------------------------------------------------------------

-- A new staff member with a temporary password (changed at first login).
CREATE FUNCTION staff.create_staff(p_email text, p_display_name text, p_role text, p_pw_hash text, p_pw_salt text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid;
  BEGIN
    INSERT INTO staff.staff_users (email, display_name, role, pw_hash, pw_salt, pw_temporary)
    VALUES (lower(btrim(p_email)), btrim(p_display_name), p_role, p_pw_hash, p_pw_salt, true)
    RETURNING id INTO v;
    PERFORM staff._audit('cli', NULL, 'staff.create', NULL, v::text, 'compte créé par la commande serveur',
                         NULL, jsonb_build_object('email', lower(btrim(p_email)), 'role', p_role), NULL);
    RETURN v;
  END
  $$;

-- Forgotten password: a new temporary password; the counter, the lock and the sessions are cleared.
-- `active` is kept: a disabled account stays disabled until an explicit staff.enable_staff.
CREATE FUNCTION staff.reset_staff(p_email text, p_pw_hash text, p_pw_salt text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid;
  BEGIN
    UPDATE staff.staff_users u
       SET pw_hash = p_pw_hash, pw_salt = p_pw_salt, pw_temporary = true, pw_set_at = now(),
           failed_count = 0, locked_until = NULL, lock_count = 0
     WHERE u.email = lower(btrim(p_email))
     RETURNING u.id INTO v;
    IF v IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE staff.sessions s SET revoked_at = now() WHERE s.staff_id = v AND s.revoked_at IS NULL;
    PERFORM staff._audit('cli', NULL, 'staff.reset', NULL, v::text, 'mot de passe réinitialisé par la commande serveur', NULL, NULL, NULL);
    RETURN v;
  END
  $$;

CREATE FUNCTION staff.disable_staff(p_email text, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid;
    was boolean;
  BEGIN
    SELECT u.id, u.active INTO v, was FROM staff.staff_users u WHERE u.email = lower(btrim(p_email)) FOR UPDATE;
    IF v IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE staff.staff_users u SET active = false WHERE u.id = v;
    UPDATE staff.sessions s SET revoked_at = now() WHERE s.staff_id = v AND s.revoked_at IS NULL;
    PERFORM staff._audit('cli', NULL, 'staff.disable', NULL, v::text, p_reason,
                         jsonb_build_object('active', was), jsonb_build_object('active', false), NULL);
    RETURN v;
  END
  $$;

-- The other CLIs (set-plan, set-ai-switch, ...) write their journal row here (actor 'cli').
CREATE FUNCTION staff.audit_cli(p_action text, p_company uuid, p_target text, p_reason text, p_before jsonb, p_after jsonb) RETURNS bigint
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
    SELECT staff._audit('cli', NULL, p_action, p_company, p_target, p_reason, p_before, p_after, NULL)
  $$;

-- Re-enables a disabled account (npm run staff -- enable). Journal row through staff.audit_cli.
CREATE FUNCTION staff.enable_staff(p_email text, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid;
    was boolean;
  BEGIN
    SELECT u.id, u.active INTO v, was FROM staff.staff_users u WHERE u.email = lower(btrim(p_email)) FOR UPDATE;
    IF v IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE staff.staff_users u SET active = true WHERE u.id = v;
    PERFORM staff.audit_cli('staff.enable', NULL, v::text, p_reason, jsonb_build_object('active', was), jsonb_build_object('active', true));
    RETURN v;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Owners and grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'staff' LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;

GRANT EXECUTE ON FUNCTION staff.begin_login(text, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.finish_login(text, boolean, text, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.session(text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.logout(text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.begin_password_change(text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.finish_password_change(text, boolean, text, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.note_refused(text, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.audit_list(text, jsonb, integer) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.staff_list(text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.staff_disable_once(text, uuid, uuid, text) TO app_staff;

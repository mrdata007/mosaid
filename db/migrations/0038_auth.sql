-- 0038: login — credentials, enrolled phones, sessions, lockout (Plan 4 Task 3, design §7.1, D2).
--
-- Who:
--   app_auth (new NOLOGIN role): the API switches to it (SET LOCAL ROLE app_auth) for login work and
--            for the per-request session check. It may only EXECUTE the auth.* functions below; it
--            cannot read any table.
--   app_user : cannot see schema auth at all. Three owner-only functions in schema app manage phones:
--            app.create_enrolment, app.revoke_device, app.list_devices (hard-wired to app.is_owner(),
--            like roles and members; a delegated "users.manage" permission is a later task).
--   The API login (erp_api, deploy/bootstrap.sql) is a NOINHERIT member of app_user and app_auth.
--
-- What the database stores: only hashes. Device secret, session token and enrolment code are high
-- entropy (or short-lived, single use) and stored as SHA-256 hex. The PIN is hashed by the API with
-- scrypt over PIN || PIN_PEPPER (the pepper never reaches the database); the database stores that
-- hash and its salt and never sees a PIN.
--
-- Lockout (Review Focus 3): auth.begin_login / auth.begin_step_up COUNT THE ATTEMPT FIRST, under a
-- row lock, and only then hand the hash to the API to compare. More than 5 counted attempts without
-- a success -> locked (also while earlier attempts are still in flight, so 20 parallel tries make at
-- most 5 comparisons). auth.finish_login / auth.touch_pin record the result: success resets the
-- counter (and needs a counted attempt), failure locks at 5. A locked person's sessions stop at once.
-- Unlock = a new enrolment for that person, then a new PIN (auth.set_pin).
--
-- Every request re-checks its session (auth.session_context): not revoked, not expired, phone not
-- revoked, user and membership active, not locked. Revoking is immediate (no JWT).
--
-- Audit: auth tables are not audited by app.audit_row (their rows hold hashes). enrolled_devices
-- (already audited) records every phone and its revocation; auth.events is an append-only log of
-- enrolment_created, device_enrolled, pin_set, locked, unlocked, device_revoked — ids and times only,
-- never a hash.

-- ---------------------------------------------------------------------------------------------
-- Role app_auth (cluster-wide). Serialised with the test harness, which creates roles under the
-- same advisory key, so parallel migrations of fresh databases never race on CREATE ROLE.
-- ---------------------------------------------------------------------------------------------

SELECT pg_advisory_xact_lock(hashtext('erp_test_roles'));
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_auth') THEN
    CREATE ROLE app_auth NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

CREATE SCHEMA auth AUTHORIZATION app_owner;
REVOKE ALL ON SCHEMA auth FROM PUBLIC;
GRANT USAGE ON SCHEMA auth TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- Tables (no grant to anyone; RLS on with no policy as a second lock; app_owner owns them)
-- ---------------------------------------------------------------------------------------------

-- One per person who logs in with a PIN (not shop accounts). phone_e164: the person's identifier,
-- typed once by the owner (Task 4 fills it; NULL until then). pin_hash format is the API's
-- ('scrypt$N$r$p$hex').
CREATE TABLE auth.credentials (
  user_id      uuid PRIMARY KEY REFERENCES public.users (id),
  phone_e164   text UNIQUE CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  pin_hash     text CHECK (length(pin_hash) BETWEEN 1 AND 512),
  pin_salt     text CHECK (length(pin_salt) BETWEEN 1 AND 512),
  pin_set_at   timestamptz,
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  locked_at    timestamptz,
  CHECK ((pin_hash IS NULL) = (pin_salt IS NULL))
);

-- The phone's secret (SHA-256 of 32 random bytes made on the phone). may_set_pin: this phone came
-- from an enrolment and has not chosen its PIN yet (the only moment a PIN can be set).
CREATE TABLE auth.device_secrets (
  device_id   uuid PRIMARY KEY REFERENCES public.enrolled_devices (id),
  secret_hash text NOT NULL UNIQUE CHECK (secret_hash ~ '^[0-9a-f]{64}$'),
  is_shop     boolean NOT NULL,
  may_set_pin boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT (is_shop AND may_set_pin))
);

-- One-time enrolment codes (10 minutes, single use). The owner's app shows the code; the new phone
-- redeems it. for_user_id: the person (or the shop account) the phone will belong to.
CREATE TABLE auth.enrolments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies (id),
  code_hash    text NOT NULL UNIQUE CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  for_user_id  uuid NOT NULL,
  is_shop      boolean NOT NULL,
  device_label text NOT NULL CHECK (btrim(device_label) <> '' AND length(device_label) <= 60),
  created_by   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz,
  device_id    uuid REFERENCES public.enrolled_devices (id),
  FOREIGN KEY (company_id, for_user_id) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX enrolments_company_idx ON auth.enrolments (company_id);

-- Opaque sessions (token = 32 random bytes made by the API; stored hashed). 12 hours.
-- pin_verified_at: last PIN check (login or step-up); NULL for shop phones.
CREATE TABLE auth.sessions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash      text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  user_id         uuid NOT NULL,
  company_id      uuid NOT NULL,
  device_id       uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  pin_verified_at timestamptz,
  revoked_at      timestamptz,
  FOREIGN KEY (company_id, device_id) REFERENCES public.enrolled_devices (company_id, id),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX sessions_device_idx ON auth.sessions (device_id);
CREATE INDEX sessions_user_idx ON auth.sessions (user_id);

-- Append-only log of login events. Ids and times only.
CREATE TABLE auth.events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid,
  user_id    uuid,
  device_id  uuid,
  kind       text NOT NULL CHECK (kind IN ('enrolment_created', 'device_enrolled', 'pin_set', 'locked', 'unlocked', 'device_revoked')),
  by_user_id uuid,
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_company_idx ON auth.events (company_id, at);

ALTER TABLE auth.credentials OWNER TO app_owner;
ALTER TABLE auth.device_secrets OWNER TO app_owner;
ALTER TABLE auth.enrolments OWNER TO app_owner;
ALTER TABLE auth.sessions OWNER TO app_owner;
ALTER TABLE auth.events OWNER TO app_owner;
ALTER TABLE auth.credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth.device_secrets ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth.enrolments ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth.events ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION auth.tg_events_immutable() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = auth, public, pg_temp
  AS $$
  BEGIN
    RAISE EXCEPTION 'immutable_row';
  END
  $$;
ALTER FUNCTION auth.tg_events_immutable() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.tg_events_immutable() FROM PUBLIC;
CREATE TRIGGER events_immutable BEFORE UPDATE OR DELETE ON auth.events
  FOR EACH ROW EXECUTE FUNCTION auth.tg_events_immutable();
CREATE TRIGGER events_no_truncate BEFORE TRUNCATE ON auth.events
  FOR EACH STATEMENT EXECUTE FUNCTION auth.tg_events_immutable();

-- ---------------------------------------------------------------------------------------------
-- Internal helpers (no EXECUTE for anyone but their owner; called by the functions below)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION auth._event(p_company uuid, p_user uuid, p_device uuid, p_kind text, p_by uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    INSERT INTO auth.events (company_id, user_id, device_id, kind, by_user_id) VALUES (p_company, p_user, p_device, p_kind, p_by)
  $$;

-- The active personal phone behind a secret: not revoked, person active (not a shop account),
-- membership active.
CREATE FUNCTION auth._personal_device(p_secret_hash text) RETURNS TABLE (user_id uuid, company_id uuid, device_id uuid)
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

-- Counts one PIN attempt BEFORE any comparison. Returns the credential after counting, or NULL when
-- the person has no PIN. More than 5 counted attempts without success -> locked now.
CREATE FUNCTION auth._count_attempt(p_user uuid, p_company uuid, p_device uuid) RETURNS auth.credentials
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
    c.failed_count := c.failed_count + 1;
    IF c.locked_at IS NULL AND c.failed_count > 5 THEN
      c.locked_at := now();
      PERFORM auth._event(p_company, p_user, p_device, 'locked', NULL);
    END IF;
    UPDATE auth.credentials cr SET failed_count = c.failed_count, locked_at = c.locked_at WHERE cr.user_id = p_user;
    RETURN c;
  END
  $$;

-- Records the result of a comparison. Success: only with a counted attempt and not locked; resets
-- the counter. Failure: locks once 5 attempts are counted. Returns true only for an accepted success.
CREATE FUNCTION auth._finish_attempt(p_user uuid, p_company uuid, p_device uuid, p_ok boolean) RETURNS boolean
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
      UPDATE auth.credentials cr SET failed_count = 0 WHERE cr.user_id = p_user;
      RETURN true;
    END IF;
    IF c.locked_at IS NULL AND c.failed_count >= 5 THEN
      UPDATE auth.credentials cr SET locked_at = now() WHERE cr.user_id = p_user;
      PERFORM auth._event(p_company, p_user, p_device, 'locked', NULL);
    END IF;
    RETURN false;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- Login functions (EXECUTE: app_auth only)
-- ---------------------------------------------------------------------------------------------

-- A new phone redeems a code: single use, not expired, the person still an active member (and a
-- shop account exactly when the code is for a shop phone). Creates the enrolled_devices row and
-- stores the phone's secret hash. Nothing returned = invalid code (the API answers invalid_code).
CREATE FUNCTION auth.redeem_enrolment(p_code_hash text, p_secret_hash text)
  RETURNS TABLE (device_id uuid, user_id uuid, company_id uuid, needs_pin boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    e auth.enrolments;
    v_dev uuid;
  BEGIN
    SELECT * INTO e FROM auth.enrolments en WHERE en.code_hash = p_code_hash FOR UPDATE;
    IF NOT FOUND OR e.used_at IS NOT NULL OR e.expires_at <= now() THEN
      RETURN;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.memberships m JOIN public.users u ON u.id = m.user_id
       WHERE m.company_id = e.company_id AND m.user_id = e.for_user_id
         AND m.active AND u.active AND u.is_shop_account = e.is_shop
    ) THEN
      RETURN;
    END IF;
    IF p_secret_hash IS NULL OR p_secret_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    INSERT INTO public.enrolled_devices (company_id, label, user_id, enrolled_by)
      VALUES (e.company_id, e.device_label, e.for_user_id, e.created_by)
      RETURNING id INTO v_dev;
    UPDATE auth.enrolments en SET used_at = now(), device_id = v_dev WHERE en.id = e.id;
    INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop, may_set_pin)
      VALUES (v_dev, p_secret_hash, e.is_shop, NOT e.is_shop);
    IF NOT e.is_shop THEN
      INSERT INTO auth.credentials (user_id) VALUES (e.for_user_id) ON CONFLICT (user_id) DO NOTHING;
    END IF;
    PERFORM auth._event(e.company_id, e.for_user_id, v_dev, 'device_enrolled', e.created_by);
    RETURN QUERY SELECT v_dev, e.for_user_id, e.company_id, NOT e.is_shop;
  END
  $$;

-- Before hashing a new PIN the API needs the phone number (a PIN equal to its last 6 digits is
-- refused). Only for a phone that may set its PIN now.
CREATE FUNCTION auth.pin_context(p_secret_hash text) RETURNS TABLE (user_id uuid, phone_e164 text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT d.user_id, c.phone_e164
      FROM auth.device_secrets ds
      JOIN auth._personal_device(p_secret_hash) d ON d.device_id = ds.device_id
      LEFT JOIN auth.credentials c ON c.user_id = d.user_id
     WHERE ds.secret_hash = p_secret_hash AND ds.may_set_pin
  $$;

-- Sets the PIN hash, once, from a phone that came from an enrolment and has not set it yet.
-- Clears the counter and any lock (this is how the owner unlocks someone), and ends the person's
-- other sessions. false = not allowed (no row, revoked, already set).
CREATE FUNCTION auth.set_pin(p_device_secret_hash text, p_pin_hash text, p_pin_salt text) RETURNS boolean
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
     WHERE ds.may_set_pin;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    PERFORM 1 FROM auth.device_secrets ds WHERE ds.device_id = v_device FOR UPDATE;
    IF NOT (SELECT ds.may_set_pin FROM auth.device_secrets ds WHERE ds.device_id = v_device) THEN
      RETURN false;
    END IF;
    IF p_pin_hash IS NULL OR p_pin_salt IS NULL OR btrim(p_pin_hash) = '' OR btrim(p_pin_salt) = ''
       OR length(p_pin_hash) > 512 OR length(p_pin_salt) > 512 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    SELECT c.locked_at IS NOT NULL INTO v_was_locked FROM auth.credentials c WHERE c.user_id = v_user FOR UPDATE;
    UPDATE auth.credentials c
       SET pin_hash = p_pin_hash, pin_salt = p_pin_salt, pin_set_at = now(), failed_count = 0, locked_at = NULL
     WHERE c.user_id = v_user;
    UPDATE auth.device_secrets ds SET may_set_pin = false WHERE ds.device_id = v_device;
    UPDATE auth.sessions s SET revoked_at = now() WHERE s.user_id = v_user AND s.revoked_at IS NULL;
    PERFORM auth._event(v_company, v_user, v_device, 'pin_set', NULL);
    IF v_was_locked THEN
      PERFORM auth._event(v_company, v_user, v_device, 'unlocked', NULL);
    END IF;
    RETURN true;
  END
  $$;

-- Step 1 of a login: count the attempt, then hand the stored hash to the API. No row = unknown,
-- revoked or shop phone, inactive person or membership, or no PIN yet.
CREATE FUNCTION auth.begin_login(p_secret_hash text)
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
    c := auth._count_attempt(d.user_id, d.company_id, d.device_id);
    IF c.user_id IS NULL THEN
      RETURN;
    END IF;
    RETURN QUERY SELECT c.user_id, c.pin_hash, c.pin_salt, c.locked_at IS NOT NULL;
  END
  $$;

-- Step 2: the API's comparison result. ok -> a new 12-hour session (id returned); else NULL.
CREATE FUNCTION auth.finish_login(p_secret_hash text, p_ok boolean, p_token_hash text) RETURNS uuid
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
    IF NOT auth._finish_attempt(d.user_id, d.company_id, d.device_id, p_ok) THEN
      RETURN NULL;
    END IF;
    IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at, pin_verified_at)
      VALUES (p_token_hash, d.user_id, d.company_id, d.device_id, now() + interval '12 hours', now())
      RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- A shop phone's session: the device secret alone, for the shop account (draft-only role, enforced
-- by 0014). No PIN, so pin_verified_at stays NULL and no step-up op can pass.
CREATE FUNCTION auth.shop_session(p_secret_hash text, p_token_hash text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    v_user uuid;
    v_company uuid;
    v_device uuid;
    v_id uuid;
  BEGIN
    SELECT d.user_id, d.company_id, d.id INTO v_user, v_company, v_device
      FROM auth.device_secrets ds
      JOIN public.enrolled_devices d ON d.id = ds.device_id
      JOIN public.users u ON u.id = d.user_id
      JOIN public.memberships m ON m.company_id = d.company_id AND m.user_id = d.user_id
     WHERE ds.secret_hash = p_secret_hash
       AND ds.is_shop
       AND d.revoked_at IS NULL
       AND u.active AND u.is_shop_account
       AND m.active;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at, pin_verified_at)
      VALUES (p_token_hash, v_user, v_company, v_device, now() + interval '12 hours', NULL)
      RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- The per-request check. No row = no valid session (the API answers 401 no_session).
CREATE FUNCTION auth.session_context(p_token_hash text)
  RETURNS TABLE (user_id uuid, company_id uuid, device_id uuid, pin_verified_at timestamptz, is_shop boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT s.user_id, s.company_id, s.device_id, s.pin_verified_at, ds.is_shop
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
       AND u.is_shop_account = ds.is_shop
       AND (ds.is_shop OR (c.user_id IS NOT NULL AND c.locked_at IS NULL))
  $$;

-- PIN again (step-up) on a live personal session: count first, like begin_login.
CREATE FUNCTION auth.begin_step_up(p_token_hash text)
  RETURNS TABLE (user_id uuid, pin_hash text, pin_salt text, locked boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    s record;
    c auth.credentials;
  BEGIN
    SELECT * INTO s FROM auth.session_context(p_token_hash);
    IF NOT FOUND OR s.is_shop THEN
      RETURN;
    END IF;
    c := auth._count_attempt(s.user_id, s.company_id, s.device_id);
    IF c.user_id IS NULL THEN
      RETURN;
    END IF;
    RETURN QUERY SELECT c.user_id, c.pin_hash, c.pin_salt, c.locked_at IS NOT NULL;
  END
  $$;

-- The step-up result: ok -> the session's pin_verified_at = now(). true only when accepted.
CREATE FUNCTION auth.touch_pin(p_token_hash text, p_ok boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    s record;
  BEGIN
    SELECT * INTO s FROM auth.session_context(p_token_hash);
    IF NOT FOUND OR s.is_shop THEN
      RETURN false;
    END IF;
    IF NOT auth._finish_attempt(s.user_id, s.company_id, s.device_id, p_ok) THEN
      RETURN false;
    END IF;
    UPDATE auth.sessions x SET pin_verified_at = now() WHERE x.token_hash = p_token_hash;
    RETURN true;
  END
  $$;

-- Logout.
CREATE FUNCTION auth.revoke_session(p_token_hash text) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    UPDATE auth.sessions s SET revoked_at = now() WHERE s.token_hash = p_token_hash AND s.revoked_at IS NULL
  $$;

-- For GET /healthz under app_auth (the API login reads nothing directly).
CREATE FUNCTION auth.last_migration() RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT m.version || '_' || m.name FROM public.schema_migrations m ORDER BY m.version DESC LIMIT 1
  $$;
GRANT SELECT ON public.schema_migrations TO app_owner;

-- ---------------------------------------------------------------------------------------------
-- Owner functions in schema app (EXECUTE: app_user; owner only inside)
-- ---------------------------------------------------------------------------------------------

-- A one-time code for a person's phone (p_is_shop false) or the shop phone (p_is_shop true, the
-- person must be the shop account). The API makes the code and passes only its hash.
CREATE FUNCTION app.create_enrolment(p_for_user_id uuid, p_is_shop boolean, p_label text, p_code_hash text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_shop boolean;
    v_id uuid;
  BEGIN
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_is_shop IS NULL OR p_label IS NULL OR btrim(p_label) = '' OR length(p_label) > 60
       OR p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT u.is_shop_account INTO v_shop
      FROM public.memberships m JOIN public.users u ON u.id = m.user_id
     WHERE m.company_id = v_company AND m.user_id = p_for_user_id AND m.active AND u.active;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_shop IS DISTINCT FROM p_is_shop THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO auth.enrolments (company_id, code_hash, for_user_id, is_shop, device_label, created_by, expires_at)
      VALUES (v_company, p_code_hash, p_for_user_id, p_is_shop, btrim(p_label), app.current_user_id(), now() + interval '10 minutes')
      RETURNING id INTO v_id;
    PERFORM auth._event(v_company, p_for_user_id, NULL, 'enrolment_created', app.current_user_id());
    RETURN v_id;
  END
  $$;

-- Revoke a phone of the company: its sessions stop at once. Another company's id -> not_found.
CREATE FUNCTION app.revoke_device(p_device_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_user uuid;
  BEGIN
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    SELECT d.user_id INTO v_user FROM public.enrolled_devices d WHERE d.company_id = v_company AND d.id = p_device_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.enrolled_devices d SET revoked_at = now()
     WHERE d.company_id = v_company AND d.id = p_device_id AND d.revoked_at IS NULL;
    IF FOUND THEN
      UPDATE auth.sessions s SET revoked_at = now() WHERE s.device_id = p_device_id AND s.revoked_at IS NULL;
      PERFORM auth._event(v_company, v_user, p_device_id, 'device_revoked', app.current_user_id());
    END IF;
  END
  $$;

-- The company's phones, newest first, with the last session start (a phone not seen for a while
-- shows here; Task 11 draws it).
CREATE FUNCTION app.list_devices()
  RETURNS TABLE (id uuid, label text, user_id uuid, display_name text, is_shop boolean,
                 enrolled_at timestamptz, revoked_at timestamptz, last_session_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN QUERY
      SELECT d.id, d.label, d.user_id, u.display_name, coalesce(ds.is_shop, u.is_shop_account),
             d.enrolled_at, d.revoked_at,
             (SELECT max(s.created_at) FROM auth.sessions s WHERE s.device_id = d.id)
        FROM public.enrolled_devices d
        LEFT JOIN public.users u ON u.id = d.user_id
        LEFT JOIN auth.device_secrets ds ON ds.device_id = d.id
       WHERE d.company_id = v_company
       ORDER BY d.enrolled_at DESC, d.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- Ownership and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION auth._event(uuid, uuid, uuid, text, uuid) OWNER TO app_owner;
ALTER FUNCTION auth._personal_device(text) OWNER TO app_owner;
ALTER FUNCTION auth._count_attempt(uuid, uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION auth._finish_attempt(uuid, uuid, uuid, boolean) OWNER TO app_owner;
ALTER FUNCTION auth.redeem_enrolment(text, text) OWNER TO app_owner;
ALTER FUNCTION auth.pin_context(text) OWNER TO app_owner;
ALTER FUNCTION auth.set_pin(text, text, text) OWNER TO app_owner;
ALTER FUNCTION auth.begin_login(text) OWNER TO app_owner;
ALTER FUNCTION auth.finish_login(text, boolean, text) OWNER TO app_owner;
ALTER FUNCTION auth.shop_session(text, text) OWNER TO app_owner;
ALTER FUNCTION auth.session_context(text) OWNER TO app_owner;
ALTER FUNCTION auth.begin_step_up(text) OWNER TO app_owner;
ALTER FUNCTION auth.touch_pin(text, boolean) OWNER TO app_owner;
ALTER FUNCTION auth.revoke_session(text) OWNER TO app_owner;
ALTER FUNCTION auth.last_migration() OWNER TO app_owner;
ALTER FUNCTION app.create_enrolment(uuid, boolean, text, text) OWNER TO app_owner;
ALTER FUNCTION app.revoke_device(uuid) OWNER TO app_owner;
ALTER FUNCTION app.list_devices() OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION auth._event(uuid, uuid, uuid, text, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._personal_device(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._count_attempt(uuid, uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._finish_attempt(uuid, uuid, uuid, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.redeem_enrolment(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.pin_context(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.set_pin(text, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.begin_login(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.finish_login(text, boolean, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.shop_session(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.session_context(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.begin_step_up(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.touch_pin(text, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.revoke_session(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.last_migration() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.create_enrolment(uuid, boolean, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.revoke_device(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.list_devices() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION auth.redeem_enrolment(text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.pin_context(text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.set_pin(text, text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.begin_login(text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.finish_login(text, boolean, text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.shop_session(text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.session_context(text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.begin_step_up(text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.touch_pin(text, boolean) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.revoke_session(text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.last_migration() TO app_auth;
GRANT EXECUTE ON FUNCTION app.create_enrolment(uuid, boolean, text, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.revoke_device(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.list_devices() TO app_user;

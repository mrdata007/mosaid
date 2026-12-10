-- 1494: staff back office — a personal PIN step-up for the rare high-stakes actions, and per-company module
-- switches (feature flags). New tables and functions only: nothing existing is dropped or altered.
--
-- 1. Staff PIN (step-up). Same rule as the customer app's PIN (owner decision): asked only before a rare
--    high-stakes action; one successful PIN lasts 60 minutes, sliding (each gated action renews it).
--    - staff.pin_state: one row per staff member (the PIN hash and salt, scrypt over PIN || STAFF_PEPPER computed by
--      the admin program; the database never sees a PIN), the failure counter and the lock.
--    - staff.pin_sessions: which staff sessions typed their PIN, and when (ends with the session; a lock or a new PIN
--      ends it for the other sessions of the same person).
--    - staff.pin_events: append-only journal of every PIN try (set, ok, failed, locked). Never a PIN.
--    Lock: 5 wrong tries in a row (counted BEFORE the comparison, as the password change) -> no PIN try for 15 minutes,
--    doubling at each new lock, at most 1 hour. A lock is also a journal row (staff.audit_log, 'staff.pin_locked').
--    Setting or changing the PIN needs the CURRENT PASSWORD (a stolen open session cannot choose its own PIN).
--    staff._pin_gate(token, staff) is the one check, called inside the database functions that need a PIN
--    (staff.set_plan_pinned, staff.set_company_module_once when a module goes OFF) and by staff.require_pin for the
--    API's own gates. Codes: pin_required (not typed, or older than 60 minutes), pin_not_set, pin_locked.
--
-- 2. Module switches. public.company_modules: one row per (company, module) once a switch was moved; no row = ON (the
--    default for every existing company: no behaviour change). Modules: btp (chantiers, pointage, chantier stores),
--    marches (marchés publics, contrats, décomptes), ubl (facturation électronique UBL 2.1), paie (paie / CNSS),
--    depots (multi-dépôts).
--    - Customer side (read only, any member): app.company_modules(), app.company_module_enabled(module),
--      app.company_disabled_codes() — the permission codes (or LIKE patterns) of the modules that are OFF; me.permissions
--      leaves them out, so the web hides the menus and tiles. The database's own permission checks are NOT changed.
--    - Staff side: staff.company_modules_get (lecture), staff.company_modules_list (lecture, all companies),
--      staff.set_company_module_once (exploitation; turning a module OFF also needs the PIN) — journaled in
--      staff.audit_log (action 'company.set_module', before / after, written reason).
--    Off hides, never deletes.

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE staff.pin_state (
  staff_id     uuid PRIMARY KEY REFERENCES staff.staff_users (id),
  pin_hash     text CHECK (pin_hash IS NULL OR length(pin_hash) BETWEEN 1 AND 512),
  pin_salt     text CHECK (pin_salt IS NULL OR length(pin_salt) BETWEEN 1 AND 512),
  pin_set_at   timestamptz,
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  locked_until timestamptz,
  lock_count   integer NOT NULL DEFAULT 0 CHECK (lock_count >= 0),
  CHECK ((pin_hash IS NULL) = (pin_salt IS NULL))
);

CREATE TABLE staff.pin_sessions (
  token_hash  text PRIMARY KEY REFERENCES staff.sessions (token_hash) ON DELETE CASCADE,
  staff_id    uuid NOT NULL REFERENCES staff.staff_users (id),
  verified_at timestamptz NOT NULL
);
CREATE INDEX pin_sessions_staff_idx ON staff.pin_sessions (staff_id);

CREATE TABLE staff.pin_events (
  id       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at       timestamptz NOT NULL DEFAULT clock_timestamp(),
  staff_id uuid NOT NULL REFERENCES staff.staff_users (id),
  kind     text NOT NULL CHECK (kind IN ('pin_set', 'verify_ok', 'verify_failed', 'setup_failed', 'locked')),
  ip       text CHECK (length(ip) <= 64)
);
CREATE INDEX pin_events_staff_idx ON staff.pin_events (staff_id, at DESC);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pin_state', 'pin_sessions', 'pin_events'] LOOP
    EXECUTE format('ALTER TABLE staff.%I OWNER TO app_owner', t);
    EXECUTE format('ALTER TABLE staff.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE staff.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON staff.%I FOR ALL TO app_owner USING (true) WITH CHECK (true)', t || '_owner', t);
    EXECUTE format('REVOKE ALL ON staff.%I FROM PUBLIC', t);
  END LOOP;
END $$;

CREATE TRIGGER pin_events_immutable BEFORE UPDATE OR DELETE ON staff.pin_events
  FOR EACH ROW EXECUTE FUNCTION staff.tg_audit_immutable();
CREATE TRIGGER pin_events_no_truncate BEFORE TRUNCATE ON staff.pin_events
  FOR EACH STATEMENT EXECUTE FUNCTION staff.tg_audit_immutable();

CREATE TABLE public.company_modules (
  company_id uuid NOT NULL REFERENCES public.companies (id) ON DELETE CASCADE,
  module     text NOT NULL CHECK (module IN ('btp', 'marches', 'ubl', 'paie', 'depots')),
  enabled    boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by uuid,
  PRIMARY KEY (company_id, module)
);
ALTER TABLE public.company_modules OWNER TO app_owner;
ALTER TABLE public.company_modules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.company_modules FROM PUBLIC, app_user;
-- A member may read his own company's switches (read only; written by the staff functions below, as the owner).
GRANT SELECT ON public.company_modules TO app_user;
CREATE POLICY company_modules_select ON public.company_modules FOR SELECT TO app_user USING (company_id = app.current_company_id());

-- ---------------------------------------------------------------------------------------------
-- 2. PIN: internal helpers (no EXECUTE for anyone but their owner)
-- ---------------------------------------------------------------------------------------------

-- Locks the PIN now: 15 minutes x 2^(previous locks), at most 1 hour. The row is already locked FOR UPDATE by the caller.
CREATE FUNCTION staff._pin_lock(p_staff uuid) RETURNS timestamptz
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    n integer;
    t timestamptz;
  BEGIN
    SELECT s.lock_count INTO n FROM staff.pin_state s WHERE s.staff_id = p_staff;
    t := now() + least(interval '15 minutes' * power(2, least(n, 10)), interval '1 hour');
    UPDATE staff.pin_state s SET locked_until = t, lock_count = n + 1 WHERE s.staff_id = p_staff;
    DELETE FROM staff.pin_sessions x WHERE x.staff_id = p_staff;
    INSERT INTO staff.pin_events (staff_id, kind, ip) VALUES (p_staff, 'locked', left(nullif(current_setting('staff.ip', true), ''), 64));
    PERFORM staff._audit('staff', p_staff, 'staff.pin_locked', NULL, p_staff::text, 'verrouillage du code PIN après des essais ratés', NULL, NULL, NULL);
    RETURN t;
  END
  $$;

-- The step-up itself: a PIN typed in this session less than 60 minutes ago renews itself (sliding window).
CREATE FUNCTION staff._pin_gate(p_token_hash text, p_staff uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    st staff.pin_state;
  BEGIN
    SELECT * INTO st FROM staff.pin_state x WHERE x.staff_id = p_staff FOR UPDATE;
    IF NOT FOUND OR st.pin_hash IS NULL THEN
      RAISE EXCEPTION 'pin_not_set';
    END IF;
    IF st.locked_until IS NOT NULL AND st.locked_until > now() THEN
      RAISE EXCEPTION 'pin_locked';
    END IF;
    UPDATE staff.pin_sessions x SET verified_at = now()
     WHERE x.token_hash = p_token_hash AND x.staff_id = p_staff AND x.verified_at > now() - interval '60 minutes';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'pin_required';
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. PIN: what the admin program calls (EXECUTE: app_staff)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION staff.pin_status(p_token_hash text)
  RETURNS TABLE (has_pin boolean, verified_until timestamptz, locked_until timestamptz, attempts_left integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    st staff.pin_state;
    vt timestamptz;
    locked boolean;
  BEGIN
    SELECT * INTO st FROM staff.pin_state x WHERE x.staff_id = v;
    SELECT x.verified_at + interval '60 minutes' INTO vt FROM staff.pin_sessions x
     WHERE x.token_hash = p_token_hash AND x.verified_at > now() - interval '60 minutes';
    locked := st.locked_until IS NOT NULL AND st.locked_until > now();
    RETURN QUERY SELECT coalesce(st.pin_hash IS NOT NULL, false),
                        CASE WHEN locked THEN NULL ELSE vt END,
                        CASE WHEN locked THEN st.locked_until END,
                        CASE WHEN locked THEN 0 ELSE greatest(0, 5 - CASE WHEN st.locked_until IS NOT NULL THEN 0 ELSE coalesce(st.failed_count, 0) END) END;
  END
  $$;

-- Counts one try BEFORE the program compares (own committed transaction), on the staff member's row.
-- p_purpose 'verify': the PIN is compared (state 'no_pin' when none is set, nothing counted).
-- p_purpose 'setup': the CURRENT PASSWORD is compared (its hash and salt come back instead).
CREATE FUNCTION staff.begin_pin_check(p_token_hash text, p_purpose text)
  RETURNS TABLE (state text, pin_hash text, pin_salt text, pw_hash text, pw_salt text, attempts_left integer, locked_until timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    st staff.pin_state;
    u staff.staff_users;
    n integer;
  BEGIN
    IF p_purpose IS NULL OR p_purpose NOT IN ('verify', 'setup') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    INSERT INTO staff.pin_state (staff_id) VALUES (v) ON CONFLICT (staff_id) DO NOTHING;
    SELECT * INTO st FROM staff.pin_state x WHERE x.staff_id = v FOR UPDATE;
    SELECT * INTO u FROM staff.staff_users x WHERE x.id = v;
    IF st.locked_until IS NOT NULL AND st.locked_until > now() THEN
      RETURN QUERY SELECT 'locked'::text, NULL::text, NULL::text, NULL::text, NULL::text, 0, st.locked_until;
      RETURN;
    END IF;
    IF st.locked_until IS NOT NULL THEN
      UPDATE staff.pin_state x SET failed_count = 0, locked_until = NULL WHERE x.staff_id = v;
      st.failed_count := 0;
    END IF;
    IF p_purpose = 'verify' AND st.pin_hash IS NULL THEN
      RETURN QUERY SELECT 'no_pin'::text, NULL::text, NULL::text, NULL::text, NULL::text, 5, NULL::timestamptz;
      RETURN;
    END IF;
    UPDATE staff.pin_state x SET failed_count = x.failed_count + 1 WHERE x.staff_id = v RETURNING x.failed_count INTO n;
    RETURN QUERY SELECT 'ok'::text,
                        CASE WHEN p_purpose = 'verify' THEN st.pin_hash END,
                        CASE WHEN p_purpose = 'verify' THEN st.pin_salt END,
                        CASE WHEN p_purpose = 'setup' THEN u.pw_hash END,
                        CASE WHEN p_purpose = 'setup' THEN u.pw_salt END,
                        greatest(0, 5 - n), NULL::timestamptz;
  END
  $$;

-- The result of the comparison begun above. Success counts only after a counted try. 'setup' stores the new PIN
-- (hash and salt made by the program) and ends the PIN of the person's OTHER sessions. The fifth wrong try locks.
CREATE FUNCTION staff.finish_pin_check(p_token_hash text, p_purpose text, p_ok boolean, p_new_hash text, p_new_salt text)
  RETURNS TABLE (ok boolean, attempts_left integer, locked_until timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    st staff.pin_state;
    v_ip text := left(nullif(current_setting('staff.ip', true), ''), 64);
    t timestamptz;
  BEGIN
    IF p_purpose IS NULL OR p_purpose NOT IN ('verify', 'setup') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO st FROM staff.pin_state x WHERE x.staff_id = v FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF st.locked_until IS NOT NULL AND st.locked_until > now() THEN
      RETURN QUERY SELECT false, 0, st.locked_until;
      RETURN;
    END IF;
    IF p_ok IS TRUE AND st.failed_count >= 1 THEN
      IF p_purpose = 'setup' THEN
        IF p_new_hash IS NULL OR p_new_salt IS NULL OR btrim(p_new_hash) = '' OR btrim(p_new_salt) = ''
           OR length(p_new_hash) > 512 OR length(p_new_salt) > 512 THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
        UPDATE staff.pin_state x SET pin_hash = p_new_hash, pin_salt = p_new_salt, pin_set_at = now() WHERE x.staff_id = v;
        DELETE FROM staff.pin_sessions x WHERE x.staff_id = v AND x.token_hash <> p_token_hash;
        INSERT INTO staff.pin_events (staff_id, kind, ip) VALUES (v, 'pin_set', v_ip);
        PERFORM staff._audit('staff', v, 'staff.pin_set', NULL, v::text, 'définition du code PIN personnel', NULL, NULL, NULL);
      ELSE
        INSERT INTO staff.pin_events (staff_id, kind, ip) VALUES (v, 'verify_ok', v_ip);
      END IF;
      UPDATE staff.pin_state x SET failed_count = 0, lock_count = 0, locked_until = NULL WHERE x.staff_id = v;
      INSERT INTO staff.pin_sessions (token_hash, staff_id, verified_at) VALUES (p_token_hash, v, now())
        ON CONFLICT (token_hash) DO UPDATE SET verified_at = now();
      RETURN QUERY SELECT true, 5, NULL::timestamptz;
      RETURN;
    END IF;
    INSERT INTO staff.pin_events (staff_id, kind, ip) VALUES (v, CASE WHEN p_purpose = 'setup' THEN 'setup_failed' ELSE 'verify_failed' END, v_ip);
    IF st.failed_count >= 5 THEN
      t := staff._pin_lock(v);
      RETURN QUERY SELECT false, 0, t;
      RETURN;
    END IF;
    RETURN QUERY SELECT false, greatest(0, 5 - st.failed_count), NULL::timestamptz;
  END
  $$;

-- For the API's own gates (a route that needs a PIN): session + role first (forbidden_role before any PIN question),
-- then the step-up.
CREATE FUNCTION staff.require_pin(p_token_hash text, p_min_role text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid;
  BEGIN
    PERFORM staff._require(p_token_hash, 'lecture');
    IF p_min_role IS NULL OR p_min_role NOT IN ('lecture', 'exploitation', 'admin') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    v := staff._require(p_token_hash, p_min_role);
    PERFORM staff._pin_gate(p_token_hash, v);
  END
  $$;

-- The API's central role gate (admin/role-gate.ts): session + role, before any body is read. Nothing else is done.
CREATE FUNCTION staff.check_role(p_token_hash text, p_min_role text, p_allow_temporary boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  BEGIN
    PERFORM staff._require(p_token_hash, 'lecture', coalesce(p_allow_temporary, false));
    IF p_min_role IS NULL OR p_min_role NOT IN ('lecture', 'exploitation', 'admin') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM staff._require(p_token_hash, p_min_role, coalesce(p_allow_temporary, false));
  END
  $$;

-- The company plan write (staff.set_plan_once, 0207 / 1392 unchanged) behind the PIN when the company is SUSPENDED
-- (state 'locked'): role admin (checked first), then the PIN, then the very same function.
CREATE FUNCTION staff.set_plan_pinned(p_token_hash text, p_event uuid, p_company uuid, p_state text, p_trial_days integer, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
  BEGIN
    IF p_state = 'locked' THEN
      PERFORM staff._require(p_token_hash, 'admin');
      PERFORM staff._pin_gate(p_token_hash, v);
    END IF;
    RETURN staff.set_plan_once(p_token_hash, p_event, p_company, p_state, p_trial_days, p_reason);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Modules: the customer side (reads only)
-- ---------------------------------------------------------------------------------------------

-- Permission codes / LIKE patterns of a module (the same lists the plan and the pack use, 0175 / 0420).
CREATE FUNCTION app._module_codes(p_module text) RETURNS text[]
  LANGUAGE sql IMMUTABLE
  SET search_path = app, pg_temp
  AS $$
    SELECT CASE p_module
      WHEN 'btp' THEN ARRAY['sites.view', 'sites.view_all', 'sites.manage', 'site_requests.draft', 'attendance.draft', 'attendance.approve']
      WHEN 'marches' THEN ARRAY['tenders.view', 'tenders.manage', 'tenders.submit', 'contracts.view', 'contracts.manage', 'contracts.post']
      WHEN 'paie' THEN ARRAY['payroll.%']
      WHEN 'depots' THEN ARRAY['stock.transfer', 'stock.transfer_batch']
      ELSE ARRAY[]::text[]
    END
  $$;

CREATE FUNCTION app.company_module_enabled(p_module text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce((SELECT m.enabled FROM public.company_modules m WHERE m.company_id = app.current_company_id() AND m.module = p_module), true)
  $$;

CREATE FUNCTION app.company_modules() RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_object_agg(k, app.company_module_enabled(k)) FROM unnest(ARRAY['btp', 'marches', 'ubl', 'paie', 'depots']) AS k
  $$;

-- The codes (or patterns) of the modules this company has switched OFF. Empty for everyone by default.
CREATE FUNCTION app.company_disabled_codes() RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce((SELECT array_agg(DISTINCT c ORDER BY c) FROM public.company_modules m, unnest(app._module_codes(m.module)) AS c
                      WHERE m.company_id = app.current_company_id() AND NOT m.enabled), ARRAY[]::text[])
  $$;

ALTER FUNCTION app._module_codes(text) OWNER TO app_owner;
ALTER FUNCTION app.company_module_enabled(text) OWNER TO app_owner;
ALTER FUNCTION app.company_modules() OWNER TO app_owner;
ALTER FUNCTION app.company_disabled_codes() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._module_codes(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.company_module_enabled(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.company_modules() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.company_disabled_codes() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.company_module_enabled(text) TO app_user;
GRANT EXECUTE ON FUNCTION app.company_modules() TO app_user;
GRANT EXECUTE ON FUNCTION app.company_disabled_codes() TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 5. Modules: the staff side
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION staff._modules_of(p_company uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
    SELECT jsonb_object_agg(k, coalesce((SELECT m.enabled FROM public.company_modules m WHERE m.company_id = p_company AND m.module = k), true))
      FROM unnest(ARRAY['btp', 'marches', 'ubl', 'paie', 'depots']) AS k
  $$;

CREATE FUNCTION staff.company_modules_get(p_token_hash text, p_company uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
  BEGIN
    IF p_company IS NULL OR NOT EXISTS (SELECT 1 FROM public.companies x WHERE x.id = p_company) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN jsonb_build_object('companyId', p_company, 'modules', staff._modules_of(p_company));
  END
  $$;

-- All companies x modules, 50 a page, by name; p_search: a part of the name (case-insensitive).
CREATE FUNCTION staff.company_modules_list(p_token_hash text, p_search text, p_page integer)
  RETURNS TABLE (id uuid, name text, modules jsonb, total bigint)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    q text := nullif(btrim(coalesce(p_search, '')), '');
    pg integer := greatest(1, coalesce(p_page, 1));
  BEGIN
    IF q IS NOT NULL AND length(q) > 100 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      SELECT c.id, c.name::text, staff._modules_of(c.id), count(*) OVER ()
        FROM public.companies c
       WHERE q IS NULL OR c.name ILIKE '%' || replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%'
       ORDER BY lower(c.name), c.id
       LIMIT 50 OFFSET (pg - 1) * 50;
  END
  $$;

-- One switch. exploitation; turning a module OFF also needs the PIN (checked after the replay test, so a replay of a
-- write already made answers the first result). Same steps as every staff write (0207): event, change, journal, event done.
CREATE FUNCTION staff.set_company_module_once(p_token_hash text, p_event uuid, p_company uuid, p_module text, p_enabled boolean, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'module', p_module, 'enabled', p_enabled, 'reason', p_reason)::text);
    r jsonb;
    was boolean;
  BEGIN
    r := staff._event_begin(p_event, 'set_company_module', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_company IS NULL OR p_enabled IS NULL OR p_module IS NULL OR p_module NOT IN ('btp', 'marches', 'ubl', 'paie', 'depots') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF NOT p_enabled THEN
      PERFORM staff._pin_gate(p_token_hash, v);
    END IF;
    PERFORM 1 FROM public.companies x WHERE x.id = p_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT coalesce((SELECT m.enabled FROM public.company_modules m WHERE m.company_id = p_company AND m.module = p_module), true) INTO was;
    INSERT INTO public.company_modules (company_id, module, enabled, updated_by) VALUES (p_company, p_module, p_enabled, v)
      ON CONFLICT (company_id, module) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = clock_timestamp(), updated_by = EXCLUDED.updated_by;
    PERFORM staff._audit('staff', v, 'company.set_module', p_company, p_module, p_reason,
                         jsonb_build_object('module', p_module, 'enabled', was), jsonb_build_object('module', p_module, 'enabled', p_enabled), p_event);
    r := jsonb_build_object('companyId', p_company, 'module', p_module, 'enabled', p_enabled, 'modules', staff._modules_of(p_company));
    RETURN staff._event_done(p_event, 'set_company_module', h, v, r);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Owners and grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'staff._pin_lock(uuid)',
    'staff._pin_gate(text, uuid)',
    'staff.pin_status(text)',
    'staff.begin_pin_check(text, text)',
    'staff.finish_pin_check(text, text, boolean, text, text)',
    'staff.require_pin(text, text)',
    'staff.check_role(text, text, boolean)',
    'staff.set_plan_pinned(text, uuid, uuid, text, integer, text)',
    'staff._modules_of(uuid)',
    'staff.company_modules_get(text, uuid)',
    'staff.company_modules_list(text, text, integer)',
    'staff.set_company_module_once(text, uuid, uuid, text, boolean, text)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;

GRANT EXECUTE ON FUNCTION staff.pin_status(text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.begin_pin_check(text, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.finish_pin_check(text, text, boolean, text, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.require_pin(text, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.check_role(text, text, boolean) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.set_plan_pinned(text, uuid, uuid, text, integer, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.company_modules_get(text, uuid) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.company_modules_list(text, text, integer) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.set_company_module_once(text, uuid, uuid, text, boolean, text) TO app_staff;

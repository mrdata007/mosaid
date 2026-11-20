-- 0206: Mosaid staff back office, reads — companies (list + one), phone reveal, system health.
-- Plan: docs/superpowers/plans/2026-11-20-admin-dashboard.md §3 D3 / D5 / D7, §4 0206, slice A4.
--
-- What staff see (D5): metadata only. Plan state and access, trial end, sectors, construction pack,
-- active users count, last activity DAY, storage used / quota, plan history, AI switches, AI budget
-- and this month's spend; the owner's and the set-up employee's ("admin" template role) NAME with a
-- MASKED phone (+2126••••••12). Never an invoice, a customer, an employee, a document, an inbox
-- note: no function here reads one of those tables except inbox_items for two COUNTS (health).
-- Status (no new column): app._plan_access(plan_state, trial_ends_on, Casablanca today):
--   active -> 'active'; locked -> 'locked' (= suspended); trial + full -> 'trial';
--   trial + read_only -> 'read_only'; trial + blocked -> 'blocked'.
--
-- Tables read and their RLS (D3: definer functions owned by app_owner read tables whose RLS is NOT
-- forced; a forced table is not read): companies, company_sectors, company_roles, memberships, users,
-- company_storage, company_plan_events, ai_doc_switches, ai_budgets / ai_usage (through
-- app._ai_limit / app._ai_spent), inbox_items (counts), notice_import_runs, auth.sessions (last
-- activity day), auth.credentials (phone), schema_migrations (auth.last_migration): none forced.
-- demo_requests IS forced (0190): health does not count it here (0208 adds its status and the count).
-- The two new tables are in schema staff (forced, one policy TO app_owner, as 0205).
--
-- Who:
--   app_staff: companies_list, company_get, reveal_phone_once, health (each starts with
--              staff._require: session, idle, role, step-up).
--   app_auth:  auth.report_server_flags (the customer API, once at start: yes / no only).
--   migration login only (granted to nobody): staff.record_heartbeat (deploy/mosaid.sh).

-- ---------------------------------------------------------------------------------------------
-- 1. Tables (owner app_owner, RLS enabled + forced, one policy TO app_owner, no grant to anyone)
-- ---------------------------------------------------------------------------------------------

-- The last result of each server job (D7: the dashboard shows it, never runs it). One row per job.
-- detail: what the job measured (exit code, disk free %), a short fixed alphabet: never a path with a
-- secret, never an env value.
CREATE TABLE staff.ops_heartbeats (
  job        text PRIMARY KEY CHECK (job IN ('backup', 'backup_check', 'purge_drive', 'purge_demo_requests', 'import_notices', 'health_beat')),
  at         timestamptz NOT NULL DEFAULT now(),
  ok         boolean NOT NULL,
  detail     text CHECK (detail IS NULL OR (length(detail) <= 300 AND detail ~ '^[A-Za-z0-9 _=%.:,/+-]*$')),
  last_ok_at timestamptz
);

-- What the customer API runs with, yes / no only (never a key, a URL or a value).
CREATE TABLE staff.server_flags (
  key   text PRIMARY KEY CHECK (key IN ('sms', 'email', 'ai_client', 'inbox_reader')),
  value text NOT NULL CHECK (value IN ('yes', 'no')),
  at    timestamptz NOT NULL DEFAULT now()
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ops_heartbeats', 'server_flags'] LOOP
    EXECUTE format('ALTER TABLE staff.%I OWNER TO app_owner', t);
    EXECUTE format('ALTER TABLE staff.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE staff.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON staff.%I FOR ALL TO app_owner USING (true) WITH CHECK (true)', t || '_owner', t);
    EXECUTE format('REVOKE ALL ON staff.%I FROM PUBLIC', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Internal helpers (no EXECUTE for anyone but their owner)
-- ---------------------------------------------------------------------------------------------

-- '+212612345612' -> '+2126••••••12'. NULL stays NULL.
CREATE FUNCTION staff._mask_phone(p text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = staff, pg_temp
  AS $$
    SELECT CASE WHEN p IS NULL THEN NULL
                WHEN length(p) <= 7 THEN repeat('•', length(p))
                ELSE left(p, 5) || repeat('•', length(p) - 7) || right(p, 2) END
  $$;

-- The one status mapping (see the header), from app._plan_access.
CREATE FUNCTION staff._company_status(p_state app.plan_state, p_trial_ends_on date) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = staff, pg_temp
  AS $$
    SELECT CASE
             WHEN p_state = 'active' THEN 'active'
             WHEN p_state = 'locked' THEN 'locked'
             ELSE CASE app._plan_access(p_state, p_trial_ends_on, app._casablanca_day(now()))
                    WHEN 'full' THEN 'trial'
                    WHEN 'read_only' THEN 'read_only'
                    ELSE 'blocked'
                  END
           END
  $$;

-- The people shown on a company page: active members of an active owner role, or of the template
-- role 'admin' (the set-up employee). Name and phone only (the phone masked by the callers).
CREATE FUNCTION staff._company_people(p_company uuid)
  RETURNS TABLE (user_id uuid, kind text, display_name text, phone text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
    SELECT u.id, CASE WHEN r.is_owner THEN 'owner' ELSE 'setup' END, u.display_name, c.phone_e164
      FROM public.memberships m
      JOIN public.users u ON u.id = m.user_id
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
      LEFT JOIN auth.credentials c ON c.user_id = u.id
     WHERE m.company_id = p_company AND m.active AND u.active AND NOT u.is_shop_account AND r.active
       AND (r.is_owner OR r.template_key = 'admin')
     ORDER BY CASE WHEN r.is_owner THEN 0 ELSE 1 END, m.created_at, u.id
     LIMIT 20
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Companies (EXECUTE: app_staff; role lecture, no step-up)
-- ---------------------------------------------------------------------------------------------

-- search: part of the name (case-insensitive, 0-100 characters); status: one of the five above or
-- NULL; 50 per page, newest first.
CREATE FUNCTION staff.companies_list(p_token_hash text, p_search text, p_status text, p_page integer)
  RETURNS TABLE (id uuid, name text, plan_state text, access text, status text, trial_ends_on date, sectors text[],
                 construction_pack boolean, created_at timestamptz, active_users integer, last_activity_day date,
                 bytes_used bigint, quota_bytes bigint, total bigint)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture', 'none');
    pg integer := coalesce(p_page, 1);
    q text := nullif(btrim(coalesce(p_search, '')), '');
    today date := app._casablanca_day(now());
  BEGIN
    IF pg < 1 OR pg > 10000 OR length(coalesce(q, '')) > 100
       OR (p_status IS NOT NULL AND p_status NOT IN ('trial', 'read_only', 'blocked', 'active', 'locked')) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      WITH base AS (
        SELECT c.id, c.name, c.plan_state, c.trial_ends_on, c.construction_pack, c.created_at,
               staff._company_status(c.plan_state, c.trial_ends_on) AS status
          FROM public.companies c
         WHERE (q IS NULL OR strpos(lower(c.name), lower(q)) > 0)
      )
      SELECT b.id, b.name, b.plan_state::text, app._plan_access(b.plan_state, b.trial_ends_on, today), b.status, b.trial_ends_on,
             coalesce((SELECT array_agg(s.sector ORDER BY s.sector) FROM public.company_sectors s WHERE s.company_id = b.id), ARRAY[]::text[]),
             b.construction_pack, b.created_at,
             (SELECT count(*)::integer FROM public.memberships m JOIN public.users u ON u.id = m.user_id
               WHERE m.company_id = b.id AND m.active AND u.active),
             (SELECT app._casablanca_day(max(x.created_at)) FROM auth.sessions x WHERE x.company_id = b.id),
             coalesce(st.bytes_used, 0)::bigint, coalesce(st.quota_bytes, 1073741824)::bigint,
             count(*) OVER ()
        FROM base b
        LEFT JOIN public.company_storage st ON st.company_id = b.id
       WHERE p_status IS NULL OR b.status = p_status
       ORDER BY b.created_at DESC, b.id
       LIMIT 50 OFFSET (pg - 1) * 50;
  END
  $$;

-- One company: the list's columns + plan history (newest 50) + people (masked phone) + AI switches
-- + AI budget and this month's spend. One jsonb with fixed keys. Unknown company -> not_found.
CREATE FUNCTION staff.company_get(p_token_hash text, p_company uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture', 'none');
    c public.companies;
    today date := app._casablanca_day(now());
  BEGIN
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN jsonb_build_object(
      'id', c.id,
      'name', c.name,
      'planState', c.plan_state::text,
      'access', app._plan_access(c.plan_state, c.trial_ends_on, today),
      'status', staff._company_status(c.plan_state, c.trial_ends_on),
      'trialEndsOn', c.trial_ends_on,
      'sectors', coalesce((SELECT jsonb_agg(s.sector ORDER BY s.sector) FROM public.company_sectors s WHERE s.company_id = c.id), '[]'::jsonb),
      'constructionPack', c.construction_pack,
      'createdAt', c.created_at,
      'activeUsers', (SELECT count(*)::integer FROM public.memberships m JOIN public.users u ON u.id = m.user_id
                       WHERE m.company_id = c.id AND m.active AND u.active),
      'lastActivityDay', (SELECT app._casablanca_day(max(x.created_at)) FROM auth.sessions x WHERE x.company_id = c.id),
      'bytesUsed', coalesce((SELECT st.bytes_used FROM public.company_storage st WHERE st.company_id = c.id), 0),
      'quotaBytes', coalesce((SELECT st.quota_bytes FROM public.company_storage st WHERE st.company_id = c.id), 1073741824),
      'planEvents', coalesce((
        SELECT jsonb_agg(jsonb_build_object('at', e.at, 'fromState', e.from_state::text, 'toState', e.to_state::text,
                                            'trialEndsOn', e.trial_ends_on, 'note', e.note) ORDER BY e.at DESC, e.id)
          FROM (SELECT * FROM public.company_plan_events y WHERE y.company_id = c.id ORDER BY y.at DESC, y.id LIMIT 50) e), '[]'::jsonb),
      'people', coalesce((
        SELECT jsonb_agg(jsonb_build_object('userId', p.user_id, 'kind', p.kind, 'name', p.display_name,
                                            'phoneMasked', staff._mask_phone(p.phone)))
          FROM staff._company_people(c.id) p), '[]'::jsonb),
      'aiSwitches', coalesce((
        SELECT jsonb_agg(jsonb_build_object('docType', a.doc_type, 'sector', a.sector, 'enabled', a.enabled, 'model', a.model,
                                            'packVersion', a.pack_version, 'setAt', a.set_at) ORDER BY a.doc_type)
          FROM public.ai_doc_switches a WHERE a.company_id = c.id), '[]'::jsonb),
      'aiBudget', jsonb_build_object('limitMicroUsd', app._ai_limit(c.id), 'monthSpentMicroUsd', app._ai_spent(c.id))
    );
  END
  $$;

-- The full phone of the owner / set-up employee shown on the company page (D5): admin, a step-up
-- typed for this action (single, consumed), a reason; one journal row (the phone itself is never in
-- the journal nor in admin_events). Replay (same event, same content): the same answer, read again,
-- no second journal row; the replay needs its own single step-up (staff._require comes first).
CREATE FUNCTION staff.reveal_phone_once(p_token_hash text, p_event uuid, p_company uuid, p_user uuid, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin', 'high');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'user', p_user, 'reason', p_reason)::text);
    r jsonb;
    ph text;
    found_person boolean;
  BEGIN
    r := staff._event_begin(p_event, 'reveal_phone', h, v);
    IF r IS NULL THEN
      IF p_company IS NULL OR p_user IS NULL THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      SELECT true, p.phone INTO found_person, ph FROM staff._company_people(p_company) p WHERE p.user_id = p_user;
      IF NOT coalesce(found_person, false) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      PERFORM staff._audit('staff', v, 'company.reveal_phone', p_company, p_user::text, p_reason,
                           NULL, jsonb_build_object('userId', p_user, 'hadPhone', ph IS NOT NULL), p_event);
      PERFORM staff._event_done(p_event, 'reveal_phone', h, v, jsonb_build_object('companyId', p_company, 'userId', p_user));
    ELSE
      SELECT p.phone INTO ph FROM staff._company_people(p_company) p WHERE p.user_id = p_user;
    END IF;
    RETURN jsonb_build_object('companyId', p_company, 'userId', p_user, 'phone', ph);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Health (EXECUTE: app_staff; role lecture)
-- ---------------------------------------------------------------------------------------------

-- Expected period of each job: a beat older than twice its period is 'late' (R7: never a false
-- green); no beat yet is 'unknown'.
CREATE FUNCTION staff._job_period(p_job text) RETURNS interval
  LANGUAGE sql IMMUTABLE
  SET search_path = staff, pg_temp
  AS $$
    SELECT CASE p_job WHEN 'health_beat' THEN interval '15 minutes' ELSE interval '24 hours' END
  $$;

CREATE FUNCTION staff.health(p_token_hash text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture', 'none');
  BEGIN
    RETURN jsonb_build_object(
      'serverTime', now(),
      'lastMigration', auth.last_migration(),
      'databaseBytes', pg_catalog.pg_database_size(pg_catalog.current_database()),
      'flags', (SELECT jsonb_object_agg(k.key, f.value)
                  FROM (VALUES ('sms'), ('email'), ('ai_client'), ('inbox_reader')) k(key)
                  LEFT JOIN staff.server_flags f ON f.key = k.key),
      'flagsAt', (SELECT max(f.at) FROM staff.server_flags f),
      'jobs', (SELECT jsonb_agg(jsonb_build_object(
                        'job', j.job, 'at', b.at, 'ok', b.ok, 'detail', b.detail, 'lastOkAt', b.last_ok_at,
                        'state', CASE WHEN b.job IS NULL THEN 'unknown'
                                      WHEN b.at < now() - 2 * staff._job_period(j.job) THEN 'late'
                                      WHEN NOT b.ok THEN 'failed'
                                      ELSE 'ok' END) ORDER BY j.ord)
                 FROM (VALUES (1, 'backup'), (2, 'backup_check'), (3, 'purge_drive'), (4, 'purge_demo_requests'),
                              (5, 'import_notices'), (6, 'health_beat')) j(ord, job)
                 LEFT JOIN staff.ops_heartbeats b ON b.job = j.job),
      'inbox', jsonb_build_object(
        'failed', (SELECT count(*) FROM public.inbox_items i WHERE i.status = 'failed'),
        'stuckReading', (SELECT count(*) FROM public.inbox_items i WHERE i.status = 'reading' AND i.next_attempt_at < now() - interval '1 hour')),
      'noticeRuns', coalesce((
        SELECT jsonb_agg(jsonb_build_object('startedAt', n.started_at, 'endedAt', n.ended_at, 'requests', n.requests,
                                            'newNotices', n.new_notices, 'knownNotices', n.known_notices,
                                            'unreadable', n.unreadable, 'stoppedReason', n.stopped_reason) ORDER BY n.started_at DESC)
          FROM (SELECT * FROM public.notice_import_runs x ORDER BY x.started_at DESC LIMIT 7) n), '[]'::jsonb)
    );
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Writers outside the dashboard
-- ---------------------------------------------------------------------------------------------

-- Migration login only (deploy/mosaid.sh after each job; granted to nobody).
CREATE FUNCTION staff.record_heartbeat(p_job text, p_ok boolean, p_detail text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  BEGIN
    IF p_job IS NULL OR p_ok IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    INSERT INTO staff.ops_heartbeats AS h (job, at, ok, detail, last_ok_at)
    VALUES (p_job, now(), p_ok, nullif(left(btrim(coalesce(p_detail, '')), 300), ''), CASE WHEN p_ok THEN now() END)
    ON CONFLICT (job) DO UPDATE
      SET at = EXCLUDED.at, ok = EXCLUDED.ok, detail = EXCLUDED.detail,
          last_ok_at = CASE WHEN EXCLUDED.ok THEN EXCLUDED.at ELSE h.last_ok_at END;
  END
  $$;

-- The customer API, once at start (api/src/main.ts): which outside services it is set up for. Yes /
-- no only; inbox_reader is the INBOX_READER mode (a known name), stored as yes (not 'off') / no.
CREATE FUNCTION auth.report_server_flags(p_sms boolean, p_email boolean, p_ai_client boolean, p_inbox_reader text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, pg_temp
  AS $$
  BEGIN
    IF p_sms IS NULL OR p_email IS NULL OR p_ai_client IS NULL OR p_inbox_reader IS NULL
       OR p_inbox_reader NOT IN ('off', 'fake', 'claude') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    INSERT INTO staff.server_flags (key, value, at)
    VALUES ('sms', CASE WHEN p_sms THEN 'yes' ELSE 'no' END, now()),
           ('email', CASE WHEN p_email THEN 'yes' ELSE 'no' END, now()),
           ('ai_client', CASE WHEN p_ai_client THEN 'yes' ELSE 'no' END, now()),
           ('inbox_reader', CASE WHEN p_inbox_reader = 'off' THEN 'no' ELSE 'yes' END, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, at = EXCLUDED.at;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Owners and grants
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
ALTER FUNCTION auth.report_server_flags(boolean, boolean, boolean, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.report_server_flags(boolean, boolean, boolean, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION staff.companies_list(text, text, text, integer) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.company_get(text, uuid) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.reveal_phone_once(text, uuid, uuid, uuid, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.health(text) TO app_staff;
GRANT EXECUTE ON FUNCTION auth.report_server_flags(boolean, boolean, boolean, text) TO app_auth;

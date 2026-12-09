-- 1493: admin support & diagnostics (company activity radar, searchable staff journal, infrastructure pulse).
-- New functions and indexes only: no column dropped or altered, no existing function replaced.
-- Every function starts with staff._require(token, 'lecture') (the role floor of the whole staff reads) and returns
-- COUNTS, DATES and fixed metadata only: never a document, a name of a customer, an amount or a phone (D5).
--
-- Activity radar, the ONE constant block is staff._radar_constants():
--   window            7 days  (the "last 7 days" of the counts AND the dormant rule)
--   score (0-100)     last login in the window 40, in the 14 days before 20, else 0
--                     + invoices created in the window  min(n, 5) / 5 * 30
--                     + quotes created in the window    min(n, 5) / 5 * 15
--                     + stock movements in the window   min(n, 10) / 10 * 15
--   flag 'dormant'    no login AND no invoice / quote / stock movement in the window
--   flag 'at_risk'    not dormant, score below 55 (a login alone = 40: someone who opens the app and creates nothing is at risk)
--   flag 'active'     the others
-- (credit notes count as invoices; the opening-balance row made by an import does not.)

CREATE FUNCTION staff._radar_constants()
  RETURNS TABLE (window_days integer, login_recent_pts integer, login_older_pts integer, login_older_days integer,
                 invoice_pts integer, invoice_cap integer, quote_pts integer, quote_cap integer,
                 stock_pts integer, stock_cap integer, at_risk_below integer)
  LANGUAGE sql IMMUTABLE
  SET search_path = staff, pg_temp
  AS $$ SELECT 7, 40, 20, 14, 30, 5, 15, 5, 15, 10, 55 $$;

-- Indexes the counts and the last login read (all small, all additive).
CREATE INDEX IF NOT EXISTS invoices_company_created_idx ON public.invoices (company_id, created_at);
CREATE INDEX IF NOT EXISTS quotes_company_created_idx ON public.quotes (company_id, created_at);
CREATE INDEX IF NOT EXISTS stock_movements_company_created_idx ON public.stock_movements (company_id, created_at);
CREATE INDEX IF NOT EXISTS auth_sessions_company_created_idx ON auth.sessions (company_id, created_at);
CREATE INDEX IF NOT EXISTS audit_log_action_idx ON staff.audit_log (action);

-- p_tab: all | active | at_risk | dormant. p_sort: name | last_login | invoices | quotes | stock | score | created.
-- p_dir: asc | desc. 50 per page. The n_* columns count the whole searched set (not only the tab) for the tab badges.
CREATE FUNCTION staff.company_radar(p_token_hash text, p_search text, p_tab text, p_sort text, p_dir text, p_page integer)
  RETURNS TABLE (id uuid, name text, status text, created_at timestamptz, last_login_at timestamptz,
                 invoices_7d integer, quotes_7d integer, stock_7d integer, score integer, flag text,
                 total bigint, n_all bigint, n_active bigint, n_at_risk bigint, n_dormant bigint, window_days integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    pg integer := coalesce(p_page, 1);
    q text := nullif(btrim(coalesce(p_search, '')), '');
    tab text := coalesce(p_tab, 'all');
    srt text := coalesce(p_sort, 'created');
    dir text := coalesce(p_dir, 'desc');
    k record;
    since timestamptz;
    older timestamptz;
  BEGIN
    IF pg < 1 OR pg > 10000 OR length(coalesce(q, '')) > 100
       OR tab NOT IN ('all', 'active', 'at_risk', 'dormant')
       OR srt NOT IN ('name', 'last_login', 'invoices', 'quotes', 'stock', 'score', 'created')
       OR dir NOT IN ('asc', 'desc') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO k FROM staff._radar_constants();
    since := now() - make_interval(days => k.window_days);
    older := now() - make_interval(days => k.window_days + k.login_older_days);
    RETURN QUERY
      WITH base AS (
        SELECT c.id AS cid, c.name AS cname, c.created_at AS ccreated,
               staff._company_status(c.plan_state, c.trial_ends_on, c.grace_until) AS cstatus,
               (SELECT max(s.created_at) FROM auth.sessions s WHERE s.company_id = c.id) AS login_at,
               (SELECT count(*)::integer FROM public.invoices i WHERE i.company_id = c.id AND i.kind <> 'opening' AND i.created_at >= since) AS n_inv,
               (SELECT count(*)::integer FROM public.quotes x WHERE x.company_id = c.id AND x.created_at >= since) AS n_quo,
               (SELECT count(*)::integer FROM public.stock_movements m WHERE m.company_id = c.id AND m.created_at >= since) AS n_stk
          FROM public.companies c
         WHERE (q IS NULL OR strpos(lower(c.name), lower(q)) > 0)
      ),
      scored AS (
        SELECT b.*,
               round(
                 CASE WHEN b.login_at >= since THEN k.login_recent_pts WHEN b.login_at >= older THEN k.login_older_pts ELSE 0 END
                 + least(b.n_inv, k.invoice_cap)::numeric / k.invoice_cap * k.invoice_pts
                 + least(b.n_quo, k.quote_cap)::numeric / k.quote_cap * k.quote_pts
                 + least(b.n_stk, k.stock_cap)::numeric / k.stock_cap * k.stock_pts)::integer AS sc,
               (b.login_at IS NULL OR b.login_at < since) AND b.n_inv = 0 AND b.n_quo = 0 AND b.n_stk = 0 AS is_dormant
          FROM base b
      ),
      flagged AS (
        SELECT s.*, CASE WHEN s.is_dormant THEN 'dormant' WHEN s.sc < k.at_risk_below THEN 'at_risk' ELSE 'active' END AS fl
          FROM scored s
      ),
      counted AS (
        SELECT f.*,
               count(*) OVER () AS c_all,
               count(*) FILTER (WHERE f.fl = 'active') OVER () AS c_active,
               count(*) FILTER (WHERE f.fl = 'at_risk') OVER () AS c_risk,
               count(*) FILTER (WHERE f.fl = 'dormant') OVER () AS c_dormant
          FROM flagged f
      ),
      picked AS (
        SELECT c.*, count(*) OVER () AS c_total FROM counted c WHERE tab = 'all' OR c.fl = tab
      )
      SELECT p.cid, p.cname, p.cstatus, p.ccreated, p.login_at, p.n_inv, p.n_quo, p.n_stk, p.sc, p.fl,
             p.c_total, p.c_all, p.c_active, p.c_risk, p.c_dormant, k.window_days
        FROM picked p
       ORDER BY
         (CASE WHEN srt = 'name' AND dir = 'asc' THEN lower(p.cname) END) ASC,
         (CASE WHEN srt = 'name' AND dir = 'desc' THEN lower(p.cname) END) DESC,
         (CASE WHEN srt = 'last_login' AND dir = 'asc' THEN coalesce(p.login_at, 'epoch'::timestamptz) END) ASC,
         (CASE WHEN srt = 'last_login' AND dir = 'desc' THEN coalesce(p.login_at, 'epoch'::timestamptz) END) DESC,
         (CASE WHEN srt = 'invoices' AND dir = 'asc' THEN p.n_inv END) ASC,
         (CASE WHEN srt = 'invoices' AND dir = 'desc' THEN p.n_inv END) DESC,
         (CASE WHEN srt = 'quotes' AND dir = 'asc' THEN p.n_quo END) ASC,
         (CASE WHEN srt = 'quotes' AND dir = 'desc' THEN p.n_quo END) DESC,
         (CASE WHEN srt = 'stock' AND dir = 'asc' THEN p.n_stk END) ASC,
         (CASE WHEN srt = 'stock' AND dir = 'desc' THEN p.n_stk END) DESC,
         (CASE WHEN srt = 'score' AND dir = 'asc' THEN p.sc END) ASC,
         (CASE WHEN srt = 'score' AND dir = 'desc' THEN p.sc END) DESC,
         (CASE WHEN srt = 'created' AND dir = 'asc' THEN p.ccreated END) ASC,
         (CASE WHEN srt = 'created' AND dir = 'desc' THEN p.ccreated END) DESC,
         lower(p.cname), p.cid
       LIMIT 50 OFFSET (pg - 1) * 50;
  END
  $$;

-- The searchable journal. filters: { q?, action?, staffId?, companyId?, since?: 'YYYY-MM-DD', until?: 'YYYY-MM-DD' }.
-- q: part of the action, the reason, the target, the staff e-mail or the company name (case-insensitive, 100 characters).
-- 50 per page, newest first. before / after / ip are what the write function stored (NULL when it stored none).
CREATE FUNCTION staff.audit_search(p_token_hash text, p_filters jsonb, p_page integer)
  RETURNS TABLE (id bigint, at timestamptz, actor text, staff_id uuid, staff_email text, action text, company_id uuid,
                 company_name text, target text, reason text, before jsonb, after jsonb, ip text, result text, total bigint)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    f jsonb := coalesce(p_filters, '{}'::jsonb);
    pg integer := coalesce(p_page, 1);
    q text := nullif(btrim(coalesce(f->>'q', '')), '');
  BEGIN
    IF jsonb_typeof(f) <> 'object' OR pg < 1 OR pg > 10000 OR length(coalesce(q, '')) > 100 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      SELECT a.id, a.at, a.actor, a.staff_id, u.email, a.action, a.company_id, co.name, a.target, a.reason, a.before, a.after,
             a.ip, a.result, count(*) OVER ()
        FROM staff.audit_log a
        LEFT JOIN staff.staff_users u ON u.id = a.staff_id
        LEFT JOIN public.companies co ON co.id = a.company_id
       WHERE (f->>'action' IS NULL OR a.action = f->>'action')
         AND (f->>'staffId' IS NULL OR a.staff_id = (f->>'staffId')::uuid)
         AND (f->>'companyId' IS NULL OR a.company_id = (f->>'companyId')::uuid)
         AND (f->>'since' IS NULL OR a.at >= ((f->>'since')::date)::timestamp AT TIME ZONE 'Africa/Casablanca')
         AND (f->>'until' IS NULL OR a.at < (((f->>'until')::date + 1)::timestamp AT TIME ZONE 'Africa/Casablanca'))
         AND (q IS NULL
              OR strpos(lower(a.action), lower(q)) > 0
              OR strpos(lower(a.reason), lower(q)) > 0
              OR strpos(lower(coalesce(a.target, '')), lower(q)) > 0
              OR strpos(lower(coalesce(u.email, '')), lower(q)) > 0
              OR strpos(lower(coalesce(co.name, '')), lower(q)) > 0)
       ORDER BY a.id DESC
       LIMIT 50 OFFSET (pg - 1) * 50;
  END
  $$;

-- The choices of the journal's filters: every action type seen, every staff member, and the companies named in the journal.
CREATE FUNCTION staff.audit_facets(p_token_hash text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
  BEGIN
    RETURN jsonb_build_object(
      'actions', coalesce((SELECT jsonb_agg(x.action ORDER BY x.action) FROM (SELECT DISTINCT a.action FROM staff.audit_log a) x), '[]'::jsonb),
      'staff', coalesce((SELECT jsonb_agg(jsonb_build_object('id', u.id, 'email', u.email) ORDER BY u.email) FROM staff.staff_users u), '[]'::jsonb),
      'companies', coalesce((SELECT jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name) ORDER BY lower(x.name))
                               FROM (SELECT DISTINCT c.id, c.name FROM staff.audit_log a JOIN public.companies c ON c.id = a.company_id) x), '[]'::jsonb)
    );
  END
  $$;

-- Infrastructure pulse: the server clock, the database (size, last migration), the nightly backup and its check read from the
-- heartbeats the server jobs write (staff.ops_heartbeats; deploy/mosaid.sh beat), and every background job with its honest state.
-- The backup is 'stale' when its last beat is older than 26 hours (a nightly job + 2 hours of margin), 'unknown' when none.
CREATE FUNCTION staff.infra_pulse(p_token_hash text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
  BEGIN
    RETURN (
      WITH jobs(ord, job) AS (
        VALUES (1, 'backup'), (2, 'backup_check'), (3, 'purge_drive'), (4, 'purge_demo_requests'),
               (5, 'import_notices'), (6, 'health_beat'), (7, 'notice_reader'), (8, 'finance_agent')
      ),
      hb AS (
        SELECT j.ord, j.job, b.at, b.ok, b.detail, b.last_ok_at,
               CASE WHEN b.at IS NULL THEN NULL ELSE greatest(0, floor(extract(epoch FROM now() - b.at))::bigint) END AS age_s,
               CASE WHEN b.job IS NULL THEN 'unknown'
                    WHEN b.at < now() - 2 * staff._job_period(j.job) THEN 'late'
                    WHEN NOT b.ok THEN 'failed'
                    ELSE 'ok' END AS state
          FROM jobs j LEFT JOIN staff.ops_heartbeats b ON b.job = j.job
      )
      SELECT jsonb_build_object(
        'serverTime', now(),
        'lastMigration', auth.last_migration(),
        'databaseBytes', pg_catalog.pg_database_size(pg_catalog.current_database()),
        'backup', (SELECT jsonb_build_object(
                     'state', CASE WHEN h.at IS NULL THEN 'unknown'
                                   WHEN NOT h.ok THEN 'failed'
                                   WHEN h.at < now() - interval '26 hours' THEN 'stale'
                                   ELSE 'ok' END,
                     'at', h.at, 'lastOkAt', h.last_ok_at, 'ageSeconds', h.age_s,
                     'sizeBytes', CASE WHEN h.detail ~ '(^|[[:space:]])size=[0-9]{1,18}($|[[:space:]])'
                                       THEN substring(h.detail FROM '(?:^|[[:space:]])size=([0-9]{1,18})(?:$|[[:space:]])')::bigint END,
                     'checksum', substring(h.detail FROM '(?:^|[[:space:]])sha256=([0-9a-fA-F]{64})(?:$|[[:space:]])'))
                     FROM hb h WHERE h.job = 'backup'),
        'backupCheck', (SELECT jsonb_build_object('state', h.state, 'at', h.at, 'lastOkAt', h.last_ok_at, 'ageSeconds', h.age_s)
                          FROM hb h WHERE h.job = 'backup_check'),
        'jobs', (SELECT jsonb_agg(jsonb_build_object('job', h.job, 'state', h.state, 'at', h.at, 'ok', h.ok, 'detail', h.detail,
                                                      'lastOkAt', h.last_ok_at) ORDER BY h.ord) FROM hb h)
      )
    );
  END
  $$;

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'staff' AND p.proname IN ('_radar_constants', 'company_radar', 'audit_search', 'audit_facets', 'infra_pulse') LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;

GRANT EXECUTE ON FUNCTION staff.company_radar(text, text, text, text, text, integer) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.audit_search(text, jsonb, integer) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.audit_facets(text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.infra_pulse(text) TO app_staff;

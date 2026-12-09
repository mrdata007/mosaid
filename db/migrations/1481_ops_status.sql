-- 1481_ops_status: read-only operational status for the protected /v1/public/ops-status endpoint
-- (n8n workflow 16 site/ops health watch).
--
-- ZERO TENANT DATA: returns strictly operational aggregates & heartbeats — NEVER a company ID,
-- company name, user ID, email, phone, ICE, invoice, stock, payroll, or secret.
--
-- Security:
--   - SECURITY DEFINER owned by app_owner, pinned search_path (pg_catalog, public, pg_temp).
--   - REVOKE ALL FROM PUBLIC; GRANT EXECUTE ONLY to app_auth (the customer API runs
--     SET LOCAL ROLE app_auth on /v1/public/ops-status after verifying X-Mosaid-Key).
--   - app_user and app_staff have NO EXECUTE privilege on auth.ops_status().
--   - Reads only:
--       * public.schema_migrations via auth.last_migration()
--       * staff.ops_heartbeats (forced RLS, policy TO app_owner; detail alphabet-restricted <= 300 chars)
--       * staff.server_flags (forced RLS, policy TO app_owner; yes / no only)
--       * app.lifecycle_event_outbox (forced RLS, policy TO app_owner; aggregate counts only)
--       * public.inbox_items (owned by app_owner, RLS not forced; aggregate counts only)

CREATE FUNCTION auth.ops_status() RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
    WITH jobs(ord, job) AS (
      VALUES
        (1, 'backup'),
        (2, 'backup_check'),
        (3, 'purge_drive'),
        (4, 'purge_demo_requests'),
        (5, 'import_notices'),
        (6, 'health_beat'),
        (7, 'notice_reader'),
        (8, 'finance_agent')
    ),
    hb AS (
      SELECT
        j.ord,
        j.job,
        b.ok,
        b.at,
        b.last_ok_at,
        CASE
          WHEN b.at IS NOT NULL THEN greatest(0, floor(extract(epoch FROM now() - b.at))::bigint)
          ELSE NULL
        END AS age_seconds,
        b.detail,
        CASE
          WHEN b.job IS NULL THEN 'unknown'
          WHEN NOT b.ok THEN 'failed'
          WHEN b.at < now() - 2 * staff._job_period(j.job) THEN 'late'
          ELSE 'ok'
        END AS state
      FROM jobs j
      LEFT JOIN staff.ops_heartbeats b ON b.job = j.job
    ),
    bk AS (
      SELECT * FROM hb WHERE job = 'backup'
    ),
    bkc AS (
      SELECT * FROM hb WHERE job = 'backup_check'
    )
    SELECT jsonb_build_object(
      'lastMigration', auth.last_migration(),
      'heartbeats', (
        SELECT coalesce(
          jsonb_agg(
            jsonb_build_object(
              'job', h.job,
              'ok', h.ok,
              'state', h.state,
              'at', h.at,
              'lastOkAt', h.last_ok_at,
              'ageSeconds', h.age_seconds,
              'detail', h.detail
            )
            ORDER BY h.ord
          ),
          '[]'::jsonb
        )
        FROM hb h
      ),
      'backup', (
        SELECT jsonb_build_object(
          'ok', bk.ok,
          'state', bk.state,
          'at', bk.at,
          'lastOkAt', bk.last_ok_at,
          'ageSeconds', bk.age_seconds,
          'detail', bk.detail,
          'sizeBytes', CASE
            WHEN bk.detail IS NOT NULL
              AND substring(bk.detail FROM '(?:^|[[:space:]])(?:size|bytes|size_bytes)=([0-9]{1,18})(?:$|[[:space:]])') IS NOT NULL
            THEN substring(bk.detail FROM '(?:^|[[:space:]])(?:size|bytes|size_bytes)=([0-9]{1,18})(?:$|[[:space:]])')::bigint
            ELSE NULL
          END,
          'checksum', CASE
            WHEN bk.detail IS NOT NULL
            THEN substring(bk.detail FROM '(?:^|[[:space:]])(?:sha256|checksum)=([0-9a-fA-F]{8,64})(?:$|[[:space:]])')
            ELSE NULL
          END,
          'check', jsonb_build_object(
            'ok', bkc.ok,
            'state', bkc.state,
            'at', bkc.at,
            'lastOkAt', bkc.last_ok_at,
            'ageSeconds', bkc.age_seconds,
            'detail', bkc.detail
          )
        )
        FROM bk CROSS JOIN bkc
      ),
      'errorCounts', jsonb_build_object(
        'lifecycleFailed', (SELECT count(*)::bigint FROM app.lifecycle_event_outbox o WHERE o.status = 'failed'),
        'lifecyclePending', (SELECT count(*)::bigint FROM app.lifecycle_event_outbox o WHERE o.status = 'pending'),
        'inboxFailed', (SELECT count(*)::bigint FROM public.inbox_items i WHERE i.status = 'failed'),
        'inboxStuck', (SELECT count(*)::bigint FROM public.inbox_items i WHERE i.status = 'reading' AND i.next_attempt_at < now() - interval '1 hour')
      ),
      'serverFlags', (
        SELECT jsonb_object_agg(k.key, f.value)
        FROM (VALUES ('sms'), ('email'), ('ai_client'), ('inbox_reader')) AS k(key)
        LEFT JOIN staff.server_flags f ON f.key = k.key
      )
    )
  $$;

ALTER FUNCTION auth.ops_status() OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.ops_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.ops_status() TO app_auth;

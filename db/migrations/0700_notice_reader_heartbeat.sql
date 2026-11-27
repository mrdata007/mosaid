-- 0700: the shared notice reader's heartbeat (tender agent V1, 0696; Fable review NIT). deploy/mosaid.sh notice-reader
-- records a heartbeat 'notice_reader' after each run (with_beat), but staff.ops_heartbeats refused that job name, so
-- the beat was lost (mosaid.sh only warns). The CHECK gains the name and the admin dashboard's health lists it, a daily
-- job like the others (staff._job_period: 24 hours). staff.health restated from 0206 with the one new job (owner and
-- grant kept: CREATE OR REPLACE).

ALTER TABLE staff.ops_heartbeats DROP CONSTRAINT ops_heartbeats_job_check;
ALTER TABLE staff.ops_heartbeats ADD CONSTRAINT ops_heartbeats_job_check
  CHECK (job IN ('backup', 'backup_check', 'purge_drive', 'purge_demo_requests', 'import_notices', 'health_beat', 'notice_reader'));

CREATE OR REPLACE FUNCTION staff.health(p_token_hash text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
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
                              (5, 'import_notices'), (6, 'health_beat'), (7, 'notice_reader')) j(ord, job)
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

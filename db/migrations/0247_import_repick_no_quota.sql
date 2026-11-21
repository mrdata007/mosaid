-- 0247: T23-001 — Re-picking a sheet or header row in the Excel / CSV importer does not consume
-- one of the 20 uploads/day quota.
--
-- Root cause: 0195 app._import_limits(p_company) counted every import_jobs row created today,
-- including cancelled re-parses of the same file (sheet= / headerRow=). Re-picking a sheet or
-- header row creates a new job with the same (sha256, target) and cancels the previous one.
--
-- Fix:
-- 1. Count distinct (sha256, target) per company per Casablanca day against the 20/day limit,
--    with a hard 200 total jobs/day safety cap to bound re-pick spam.
-- 2. In app.import_upload_check(p_job, p_target, p_repick DEFAULT false): when p_repick is true
--    (sheet= or headerRow= query param), defer the 20/day distinct-file check to import_job_create
--    where sha256 is known (so re-picking on the 20th file of the day succeeds while a 21st
--    distinct file — even with &sheet= / &headerRow= — is still refused with quota_exceeded).
-- 3. Restated from 0195: app._import_limits, app.import_upload_check, app.import_job_create.

CREATE FUNCTION app._import_limits_for(
  p_company uuid,
  p_target  text    DEFAULT NULL,
  p_sha256  text    DEFAULT NULL,
  p_repick  boolean DEFAULT false
) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_today_distinct integer;
    v_today_total    integer;
    v_same_file      boolean := false;
  BEGIN
    SELECT count(DISTINCT (j.sha256, j.target))::int,
           count(*)::int
      INTO v_today_distinct, v_today_total
      FROM public.import_jobs j
     WHERE j.company_id = p_company
       AND app._casablanca_day(j.created_at) = app._casablanca_day(now());

    -- Hard safety cap on total jobs per day (prevents unbounded re-pick spam).
    IF v_today_total >= 200 THEN
      RAISE EXCEPTION 'quota_exceeded';
    END IF;

    -- Re-parsing the same file (same sha256 + target) already uploaded today does not consume
    -- an extra slot in the 20 uploads/day quota.
    IF p_sha256 IS NOT NULL AND p_target IS NOT NULL THEN
      SELECT EXISTS (
        SELECT 1
          FROM public.import_jobs j
         WHERE j.company_id = p_company
           AND j.target = p_target
           AND j.sha256 = p_sha256
           AND app._casablanca_day(j.created_at) = app._casablanca_day(now())
      ) INTO v_same_file;
    END IF;

    IF NOT v_same_file AND NOT (p_sha256 IS NULL AND coalesce(p_repick, false)) AND v_today_distinct >= 20 THEN
      RAISE EXCEPTION 'quota_exceeded';
    END IF;

    IF (SELECT count(*) FROM public.import_jobs j
         WHERE j.company_id = p_company AND app._import_is_open(j.status, j.created_at)) >= 3 THEN
      RAISE EXCEPTION 'quota_exceeded';
    END IF;
  END
  $$;

CREATE OR REPLACE FUNCTION app._import_limits(p_company uuid) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._import_limits_for(p_company, NULL, NULL, false);
  END
  $$;

-- Replace 2-arg signature with 3-arg signature (default false) so 2-arg and 3-arg calls both work unambiguously.
DROP FUNCTION app.import_upload_check(uuid, text);

CREATE FUNCTION app.import_upload_check(p_job uuid, p_target text, p_repick boolean DEFAULT false) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v public.import_jobs;
  BEGIN
    PERFORM app.require_permission('data.import');
    v_company := app.current_company_id();
    IF p_job IS NULL OR p_target IS NULL OR p_target !~ '^[a-z][a-z_]{1,39}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT j.* INTO v FROM public.import_jobs j WHERE j.id = p_job;
    IF FOUND THEN
      IF v.company_id <> v_company OR v.created_by <> app.current_user_id() OR v.target <> p_target THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      RETURN true;
    END IF;
    PERFORM app._import_limits_for(v_company, p_target, NULL, coalesce(p_repick, false));
    RETURN true;
  END
  $$;

-- Restated from 0195: passes p_target and p_sha256 to app._import_limits_for so re-picking a sheet
-- or header row on an already-uploaded file does not consume the 20/day distinct upload quota.
CREATE OR REPLACE FUNCTION app.import_job_create(p_id uuid, p_target text, p_file_name text, p_sha256 text, p_format text,
                                      p_sheet_name text, p_encoding text, p_headers jsonb, p_row_count integer,
                                      p_header_row integer DEFAULT 1)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v public.import_jobs;
  BEGIN
    PERFORM app.require_permission('data.import');
    v_company := app.current_company_id();
    IF p_id IS NULL OR p_target IS NULL OR p_target !~ '^[a-z][a-z_]{1,39}$'
       OR p_file_name IS NULL OR btrim(p_file_name) = '' OR length(p_file_name) > 200
       OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' OR p_format IS NULL OR p_format NOT IN ('xlsx', 'csv')
       OR length(p_sheet_name) > 100 OR length(p_encoding) > 40
       OR p_headers IS NULL OR jsonb_typeof(p_headers) <> 'array' OR jsonb_array_length(p_headers) NOT BETWEEN 1 AND 60
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_headers) h WHERE jsonb_typeof(h) <> 'string' OR length(h #>> '{}') > 2000)
       OR p_row_count IS NULL OR p_row_count NOT BETWEEN 1 AND 5000
       OR p_header_row IS NULL OR p_header_row NOT BETWEEN 1 AND 1000000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- one creation at a time per company: the limits below count what is committed
    PERFORM pg_advisory_xact_lock(hashtextextended('import_create:' || v_company::text, 0));
    SELECT j.* INTO v FROM public.import_jobs j WHERE j.id = p_id;
    IF FOUND THEN
      IF v.company_id <> v_company OR v.created_by <> app.current_user_id() OR v.target <> p_target OR v.sha256 <> p_sha256 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      RETURN jsonb_build_object('id', v.id, 'created', false,
                                'staged', (SELECT count(*) FROM public.import_job_rows r WHERE r.job_id = v.id));
    END IF;
    PERFORM app._import_limits_for(v_company, p_target, p_sha256, false);
    INSERT INTO public.import_jobs (id, company_id, target, file_name, sha256, format, sheet_name, encoding, headers, row_count,
                                    header_row, created_by)
    VALUES (p_id, v_company, p_target, btrim(p_file_name), p_sha256, p_format, p_sheet_name, p_encoding, p_headers, p_row_count,
            p_header_row, app.current_user_id());
    RETURN jsonb_build_object('id', p_id, 'created', true, 'staged', 0);
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._import_limits_for(uuid,text,text,boolean)',
    'app._import_limits(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.import_upload_check(uuid,text,boolean)',
    'app.import_job_create(uuid,text,text,text,text,text,text,jsonb,integer,integer)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END $$;

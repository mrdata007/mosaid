-- 0222: imports, another sheet / header line of the SAME file without a new job (Ali, 2026-11-20).
--
-- Before: choosing another "Feuille" or "Ligne des titres" on the import screen sent the file again as a
-- NEW job (and cancelled the old one), so each re-pick used one of the company's 20 daily uploads.
-- Now the screen sends the same file again on the SAME job id with `repick=1`; the API reads it through
-- the full file gate again, then calls app.import_job_restage, which re-stages that job in place:
--   - the caller's own job (company, author, visible now), else not_found (another person's / company's
--     job is never touched); the same target, else invalid_event;
--   - the same file: the sha-256 of the bytes equals the job's stored one, else invalid_event (another
--     file is a new upload, with a new job, counted);
--   - never run: uploaded / mapped / checking / checked, still open, cells not purged, else
--     invalid_transition (an importing / done / cancelled / expired job keeps its lines);
--   - the same reading as stored (an upload retry) -> nothing changes (restaged false);
--   - else its lines are deleted (they were cells of the same file only; nothing ran, so no import_refs
--     exist), the new reading stored (sheet, encoding, headers, row count, header line), mapping / options /
--     hash / counts / file issues / cells_kept reset, status uploaded; the API stages the new lines in the
--     same transaction. created_at kept: no job is created, so the daily and open-jobs limits are not used.
-- No table change.

CREATE FUNCTION app.import_job_restage(p_job uuid, p_target text, p_sha256 text, p_format text, p_sheet_name text,
                                       p_encoding text, p_headers jsonb, p_row_count integer, p_header_row integer)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v public.import_jobs;
  BEGIN
    PERFORM app.require_permission('data.import');
    IF p_job IS NULL OR p_target IS NULL OR p_target !~ '^[a-z][a-z_]{1,39}$'
       OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$' OR p_format IS NULL OR p_format NOT IN ('xlsx', 'csv')
       OR length(p_sheet_name) > 100 OR length(p_encoding) > 40
       OR p_headers IS NULL OR jsonb_typeof(p_headers) <> 'array' OR jsonb_array_length(p_headers) NOT BETWEEN 1 AND 60
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_headers) h WHERE jsonb_typeof(h) <> 'string' OR length(h #>> '{}') > 2000)
       OR p_row_count IS NULL OR p_row_count NOT BETWEEN 1 AND 5000
       OR p_header_row IS NULL OR p_header_row NOT BETWEEN 1 AND 1000000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- the caller's own job, visible now, locked (a check chunk waits, then finds the job uploaded)
    v := app._import_my_job(p_job);
    IF v.target <> p_target OR v.sha256 <> p_sha256 OR v.format <> p_format THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v.status NOT IN ('uploaded', 'mapped', 'checking', 'checked') OR NOT app._import_is_open(v.status, v.created_at)
       OR v.cells_purged_at IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF v.sheet_name IS NOT DISTINCT FROM p_sheet_name AND v.header_row = p_header_row AND v.headers = p_headers
       AND v.row_count = p_row_count AND v.encoding IS NOT DISTINCT FROM p_encoding THEN
      RETURN jsonb_build_object('id', v.id, 'restaged', false);
    END IF;
    DELETE FROM public.import_job_rows r WHERE r.company_id = v.company_id AND r.job_id = v.id;
    UPDATE public.import_jobs j
       SET sheet_name = p_sheet_name, encoding = p_encoding, headers = p_headers, row_count = p_row_count,
           header_row = p_header_row, mapping = '{}'::jsonb, options = '{}'::jsonb, mapping_hash = NULL,
           status = 'uploaded', next_row = 0, counts = '{}'::jsonb, file_issues = '[]'::jsonb, cells_kept = NULL,
           updated_at = now()
     WHERE j.id = v.id;
    RETURN jsonb_build_object('id', v.id, 'restaged', true);
  END
  $$;

ALTER FUNCTION app.import_job_restage(uuid,text,text,text,text,text,jsonb,integer,integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.import_job_restage(uuid,text,text,text,text,text,jsonb,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.import_job_restage(uuid,text,text,text,text,text,jsonb,integer,integer) TO app_user;

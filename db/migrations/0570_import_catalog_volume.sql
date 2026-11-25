-- A whole catalog is staged in one job. The existing per-target limits and cursor ordering still apply.
ALTER TABLE public.import_jobs DROP CONSTRAINT import_jobs_row_count_check,
  ADD CHECK (row_count BETWEEN 1 AND CASE WHEN target = 'items' THEN 20000 ELSE 5000 END);

-- Source-column metadata survives pruning unmapped cells and restarting a check.
ALTER TABLE public.import_job_rows DROP CONSTRAINT import_job_rows_line_check,
  ADD CHECK (line BETWEEN 2 AND 20001),
  ADD COLUMN oversized_column smallint;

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
       OR p_row_count IS NULL OR p_row_count NOT BETWEEN 1 AND (CASE WHEN p_target = 'items' THEN 20000 ELSE 5000 END)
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
    PERFORM app._import_limits(v_company);
    INSERT INTO public.import_jobs (id, company_id, target, file_name, sha256, format, sheet_name, encoding, headers, row_count,
                                    header_row, created_by)
    VALUES (p_id, v_company, p_target, btrim(p_file_name), p_sha256, p_format, p_sheet_name, p_encoding, p_headers, p_row_count,
            p_header_row, app.current_user_id());
    RETURN jsonb_build_object('id', p_id, 'created', true, 'staged', 0);
  END
  $$;

CREATE OR REPLACE FUNCTION app.import_job_restage(p_job uuid, p_target text, p_sha256 text, p_format text, p_sheet_name text,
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
       OR p_row_count IS NULL OR p_row_count NOT BETWEEN 1 AND (CASE WHEN p_target = 'items' THEN 20000 ELSE 5000 END)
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

CREATE OR REPLACE FUNCTION app.import_job_stage_rows(p_job uuid, p_first_line integer, p_rows jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v public.import_jobs;
    n integer;
  BEGIN
    PERFORM app.require_permission('data.import');
    v := app._import_my_job(p_job);
    IF v.status <> 'uploaded' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0
       OR p_first_line IS NULL OR p_first_line < 2 OR p_first_line + jsonb_array_length(p_rows) - 1 > v.row_count + 1
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) e WHERE
          CASE jsonb_typeof(e)
            WHEN 'array' THEN jsonb_array_length(e) > 60
            WHEN 'object' THEN CASE WHEN jsonb_typeof(e -> 'cells') IS DISTINCT FROM 'array'
                       OR coalesce(e ->> 'oversizedColumn', '') !~ '^[0-9]{1,2}$' THEN true
                   ELSE jsonb_array_length(e -> 'cells') > 60 OR (e ->> 'oversizedColumn')::int >= jsonb_array_length(e -> 'cells') END
            ELSE true END) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      INSERT INTO public.import_job_rows (company_id, job_id, line, cells, oversized_column)
      SELECT v.company_id, v.id, p_first_line + (e.n - 1)::int, row_cells,
             least((e.c ->> 'oversizedColumn')::int,
               (SELECT min(c.pos) - 1 FROM jsonb_array_elements(row_cells) WITH ORDINALITY c(val, pos)
                 WHERE jsonb_typeof(c.val) = 'string' AND length(c.val #>> '{}') > 2000))
        FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e (c, n)
        CROSS JOIN LATERAL (SELECT coalesce(e.c -> 'cells', e.c) AS row_cells) source;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'invalid_event';
    END;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
  END
  $$;

CREATE OR REPLACE FUNCTION app.import_job_cells(p_job uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v public.import_jobs;
  BEGIN
    PERFORM app.require_permission('data.import');
    SELECT j.* INTO v FROM public.import_jobs j
     WHERE j.company_id = app.current_company_id() AND j.id = p_job AND j.created_by = app.current_user_id();
    IF NOT FOUND OR NOT app.import_job_visible(v.target) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v.cells_purged_at IS NOT NULL OR NOT app._import_is_open(v.status, v.created_at) THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    RETURN coalesce((SELECT jsonb_agg((jsonb_build_object('line', r.line, 'cells', r.cells) || CASE WHEN r.oversized_column IS NULL THEN '{}'::jsonb
                              ELSE jsonb_build_object('oversizedColumn', r.oversized_column) END) ORDER BY r.line)
                       FROM public.import_job_rows r WHERE r.job_id = v.id), '[]'::jsonb);
  END
  $$;

CREATE OR REPLACE FUNCTION app.import_chunk_begin(p_job uuid, p_target text, p_phase text, p_from integer, p_size integer, p_mapping_hash text)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v public.import_jobs;
    v_next integer;
    v_replay boolean := false;
  BEGIN
    PERFORM app.require_permission('data.import');
    IF p_phase IS NULL OR p_phase NOT IN ('check', 'run') OR p_from IS NULL OR p_from < 0
       OR p_size IS NULL OR p_size NOT BETWEEN 1 AND 5000 OR p_target IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NOT pg_try_advisory_xact_lock(hashtextextended('import:' || app.current_company_id()::text || ':' || p_target, 0)) THEN
      RAISE EXCEPTION 'import_busy';
    END IF;
    v := app._import_my_job(p_job);
    IF v.target <> p_target THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT app._import_is_open(v.status, v.created_at) AND NOT (p_phase = 'run' AND v.status = 'done') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF v.mapping_hash IS NULL THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF p_mapping_hash IS DISTINCT FROM v.mapping_hash THEN
      RAISE EXCEPTION 'stale';
    END IF;
    v_next := v.next_row;
    IF p_phase = 'check' THEN
      IF v.status NOT IN ('mapped', 'checking', 'checked') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      IF p_from = 0 THEN
        v_next := 0;
      ELSIF v.status = 'mapped' THEN
        RAISE EXCEPTION 'stale';
      ELSIF p_from < v.next_row OR v.status = 'checked' THEN
        v_replay := true;
      ELSIF p_from > v.next_row THEN
        RAISE EXCEPTION 'stale';
      END IF;
    ELSE
      IF v.status = 'done' OR (v.status = 'importing' AND p_from < v.next_row) THEN
        v_replay := true;
      ELSIF v.status = 'checked' AND p_from = 0 THEN
        UPDATE public.import_jobs j SET status = 'importing', next_row = 0, updated_at = now() WHERE j.id = v.id;
        v_next := 0;
      ELSIF v.status = 'importing' AND p_from = v.next_row THEN
        NULL;
      ELSIF v.status = 'importing' THEN
        RAISE EXCEPTION 'stale';
      ELSE
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    END IF;
    IF NOT v_replay AND v.cells_purged_at IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    RETURN jsonb_build_object(
      'replay', v_replay, 'status', v.status, 'nextRow', v_next, 'rowCount', v.row_count, 'counts', v.counts,
      'rows', CASE WHEN v_replay THEN '[]'::jsonb ELSE
                coalesce((SELECT jsonb_agg((jsonb_build_object('line', r.line, 'cells', r.cells) || CASE WHEN r.oversized_column IS NULL THEN '{}'::jsonb
                              ELSE jsonb_build_object('oversizedColumn', r.oversized_column) END
                           || CASE WHEN p_phase = 'run' AND v.target IN ('customer_open_items', 'supplier_open_items') AND r.status = 'error'
                                   THEN jsonb_build_object('checkedRefusal', jsonb_build_object('code', r.code, 'params', r.params))
                                   ELSE '{}'::jsonb END) ORDER BY r.line)
                            FROM public.import_job_rows r
                           WHERE r.job_id = v.id AND r.line BETWEEN p_from + 2 AND p_from + p_size + 1), '[]'::jsonb) END);
  END
  $$;

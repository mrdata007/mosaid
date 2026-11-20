-- 0196: imports BUG-12 (privacy). import_job_rows.cells kept every column of the file, unmapped ones
-- included (a CIN-like column a target never takes was stored). The cells are staged at upload, before
-- the mapping is known, so they are pruned as soon as the mapping is used:
--
-- 1. import_jobs.cells_kept (integer[], NULL = not pruned yet): the columns whose cells are still
--    stored. The check's first chunk (import_chunk_save, phase check, from 0: the first transaction
--    of a test that is kept; the chunk_begin of a test is rolled back) blanks every other column of
--    every line of the job (the cell becomes JSON null, positions unchanged) and records the mapped
--    columns. A run always follows such a save with the same mapping (run needs checked + the same
--    mapping_hash), and so does the all-or-nothing refusal (recorded as a check from 0).
-- 2. import_job_set_mapping (restated from 0195): once pruned, a mapping naming a column outside
--    cells_kept -> import_column_pruned (new code; the user must send the file again). A remap among
--    the kept columns still works; the next test prunes again.
-- 3. app.import_job_refused_cells(job) (new, data.import, internal op imports.refused_cells): the
--    author's refused lines (status error) with their stored cells, NOT masked, only mapped columns,
--    while the cells live (24 h, not purged): the refused-lines file after a run, so the author can fix
--    and send them again. Everyone else: not_found (the rows are author-only by RLS too). Every other
--    read keeps masking personal columns (imports.rows, imports.get).
-- 4. Jobs already tested / run when this ships: pruned here, the same way.
--
-- 5. app.import_job_expire_unrun(job) (new, data.import, internal op imports.expire_unrun; S3-1): the
--    API's clean-up of the caller's abandoned tests (expireAbandoned) listed the jobs then called
--    import_job_cancel, which also stops an importing job: a run started in between was cancelled.
--    This one locks the job and ends it only while it never started importing (uploaded / mapped /
--    checking / checked); anything else -> false, nothing changed. The author's own jobs only.
--    import_job_cancel (the user's "Annuler") is unchanged.
-- Restated from 0195 (latest bodies): app.import_job_set_mapping, app.import_chunk_save.
-- Error codes: import_column_pruned (new, 400).

ALTER TABLE public.import_jobs ADD COLUMN cells_kept integer[];

-- The columns a mapping uses (field -> column index or null), ascending, no repeat.
CREATE FUNCTION app._import_mapped_columns(p_mapping jsonb) RETURNS integer[]
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(c ORDER BY c), '{}'::integer[])
      FROM (SELECT DISTINCT (m.value #>> '{}')::int AS c
              FROM jsonb_each(coalesce(p_mapping, '{}'::jsonb)) m
             WHERE jsonb_typeof(m.value) = 'number') x
  $$;

-- A line's cells with every column outside p_keep set to null (length and positions unchanged).
CREATE FUNCTION app._import_keep_cells(p_cells jsonb, p_keep integer[]) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN p_cells IS NULL OR jsonb_typeof(p_cells) <> 'array' THEN p_cells ELSE
             coalesce((SELECT jsonb_agg(CASE WHEN (e.n - 1)::int = ANY (p_keep) THEN e.c ELSE 'null'::jsonb END ORDER BY e.n)
                         FROM jsonb_array_elements(p_cells) WITH ORDINALITY AS e (c, n)), '[]'::jsonb) END
  $$;

-- Prunes a job's stored cells to its mapped columns and records them (caller holds the job row lock).
CREATE FUNCTION app._import_prune_cells(p_job uuid, p_mapping jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_keep integer[] := app._import_mapped_columns(p_mapping);
  BEGIN
    UPDATE public.import_job_rows r SET cells = app._import_keep_cells(r.cells, v_keep)
     WHERE r.job_id = p_job AND r.cells IS NOT NULL
       AND r.cells IS DISTINCT FROM app._import_keep_cells(r.cells, v_keep);
    UPDATE public.import_jobs j SET cells_kept = v_keep WHERE j.id = p_job;
  END
  $$;

-- The mapping (field key -> column index or null) and the options. Same values as now -> nothing
-- changes; otherwise the results are cleared and the job goes (back) to mapped. Answers the new
-- mapping_hash. Ended / expired / importing -> invalid_transition. 0196: a column whose cells were
-- pruned (not mapped at the first test) -> import_column_pruned.
CREATE OR REPLACE FUNCTION app.import_job_set_mapping(p_job uuid, p_mapping jsonb, p_options jsonb) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v public.import_jobs;
    v_hash text;
  BEGIN
    PERFORM app.require_permission('data.import');
    v := app._import_my_job(p_job);
    IF v.status NOT IN ('uploaded', 'mapped', 'checking', 'checked') OR NOT app._import_is_open(v.status, v.created_at) THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF p_mapping IS NULL OR jsonb_typeof(p_mapping) <> 'object' OR octet_length(p_mapping::text) > 16384
       OR p_options IS NULL OR jsonb_typeof(p_options) <> 'object' OR octet_length(p_options::text) > 16384
       OR EXISTS (SELECT 1 FROM jsonb_each(p_mapping) m
                   WHERE m.key !~ '^[a-z][a-zA-Z0-9_]{0,59}$'
                      OR NOT (jsonb_typeof(m.value) = 'null'
                              OR CASE WHEN jsonb_typeof(m.value) = 'number' AND (m.value #>> '{}') ~ '^[0-9]{1,2}$'
                                      THEN (m.value #>> '{}')::int < jsonb_array_length(v.headers) ELSE false END)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v.cells_kept IS NOT NULL AND NOT (app._import_mapped_columns(p_mapping) <@ v.cells_kept) THEN
      RAISE EXCEPTION 'import_column_pruned';
    END IF;
    v_hash := encode(sha256(convert_to(p_mapping::text || '|' || p_options::text, 'UTF8')), 'hex');
    IF v.mapping_hash = v_hash THEN
      RETURN v_hash;
    END IF;
    UPDATE public.import_job_rows r SET row_key = NULL, status = NULL, code = NULL, params = NULL, warnings = NULL, info = NULL, target_id = NULL
     WHERE r.job_id = v.id AND r.status IS NOT NULL;
    UPDATE public.import_jobs j
       SET mapping = p_mapping, options = p_options, mapping_hash = v_hash, status = 'mapped', next_row = 0,
           counts = '{}'::jsonb, file_issues = '[]'::jsonb, updated_at = now()
     WHERE j.id = v.id;
    RETURN v_hash;
  END
  $$;

-- Records a chunk's outcome. p_results = [{line, status, code?, params?, warnings?, info?, key?, targetId?}], lines
-- p_from + 2 .. p_from + n + 1 exactly, statuses of the phase (check: ok / warning / error; run:
-- created / updated / exists / already_imported / error). check: from 0 clears earlier results,
-- stores p_file_issues and (0196) prunes the stored cells to the mapped columns; from below next_row
-- -> replay (nothing written); the last chunk -> checked.
-- run: needs importing and from = next_row (import_chunk_begin set it in this transaction).
-- Answers {replay, status, nextRow, rowCount, counts}.
CREATE OR REPLACE FUNCTION app.import_chunk_save(p_job uuid, p_phase text, p_from integer, p_mapping_hash text,
                                                 p_results jsonb, p_file_issues jsonb DEFAULT NULL)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v public.import_jobs;
    n integer;
    v_next integer;
    v_status text;
    v_counts jsonb;
  BEGIN
    PERFORM app.require_permission('data.import');
    IF p_phase IS NULL OR p_phase NOT IN ('check', 'run') OR p_from IS NULL OR p_from < 0
       OR p_results IS NULL OR jsonb_typeof(p_results) <> 'array'
       OR (p_file_issues IS NOT NULL AND (jsonb_typeof(p_file_issues) <> 'array' OR octet_length(p_file_issues::text) > 1048576)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v := app._import_my_job(p_job);
    IF NOT app._import_is_open(v.status, v.created_at) THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF p_mapping_hash IS DISTINCT FROM v.mapping_hash THEN
      RAISE EXCEPTION 'stale';
    END IF;
    n := jsonb_array_length(p_results);
    IF p_phase = 'check' THEN
      IF v.status NOT IN ('mapped', 'checking', 'checked') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      IF p_from > 0 AND (p_from < v.next_row OR v.status = 'checked') THEN
        RETURN jsonb_build_object('replay', true, 'status', v.status, 'nextRow', v.next_row, 'rowCount', v.row_count, 'counts', v.counts);
      END IF;
      IF p_from > 0 AND (v.status = 'mapped' OR p_from > v.next_row) THEN
        RAISE EXCEPTION 'stale';
      END IF;
      IF p_from = 0 THEN
        UPDATE public.import_job_rows r SET row_key = NULL, status = NULL, code = NULL, params = NULL, warnings = NULL, info = NULL, target_id = NULL
         WHERE r.job_id = v.id AND r.status IS NOT NULL;
        UPDATE public.import_jobs j SET file_issues = coalesce(p_file_issues, '[]'::jsonb) WHERE j.id = v.id;
        -- BUG-12: from now on only the mapped columns' cells are stored
        PERFORM app._import_prune_cells(v.id, v.mapping);
      END IF;
    ELSE
      IF v.status <> 'importing' OR p_from <> v.next_row THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    END IF;
    IF n = 0 OR p_from + n > v.row_count
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_results) WITH ORDINALITY AS e (x, i)
                   WHERE jsonb_typeof(x) <> 'object'
                      OR (x ->> 'line') IS DISTINCT FROM (p_from + 1 + i)::text
                      OR (p_phase = 'check' AND coalesce(x ->> 'status', '') NOT IN ('ok', 'warning', 'error'))
                      OR (p_phase = 'run' AND coalesce(x ->> 'status', '') NOT IN ('created', 'updated', 'exists', 'already_imported', 'error'))
                      OR (x ? 'code' AND jsonb_typeof(x -> 'code') <> 'null' AND coalesce(x ->> 'code', '') !~ '^[a-z][a-z0-9_]{0,59}$')
                      OR (x ? 'params' AND jsonb_typeof(x -> 'params') NOT IN ('object', 'null'))
                      OR octet_length(coalesce(x -> 'params', 'null'::jsonb)::text) > 4096
                      OR length(x ->> 'key') > 200
                      OR (x ? 'info' AND jsonb_typeof(x -> 'info') NOT IN ('object', 'null'))
                      OR (jsonb_typeof(x -> 'info') = 'object' AND (octet_length((x -> 'info')::text) > 2048
                          OR coalesce(x -> 'info' ->> 'code', '') !~ '^[a-z][a-z0-9_]{0,59}$'))
                      OR (x ? 'warnings' AND jsonb_typeof(x -> 'warnings') NOT IN ('array', 'null'))
                      OR (jsonb_typeof(x -> 'warnings') = 'array' AND (jsonb_array_length(x -> 'warnings') > 20
                          OR octet_length((x -> 'warnings')::text) > 8192
                          OR EXISTS (SELECT 1 FROM jsonb_array_elements(x -> 'warnings') w
                                      WHERE jsonb_typeof(w) <> 'object' OR coalesce(w ->> 'code', '') !~ '^[a-z][a-z0-9_]{0,59}$'
                                         OR (w ? 'params' AND jsonb_typeof(w -> 'params') NOT IN ('object', 'null')))))
                      OR (x ? 'targetId' AND jsonb_typeof(x -> 'targetId') NOT IN ('string', 'null'))) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.import_job_rows r
       SET status = x ->> 'status', code = x ->> 'code',
           params = CASE WHEN jsonb_typeof(x -> 'params') = 'object' THEN x -> 'params' END,
           warnings = CASE WHEN jsonb_typeof(x -> 'warnings') = 'array' AND jsonb_array_length(x -> 'warnings') > 0 THEN x -> 'warnings' END,
           info = CASE WHEN jsonb_typeof(x -> 'info') = 'object' THEN x -> 'info' END,
           row_key = nullif(btrim(x ->> 'key'), ''), target_id = (x ->> 'targetId')::uuid
      FROM jsonb_array_elements(p_results) AS e (x)
     WHERE r.job_id = v.id AND r.line = (x ->> 'line')::int;
    v_next := p_from + n;
    v_status := CASE WHEN p_phase = 'check' THEN CASE WHEN v_next = v.row_count THEN 'checked' ELSE 'checking' END ELSE 'importing' END;
    v_counts := app._import_counts(v.id);
    UPDATE public.import_jobs j SET next_row = v_next, status = v_status, counts = v_counts, updated_at = now() WHERE j.id = v.id;
    RETURN jsonb_build_object('replay', false, 'status', v_status, 'nextRow', v_next, 'rowCount', v.row_count, 'counts', v_counts);
  END
  $$;

-- The author's refused lines (status error) with their cells as stored, NOT masked, mapped columns
-- only ([{line, cells}], line = staged line), for the refused-lines file. Author only (not_found for
-- anyone else, a hidden pack job too); nothing once the cells are purged or the job is older than 24 h.
CREATE FUNCTION app.import_job_refused_cells(p_job uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v public.import_jobs;
    v_keep integer[];
  BEGIN
    PERFORM app.require_permission('data.import');
    SELECT j.* INTO v FROM public.import_jobs j
     WHERE j.company_id = app.current_company_id() AND j.id = p_job AND j.created_by = app.current_user_id();
    IF NOT FOUND OR NOT app.import_job_visible(v.target) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v.cells_purged_at IS NOT NULL OR v.status IN ('cancelled', 'expired') OR v.created_at < now() - interval '24 hours' THEN
      RETURN '[]'::jsonb;
    END IF;
    v_keep := app._import_mapped_columns(v.mapping);
    IF v.cells_kept IS NOT NULL THEN
      v_keep := ARRAY(SELECT unnest(v_keep) INTERSECT SELECT unnest(v.cells_kept) ORDER BY 1);
    END IF;
    RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('line', r.line, 'cells', app._import_keep_cells(r.cells, v_keep)) ORDER BY r.line)
                       FROM public.import_job_rows r
                      WHERE r.company_id = v.company_id AND r.job_id = v.id AND r.status = 'error' AND r.cells IS NOT NULL), '[]'::jsonb);
  END
  $$;

-- S3-1: ends the caller's own job only while it never started importing (uploaded / mapped / checking /
-- checked), under the job's row lock: a job that went importing (or ended) since the API listed it ->
-- false, untouched. Cells deleted, like import_job_cancel. Someone else's job / another company /
-- a hidden pack job -> not_found.
CREATE FUNCTION app.import_job_expire_unrun(p_job uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v public.import_jobs;
  BEGIN
    PERFORM app.require_permission('data.import');
    SELECT j.* INTO v FROM public.import_jobs j
     WHERE j.company_id = app.current_company_id() AND j.id = p_job AND j.created_by = app.current_user_id()
     FOR UPDATE;
    IF NOT FOUND OR NOT app.import_job_visible(v.target) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v.status NOT IN ('uploaded', 'mapped', 'checking', 'checked') OR NOT app._import_is_open(v.status, v.created_at) THEN
      RETURN false;
    END IF;
    UPDATE public.import_job_rows r SET cells = NULL WHERE r.job_id = v.id;
    UPDATE public.import_jobs j SET status = 'cancelled', finished_at = now(), cells_purged_at = now(), updated_at = now()
     WHERE j.id = v.id;
    RETURN true;
  END
  $$;

-- Jobs already tested or run: pruned now (their mapping is the one their results were made with).
UPDATE public.import_job_rows r SET cells = app._import_keep_cells(r.cells, app._import_mapped_columns(j.mapping))
  FROM public.import_jobs j
 WHERE j.company_id = r.company_id AND j.id = r.job_id AND r.cells IS NOT NULL AND j.cells_purged_at IS NULL
   AND j.status IN ('checking', 'checked', 'importing', 'done');
UPDATE public.import_jobs j SET cells_kept = app._import_mapped_columns(j.mapping)
 WHERE j.cells_purged_at IS NULL AND j.status IN ('checking', 'checked', 'importing', 'done');

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._import_mapped_columns(jsonb)',
    'app._import_keep_cells(jsonb,integer[])',
    'app._import_prune_cells(uuid,jsonb)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.import_job_set_mapping(uuid,jsonb,jsonb)',
    'app.import_chunk_save(uuid,text,integer,text,jsonb,jsonb)',
    'app.import_job_refused_cells(uuid)',
    'app.import_job_expire_unrun(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END $$;

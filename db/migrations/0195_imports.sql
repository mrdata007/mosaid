-- 0195: Excel / CSV imports ("Importer"), plan docs/superpowers/plans/2026-11-19-excel-imports.md
-- D4-D7, slice S1. The file itself is never stored: the API parses it (api/src/imports/parse.ts) and
-- stages its rows here; every record is then made by the SAME ops as the screens (the API's batch
-- runner, api/src/executor.ts runBatch). Nothing here creates a business record.
--
-- 1. Permission data.import (not shop-safe, not connector-safe): every import route and op. Template:
--    admin (the owner holds every code). Existing companies: owners only until the CEO ticks it
--    (rule of 0012).
-- 2. import_refs (0042) widened: source 'file' next to 'odoo'; entities employee, stock_opening,
--    price_rule, tender_lines; the job that claimed a ref. The 0042 owner-only functions are unchanged
--    (they stay Odoo-only); file refs are written / read only through app.import_ref_claim /
--    app.import_refs_find (data.import). The unique (company, source, entity, external_ref) stays the
--    hard replay guarantee: two imports racing on one key -> one wins, the other's row is undone.
-- 3. import_jobs (one uploaded file: target, file name, sha256, headers, mapping, options,
--    mapping_hash, status, next_row, counts, file_issues) and import_job_rows (one data line: cells,
--    key, status, code, masked message params, record id). Status:
--      uploaded -> mapped -> checking -> checked -> importing -> done   (+ cancelled, expired)
--    RLS: a job is readable by its author and the owner, with data.import; its rows (they hold the
--    cells) by the author only. A construction-pack target (app.import_pack_targets(), = contract
--    CONSTRUCTION_PACK_IMPORT_TARGETS, a test keeps them equal) is hidden while the pack is off, by the
--    policies and by every function here (not_found). app_user has SELECT only: every write is an
--    app.import_* function.
-- 4. Limits per company (app.import_job_create, re-checked before the body by
--    app.import_upload_check): 20 uploads a Casablanca day, 3 open jobs (quota_exceeded). One chunk
--    at a time per company and target: app.import_chunk_begin takes a transaction advisory lock, a
--    second caller gets import_busy (409) at once.
-- 5. Chunks. The API calls, per request of up to 100 lines:
--      check (dry run): BEGIN; import_chunk_begin('check') -> the slice; each line in a SAVEPOINT;
--                       ROLLBACK.  Then one more transaction: import_chunk_save('check') (results,
--                       next_row, status; the whole file's issues at line 0).
--      run:             BEGIN; import_chunk_begin('run'); each line in a SAVEPOINT (its ops, then
--                       import_ref_claim); import_chunk_save('run'); import_job_finish when the last
--                       line is done; COMMIT.
--    A chunk sent twice is a replay (from_row below next_row): nothing is done again, the stored
--    counts are answered. run needs status checked with the SAME mapping_hash (stale otherwise).
-- 6. Cells: a cancelled job's at once; a done job's lines that made or found their record (created /
--    updated / exists / already_imported) at once, its refused and warned lines' kept so the
--    refused-lines file after the import still has the original columns; everything at the latest 24 h
--    after the upload (app.import_purge, admin login only: npm run purge-imports, run hourly). Reads
--    never show the cells of a job older than 24 h, purged or not. The job and its result lines (line,
--    status, code, masked params) are kept 90 days.
--
-- Error codes: forbidden_role, not_found, invalid_event, invalid_transition, quota_exceeded, stale,
-- import_busy (new, 409).

-- ---------------------------------------------------------------------------------------------
-- 1. Permission
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe, connector_safe) VALUES ('data.import', '{}', false, false);
INSERT INTO public.template_role_permissions (template_key, permission_code) VALUES ('admin', 'data.import');

-- ---------------------------------------------------------------------------------------------
-- 2. import_refs widened
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.import_refs DROP CONSTRAINT import_refs_source_check;
ALTER TABLE public.import_refs ADD CONSTRAINT import_refs_source_check CHECK (source IN ('odoo', 'file'));
ALTER TABLE public.import_refs DROP CONSTRAINT import_refs_entity_check;
ALTER TABLE public.import_refs ADD CONSTRAINT import_refs_entity_check CHECK (entity IN (
  'customer', 'supplier', 'product', 'customer_invoice', 'supplier_bill',
  'employee', 'stock_opening', 'price_rule', 'tender_lines'));
ALTER TABLE public.import_refs ADD COLUMN job_id uuid;

-- ---------------------------------------------------------------------------------------------
-- 3. Jobs and staged rows
-- ---------------------------------------------------------------------------------------------

-- The construction pack's import targets (contract CONSTRUCTION_PACK_IMPORT_TARGETS).
CREATE FUNCTION app.import_pack_targets() RETURNS text[]
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT ARRAY['tender_lines', 'site_opening_stock']::text[] $$;

-- A job of this target may be seen now: not a pack target, or the pack is on.
CREATE FUNCTION app.import_job_visible(p_target text) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT NOT (p_target = ANY (app.import_pack_targets())) OR app.construction_pack_on() $$;

CREATE TABLE public.import_jobs (
  id           uuid PRIMARY KEY,
  company_id   uuid NOT NULL REFERENCES public.companies (id),
  target       text NOT NULL CHECK (target ~ '^[a-z][a-z_]{1,39}$'),
  file_name    text NOT NULL CHECK (btrim(file_name) <> '' AND length(file_name) <= 200),
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  format       text NOT NULL CHECK (format IN ('xlsx', 'csv')),
  sheet_name   text CHECK (sheet_name IS NULL OR length(sheet_name) <= 100),
  encoding     text CHECK (encoding IS NULL OR length(encoding) <= 40),
  headers      jsonb NOT NULL CHECK (jsonb_typeof(headers) = 'array' AND jsonb_array_length(headers) BETWEEN 1 AND 60),
  mapping      jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(mapping) = 'object'),
  options      jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(options) = 'object'),
  mapping_hash text CHECK (mapping_hash IS NULL OR mapping_hash ~ '^[0-9a-f]{64}$'),
  status       text NOT NULL DEFAULT 'uploaded'
               CHECK (status IN ('uploaded', 'mapped', 'checking', 'checked', 'importing', 'done', 'cancelled', 'expired')),
  row_count    integer NOT NULL CHECK (row_count BETWEEN 1 AND 5000),
  -- the file's line of the header (blank lines may come first): a staged line L is file line L + header_row - 1
  header_row   integer NOT NULL DEFAULT 1 CHECK (header_row BETWEEN 1 AND 1000000),
  next_row     integer NOT NULL DEFAULT 0 CHECK (next_row >= 0 AND next_row <= row_count),
  counts       jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(counts) = 'object'),
  -- the whole file's issues found by the first check chunk ([{line, code, params}]); cleared with the results
  file_issues  jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(file_issues) = 'array'),
  created_by   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  cells_purged_at timestamptz,
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX import_jobs_company_idx ON public.import_jobs (company_id, created_at DESC);
CREATE INDEX import_jobs_open_idx ON public.import_jobs (created_at) WHERE cells_purged_at IS NULL;

CREATE TABLE public.import_job_rows (
  company_id uuid NOT NULL,
  job_id     uuid NOT NULL,
  -- the data line's place: 2 = the first line under the header (file line = line + header_row - 1)
  line       integer NOT NULL CHECK (line BETWEEN 2 AND 5001),
  cells      jsonb CHECK (cells IS NULL OR jsonb_typeof(cells) = 'array'),
  row_key    text CHECK (row_key IS NULL OR (btrim(row_key) <> '' AND length(row_key) <= 200)),
  status     text CHECK (status IS NULL OR status IN ('ok', 'warning', 'error', 'created', 'updated', 'exists', 'already_imported')),
  code       text CHECK (code IS NULL OR code ~ '^[a-z][a-z0-9_]{0,59}$'),
  params     jsonb CHECK (params IS NULL OR jsonb_typeof(params) = 'object'),
  -- every warning of the line ([{code, params}], masked), not only the first (code / params)
  warnings   jsonb CHECK (warnings IS NULL OR (jsonb_typeof(warnings) = 'array' AND jsonb_array_length(warnings) BETWEEN 1 AND 20)),
  -- one note on an ok / created / updated line ({code, params}: a total the server computed, will_update)
  info       jsonb CHECK (info IS NULL OR (jsonb_typeof(info) = 'object' AND octet_length(info::text) <= 2048)),
  target_id  uuid,
  PRIMARY KEY (job_id, line),
  FOREIGN KEY (company_id, job_id) REFERENCES public.import_jobs (company_id, id) ON DELETE CASCADE
);

ALTER TABLE public.import_jobs OWNER TO app_owner;
ALTER TABLE public.import_job_rows OWNER TO app_owner;
ALTER TABLE public.import_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_job_rows ENABLE ROW LEVEL SECURITY;
CREATE POLICY import_jobs_select ON public.import_jobs FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_permission('data.import'))
         AND (created_by = (SELECT app.current_user_id()) OR (SELECT app.is_owner()))
         AND app.import_job_visible(target));
CREATE POLICY import_job_rows_select ON public.import_job_rows FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_permission('data.import'))
         AND EXISTS (SELECT 1 FROM public.import_jobs j
                      WHERE j.company_id = import_job_rows.company_id AND j.id = import_job_rows.job_id
                        AND j.created_by = (SELECT app.current_user_id())));
GRANT SELECT ON public.import_jobs TO app_user;
GRANT SELECT ON public.import_job_rows TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. Functions (data.import; SECURITY DEFINER, so each one filters the company itself)
-- ---------------------------------------------------------------------------------------------

-- The caller's own job (FOR UPDATE), visible now (pack), or not_found.
CREATE FUNCTION app._import_my_job(p_job uuid) RETURNS public.import_jobs
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v public.import_jobs;
  BEGIN
    SELECT j.* INTO v FROM public.import_jobs j
     WHERE j.company_id = app.current_company_id() AND j.id = p_job AND j.created_by = app.current_user_id()
     FOR UPDATE;
    IF NOT FOUND OR NOT app.import_job_visible(v.target) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN v;
  END
  $$;

-- Open = not ended and younger than 24 h (older ones are expired, whatever the purge has done yet).
CREATE FUNCTION app._import_is_open(p_status text, p_created_at timestamptz) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT p_status NOT IN ('done', 'cancelled', 'expired') AND p_created_at >= now() - interval '24 hours' $$;

-- Counts by status of a job's lines.
CREATE FUNCTION app._import_counts(p_job uuid) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(jsonb_object_agg(s.status, s.n), '{}'::jsonb)
      FROM (SELECT r.status, count(*)::int AS n FROM public.import_job_rows r
             WHERE r.job_id = p_job AND r.status IS NOT NULL GROUP BY r.status) s
  $$;

-- The limits, shared by the pre-body check and the creation (caller holds the company lock).
CREATE FUNCTION app._import_limits(p_company uuid) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF (SELECT count(*) FROM public.import_jobs j
         WHERE j.company_id = p_company AND app._casablanca_day(j.created_at) = app._casablanca_day(now())) >= 20 THEN
      RAISE EXCEPTION 'quota_exceeded';
    END IF;
    IF (SELECT count(*) FROM public.import_jobs j
         WHERE j.company_id = p_company AND app._import_is_open(j.status, j.created_at)) >= 3 THEN
      RAISE EXCEPTION 'quota_exceeded';
    END IF;
  END
  $$;

-- Before a single body byte is read (POST /v1/imports): data.import, and the limits unless this id is
-- already the caller's job (an upload retry). Another person's or company's id -> invalid_event.
CREATE FUNCTION app.import_upload_check(p_job uuid, p_target text) RETURNS boolean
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
    PERFORM app._import_limits(v_company);
    RETURN true;
  END
  $$;

-- Creates the job (status uploaded). Same id again by the same person with the same file and target
-- -> the existing job (created = false), nothing counted twice; anything else on that id ->
-- invalid_event. Limits: quota_exceeded. Answers {id, created, staged}.
CREATE FUNCTION app.import_job_create(p_id uuid, p_target text, p_file_name text, p_sha256 text, p_format text,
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
    PERFORM app._import_limits(v_company);
    INSERT INTO public.import_jobs (id, company_id, target, file_name, sha256, format, sheet_name, encoding, headers, row_count,
                                    header_row, created_by)
    VALUES (p_id, v_company, p_target, btrim(p_file_name), p_sha256, p_format, p_sheet_name, p_encoding, p_headers, p_row_count,
            p_header_row, app.current_user_id());
    RETURN jsonb_build_object('id', p_id, 'created', true, 'staged', 0);
  END
  $$;

-- Appends parsed lines to an uploaded job: p_rows = [[cell, ...], ...] for lines p_first_line,
-- p_first_line + 1, ... Only while uploaded; never past row_count; a line twice -> invalid_event.
CREATE FUNCTION app.import_job_stage_rows(p_job uuid, p_first_line integer, p_rows jsonb) RETURNS integer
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
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) e WHERE jsonb_typeof(e) <> 'array' OR jsonb_array_length(e) > 60) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      INSERT INTO public.import_job_rows (company_id, job_id, line, cells)
      SELECT v.company_id, v.id, p_first_line + (e.n - 1)::int, e.c
        FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS e (c, n);
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'invalid_event';
    END;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
  END
  $$;

-- The mapping (field key -> column index or null) and the options. Same values as now -> nothing
-- changes; otherwise the results are cleared and the job goes (back) to mapped. Answers the new
-- mapping_hash. Ended / expired / importing -> invalid_transition.
CREATE FUNCTION app.import_job_set_mapping(p_job uuid, p_mapping jsonb, p_options jsonb) RETURNS text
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

-- Stops a job (its author, or the owner). Lines already imported stay. Cells deleted. Already
-- cancelled -> true again; done / expired -> invalid_transition.
CREATE FUNCTION app.import_job_cancel(p_job uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v public.import_jobs;
  BEGIN
    PERFORM app.require_permission('data.import');
    SELECT j.* INTO v FROM public.import_jobs j
     WHERE j.company_id = app.current_company_id() AND j.id = p_job
       AND (j.created_by = app.current_user_id() OR app.is_owner())
     FOR UPDATE;
    IF NOT FOUND OR NOT app.import_job_visible(v.target) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v.status = 'cancelled' THEN
      RETURN true;
    END IF;
    IF NOT app._import_is_open(v.status, v.created_at) THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    UPDATE public.import_job_rows r SET cells = NULL WHERE r.job_id = v.id;
    UPDATE public.import_jobs j SET status = 'cancelled', finished_at = now(), cells_purged_at = now(), updated_at = now()
     WHERE j.id = v.id;
    RETURN true;
  END
  $$;

-- What the API needs to drive a chunk: the author's job (not_found otherwise). No lock. The one
-- function that does NOT hide a pack job while the pack is off: the API reads the target here and
-- its gate answers pack_off for check / run / report (every other function: not_found).
CREATE FUNCTION app.import_job_head(p_job uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v public.import_jobs;
  BEGIN
    PERFORM app.require_permission('data.import');
    SELECT j.* INTO v FROM public.import_jobs j
     WHERE j.company_id = app.current_company_id() AND j.id = p_job AND j.created_by = app.current_user_id();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN jsonb_build_object(
      'id', v.id, 'target', v.target, 'status', CASE WHEN app._import_is_open(v.status, v.created_at) OR v.status IN ('done', 'cancelled')
                                                  THEN v.status ELSE 'expired' END,
      'headers', v.headers, 'mapping', v.mapping, 'options', v.options, 'mappingHash', v.mapping_hash,
      'rowCount', v.row_count, 'nextRow', v.next_row, 'counts', v.counts, 'fileIssues', v.file_issues, 'headerRow', v.header_row,
      'cellsPurged', v.cells_purged_at IS NOT NULL, 'fileName', v.file_name);
  END
  $$;

-- Every line's cells of the author's job ([{line, cells}]), for the whole-file checks.
CREATE FUNCTION app.import_job_cells(p_job uuid) RETURNS jsonb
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
    RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('line', r.line, 'cells', r.cells) ORDER BY r.line)
                       FROM public.import_job_rows r WHERE r.job_id = v.id), '[]'::jsonb);
  END
  $$;

-- Opens a chunk. Order: the (company, target) lock (import_busy) -> the author's job (not_found; the
-- target must be the job's) -> open (invalid_transition) -> the mapping_hash the caller saw (stale)
-- -> the phase's state rule. Answers {replay, status, nextRow, rowCount, counts, rows: [{line, cells}]}.
--   check: status mapped / checking / checked. from 0 = (re)start; from = next_row = go on; below =
--          replay. Nothing here is kept (the check's transaction is rolled back): import_chunk_save
--          records the outcome.
--   run:   status checked and from 0 -> importing (next_row 0); importing and from = next_row -> go on;
--          below next_row, or done -> replay.
--   above next_row -> stale.
CREATE FUNCTION app.import_chunk_begin(p_job uuid, p_target text, p_phase text, p_from integer, p_size integer, p_mapping_hash text)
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
                coalesce((SELECT jsonb_agg(jsonb_build_object('line', r.line, 'cells', r.cells) ORDER BY r.line)
                            FROM public.import_job_rows r
                           WHERE r.job_id = v.id AND r.line BETWEEN p_from + 2 AND p_from + p_size + 1), '[]'::jsonb) END);
  END
  $$;

-- Records a chunk's outcome. p_results = [{line, status, code?, params?, warnings?, info?, key?, targetId?}], lines
-- p_from + 2 .. p_from + n + 1 exactly, statuses of the phase (check: ok / warning / error; run:
-- created / updated / exists / already_imported / error). check: from 0 clears earlier results and
-- stores p_file_issues; from below next_row -> replay (nothing written); the last chunk -> checked.
-- run: needs importing and from = next_row (import_chunk_begin set it in this transaction).
-- Answers {replay, status, nextRow, rowCount, counts}.
CREATE FUNCTION app.import_chunk_save(p_job uuid, p_phase text, p_from integer, p_mapping_hash text,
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

-- The run's last chunk: importing with every line done -> done. The cells of the lines that made or
-- found their record are deleted now; refused / warned lines keep theirs (the refused-lines file)
-- until the 24 h purge.
CREATE FUNCTION app.import_job_finish(p_job uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v public.import_jobs;
  BEGIN
    PERFORM app.require_permission('data.import');
    v := app._import_my_job(p_job);
    IF v.status <> 'importing' OR v.next_row <> v.row_count THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    UPDATE public.import_job_rows r SET cells = NULL
     WHERE r.job_id = v.id AND r.status IN ('created', 'updated', 'exists', 'already_imported');
    UPDATE public.import_jobs j SET status = 'done', finished_at = now(), updated_at = now() WHERE j.id = v.id;
    RETURN jsonb_build_object('replay', false, 'status', 'done', 'nextRow', v.next_row, 'rowCount', v.row_count, 'counts', v.counts);
  END
  $$;

-- Records "this key of this file entity is that record" (source 'file'), inside the line's savepoint
-- right after its create op. The record must be in the company table of the entity (not_found).
-- Already recorded (by this or a racing import) -> false: the caller undoes the line (already_imported).
CREATE FUNCTION app.import_ref_claim(p_job uuid, p_entity text, p_key text, p_target_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v public.import_jobs;
    v_found boolean;
  BEGIN
    PERFORM app.require_permission('data.import');
    v_company := app.current_company_id();
    IF p_entity IS NULL OR p_entity NOT IN ('customer', 'supplier', 'product', 'customer_invoice', 'supplier_bill',
                                             'employee', 'stock_opening', 'price_rule', 'tender_lines')
       OR p_key IS NULL OR btrim(p_key) = '' OR length(p_key) > 200 OR p_target_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT j.* INTO v FROM public.import_jobs j
     WHERE j.company_id = v_company AND j.id = p_job AND j.created_by = app.current_user_id();
    IF NOT FOUND OR NOT app.import_job_visible(v.target) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT app._import_is_open(v.status, v.created_at) THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    v_found := CASE p_entity
      WHEN 'customer' THEN EXISTS (SELECT 1 FROM public.customers x WHERE x.company_id = v_company AND x.id = p_target_id)
      WHEN 'supplier' THEN EXISTS (SELECT 1 FROM public.suppliers x WHERE x.company_id = v_company AND x.id = p_target_id)
      WHEN 'product' THEN EXISTS (SELECT 1 FROM public.items x WHERE x.company_id = v_company AND x.id = p_target_id)
      WHEN 'customer_invoice' THEN EXISTS (SELECT 1 FROM public.invoices x
                                             WHERE x.company_id = v_company AND x.id = p_target_id AND x.kind = 'opening')
      WHEN 'supplier_bill' THEN EXISTS (SELECT 1 FROM public.supplier_invoices x
                                          WHERE x.company_id = v_company AND x.id = p_target_id AND x.kind = 'opening')
      WHEN 'employee' THEN EXISTS (SELECT 1 FROM public.employees x WHERE x.company_id = v_company AND x.id = p_target_id)
      WHEN 'stock_opening' THEN EXISTS (SELECT 1 FROM public.stock_movements x WHERE x.company_id = v_company AND x.id = p_target_id)
      WHEN 'price_rule' THEN EXISTS (SELECT 1 FROM public.price_list_rules x WHERE x.company_id = v_company AND x.id = p_target_id)
      ELSE EXISTS (SELECT 1 FROM public.tenders x WHERE x.company_id = v_company AND x.id = p_target_id)
    END;
    IF NOT v_found THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    BEGIN
      INSERT INTO public.import_refs (company_id, source, entity, external_ref, target_id, imported_by, job_id)
      VALUES (v_company, 'file', p_entity, p_key, p_target_id, app.current_user_id(), v.id);
    EXCEPTION WHEN unique_violation THEN
      RETURN false;
    END;
    RETURN true;
  END
  $$;

-- Which of these keys of a file entity are already recorded in the caller's company: [{key, targetId}].
CREATE FUNCTION app.import_refs_find(p_entity text, p_keys text[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('data.import');
    IF p_entity IS NULL OR p_keys IS NULL OR cardinality(p_keys) > 5000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('key', r.external_ref, 'targetId', r.target_id) ORDER BY r.external_ref)
                       FROM public.import_refs r
                      WHERE r.company_id = app.current_company_id() AND r.source = 'file' AND r.entity = p_entity
                        AND r.external_ref = ANY (p_keys)), '[]'::jsonb);
  END
  $$;

-- imports.targets: the caller's codes and the pack switch (data.import).
CREATE FUNCTION app.import_targets_context() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('data.import');
    RETURN jsonb_build_object('permissions', to_jsonb(app.my_permissions()), 'packOn', app.construction_pack_on());
  END
  $$;

-- Admin login only (erp_migrator, BYPASSRLS; npm run purge-imports, hourly): cells of cancelled /
-- expired jobs and of every job older than 24 h deleted (a done job keeps its refused lines' cells
-- until then), open jobs older than 24 h -> expired, jobs (and their lines) older than
-- p_keep_days (>= 30) deleted. Every company. Answers {cellsPurged, expired, deleted}.
CREATE FUNCTION app.import_purge(p_keep_days integer DEFAULT 90) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_cells bigint;
    v_expired bigint;
    v_deleted bigint;
  BEGIN
    IF p_keep_days IS NULL OR p_keep_days < 30 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.import_jobs j SET status = 'expired', finished_at = now(), updated_at = now()
     WHERE j.status NOT IN ('done', 'cancelled', 'expired') AND j.created_at < now() - interval '24 hours';
    GET DIAGNOSTICS v_expired = ROW_COUNT;
    UPDATE public.import_job_rows r SET cells = NULL
      FROM public.import_jobs j
     WHERE j.company_id = r.company_id AND j.id = r.job_id AND r.cells IS NOT NULL
       AND (j.status IN ('cancelled', 'expired') OR j.created_at < now() - interval '24 hours');
    UPDATE public.import_jobs j SET cells_purged_at = now()
     WHERE j.cells_purged_at IS NULL AND (j.status IN ('cancelled', 'expired') OR j.created_at < now() - interval '24 hours');
    GET DIAGNOSTICS v_cells = ROW_COUNT;
    DELETE FROM public.import_jobs j WHERE j.created_at < now() - make_interval(days => p_keep_days);
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    RETURN jsonb_build_object('cellsPurged', v_cells, 'expired', v_expired, 'deleted', v_deleted);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Owners and grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  -- private helpers: called only by the functions below (which run as app_owner)
  FOREACH f IN ARRAY ARRAY[
    'app._import_my_job(uuid)',
    'app._import_is_open(text,timestamptz)',
    'app._import_counts(uuid)',
    'app._import_limits(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    -- import_job_visible: the policies call it as app_user
    'app.import_pack_targets()',
    'app.import_job_visible(text)',
    'app.import_upload_check(uuid,text)',
    'app.import_job_create(uuid,text,text,text,text,text,text,jsonb,integer,integer)',
    'app.import_job_stage_rows(uuid,integer,jsonb)',
    'app.import_job_set_mapping(uuid,jsonb,jsonb)',
    'app.import_job_cancel(uuid)',
    'app.import_job_head(uuid)',
    'app.import_job_cells(uuid)',
    'app.import_chunk_begin(uuid,text,text,integer,integer,text)',
    'app.import_chunk_save(uuid,text,integer,text,jsonb,jsonb)',
    'app.import_job_finish(uuid)',
    'app.import_ref_claim(uuid,text,text,uuid)',
    'app.import_refs_find(text,text[])',
    'app.import_targets_context()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END $$;

ALTER FUNCTION app.import_purge(integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.import_purge(integer) FROM PUBLIC;

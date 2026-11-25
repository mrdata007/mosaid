-- Only amounts verified against the stored opening invoice/bill in its savepoint are kept here.
ALTER TABLE public.import_job_rows ADD COLUMN amount_centimes bigint CHECK (amount_centimes > 0);

-- The verified amount is staged data and expires with the source cells.
CREATE FUNCTION app.import_clear_staged_amount() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $$
  BEGIN
    NEW.amount_centimes := NULL;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.import_clear_staged_amount() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.import_clear_staged_amount() FROM PUBLIC;
CREATE TRIGGER import_clear_staged_amount BEFORE UPDATE OF cells ON public.import_job_rows
  FOR EACH ROW WHEN (NEW.cells IS NULL AND OLD.amount_centimes IS NOT NULL)
  EXECUTE FUNCTION app.import_clear_staged_amount();

-- Invoker rights: row visibility is identical to imports.rows. Used on completion and on reload.
CREATE FUNCTION app.import_result_summary(p_job uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY INVOKER SET search_path = app, public, pg_temp AS $$
    WITH groups AS (
      SELECT status, code, count(*) AS n, count(amount_centimes) AS verified, sum(amount_centimes) AS amount
        FROM public.import_job_rows WHERE job_id = p_job GROUP BY status, code
    ), totals AS (
      SELECT *, status IN ('ok', 'warning', 'created', 'updated') AND
                  coalesce(code, '') NOT IN ('blank_line','footer_skipped','exists','already_imported') AS eligible
        FROM groups
    )
    SELECT jsonb_build_object('check', coalesce((SELECT jsonb_object_agg(t.code, t.n) FROM
                (SELECT code, sum(n) AS n FROM groups WHERE status IN ('ok','warning')
                  AND code IN ('blank_line','footer_skipped','exists','already_imported') GROUP BY code) t), '{}'::jsonb),
              'runSkipped', coalesce(sum(n) FILTER (WHERE status = 'error' AND code IN ('blank_line','footer_skipped')), 0),
              'eligibleTotalCentimes', CASE WHEN coalesce(sum(n - verified) FILTER (WHERE eligible), 0) = 0
                   AND coalesce(sum(amount) FILTER (WHERE eligible), 0) <= 9007199254740991
                   THEN coalesce(sum(amount) FILTER (WHERE eligible), 0) END)
      FROM totals
  $$;
ALTER FUNCTION app.import_result_summary(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.import_result_summary(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.import_result_summary(uuid) TO app_user;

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
       OR (p_file_issues IS NOT NULL AND (jsonb_typeof(p_file_issues) <> 'array' OR octet_length(p_file_issues::text) > 8388608)) THEN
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
        RETURN jsonb_build_object('replay', true, 'status', v.status, 'nextRow', v.next_row, 'rowCount', v.row_count, 'counts', v.counts)
               || CASE WHEN v.status = 'checked' THEN jsonb_build_object('summary', app.import_result_summary(v.id)) ELSE '{}'::jsonb END;
      END IF;
      IF p_from > 0 AND (v.status = 'mapped' OR p_from > v.next_row) THEN
        RAISE EXCEPTION 'stale';
      END IF;
      IF p_from = 0 THEN
        UPDATE public.import_job_rows r SET amount_centimes = NULL, row_key = NULL, status = NULL, code = NULL, params = NULL, warnings = NULL, info = NULL, target_id = NULL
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
       SET status = x ->> 'status', code = x ->> 'code', amount_centimes = (x ->> 'amountCentimes')::bigint,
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
    RETURN jsonb_build_object('replay', false, 'status', v_status, 'nextRow', v_next, 'rowCount', v.row_count, 'counts', v_counts)
           || CASE WHEN v_next = v.row_count THEN jsonb_build_object('summary', app.import_result_summary(v.id)) ELSE '{}'::jsonb END;
  END
  $$;

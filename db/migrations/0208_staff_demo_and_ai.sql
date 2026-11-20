-- 0208: Mosaid staff back office — demo requests (list, status, CSV export) and AI usage per company.
-- Plan: docs/superpowers/plans/2026-11-20-admin-dashboard.md §3 D1-bis / D3 / D6, §4 0208, slice A6
-- (REVIEW STOP: personal data of prospects, CSV export, AI numbers).
--
-- 1. public.demo_requests (0190) gets a follow-up status: status new | contacted | converted |
--    rejected (default new: every existing row and every new public request), status_at, status_by
--    (staff id), status_note (<= 300 characters: the reason of the last change, cut), company_id (set
--    when converted: slice A8; only allowed on a converted row). No column is removed or changed.
--    NO EXISTING FUNCTION IS RESTATED: auth.submit_demo_request (0191, the public form) inserts
--    without the new columns (defaults apply), app.admin_list_demo_requests (0191, the CLI) and
--    app.purge_demo_requests (0192, the 12-month purge) read / delete by created_at only. The table's
--    RLS stays forced with its one policy TO app_owner; no privilege is granted on it.
-- 2. Functions for app_staff (each starts with staff._require: session, idle, role):
--      demo_list(token, status, since, page)          lecture   one page of 50, newest first
--      demo_counts(token)                             lecture   how many per status (the Health page
--                                                              shows 'new'; staff.health (0206) is NOT
--                                                              restated)
--      demo_set_status_once(token, event, id, status, reason)
--                                                     exploitation  _event_begin -> change -> _audit
--                                                              (before / after = the status only, never
--                                                              a name, an e-mail or an ICE) -> _event_done
--      demo_export_once(token, event, since, reason)  admin     returns the rows of
--                                                              app.admin_list_demo_requests (the CLI's
--                                                              columns, for toCsv); the journal row and
--                                                              admin_events hold the COUNT and the since
--                                                              day only, never a person. Replay (same
--                                                              event + content): the first export's rows
--                                                              again (received up to its time, at most
--                                                              its count), no second journal row.
--      ai_usage_by_company(token, month)              lecture   per company: calls, ok / failed, tokens,
--                                                              cost micro-USD, current limit, % used
--      ai_usage_company(token, company, month)        lecture   one company: per task + model, per day
--                                                              (+ task + model). Neither ever returns
--                                                              ai_usage.proposal_id nor user_id.
--    month: 'YYYY-MM' (Casablanca calendar month), NULL = this month; anything else -> invalid_input.
--    ai_usage / ai_budgets / ai_doc_switches / companies: RLS not forced (read by the owner app_owner as
--    0206 / 0207 do). demo_requests: forced, policy TO app_owner (the definer owner) as 0191 / 0192.

-- ---------------------------------------------------------------------------------------------
-- 1. demo_requests: follow-up status
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.demo_requests
  ADD COLUMN status      text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'converted', 'rejected')),
  ADD COLUMN status_at   timestamptz,
  ADD COLUMN status_by   uuid REFERENCES staff.staff_users (id),
  ADD COLUMN status_note text CHECK (status_note IS NULL OR length(status_note) <= 300),
  ADD COLUMN company_id  uuid REFERENCES public.companies (id),
  ADD CONSTRAINT demo_requests_company_converted CHECK (company_id IS NULL OR status = 'converted');

CREATE INDEX demo_requests_status_idx ON public.demo_requests (status, created_at DESC);

-- ---------------------------------------------------------------------------------------------
-- 2. Internal helper (no EXECUTE for anyone but its owner)
-- ---------------------------------------------------------------------------------------------

-- 'YYYY-MM' (NULL = this month in Casablanca) -> [start, end) of that calendar month in Casablanca.
CREATE FUNCTION staff._month_bounds(p_month text, OUT month_start timestamptz, OUT month_end timestamptz, OUT month text)
  LANGUAGE plpgsql STABLE
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    d date;
  BEGIN
    IF p_month IS NULL THEN
      d := date_trunc('month', now() AT TIME ZONE 'Africa/Casablanca')::date;
    ELSIF p_month ~ '^2[0-9]{3}-(0[1-9]|1[0-2])$' THEN
      d := (p_month || '-01')::date;
    ELSE
      RAISE EXCEPTION 'invalid_input';
    END IF;
    month_start := d::timestamp AT TIME ZONE 'Africa/Casablanca';
    month_end := (d + interval '1 month')::timestamp AT TIME ZONE 'Africa/Casablanca';
    month := to_char(d, 'YYYY-MM');
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Demo requests (EXECUTE: app_staff)
-- ---------------------------------------------------------------------------------------------

-- status: one of the four or NULL; since: a Casablanca day or NULL; 50 per page, newest first.
CREATE FUNCTION staff.demo_list(p_token_hash text, p_status text, p_since date, p_page integer)
  RETURNS TABLE (id uuid, created_at timestamptz, first_name text, last_name text, email text, company_size text,
                 company_name text, ice text, job_role text, heard_from text, status text, status_at timestamptz,
                 status_by_name text, status_note text, company_id uuid, total bigint)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    pg integer := coalesce(p_page, 1);
  BEGIN
    IF pg < 1 OR pg > 10000 OR (p_status IS NOT NULL AND p_status NOT IN ('new', 'contacted', 'converted', 'rejected')) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      SELECT d.id, d.created_at, d.first_name, d.last_name, d.email, d.company_size, d.company_name, d.ice, d.job_role,
             d.heard_from, d.status, d.status_at, u.display_name, d.status_note, d.company_id, count(*) OVER ()
        FROM public.demo_requests d
        LEFT JOIN staff.staff_users u ON u.id = d.status_by
       WHERE (p_status IS NULL OR d.status = p_status)
         AND (p_since IS NULL OR d.created_at >= p_since::timestamp AT TIME ZONE 'Africa/Casablanca')
       ORDER BY d.created_at DESC, d.id
       LIMIT 50 OFFSET (pg - 1) * 50;
  END
  $$;

-- { new, contacted, converted, rejected } counts (the Health page shows 'new').
CREATE FUNCTION staff.demo_counts(p_token_hash text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
  BEGIN
    RETURN (SELECT jsonb_object_agg(k.s, coalesce(c.n, 0))
              FROM (VALUES ('new'), ('contacted'), ('converted'), ('rejected')) k(s)
              LEFT JOIN (SELECT d.status, count(*)::int AS n FROM public.demo_requests d GROUP BY d.status) c ON c.status = k.s);
  END
  $$;

-- A converted row linked to a company (A8) keeps 'converted' (invalid_input otherwise). The note is the
-- reason cut to 300 characters (as the plan note of set_plan_once). Journal: the status only.
CREATE FUNCTION staff.demo_set_status_once(p_token_hash text, p_event uuid, p_request uuid, p_status text, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
    h text := staff._sha256(jsonb_build_object('request', p_request, 'status', p_status, 'reason', p_reason)::text);
    r jsonb;
    was text;
    linked uuid;
    v_at timestamptz := now();
  BEGIN
    r := staff._event_begin(p_event, 'demo_set_status', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_request IS NULL OR p_status IS NULL OR p_status NOT IN ('new', 'contacted', 'converted', 'rejected') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT d.status, d.company_id INTO was, linked FROM public.demo_requests d WHERE d.id = p_request FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF linked IS NOT NULL AND p_status <> 'converted' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE public.demo_requests d
       SET status = p_status, status_at = v_at, status_by = v, status_note = left(coalesce(staff._clean_reason(p_reason), ''), 300)
     WHERE d.id = p_request;
    PERFORM staff._audit('staff', v, 'demo.set_status', NULL, p_request::text, p_reason,
                         jsonb_build_object('status', was), jsonb_build_object('status', p_status), p_event);
    r := jsonb_build_object('id', p_request, 'status', p_status, 'statusAt', v_at);
    RETURN staff._event_done(p_event, 'demo_set_status', h, v, r);
  END
  $$;

-- The CSV export (admin). since: a Casablanca day or NULL (all). The rows are the CLI's (0191) columns.
CREATE FUNCTION staff.demo_export_once(p_token_hash text, p_event uuid, p_since date, p_reason text)
  RETURNS TABLE (created_at timestamptz, first_name text, last_name text, email text, company_size text,
                 company_name text, ice text, job_role text, heard_from text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    h text := staff._sha256(jsonb_build_object('since', p_since, 'reason', p_reason)::text);
    r jsonb;
    n integer;
    upto timestamptz;
    cap integer;
  BEGIN
    r := staff._event_begin(p_event, 'demo_export', h, v);
    -- QA STOP 3 S3-2: a replay returns what the first export returned (rows received up to its time, at most its
    -- count, fewer once purged), never a request received since: otherwise one journal row would cover any
    -- number of later reads of new prospects.
    IF r IS NULL THEN
      upto := now();
    ELSE
      upto := (r ->> 'upto')::timestamptz;
      cap := (r ->> 'count')::integer;
      IF upto IS NULL OR cap IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    RETURN QUERY
      SELECT l.* FROM app.admin_list_demo_requests(CASE WHEN p_since IS NULL THEN NULL ELSE p_since::timestamp AT TIME ZONE 'Africa/Casablanca' END) l
       WHERE l.created_at <= upto
       ORDER BY l.created_at DESC
       LIMIT cap;
    GET DIAGNOSTICS n = ROW_COUNT;
    IF r IS NULL THEN
      -- the count, the day and the cut-off time only: never a name, an e-mail, an ICE
      PERFORM staff._audit('staff', v, 'demo.export', NULL, NULL, p_reason, NULL,
                           jsonb_build_object('count', n, 'since', p_since), p_event);
      PERFORM staff._event_done(p_event, 'demo_export', h, v, jsonb_build_object('count', n, 'since', p_since, 'upto', upto));
    END IF;
    RETURN;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. AI usage (EXECUTE: app_staff; role lecture). Never proposal_id, never user_id.
-- ---------------------------------------------------------------------------------------------

-- Every company with a call in the month or a document type switched on. limit = the budget in force
-- now (app._ai_limit: no history of limits); pct_used = cost / limit x 100 (1 decimal), NULL if limit 0.
CREATE FUNCTION staff.ai_usage_by_company(p_token_hash text, p_month text)
  RETURNS TABLE (month text, company_id uuid, company_name text, calls integer, ok_calls integer, failed_calls integer,
                 input_tokens bigint, output_tokens bigint, cache_write_tokens bigint, cache_read_tokens bigint,
                 cost_micro_usd bigint, limit_micro_usd bigint, pct_used numeric)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    b record;
  BEGIN
    SELECT * INTO b FROM staff._month_bounds(p_month);
    RETURN QUERY
      WITH u AS (
        SELECT x.company_id, count(*)::int AS calls, count(*) FILTER (WHERE x.outcome = 'ok')::int AS ok_calls,
               count(*) FILTER (WHERE x.outcome <> 'ok')::int AS failed_calls,
               sum(x.input_tokens)::bigint AS input_tokens, sum(x.output_tokens)::bigint AS output_tokens,
               sum(x.cache_write_tokens)::bigint AS cache_write_tokens, sum(x.cache_read_tokens)::bigint AS cache_read_tokens,
               sum(x.cost_micro_usd)::bigint AS cost
          FROM public.ai_usage x
         WHERE x.created_at >= b.month_start AND x.created_at < b.month_end
         GROUP BY x.company_id
      ), ids AS (
        SELECT u.company_id FROM u
        UNION
        SELECT s.company_id FROM public.ai_doc_switches s WHERE s.enabled
      )
      SELECT b.month, c.id, c.name, coalesce(u.calls, 0), coalesce(u.ok_calls, 0), coalesce(u.failed_calls, 0),
             coalesce(u.input_tokens, 0), coalesce(u.output_tokens, 0), coalesce(u.cache_write_tokens, 0), coalesce(u.cache_read_tokens, 0),
             coalesce(u.cost, 0), app._ai_limit(c.id),
             CASE WHEN app._ai_limit(c.id) > 0 THEN round(coalesce(u.cost, 0) * 100.0 / app._ai_limit(c.id), 1) END
        FROM ids
        JOIN public.companies c ON c.id = ids.company_id
        LEFT JOIN u ON u.company_id = c.id
       ORDER BY coalesce(u.cost, 0) DESC, c.name, c.id
       LIMIT 1000;
  END
  $$;

-- One company: totals, per task + model, per day + task + model. Unknown company -> not_found.
CREATE FUNCTION staff.ai_usage_company(p_token_hash text, p_company uuid, p_month text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    b record;
    c public.companies;
  BEGIN
    SELECT * INTO b FROM staff._month_bounds(p_month);
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN jsonb_build_object(
      'month', b.month,
      'companyId', c.id,
      'companyName', c.name,
      'limitMicroUsd', app._ai_limit(c.id),
      'costMicroUsd', (SELECT coalesce(sum(x.cost_micro_usd), 0)::bigint FROM public.ai_usage x
                        WHERE x.company_id = c.id AND x.created_at >= b.month_start AND x.created_at < b.month_end),
      'byTaskModel', coalesce((
        SELECT jsonb_agg(jsonb_build_object('task', g.task, 'model', g.model, 'calls', g.calls, 'okCalls', g.ok_calls,
                                            'failedCalls', g.failed_calls, 'inputTokens', g.inp, 'outputTokens', g.outp,
                                            'cacheWriteTokens', g.cw, 'cacheReadTokens', g.cr, 'costMicroUsd', g.cost)
                         ORDER BY g.cost DESC, g.task, g.model)
          FROM (SELECT x.task, x.model, count(*)::int AS calls, count(*) FILTER (WHERE x.outcome = 'ok')::int AS ok_calls,
                       count(*) FILTER (WHERE x.outcome <> 'ok')::int AS failed_calls, sum(x.input_tokens)::bigint AS inp,
                       sum(x.output_tokens)::bigint AS outp, sum(x.cache_write_tokens)::bigint AS cw,
                       sum(x.cache_read_tokens)::bigint AS cr, sum(x.cost_micro_usd)::bigint AS cost
                  FROM public.ai_usage x
                 WHERE x.company_id = c.id AND x.created_at >= b.month_start AND x.created_at < b.month_end
                 GROUP BY x.task, x.model) g), '[]'::jsonb),
      'byDay', coalesce((
        SELECT jsonb_agg(jsonb_build_object('day', g.day, 'task', g.task, 'model', g.model, 'calls', g.calls, 'okCalls', g.ok_calls,
                                            'failedCalls', g.failed_calls, 'inputTokens', g.inp, 'outputTokens', g.outp,
                                            'costMicroUsd', g.cost)
                         ORDER BY g.day DESC, g.task, g.model)
          FROM (SELECT to_char(x.created_at AT TIME ZONE 'Africa/Casablanca', 'YYYY-MM-DD') AS day, x.task, x.model,
                       count(*)::int AS calls, count(*) FILTER (WHERE x.outcome = 'ok')::int AS ok_calls,
                       count(*) FILTER (WHERE x.outcome <> 'ok')::int AS failed_calls, sum(x.input_tokens)::bigint AS inp,
                       sum(x.output_tokens)::bigint AS outp, sum(x.cost_micro_usd)::bigint AS cost
                  FROM public.ai_usage x
                 WHERE x.company_id = c.id AND x.created_at >= b.month_start AND x.created_at < b.month_end
                 GROUP BY 1, x.task, x.model) g), '[]'::jsonb)
    );
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Owners and grants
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

GRANT EXECUTE ON FUNCTION staff.demo_list(text, text, date, integer) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.demo_counts(text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.demo_set_status_once(text, uuid, uuid, text, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.demo_export_once(text, uuid, date, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.ai_usage_by_company(text, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.ai_usage_company(text, uuid, text) TO app_staff;

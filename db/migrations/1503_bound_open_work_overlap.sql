-- BE-04. Bound an open start's contribution to other runs to the first 12 hours
-- of device time. Include the expiry among the slice boundaries, so a shift
-- spanning the cutoff is split only up to that instant. The real end stays NULL
-- for payroll and closure. Preserve accepted long intervals and the as-of filter.
CREATE OR REPLACE FUNCTION app._interval_minutes(p_company_id uuid)
  RETURNS TABLE (start_id uuid, run_id uuid, step_id uuid, employee_id uuid, minutes numeric, hourly_cost_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH iv AS (
      SELECT i.*, coalesce(i.ended_at, i.started_at + interval '12 hours') AS covered_until
        FROM app._step_intervals(p_company_id) i
        JOIN public.step_events e ON e.company_id = p_company_id AND e.id = i.start_id
       WHERE i.ended_at > i.started_at
          OR (i.ended_at IS NULL AND NOT coalesce(e.check_reason IN ('past_event', 'long_interval') AND e.decision IS NULL, false))
    ),
    pts AS (
      SELECT iv.employee_id, iv.started_at AS t FROM iv
      UNION
      SELECT iv.employee_id, iv.covered_until FROM iv
    ),
    slices AS (
      SELECT pts.employee_id, pts.t AS a, lead(pts.t) OVER (PARTITION BY pts.employee_id ORDER BY pts.t) AS b
        FROM pts
    ),
    cover AS (
      SELECT s.employee_id, s.a, s.b, count(*) AS n
        FROM slices s
        JOIN iv ON iv.employee_id = s.employee_id AND iv.started_at <= s.a AND iv.covered_until >= s.b
       WHERE s.b IS NOT NULL
       GROUP BY s.employee_id, s.a, s.b
    )
    SELECT iv.start_id, iv.run_id, iv.step_id, iv.employee_id,
           sum(extract(epoch FROM (c.b - c.a)) / 60 / c.n) AS minutes,
           iv.hourly_cost_centimes
      FROM iv
      JOIN cover c ON c.employee_id = iv.employee_id AND iv.started_at <= c.a AND iv.ended_at >= c.b
     GROUP BY iv.start_id, iv.run_id, iv.step_id, iv.employee_id, iv.hourly_cost_centimes
  $$;

CREATE OR REPLACE FUNCTION app._production_day_labour(p_company uuid, p_runs uuid[], p_as_of timestamptz DEFAULT 'infinity')
  RETURNS TABLE (run_id uuid, step_id uuid, employee_id uuid, work_date date, cost_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH workers AS (
      SELECT DISTINCT e.employee_id FROM public.step_events e
       WHERE e.company_id = p_company AND e.run_id = ANY (p_runs)
    ), visible_events AS (
      SELECT e.id, e.run_id, e.step_id, e.employee_id, e.kind, e.device_at, e.server_at,
             e.hourly_cost_centimes, e.check_reason,
             CASE WHEN e.decided_at <= p_as_of THEN e.decision END AS decision
        FROM public.step_events e JOIN workers w ON w.employee_id = e.employee_id
       WHERE e.company_id = p_company AND e.server_at <= p_as_of
    ), ev AS (
      SELECT e.*,
             coalesce(e.check_reason IN ('past_event', 'long_interval') AND e.decision IS NULL, false) AS waiting,
             lead(e.kind) OVER w AS next_kind,
             lead(e.device_at) OVER w AS next_at,
             lead(coalesce(e.check_reason IN ('past_event', 'long_interval') AND e.decision IS NULL, false)) OVER w AS next_waiting,
             lead(coalesce(e.decision = 'accepted', false)) OVER w AS next_accepted
        FROM visible_events e
       WHERE app._step_in_sequence(e.check_reason, e.decision)
      WINDOW w AS (PARTITION BY e.run_id, e.step_id, e.employee_id ORDER BY e.device_at, e.server_at, e.id)
    ), iv AS (
      SELECT ev.id, ev.run_id, ev.step_id, ev.employee_id, ev.hourly_cost_centimes,
             ev.device_at AS started_at, ev.next_at AS ended_at,
             coalesce(ev.next_at, ev.device_at + interval '12 hours') AS covered_until
        FROM ev
       WHERE ev.kind = 'start'
         AND ((ev.next_kind IS NULL AND NOT ev.waiting) OR
              (ev.next_kind IN ('finish', 'auto_pause') AND ev.next_at > ev.device_at
         AND NOT (ev.waiting OR ev.next_waiting
                  OR (ev.next_at - ev.device_at > interval '12 hours' AND NOT ev.next_accepted))))
    ), points AS (
      SELECT iv.employee_id, iv.started_at AS at FROM iv
      UNION
      SELECT iv.employee_id, iv.covered_until FROM iv
    ), slices AS (
      SELECT p.employee_id, p.at AS starts, lead(p.at) OVER (PARTITION BY p.employee_id ORDER BY p.at) AS ends
        FROM points p
    ), cover AS (
      SELECT s.employee_id, s.starts, s.ends, count(*) AS overlapping
        FROM slices s
        JOIN iv ON iv.employee_id = s.employee_id AND iv.started_at <= s.starts AND iv.covered_until >= s.ends
       WHERE s.ends IS NOT NULL
       GROUP BY s.employee_id, s.starts, s.ends
    ), counted AS (
      SELECT iv.id, iv.run_id, iv.step_id, iv.employee_id, iv.hourly_cost_centimes, c.starts, c.ends, c.overlapping,
             extract(epoch FROM c.ends - c.starts) / 60 / c.overlapping AS minutes
        FROM iv
        JOIN cover c ON c.employee_id = iv.employee_id AND iv.started_at <= c.starts AND iv.ended_at >= c.ends
       WHERE iv.run_id = ANY (p_runs)
    ), interval_totals AS (
      SELECT c.id, round(sum(c.minutes) * c.hourly_cost_centimes / 60)::bigint AS cents
        FROM counted c GROUP BY c.id, c.hourly_cost_centimes
    ), days AS (
      SELECT c.id, c.run_id, c.step_id, c.employee_id, c.hourly_cost_centimes, d.day::date AS work_date,
             sum(extract(epoch FROM
                   least(c.ends, (d.day + interval '1 day') AT TIME ZONE 'Africa/Casablanca')
                   - greatest(c.starts, d.day AT TIME ZONE 'Africa/Casablanca')) / 60 / c.overlapping) AS minutes
        FROM counted c
       CROSS JOIN LATERAL generate_series(
         date_trunc('day', c.starts AT TIME ZONE 'Africa/Casablanca'),
         date_trunc('day', (c.ends - interval '1 microsecond') AT TIME ZONE 'Africa/Casablanca'),
         interval '1 day'
       ) d(day)
       GROUP BY c.id, c.run_id, c.step_id, c.employee_id, c.hourly_cost_centimes, d.day
    ), cumulative AS (
      SELECT d.*, CASE WHEN d.work_date = max(d.work_date) OVER (PARTITION BY d.id) THEN t.cents
                       ELSE round(sum(d.minutes) OVER (PARTITION BY d.id ORDER BY d.work_date)
                                  * d.hourly_cost_centimes / 60)::bigint END AS cents
        FROM days d JOIN interval_totals t ON t.id = d.id
    ), daily AS (
      SELECT c.run_id, c.step_id, c.employee_id, c.work_date,
             c.cents - lag(c.cents, 1, 0::bigint) OVER (PARTITION BY c.id ORDER BY c.work_date) AS cents
        FROM cumulative c
    )
    SELECT d.run_id, d.step_id, d.employee_id, d.work_date, sum(d.cents)::bigint
      FROM daily d GROUP BY d.run_id, d.step_id, d.employee_id, d.work_date
  $$;

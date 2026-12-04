-- The project-cost reader needs only the dated day rate, not payroll terms.
-- Include non-day terms as NULL boundaries so a newer monthly term ends the old day rate.
CREATE TABLE app.project_attendance_pay_rates (
  company_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  valid_from date NOT NULL,
  day_rate_centimes bigint CHECK (day_rate_centimes BETWEEN 1 AND 10000000),
  PRIMARY KEY (company_id, employee_id, valid_from),
  FOREIGN KEY (company_id, employee_id) REFERENCES public.employees (company_id, id) ON DELETE CASCADE
);
ALTER TABLE app.project_attendance_pay_rates OWNER TO app_owner;
ALTER TABLE app.project_attendance_pay_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.project_attendance_pay_rates FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.project_attendance_pay_rates FROM PUBLIC, app_user;
CREATE POLICY project_attendance_pay_rates_company ON app.project_attendance_pay_rates FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND NOT (SELECT app._payroll_ai_channel())
         AND ((SELECT app.has_permission('costs.view')) OR (SELECT app.has_permission('payroll.prepare'))))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND NOT (SELECT app._payroll_ai_channel())
              AND (SELECT app.has_permission('payroll.prepare')));

INSERT INTO app.project_attendance_pay_rates (company_id, employee_id, valid_from, day_rate_centimes)
SELECT company_id, employee_id, valid_from, day_rate_centimes FROM public.employee_pay_terms;

CREATE FUNCTION app.tg_project_attendance_pay_rate() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    INSERT INTO app.project_attendance_pay_rates AS r (company_id, employee_id, valid_from, day_rate_centimes)
    VALUES (NEW.company_id, NEW.employee_id, NEW.valid_from, NEW.day_rate_centimes)
    ON CONFLICT (company_id, employee_id, valid_from) DO UPDATE SET day_rate_centimes = EXCLUDED.day_rate_centimes
      WHERE r.day_rate_centimes IS DISTINCT FROM EXCLUDED.day_rate_centimes;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_project_attendance_pay_rate() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_project_attendance_pay_rate() FROM PUBLIC, app_user;
CREATE TRIGGER project_attendance_pay_rate AFTER INSERT OR UPDATE OF day_rate_centimes ON public.employee_pay_terms
  FOR EACH ROW EXECUTE FUNCTION app.tg_project_attendance_pay_rate();

-- Freeze the known employee card rate before any later month changes it.
CREATE TABLE app.project_attendance_card_rates (
  company_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  valid_from date NOT NULL,
  day_rate_centimes bigint CHECK (day_rate_centimes BETWEEN 0 AND 10000000),
  PRIMARY KEY (company_id, employee_id, valid_from),
  FOREIGN KEY (company_id, employee_id) REFERENCES public.employees (company_id, id) ON DELETE CASCADE
);
ALTER TABLE app.project_attendance_card_rates OWNER TO app_owner;
ALTER TABLE app.project_attendance_card_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.project_attendance_card_rates FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.project_attendance_card_rates FROM PUBLIC, app_user;
CREATE POLICY project_attendance_card_rates_company ON app.project_attendance_card_rates FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND NOT (SELECT app._payroll_ai_channel())
         AND ((SELECT app.has_permission('costs.view')) OR (SELECT app.has_permission('employees.edit'))
              OR (SELECT app.has_permission('payroll.prepare'))
              OR (day_rate_centimes IS NULL AND (SELECT app.has_permission('timesheets.log')))))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND NOT (SELECT app._payroll_ai_channel())
              AND ((SELECT app.has_permission('employees.edit')) OR (SELECT app.has_permission('payroll.prepare'))
                   OR (day_rate_centimes IS NULL AND (SELECT app.has_permission('timesheets.log')))));

INSERT INTO app.project_attendance_card_rates (company_id, employee_id, valid_from, day_rate_centimes)
SELECT company_id, id, DATE '2000-01-01', day_rate_centimes FROM public.employees;

CREATE FUNCTION app._record_attendance_card_rate(p_company uuid, p_employee uuid, p_rate bigint) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
    INSERT INTO app.project_attendance_card_rates (company_id, employee_id, valid_from, day_rate_centimes)
    VALUES (p_company, p_employee, date_trunc('month', now() AT TIME ZONE 'Africa/Casablanca')::date, p_rate)
    ON CONFLICT (company_id, employee_id, valid_from) DO UPDATE SET day_rate_centimes = EXCLUDED.day_rate_centimes
  $$;
ALTER FUNCTION app._record_attendance_card_rate(uuid, uuid, bigint) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._record_attendance_card_rate(uuid, uuid, bigint) FROM PUBLIC, app_user;

-- The older, column-restricted direct INSERT still uses app_user. Record that row as app_owner
-- under the same forced tenant policy as the employee RPCs. app_user cannot supply a day rate.
CREATE FUNCTION app.tg_project_attendance_card_rate_direct() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._record_attendance_card_rate(NEW.company_id, NEW.id, NEW.day_rate_centimes);
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_project_attendance_card_rate_direct() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_project_attendance_card_rate_direct() FROM PUBLIC, app_user;
CREATE TRIGGER project_attendance_card_rate_direct AFTER INSERT ON public.employees
  FOR EACH ROW WHEN (current_user = 'app_user')
  EXECUTE FUNCTION app.tg_project_attendance_card_rate_direct();

-- Keep RPC writes as app_owner and privileged migrator imports under the invoking login.
CREATE FUNCTION app.tg_project_attendance_card_rate() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'UPDATE' AND NEW.day_rate_centimes IS NOT DISTINCT FROM OLD.day_rate_centimes THEN
      RETURN NEW;
    END IF;
    PERFORM app._record_attendance_card_rate(NEW.company_id, NEW.id, NEW.day_rate_centimes);
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_project_attendance_card_rate() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_project_attendance_card_rate() FROM PUBLIC, app_user;
CREATE TRIGGER project_attendance_card_rate AFTER INSERT OR UPDATE OF day_rate_centimes ON public.employees
  FOR EACH ROW WHEN (current_user <> 'app_user')
  EXECUTE FUNCTION app.tg_project_attendance_card_rate();

-- Private input to the project totals. A net absence or an unpriced day does not replace a work log.
CREATE FUNCTION app._project_attendance_days(p_company uuid, p_project uuid)
  RETURNS TABLE (employee_id uuid, work_date date, cost_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH days AS (
      SELECT d.employee_id, d.work_date,
             sum(CASE WHEN d.entry = 'reversal' THEN -1 ELSE 1 END
               * CASE d.state WHEN 'present' THEN 2 ELSE 1 END) AS halves
        FROM public.attendance_sheets s
        JOIN public.attendance_days d ON d.company_id = s.company_id AND d.sheet_id = s.id
       WHERE s.company_id = p_company AND s.project_id = p_project AND s.status = 'valide'
         AND NOT app._payroll_ai_channel() AND app.can_see_site(p_project)
         AND d.employee_id IS NOT NULL AND d.state IN ('present', 'demi')
       GROUP BY d.employee_id, d.work_date
    ), priced AS (
      SELECT d.*,
             coalesce(r.day_rate_centimes, CASE WHEN d.work_date < first_card.valid_from THEN first_card.day_rate_centimes
                                               ELSE card.day_rate_centimes END) AS rate
        FROM days d
        LEFT JOIN LATERAL (
          SELECT r.day_rate_centimes FROM app.project_attendance_pay_rates r
           WHERE r.company_id = p_company AND r.employee_id = d.employee_id AND r.valid_from <= d.work_date
           ORDER BY r.valid_from DESC LIMIT 1
        ) r ON true
        LEFT JOIN LATERAL (
          SELECT c.valid_from, c.day_rate_centimes FROM app.project_attendance_card_rates c
           WHERE c.company_id = p_company AND c.employee_id = d.employee_id AND c.day_rate_centimes > 0
           ORDER BY c.valid_from LIMIT 1
        ) first_card ON r.day_rate_centimes IS NULL
        LEFT JOIN LATERAL (
          SELECT c.day_rate_centimes FROM app.project_attendance_card_rates c
           WHERE c.company_id = p_company AND c.employee_id = d.employee_id AND c.valid_from <= d.work_date
           ORDER BY c.valid_from DESC LIMIT 1
        ) card ON r.day_rate_centimes IS NULL AND d.work_date >= first_card.valid_from
       WHERE d.halves > 0
    )
    SELECT employee_id, work_date, round(rate * halves::numeric / 2)::bigint
      FROM priced WHERE rate > 0
  $$;
ALTER FUNCTION app._project_attendance_days(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._project_attendance_days(uuid, uuid) FROM PUBLIC, app_user;

-- Per-day costs from the interval rules in 0011:63 and overlap rules in 0007:319.
-- A historical cutoff is for legacy allocation weights only: the closed total stays authoritative.
CREATE FUNCTION app._production_day_labour(p_company uuid, p_runs uuid[], p_as_of timestamptz DEFAULT 'infinity')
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
             ev.device_at AS started_at, ev.next_at AS ended_at
        FROM ev
       WHERE ev.kind = 'start' AND ev.next_kind IN ('finish', 'auto_pause') AND ev.next_at > ev.device_at
         AND NOT (ev.waiting OR ev.next_waiting
                  OR (ev.next_at - ev.device_at > interval '12 hours' AND NOT ev.next_accepted))
    ), points AS (
      SELECT iv.employee_id, iv.started_at AS at FROM iv
      UNION
      SELECT iv.employee_id, iv.ended_at FROM iv
    ), slices AS (
      SELECT p.employee_id, p.at AS starts, lead(p.at) OVER (PARTITION BY p.employee_id ORDER BY p.at) AS ends
        FROM points p
    ), cover AS (
      SELECT s.employee_id, s.starts, s.ends, count(*) AS overlapping
        FROM slices s
        JOIN iv ON iv.employee_id = s.employee_id AND iv.started_at <= s.starts AND iv.ended_at >= s.ends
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
ALTER FUNCTION app._production_day_labour(uuid, uuid[], timestamptz) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._production_day_labour(uuid, uuid[], timestamptz) FROM PUBLIC, app_user;

ALTER TABLE public.run_step_totals ADD COLUMN daily_labour jsonb;
REVOKE SELECT ON public.run_step_totals FROM app_user;
GRANT SELECT (company_id, run_id, step_id, employee_id, minutes, labour_centimes) ON public.run_step_totals TO app_user;

-- Restated from 0931_run_close_no_zero_cost.sql:44; only the per-day snapshot is new.
CREATE OR REPLACE FUNCTION app.close_production_run(
  p_run_id uuid,
  p_output_qty numeric DEFAULT NULL,
  p_output_location_id uuid DEFAULT NULL,
  p_output_batch_id uuid DEFAULT NULL,
  p_declared_cost_centimes bigint DEFAULT NULL
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    r public.production_runs%ROWTYPE;
    v_item uuid;
    v_tracks boolean;
    v_qty numeric(14,3);
    v_location uuid;
    v_materials bigint;
    v_labour bigint;
    v_move uuid;
    v_basis boolean;
    v_value bigint;
  BEGIN
    PERFORM app.require_permission('production.manage');
    v_company := app.current_company_id();
    SELECT * INTO r FROM public.production_runs pr
     WHERE pr.company_id = v_company AND pr.id = p_run_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'open'
       OR EXISTS (SELECT 1 FROM app._step_intervals(v_company) i WHERE i.run_id = p_run_id AND i.ended_at IS NULL)
       OR EXISTS (SELECT 1 FROM public.step_events e
                   WHERE e.company_id = v_company AND e.run_id = p_run_id AND e.needs_check
                     AND e.check_reason IN ('past_event', 'long_interval'))
       OR EXISTS (SELECT 1 FROM public.material_usages u
                   WHERE u.company_id = v_company AND u.run_id = p_run_id AND u.status IN ('proposed', 'needs_check')) THEN
      RAISE EXCEPTION 'run_not_closable';
    END IF;
    IF p_output_qty IS NOT NULL AND p_output_qty::numeric(14,3) <= 0 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    IF p_declared_cost_centimes IS NOT NULL AND p_declared_cost_centimes <= 0 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    -- Freeze (the run is still open here, so these are the live figures).
    INSERT INTO public.run_step_totals (company_id, run_id, step_id, employee_id, minutes, labour_centimes, daily_labour)
    WITH totals AS (
      SELECT m.run_id, m.step_id, m.employee_id, sum(m.minutes) AS minutes,
             sum(round(m.minutes * m.hourly_cost_centimes / 60))::bigint AS cents
        FROM app._interval_minutes(v_company) m
       WHERE m.run_id = p_run_id
       GROUP BY m.run_id, m.step_id, m.employee_id
    ), daily AS (
      SELECT d.run_id, d.step_id, d.employee_id, sum(d.cost_centimes) AS cents,
             jsonb_object_agg(to_char(d.work_date, 'YYYY-MM-DD'), d.cost_centimes) AS costs
        FROM app._production_day_labour(v_company, ARRAY[p_run_id]) d
       GROUP BY d.run_id, d.step_id, d.employee_id
    )
    SELECT v_company, t.run_id, t.step_id, t.employee_id, t.minutes, t.cents,
           CASE WHEN d.cents = t.cents THEN d.costs END
      FROM totals t LEFT JOIN daily d USING (run_id, step_id, employee_id);

    SELECT p.stock_item_id INTO v_item FROM public.products p WHERE p.company_id = v_company AND p.id = r.product_id;
    IF v_item IS NULL AND p_declared_cost_centimes IS NOT NULL THEN
      -- nothing goes into stock: there is nothing to value
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_item IS NOT NULL THEN
      v_qty := coalesce(p_output_qty, r.quantity)::numeric(14,3);
      SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = v_item;
      IF v_tracks AND p_output_batch_id IS NULL THEN
        RAISE EXCEPTION 'batch_required';
      END IF;
      v_location := p_output_location_id;
      IF v_location IS NULL THEN
        SELECT l.id INTO v_location FROM public.locations l WHERE l.company_id = v_company AND l.is_default;
        IF v_location IS NULL THEN
          RAISE EXCEPTION 'invalid_movement';
        END IF;
      END IF;
      IF EXISTS (SELECT 1 FROM public.locations l
                  WHERE l.company_id = v_company AND l.id = v_location AND l.kind = 'damaged') THEN
        RAISE EXCEPTION 'invalid_movement';
      END IF;

      -- Net confirmed materials: the run's usage movements (issues negative, returns positive) and
      -- any reversal of them, sign flipped.
      WITH usage_moves AS (
        SELECT m.id, m.value_centimes
          FROM public.stock_movements m
         WHERE m.company_id = v_company
           AND m.source_type = 'material_usage'
           AND m.source_id IN (SELECT u.id FROM public.material_usages u WHERE u.company_id = v_company AND u.run_id = p_run_id)
      )
      SELECT coalesce(-sum(x.value_centimes), 0)::bigint INTO v_materials
        FROM (
          SELECT um.id, um.value_centimes FROM usage_moves um
          UNION
          SELECT rv.id, rv.value_centimes
            FROM public.stock_movements rv
           WHERE rv.company_id = v_company AND rv.reverses_id IN (SELECT um.id FROM usage_moves um)
        ) x;
      SELECT coalesce(sum(t.labour_centimes), 0)::bigint INTO v_labour
        FROM public.run_step_totals t WHERE t.company_id = v_company AND t.run_id = p_run_id;

      -- G11: something recorded against the run (a confirmed material line, or worked minutes)?
      v_basis := EXISTS (SELECT 1 FROM public.material_usages u
                          WHERE u.company_id = v_company AND u.run_id = p_run_id AND u.status = 'confirmed')
              OR EXISTS (SELECT 1 FROM public.run_step_totals t
                          WHERE t.company_id = v_company AND t.run_id = p_run_id AND t.minutes > 0);
      IF p_declared_cost_centimes IS NULL THEN
        IF NOT v_basis THEN
          RAISE EXCEPTION 'run_no_cost';
        END IF;
        v_value := v_materials + v_labour;
      ELSE
        -- a typed cost only where the recorded costs say 0: never over a real figure
        IF v_materials + v_labour <> 0 THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        v_value := p_declared_cost_centimes;
      END IF;

      -- A negative total (returns valued above the issues) is refused by the posting
      -- (invalid_movement): the office corrects the usage first.
      v_move := app._post_stock_movement(
        v_item, v_location, p_output_batch_id, 'production_output', v_qty, v_value,
        'production_run', p_run_id, NULL, now(), 0);
    END IF;

    UPDATE public.production_runs
       SET status = 'closed', closed_by = app.current_user_id(), closed_at = now(),
           output_qty = CASE WHEN v_item IS NOT NULL THEN v_qty END,
           output_movement_id = v_move,
           cost_declared = (p_declared_cost_centimes IS NOT NULL)
     WHERE company_id = v_company AND id = p_run_id;
  END
  $$;

ALTER FUNCTION app.close_production_run(uuid, numeric, uuid, uuid, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.close_production_run(uuid, numeric, uuid, uuid, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.close_production_run(uuid, numeric, uuid, uuid, bigint) TO app_user;

CREATE FUNCTION app._project_labour(p_company uuid, p_project uuid)
  RETURNS TABLE (minutes numeric, step_cents bigint, timesheet_minutes bigint, timesheet_cents bigint, attendance_cents bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH attendance AS MATERIALIZED (
      SELECT * FROM app._project_attendance_days(p_company, p_project)
    ), timesheets AS (
      SELECT coalesce(sum(l.minutes), 0)::bigint AS minutes,
             coalesce(sum(round(l.minutes::numeric * l.hourly_cost_centimes / 60))
               FILTER (WHERE a.employee_id IS NULL), 0)::bigint AS cents
        FROM public.timesheet_lines l
        LEFT JOIN attendance a ON a.employee_id = l.employee_id AND a.work_date = l.work_date
       WHERE l.company_id = p_company AND l.project_id = p_project AND l.status = 'validated'
    ), production AS MATERIALIZED (
      SELECT i.*, r.closed_at
        FROM app._run_minutes(p_company) i
        JOIN public.production_runs r ON r.company_id = p_company AND r.id = i.run_id
       WHERE r.project_id = p_project
    ), affected AS MATERIALIZED (
      SELECT p.*, t.daily_labour
        FROM production p
        LEFT JOIN public.run_step_totals t ON t.company_id = p_company AND t.run_id = p.run_id
                                        AND t.step_id = p.step_id AND t.employee_id = p.employee_id
        CROSS JOIN LATERAL (
          SELECT min(e.device_at) AS first_at, max(e.device_at) AS last_at
            FROM public.step_events e
           WHERE e.company_id = p_company AND e.run_id = p.run_id
             AND e.step_id = p.step_id AND e.employee_id = p.employee_id
        ) bounds
       WHERE p.labour_centimes > 0 AND EXISTS (
         SELECT 1 FROM attendance a WHERE a.employee_id = p.employee_id
            AND bounds.first_at < ((a.work_date + 1)::timestamp AT TIME ZONE 'Africa/Casablanca')
            AND bounds.last_at > (a.work_date::timestamp AT TIME ZONE 'Africa/Casablanca')
       )
    ), live_runs AS (
      SELECT array_agg(DISTINCT a.run_id) AS ids FROM affected a WHERE a.closed_at IS NULL
    ), legacy_runs AS (
      SELECT DISTINCT a.run_id, a.closed_at FROM affected a
       WHERE a.closed_at IS NOT NULL AND a.daily_labour IS NULL
    ), historical AS MATERIALIZED (
      SELECT d.* FROM legacy_runs r
       CROSS JOIN LATERAL app._production_day_labour(p_company, ARRAY[r.run_id], r.closed_at) d
    ), use_recorded_weights AS MATERIALIZED (
      SELECT a.run_id, a.step_id, a.employee_id
        FROM affected a
       WHERE a.closed_at IS NOT NULL AND a.daily_labour IS NULL AND NOT EXISTS (
         SELECT 1 FROM historical h WHERE (h.run_id, h.step_id, h.employee_id) = (a.run_id, a.step_id, a.employee_id)
       )
    ), recorded_runs AS (
      SELECT array_agg(DISTINCT w.run_id) AS ids FROM use_recorded_weights w
    ), weights AS (
      SELECT h.* FROM historical h
       WHERE NOT EXISTS (SELECT 1 FROM use_recorded_weights w
                          WHERE (w.run_id, w.step_id, w.employee_id) = (h.run_id, h.step_id, h.employee_id))
      UNION ALL
      SELECT d.* FROM recorded_runs r
       CROSS JOIN LATERAL app._production_day_labour(p_company, r.ids) d
        JOIN use_recorded_weights w ON (w.run_id, w.step_id, w.employee_id) = (d.run_id, d.step_id, d.employee_id)
    ), legacy_weights AS (
      SELECT w.*, a.labour_centimes AS frozen,
             CASE WHEN sum(w.cost_centimes) OVER grouped > 0 THEN w.cost_centimes::numeric ELSE 1::numeric END AS weight
        FROM weights w JOIN affected a ON (a.run_id, a.step_id, a.employee_id) = (w.run_id, w.step_id, w.employee_id)
       WHERE a.closed_at IS NOT NULL AND a.daily_labour IS NULL
      WINDOW grouped AS (PARTITION BY w.run_id, w.step_id, w.employee_id)
    ), legacy_quotas AS (
      SELECT w.*, w.frozen * w.weight AS numerator,
             sum(w.weight) OVER (PARTITION BY w.run_id, w.step_id, w.employee_id) AS denominator
        FROM legacy_weights w
    ), legacy_parts AS (
      SELECT q.*, div(q.numerator, q.denominator) AS base, mod(q.numerator, q.denominator) AS remainder
        FROM legacy_quotas q
    ), legacy_allocated AS (
      SELECT p.employee_id, p.work_date,
             (p.base + CASE WHEN row_number() OVER (grouped ORDER BY p.remainder DESC, p.work_date)
                                  <= p.frozen - sum(p.base) OVER grouped THEN 1 ELSE 0 END)::bigint AS cents
        FROM legacy_parts p
      WINDOW grouped AS (PARTITION BY p.run_id, p.step_id, p.employee_id)
    ), daily_production AS (
      SELECT d.employee_id, d.work_date, d.cost_centimes FROM live_runs r
       CROSS JOIN LATERAL app._production_day_labour(p_company, r.ids) d
      UNION ALL
      SELECT a.employee_id, d.key::date, d.value::bigint FROM affected a
       CROSS JOIN LATERAL jsonb_each_text(a.daily_labour) d
       WHERE a.closed_at IS NOT NULL
      UNION ALL
      -- Allocate the leftover frozen centimes by descending fractional remainder, earliest day first on ties.
      SELECT a.employee_id, a.work_date, a.cents FROM legacy_allocated a
    ), overlapping_production AS (
      SELECT coalesce(sum(d.cost_centimes), 0)::bigint AS cents
        FROM daily_production d
        JOIN attendance a ON a.employee_id = d.employee_id AND a.work_date = d.work_date
    ), total_production AS (
      SELECT coalesce(round(sum(p.minutes), 3), 0) AS minutes, coalesce(sum(p.labour_centimes), 0)::bigint AS cents
        FROM production p
    )
    SELECT p.minutes + t.minutes, p.cents - x.cents, t.minutes, t.cents,
           coalesce((SELECT sum(a.cost_centimes) FROM attendance a), 0)::bigint
      FROM total_production p CROSS JOIN timesheets t CROSS JOIN overlapping_production x
  $$;
ALTER FUNCTION app._project_labour(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._project_labour(uuid, uuid) FROM PUBLIC, app_user;

ALTER TYPE app.project_actuals
  ADD ATTRIBUTE step_labour_centimes bigint,
  ADD ATTRIBUTE timesheet_minutes bigint,
  ADD ATTRIBUTE timesheet_labour_centimes bigint,
  ADD ATTRIBUTE attendance_labour_centimes bigint;

-- Restated from 0730_cost_basis_switch_ledger_and_projects.sql:255; only labour consolidation and the site AI wall are new.
CREATE OR REPLACE FUNCTION app.project_actuals(p_project_id uuid) RETURNS app.project_actuals
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    res app.project_actuals;
    v_company uuid;
    v_found boolean;
    v_base bigint;
    labour record;
  BEGIN
    PERFORM app.require_permission('costs.view');
    v_company := app.current_company_id();
    SELECT true, p.sale_price_centimes, p.sale_vat_centimes
      INTO v_found, res.sale_price_centimes, res.sale_vat_centimes
      FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id;
    IF v_found IS NULL OR NOT app.can_see_project(p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF app._payroll_ai_channel() AND EXISTS (
      SELECT 1 FROM public.chantiers s WHERE s.company_id = v_company AND s.project_id = p_project_id
    ) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;

    SELECT coalesce(-sum(m.value_centimes), 0)::bigint INTO res.materials_centimes
      FROM public.stock_movements m
     WHERE m.company_id = v_company AND m.project_id = p_project_id;
    -- 0730: open projects at a TTC -> HT switch subtract the actual VAT removed from their pre-switch material issues.
    res.materials_centimes := res.materials_centimes - coalesce((
      SELECT sum(a.materials_vat_centimes)::bigint
        FROM public.cost_basis_switch_project_adjustments a
       WHERE a.company_id = v_company AND a.project_id = p_project_id
    ), 0);

    SELECT * INTO labour FROM app._project_labour(v_company, p_project_id);
    res.labour_minutes := labour.minutes;
    res.step_labour_centimes := labour.step_cents;
    res.timesheet_minutes := labour.timesheet_minutes;
    res.timesheet_labour_centimes := labour.timesheet_cents;
    res.attendance_labour_centimes := labour.attendance_cents;
    res.labour_centimes := labour.step_cents + labour.timesheet_cents + labour.attendance_cents;

    -- 0730: each bill line and expense uses the cost basis in force at its own date/confirmation time,
    -- plus any open-project restatement adjustment recorded at the switch (nothing counted twice).
    SELECT coalesce(sum(x.amount), 0)::bigint INTO res.other_centimes
      FROM (
        SELECT CASE s.kind WHEN 'credit_note' THEN -1 ELSE 1 END
               * (coalesce(l.line_total_centimes, 0)
                  - CASE WHEN app._cost_basis_at_project_doc(v_company, l.id, s.decided_at, s.invoice_date) = 'ht'
                         THEN coalesce(l.vat_centimes, 0) ELSE 0 END) AS amount
          FROM public.supplier_invoice_lines l
          JOIN public.supplier_invoices s ON s.id = l.supplier_invoice_id
         WHERE l.company_id = v_company AND l.project_id = p_project_id AND l.item_id IS NULL
           AND s.status = 'confirmed' AND s.kind IN ('invoice', 'credit_note')
        UNION ALL
        SELECT e.total_centimes
               - CASE WHEN app._cost_basis_at_project_doc(v_company, e.id, e.decided_at, e.expense_date) = 'ht'
                      THEN e.vat_centimes ELSE 0 END
          FROM public.expenses e
         WHERE e.company_id = v_company AND e.project_id = p_project_id AND e.status = 'confirmed'
      ) x;
    res.other_centimes := res.other_centimes - coalesce((
      SELECT sum(a.other_vat_centimes)::bigint
        FROM public.cost_basis_switch_project_adjustments a
       WHERE a.company_id = v_company AND a.project_id = p_project_id
    ), 0);

    res.total_cost_centimes := res.materials_centimes + res.labour_centimes + res.other_centimes;
    v_base := res.sale_price_centimes - res.sale_vat_centimes;   -- NULL when no sale price
    res.gross_margin_centimes := v_base - res.total_cost_centimes;
    IF v_base > 0 THEN
      res.gross_margin_bp := round(res.gross_margin_centimes::numeric * 10000 / v_base)::integer;
    END IF;
    RETURN res;
  END
  $$;
ALTER FUNCTION app.project_actuals(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.project_actuals(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.project_actuals(uuid) TO app_user;

-- Restated from 0404_project_rpc_site_visibility.sql:508; only the labour subtotals are new.
CREATE OR REPLACE FUNCTION app.project_sheet(p_project_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    a app.project_actuals;
    b public.project_budgets%ROWTYPE;
    v_planned jsonb;
  BEGIN
    PERFORM app.require_permission('costs.view');
    c := app.current_company_id();
    IF NOT app.can_see_project(p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    a := app.project_actuals(p_project_id);   -- not_found for another company's project
    SELECT * INTO b FROM public.project_budgets x WHERE x.company_id = c AND x.project_id = p_project_id;
    SELECT jsonb_object_agg(t.kind::text, t.planned_centimes) INTO v_planned FROM app.project_budget_totals(p_project_id) t;
    RETURN jsonb_build_object(
      'planned', jsonb_build_object(
        'materialCentimes', (v_planned ->> 'material')::bigint,
        'labourCentimes', (v_planned ->> 'labour')::bigint,
        'overheadCentimes', (v_planned ->> 'overhead')::bigint,
        'otherCentimes', (v_planned ->> 'other')::bigint,
        'totalCentimes', (SELECT sum(v.value::bigint) FROM jsonb_each_text(v_planned) v),
        'salePriceCentimes', b.planned_sale_price_centimes,
        'saleVatCentimes', CASE WHEN b.project_id IS NULL THEN NULL ELSE b.planned_sale_vat_centimes END,
        'frozen', CASE WHEN b.project_id IS NULL THEN NULL ELSE b.frozen_at IS NOT NULL END),
      'actual', jsonb_build_object(
        'materialsCentimes', a.materials_centimes,
        'labourMinutes', a.labour_minutes::text,
        'labourCentimes', a.labour_centimes,
        'stepLabourCentimes', a.step_labour_centimes,
        'attendanceLabourCentimes', a.attendance_labour_centimes,
        'timesheetMinutes', a.timesheet_minutes,
        'timesheetLabourCentimes', a.timesheet_labour_centimes,
        'otherCentimes', a.other_centimes,
        'otherByKind', (SELECT jsonb_object_agg(k.kind, k.amount_centimes) FROM app.project_other_by_kind(p_project_id) k),
        'totalCostCentimes', a.total_cost_centimes,
        'salePriceCentimes', a.sale_price_centimes,
        'saleVatCentimes', CASE WHEN a.sale_price_centimes IS NULL THEN NULL ELSE a.sale_vat_centimes END,
        'grossMarginCentimes', a.gross_margin_centimes,
        'grossMarginBp', a.gross_margin_bp));
  END
  $$;
ALTER FUNCTION app.project_sheet(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.project_sheet(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.project_sheet(uuid) TO app_user;

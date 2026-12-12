-- Serialize tap reconstruction with closure and review. Never reopen a closed run.
CREATE OR REPLACE FUNCTION app.record_step_event(p_client_event_id uuid, p_run_id uuid, p_step_id uuid, p_employee_id uuid, p_kind app.step_event_kind, p_device_at timestamp with time zone)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    v_status app.run_status;
    v_product uuid;
    v_cost bigint;
    v_prev app.step_event_kind;
    v_prev_at timestamptz;
    v_next app.step_event_kind;
    v_next_at timestamptz;
    v_pair uuid;
    v_reason text;
    v_now timestamptz := now();
  BEGIN
    PERFORM app.require_permission('production.draft');
    v_company := app.current_company_id();
    IF p_client_event_id IS NULL OR p_device_at IS NULL OR p_kind IS NULL OR p_kind = 'auto_pause' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    SELECT e.id INTO v_id FROM public.step_events e
     WHERE e.company_id = v_company AND e.client_event_id = p_client_event_id;
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;

    -- Serialize neighbours with competing taps and close_production_run.
    SELECT r.status, r.product_id INTO v_status, v_product FROM public.production_runs r
     WHERE r.company_id = v_company AND r.id = p_run_id FOR NO KEY UPDATE;
    IF v_status IS NULL
       OR NOT EXISTS (SELECT 1 FROM public.product_steps s
                       WHERE s.company_id = v_company AND s.id = p_step_id AND s.product_id = v_product) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT e.hourly_cost_centimes INTO v_cost FROM public.employees e
     WHERE e.company_id = v_company AND e.id = p_employee_id;
    IF v_cost IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    -- A replay may have waited for the original tap at the run lock.
    SELECT e.id INTO v_id FROM public.step_events e
     WHERE e.company_id = v_company AND e.client_event_id = p_client_event_id;
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;

    -- Last event in the sequence of the same run / step / employee at or before this device time.
    SELECT e.kind, e.device_at INTO v_prev, v_prev_at FROM public.step_events e
     WHERE e.company_id = v_company AND e.run_id = p_run_id AND e.step_id = p_step_id
       AND e.employee_id = p_employee_id AND e.device_at <= p_device_at
       AND app._step_in_sequence(e.check_reason, e.decision)
     ORDER BY e.device_at DESC, e.server_at DESC, e.id DESC
     LIMIT 1;

    SELECT e.kind, e.device_at INTO v_next, v_next_at FROM public.step_events e
     WHERE e.company_id = v_company AND e.run_id = p_run_id AND e.step_id = p_step_id
       AND e.employee_id = p_employee_id AND e.device_at > p_device_at
       AND app._step_in_sequence(e.check_reason, e.decision)
     ORDER BY e.device_at, e.server_at, e.id LIMIT 1;

    -- A disconnected device can send a complete earlier interval in either
    -- order. Only restore a complementary, unpaired tap in this exact gap.
    -- It must pass the existing office review before contributing any labour.
    IF v_status = 'open' AND v_prev IS DISTINCT FROM 'start'
       AND (v_next IS NULL OR v_next = 'start') THEN
      SELECT e.id INTO v_pair FROM public.step_events e
       WHERE e.company_id = v_company AND e.run_id = p_run_id AND e.step_id = p_step_id
         AND e.employee_id = p_employee_id AND e.decision IS NULL AND e.needs_check
         AND ((p_kind = 'finish' AND e.kind = 'start' AND e.check_reason = 'already_started'
               AND e.device_at > coalesce(v_prev_at, '-infinity') AND e.device_at < p_device_at)
           OR (p_kind = 'start' AND e.kind = 'finish' AND e.check_reason = 'no_open_start'
               AND e.device_at > p_device_at AND e.device_at < coalesce(v_next_at, 'infinity')))
       ORDER BY abs(extract(epoch FROM e.device_at - p_device_at)), e.server_at, e.id LIMIT 1 FOR UPDATE;
      IF v_pair IS NOT NULL THEN
        UPDATE public.step_events SET check_reason = 'past_event' WHERE id = v_pair;
        IF p_kind = 'finish' THEN
          SELECT e.kind, e.device_at INTO v_prev, v_prev_at FROM public.step_events e WHERE e.id = v_pair;
        ELSE
          v_next := 'finish';
        END IF;
      END IF;
    END IF;

    IF v_status <> 'open' THEN
      v_reason := 'run_closed';
    ELSIF p_kind = 'finish' AND (v_prev IS DISTINCT FROM 'start' OR v_next = 'auto_pause') THEN
      v_reason := 'no_open_start';
    ELSIF p_kind = 'finish' AND v_next = 'finish' THEN
      -- Two possible ends for one start. Accepting the earlier finish shortens
      -- the interval. Rejecting it restores the original end in the sequence.
      v_reason := 'past_event';
    ELSIF p_kind = 'start' AND (v_prev = 'start' OR v_next = 'start') THEN
      v_reason := 'already_started';
    ELSIF p_device_at < v_now - interval '12 hours' THEN
      v_reason := 'past_event';
    ELSIF p_kind = 'finish' AND p_device_at - v_prev_at > interval '12 hours' THEN
      v_reason := 'long_interval';
    ELSIF p_device_at > v_now + interval '5 minutes' THEN
      v_reason := 'clock_ahead';
    END IF;

    INSERT INTO public.step_events (
      company_id, client_event_id, run_id, step_id, employee_id, device_id, kind, device_at, server_at,
      hourly_cost_centimes, needs_check, check_reason, created_by
    ) VALUES (
      v_company, p_client_event_id, p_run_id, p_step_id, p_employee_id, app.current_device_id(), p_kind, p_device_at, v_now,
      CASE WHEN p_kind = 'start' THEN v_cost END, v_reason IS NOT NULL, v_reason, app.current_user_id()
    )
    ON CONFLICT (company_id, client_event_id) DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      SELECT e.id INTO v_id FROM public.step_events e
       WHERE e.company_id = v_company AND e.client_event_id = p_client_event_id;
    END IF;
    RETURN v_id;
  END
  $$;

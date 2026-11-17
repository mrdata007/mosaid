-- 0011: review fixes after Sonnet QA and Fable review. 0001-0010 are applied and never edited;
-- every change here is CREATE OR REPLACE (same signature, owner and grants kept) or an additive
-- column / constraint. PG16 features only.
--
-- 1. Late and long step events wait for the office (record_step_event, 0007).
--    past_event     device_at more than 12 h before server_at (sent late, e.g. phone offline)
--    long_interval  the event closes an interval (start -> finish / auto_pause) longer than 12 h
--    Both are stored with needs_check and stay in the start / finish sequence, but any interval
--    that touches a waiting event is left out of the minutes and labour until the owner / office
--    decides with app.decide_step_event(id, accept). An interval longer than 12 h counts only once
--    its closing event is accepted. A rejected event leaves the sequence (like no_open_start).
--    A run with a waiting event cannot be closed (run_not_closable).
--    Reason order (first that applies): run_closed, no_open_start, already_started, past_event,
--    long_interval, clock_ahead.
-- 2. app.assign_run_to_project: owner only (office -> forbidden_role).
-- 3. app.propose_material_usage: a quantity <= 0, NULL, rounding to 0 or too large never raises;
--    the line is stored needs_check / 'invalid_qty' with what was sent (sent_qty, sent_unit_id).
--    ai_photo without photo or proposal -> invalid_event (was a raw CHECK error); an AI proposal
--    of another company -> not_found. confirm_material_usage with a quantity <= 0 (or rounding
--    to 0, or too large) -> invalid_quantity.
-- 4. app.post_stock_movement (and transfer_stock through the shared helpers): an item, location,
--    batch or project of another company -> invalid_movement, never a raw foreign-key error.
-- 5. app.log_ai_proposal caps: payload (model output) over 64 KB, cost_micro_usd outside
--    0..10,000,000, negative / NULL tokens, blank kind or model -> invalid_event.

-- ---------------------------------------------------------------------------------------------
-- 1. Step events: decision columns
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.step_events
  ADD COLUMN decision   text CHECK (decision IN ('accepted', 'rejected')),
  ADD COLUMN decided_by uuid,
  ADD COLUMN decided_at timestamptz,
  ADD CONSTRAINT step_events_decided_by_fkey
    FOREIGN KEY (company_id, decided_by) REFERENCES public.memberships (company_id, user_id),
  ADD CONSTRAINT step_events_decision_reason_check
    CHECK (decision IS NULL OR check_reason IN ('past_event', 'long_interval')),
  ADD CONSTRAINT step_events_decision_who_check
    CHECK ((decision IS NULL) = (decided_at IS NULL) AND (decision IS NULL) = (decided_by IS NULL));

-- needs_check now means "still flagged": a decided event keeps its reason but needs_check = false.
ALTER TABLE public.step_events DROP CONSTRAINT step_events_check;
ALTER TABLE public.step_events
  ADD CONSTRAINT step_events_needs_check_check CHECK (needs_check = (check_reason IS NOT NULL AND decision IS NULL));

GRANT SELECT (decision, decided_by, decided_at) ON public.step_events TO app_user;

-- Is the event part of the start / finish sequence? (Counted, or waiting / accepted.)
CREATE FUNCTION app._step_in_sequence(p_check_reason text, p_decision text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT p_check_reason IS NULL
        OR p_check_reason = 'clock_ahead'
        OR (p_check_reason IN ('past_event', 'long_interval') AND p_decision IS DISTINCT FROM 'rejected')
  $$;
ALTER FUNCTION app._step_in_sequence(text, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._step_in_sequence(text, text) FROM PUBLIC;

-- Every start in the sequence with its end (NULL = still open). A closed interval is left out when
-- its start or end still waits for a decision, or when it is longer than 12 h and its end is not
-- accepted. Open intervals are always returned (they block closing and get auto-paused).
CREATE OR REPLACE FUNCTION app._step_intervals(p_company_id uuid)
  RETURNS TABLE (start_id uuid, run_id uuid, step_id uuid, employee_id uuid,
                 started_at timestamptz, ended_at timestamptz, hourly_cost_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH ev AS (
      SELECT e.id, e.run_id, e.step_id, e.employee_id, e.kind, e.device_at, e.hourly_cost_centimes,
             coalesce(e.check_reason IN ('past_event', 'long_interval') AND e.decision IS NULL, false) AS waiting,
             coalesce(e.decision = 'accepted', false) AS accepted,
             lead(e.kind) OVER w AS next_kind,
             lead(e.device_at) OVER w AS next_at,
             lead(coalesce(e.check_reason IN ('past_event', 'long_interval') AND e.decision IS NULL, false)) OVER w AS next_waiting,
             lead(coalesce(e.decision = 'accepted', false)) OVER w AS next_accepted
        FROM public.step_events e
       WHERE e.company_id = p_company_id
         AND app._step_in_sequence(e.check_reason, e.decision)
      WINDOW w AS (PARTITION BY e.run_id, e.step_id, e.employee_id ORDER BY e.device_at, e.server_at, e.id)
    )
    SELECT ev.id, ev.run_id, ev.step_id, ev.employee_id, ev.device_at,
           CASE WHEN ev.next_kind IN ('finish', 'auto_pause') THEN ev.next_at END,
           ev.hourly_cost_centimes
      FROM ev
     WHERE ev.kind = 'start'
       AND NOT (ev.next_kind IS NOT NULL AND ev.next_kind IN ('finish', 'auto_pause')
                AND (ev.waiting OR ev.next_waiting
                     OR (ev.next_at - ev.device_at > interval '12 hours' AND NOT ev.next_accepted)))
  $$;

-- Same as 0007, plus: no event waiting for a decision.
CREATE OR REPLACE FUNCTION app.close_production_run(p_run_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_status app.run_status;
  BEGIN
    PERFORM app.require_role('owner', 'office');
    v_company := app.current_company_id();
    SELECT r.status INTO v_status FROM public.production_runs r
     WHERE r.company_id = v_company AND r.id = p_run_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'open'
       OR EXISTS (SELECT 1 FROM app._step_intervals(v_company) i WHERE i.run_id = p_run_id AND i.ended_at IS NULL)
       OR EXISTS (SELECT 1 FROM public.step_events e
                   WHERE e.company_id = v_company AND e.run_id = p_run_id AND e.needs_check
                     AND e.check_reason IN ('past_event', 'long_interval'))
       OR EXISTS (SELECT 1 FROM public.material_usages u
                   WHERE u.company_id = v_company AND u.run_id = p_run_id AND u.status IN ('proposed', 'needs_check')) THEN
      RAISE EXCEPTION 'run_not_closable';
    END IF;
    UPDATE public.production_runs
       SET status = 'closed', closed_by = app.current_user_id(), closed_at = now()
     WHERE company_id = v_company AND id = p_run_id;
  END
  $$;

CREATE OR REPLACE FUNCTION app.record_step_event(
  p_client_event_id uuid,
  p_run_id uuid,
  p_step_id uuid,
  p_employee_id uuid,
  p_kind app.step_event_kind,
  p_device_at timestamptz
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    v_status app.run_status;
    v_product uuid;
    v_cost bigint;
    v_prev app.step_event_kind;
    v_prev_at timestamptz;
    v_reason text;
    v_now timestamptz := now();
  BEGIN
    PERFORM app.require_role('owner', 'office', 'worker', 'warehouse', 'rep', 'driver');
    v_company := app.current_company_id();
    IF p_client_event_id IS NULL OR p_device_at IS NULL OR p_kind IS NULL OR p_kind = 'auto_pause' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    SELECT e.id INTO v_id FROM public.step_events e
     WHERE e.company_id = v_company AND e.client_event_id = p_client_event_id;
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;

    -- FOR SHARE: serialised against close_production_run.
    SELECT r.status, r.product_id INTO v_status, v_product FROM public.production_runs r
     WHERE r.company_id = v_company AND r.id = p_run_id FOR SHARE;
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

    -- Last event in the sequence of the same run / step / employee at or before this device time.
    SELECT e.kind, e.device_at INTO v_prev, v_prev_at FROM public.step_events e
     WHERE e.company_id = v_company AND e.run_id = p_run_id AND e.step_id = p_step_id
       AND e.employee_id = p_employee_id AND e.device_at <= p_device_at
       AND app._step_in_sequence(e.check_reason, e.decision)
     ORDER BY e.device_at DESC, e.server_at DESC, e.id DESC
     LIMIT 1;

    IF v_status <> 'open' THEN
      v_reason := 'run_closed';
    ELSIF p_kind = 'finish' AND v_prev IS DISTINCT FROM 'start' THEN
      v_reason := 'no_open_start';
    ELSIF p_kind = 'start' AND v_prev = 'start' THEN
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

-- Same as 0007, plus: an auto_pause closing an interval longer than 12 h is flagged long_interval.
CREATE OR REPLACE FUNCTION app.auto_pause_open_steps(p_at timestamptz) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_count integer;
  BEGIN
    PERFORM app.require_role('owner', 'office');
    v_company := app.current_company_id();
    IF p_at IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    WITH open_iv AS (
      SELECT i.run_id, i.step_id, i.employee_id, i.started_at
        FROM app._step_intervals(v_company) i
        JOIN public.production_runs r ON r.company_id = v_company AND r.id = i.run_id AND r.status = 'open'
       WHERE i.ended_at IS NULL AND i.started_at < p_at
    ),
    ins AS (
      INSERT INTO public.step_events (company_id, client_event_id, run_id, step_id, employee_id, device_id, kind,
                                      device_at, needs_check, check_reason, created_by)
      SELECT v_company, gen_random_uuid(), o.run_id, o.step_id, o.employee_id, NULL, 'auto_pause', p_at,
             p_at - o.started_at > interval '12 hours',
             CASE WHEN p_at - o.started_at > interval '12 hours' THEN 'long_interval' END,
             app.current_user_id()
        FROM open_iv o
      RETURNING run_id
    ),
    flag AS (
      UPDATE public.production_runs r SET needs_check = true
       WHERE r.company_id = v_company AND r.id IN (SELECT ins.run_id FROM ins)
      RETURNING r.id
    )
    SELECT count(*)::integer INTO v_count FROM ins;
    RETURN v_count;
  END
  $$;

-- Owner / office accept or reject an event waiting for a decision (past_event / long_interval).
-- Accepted: back in the time maths. Rejected: out of the sequence for good.
CREATE FUNCTION app.decide_step_event(p_event_id uuid, p_accept boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_run uuid;
    v_reason text;
    v_decision text;
  BEGIN
    PERFORM app.require_role('owner', 'office');
    v_company := app.current_company_id();
    SELECT e.run_id INTO v_run FROM public.step_events e WHERE e.company_id = v_company AND e.id = p_event_id;
    IF v_run IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- Lock order as elsewhere: run (share) first, then the row.
    PERFORM 1 FROM public.production_runs r WHERE r.company_id = v_company AND r.id = v_run FOR SHARE;
    SELECT e.check_reason, e.decision INTO v_reason, v_decision FROM public.step_events e
     WHERE e.company_id = v_company AND e.id = p_event_id FOR UPDATE;
    IF p_accept IS NULL OR v_reason IS NULL OR v_reason NOT IN ('past_event', 'long_interval') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_decision IS NOT NULL THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    UPDATE public.step_events
       SET needs_check = false,
           decision = CASE WHEN p_accept THEN 'accepted' ELSE 'rejected' END,
           decided_by = app.current_user_id(),
           decided_at = now()
     WHERE company_id = v_company AND id = p_event_id;
  END
  $$;
ALTER FUNCTION app.decide_step_event(uuid, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.decide_step_event(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.decide_step_event(uuid, boolean) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Moving a run to a project changes project costs: owner only.
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.assign_run_to_project(p_run_id uuid, p_project_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_role('owner');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.production_runs r
       SET project_id = p_project_id
     WHERE r.company_id = v_company AND r.id = p_run_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.stock_movements m
       SET project_id = p_project_id
     WHERE m.company_id = v_company
       AND m.source_type = 'material_usage'
       AND m.source_id IN (SELECT u.id FROM public.material_usages u WHERE u.company_id = v_company AND u.run_id = p_run_id)
       AND m.project_id IS DISTINCT FROM p_project_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Safe usage drafts
-- ---------------------------------------------------------------------------------------------

-- What the device sent, kept for the office (the base quantity may be 0 or negative when invalid).
ALTER TABLE public.material_usages
  ADD COLUMN sent_qty     numeric,
  ADD COLUMN sent_unit_id uuid;
ALTER TABLE public.material_usages DROP CONSTRAINT material_usages_proposed_qty_base_check;
-- A line still 'proposed' always has a usable quantity; invalid ones are needs_check (then rejected
-- or confirmed with a quantity given by the office).
ALTER TABLE public.material_usages
  ADD CONSTRAINT material_usages_proposed_qty_base_check CHECK (proposed_qty_base > 0 OR status <> 'proposed');

CREATE OR REPLACE FUNCTION app.propose_material_usage(
  p_client_event_id uuid,
  p_run_id uuid,
  p_item_id uuid,
  p_unit_id uuid,
  p_qty numeric,
  p_direction app.usage_direction,
  p_source app.usage_source,
  p_employee_id uuid,
  p_photo_path text DEFAULT NULL,
  p_ai_proposal_id uuid DEFAULT NULL,
  p_location_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    v_status app.run_status;
    v_location uuid;
    v_qty numeric(14,3);
    v_reason text;
  BEGIN
    PERFORM app.require_role('owner', 'office', 'worker', 'warehouse', 'rep', 'driver');
    v_company := app.current_company_id();
    IF p_client_event_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    SELECT u.id INTO v_id FROM public.material_usages u
     WHERE u.company_id = v_company AND u.client_event_id = p_client_event_id;
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;

    IF p_direction IS NULL OR p_source IS NULL
       OR (p_source = 'ai_photo' AND (p_photo_path IS NULL OR btrim(p_photo_path) = '' OR p_ai_proposal_id IS NULL)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    SELECT r.status INTO v_status FROM public.production_runs r
     WHERE r.company_id = v_company AND r.id = p_run_id FOR SHARE;
    IF v_status IS NULL
       OR NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = p_item_id)
       OR NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.company_id = v_company AND e.id = p_employee_id)
       OR (p_ai_proposal_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM public.ai_proposals a WHERE a.company_id = v_company AND a.id = p_ai_proposal_id)) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_location_id IS NULL THEN
      SELECT l.id INTO v_location FROM public.locations l WHERE l.company_id = v_company AND l.is_default;
    ELSE
      SELECT l.id INTO v_location FROM public.locations l WHERE l.company_id = v_company AND l.id = p_location_id;
    END IF;
    IF v_location IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    -- Item checked above, so to_base_qty (invoker, here app_owner) only sees this company's item.
    -- A quantity too large for numeric(14,3) is an invalid draft too, not an error.
    BEGIN
      v_qty := app.to_base_qty(p_item_id, p_unit_id, p_qty);
    EXCEPTION WHEN numeric_value_out_of_range THEN
      v_qty := NULL;
    END;

    IF v_qty IS NULL OR v_qty <= 0 THEN
      v_reason := 'invalid_qty';
    ELSIF v_status <> 'open' THEN
      v_reason := 'run_closed';
    END IF;

    INSERT INTO public.material_usages (
      company_id, client_event_id, run_id, item_id, location_id, direction, proposed_qty_base, sent_qty, sent_unit_id,
      source, photo_path, ai_proposal_id, employee_id, device_id, status, check_reason, created_by
    ) VALUES (
      v_company, p_client_event_id, p_run_id, p_item_id, v_location, p_direction, coalesce(v_qty, 0), p_qty, p_unit_id,
      p_source, p_photo_path, p_ai_proposal_id, p_employee_id, app.current_device_id(),
      CASE WHEN v_reason IS NULL THEN 'proposed' ELSE 'needs_check' END::app.usage_status,
      v_reason, app.current_user_id()
    )
    ON CONFLICT (company_id, client_event_id) DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      SELECT u.id INTO v_id FROM public.material_usages u
       WHERE u.company_id = v_company AND u.client_event_id = p_client_event_id;
    END IF;
    RETURN v_id;
  END
  $$;

-- Same as 0007, plus: the quantity to post (given, or the proposed one) must be > 0 after rounding
-- to 3 decimals and fit numeric(14,3); otherwise invalid_quantity and nothing changes.
CREATE OR REPLACE FUNCTION app.confirm_material_usage(p_usage_id uuid, p_qty_base numeric DEFAULT NULL) RETURNS app.usage_status
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_run uuid;
    u public.material_usages%ROWTYPE;
    r public.production_runs%ROWTYPE;
    v_qty numeric(14,3);
    v_move uuid;
  BEGIN
    PERFORM app.require_role('owner', 'office');
    v_company := app.current_company_id();

    SELECT mu.run_id INTO v_run FROM public.material_usages mu WHERE mu.company_id = v_company AND mu.id = p_usage_id;
    IF v_run IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- Lock order: run (share), then the usage line, then stock (inside post_stock_movement).
    SELECT * INTO r FROM public.production_runs pr WHERE pr.company_id = v_company AND pr.id = v_run FOR SHARE;
    SELECT * INTO u FROM public.material_usages mu WHERE mu.company_id = v_company AND mu.id = p_usage_id FOR UPDATE;

    IF u.status IN ('confirmed', 'rejected') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF r.status <> 'open' THEN
      UPDATE public.material_usages SET status = 'needs_check', check_reason = 'run_closed' WHERE id = u.id;
      RETURN 'needs_check';
    END IF;

    IF p_qty_base IS NOT NULL AND (p_qty_base <= 0 OR p_qty_base >= 100000000000) THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    v_qty := coalesce(p_qty_base, u.proposed_qty_base)::numeric(14,3);
    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    BEGIN
      v_move := app.post_stock_movement(
        u.item_id, u.location_id, u.batch_id,
        CASE u.direction WHEN 'used' THEN 'issue_production' ELSE 'return_production' END::app.movement_type,
        v_qty, NULL, 'material_usage', u.id, r.project_id, now());
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'insufficient_stock' THEN
        RAISE;
      END IF;
      UPDATE public.material_usages SET status = 'needs_check', check_reason = 'insufficient_stock' WHERE id = u.id;
      RETURN 'needs_check';
    END;

    UPDATE public.material_usages
       SET status = 'confirmed', check_reason = NULL, qty_base = v_qty, stock_movement_id = v_move,
           decided_by = app.current_user_id(), decided_at = now()
     WHERE id = u.id;
    IF u.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = u.ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN 'confirmed';
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Stock: another company's item / location / batch / project -> invalid_movement
-- ---------------------------------------------------------------------------------------------

-- Same as 0006, plus: the batch must belong to this company AND this item.
CREATE OR REPLACE FUNCTION app._check_item_batch(p_company_id uuid, p_item_id uuid, p_batch_id uuid) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    tracks boolean;
  BEGIN
    SELECT i.tracks_batches INTO tracks FROM public.items i WHERE i.company_id = p_company_id AND i.id = p_item_id;
    IF tracks IS NULL THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF tracks <> (p_batch_id IS NOT NULL) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF p_batch_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.batches b WHERE b.company_id = p_company_id AND b.item_id = p_item_id AND b.id = p_batch_id) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
  END
  $$;

-- Same as 0006, plus: the location must belong to this company (checked before the insert).
CREATE OR REPLACE FUNCTION app._lock_level(p_company_id uuid, p_item_id uuid, p_location_id uuid, p_batch_id uuid) RETURNS numeric
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    q numeric;
  BEGIN
    IF p_location_id IS NULL OR NOT EXISTS (
         SELECT 1 FROM public.locations l WHERE l.company_id = p_company_id AND l.id = p_location_id) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    INSERT INTO public.stock_levels (company_id, item_id, location_id, batch_id)
      VALUES (p_company_id, p_item_id, p_location_id, p_batch_id)
      ON CONFLICT ON CONSTRAINT stock_levels_key DO NOTHING;
    SELECT l.qty_base INTO q
      FROM public.stock_levels l
     WHERE l.company_id = p_company_id
       AND l.item_id = p_item_id
       AND l.location_id = p_location_id
       AND l.batch_id IS NOT DISTINCT FROM p_batch_id
       FOR UPDATE;
    IF q IS NULL THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    RETURN q;
  END
  $$;

-- Same as 0006, plus: a project of another company -> invalid_movement.
CREATE OR REPLACE FUNCTION app.post_stock_movement(
  p_item_id uuid,
  p_location_id uuid,
  p_batch_id uuid,
  p_type app.movement_type,
  p_qty_base numeric,
  p_total_value_centimes bigint,
  p_source_type text,
  p_source_id uuid,
  p_project_id uuid DEFAULT NULL,
  p_occurred_at timestamptz DEFAULT now()
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_qty numeric(14,3);   -- signed
    v_value bigint;        -- signed
    v_abs numeric(14,3);
    v_total_qty numeric;
    v_total_value bigint;
    v_level numeric;
    v_price numeric;
    v_id uuid;
  BEGIN
    PERFORM app.require_role('owner', 'office');
    v_company := app.current_company_id();

    IF p_type IS NULL OR p_qty_base IS NULL OR p_type IN ('transfer_out', 'transfer_in', 'to_damaged') THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    v_abs := abs(p_qty_base)::numeric(14,3);
    IF v_abs = 0 OR (p_type <> 'adjustment' AND p_qty_base < 0) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF p_type IN ('opening', 'receipt') THEN
      IF p_total_value_centimes IS NULL OR p_total_value_centimes < 0 THEN
        RAISE EXCEPTION 'invalid_movement';
      END IF;
    ELSIF p_total_value_centimes IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    PERFORM app._check_item_batch(v_company, p_item_id, p_batch_id);
    IF p_project_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;

    SELECT o_qty, o_value INTO v_total_qty, v_total_value FROM app._lock_item_costs(v_company, p_item_id);
    v_level := app._lock_level(v_company, p_item_id, p_location_id, p_batch_id);

    IF p_type IN ('opening', 'receipt') THEN
      v_qty := v_abs;
      v_value := p_total_value_centimes;
    ELSIF p_type = 'return_production' OR (p_type = 'adjustment' AND p_qty_base > 0) THEN
      v_qty := v_abs;
      IF v_total_qty > 0 THEN
        v_value := round(v_abs * v_total_value / v_total_qty)::bigint;
      ELSE
        v_price := app._last_purchase_price(v_company, p_item_id);
        v_value := coalesce(round(v_abs * v_price)::bigint, 0);
      END IF;
    ELSE -- issue_production, negative adjustment
      IF v_level < v_abs THEN
        RAISE EXCEPTION 'insufficient_stock';
      END IF;
      v_qty := -v_abs;
      v_value := -app._outbound_value(v_abs, v_total_qty, v_total_value);
    END IF;

    UPDATE public.stock_levels
       SET qty_base = qty_base + v_qty
     WHERE company_id = v_company AND item_id = p_item_id AND location_id = p_location_id
       AND batch_id IS NOT DISTINCT FROM p_batch_id;
    UPDATE public.item_costs
       SET total_qty_base = total_qty_base + v_qty,
           total_value_centimes = total_value_centimes + v_value
     WHERE company_id = v_company AND item_id = p_item_id;

    INSERT INTO public.stock_movements (
      company_id, item_id, location_id, batch_id, movement_type, qty_base, value_centimes,
      source_type, source_id, project_id, occurred_at, created_by
    ) VALUES (
      v_company, p_item_id, p_location_id, p_batch_id, p_type, v_qty, v_value,
      p_source_type, p_source_id, p_project_id, coalesce(p_occurred_at, now()), app.current_user_id()
    ) RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. AI log caps
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.log_ai_proposal(
  p_kind text,
  p_source_ref text,
  p_model text,
  p_input_tokens integer,
  p_output_tokens integer,
  p_cost_micro_usd bigint,
  p_payload jsonb
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_id uuid;
  BEGIN
    PERFORM app.require_role('owner', 'office', 'worker', 'warehouse', 'rep', 'driver');
    IF p_kind IS NULL OR btrim(p_kind) = '' OR p_model IS NULL OR btrim(p_model) = ''
       OR p_input_tokens IS NULL OR p_input_tokens < 0 OR p_output_tokens IS NULL OR p_output_tokens < 0
       OR p_cost_micro_usd IS NULL OR p_cost_micro_usd < 0 OR p_cost_micro_usd > 10000000
       OR p_payload IS NULL OR octet_length(p_payload::text) > 65536 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.ai_proposals (company_id, kind, source_ref, model, input_tokens, output_tokens, cost_micro_usd,
                                     payload, created_by)
    VALUES (app.current_company_id(), p_kind, p_source_ref, p_model, p_input_tokens, p_output_tokens, p_cost_micro_usd,
            p_payload, app.current_user_id())
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

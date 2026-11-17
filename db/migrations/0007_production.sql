-- 0007: production memory — employees, products and steps, production runs, step events,
-- AI proposal log, material usage (proposed -> confirmed posts stock). (Plan 2, Task 6; plan said 0006.)
--
-- Drafts from devices (step events, material usage) carry a client-made client_event_id:
-- the same id twice gives one row. Drafts are never dropped: a draft that fails a check is stored
-- with needs_check / check_reason and ignored by the time maths.
--
-- Step time [Call, Ali 2026-11-17]: durations use DEVICE time (offline drafts arrive late);
-- server_at is kept beside it. device_at more than 5 minutes after server_at -> 'clock_ahead'
-- (flagged, still counted). Labour per step = minutes x the hourly cost copied onto the start
-- event, so later cost changes do not rewrite history.
--
-- Event check reasons (one per event, first that applies):
--   run_closed       run is not open                         -> ignored
--   no_open_start    finish with no open start before it     -> ignored
--   already_started  start while a start is already open     -> ignored  [Call: not in plan text]
--   clock_ahead      device clock > 5 min ahead of server    -> counted, flagged
-- A work interval = a counted start + the next counted event of the same run / step / employee
-- (by device_at) when that is a finish or auto_pause. A start with nothing after it is "open".
-- Overlap split (spec 6.1): one employee's intervals that overlap in time (any runs) share each
-- slice of time evenly.
--
-- Visibility [Ali 2026-11-17: costs owner-only]:
--   employees: rows owner/office/checker; column hourly_cost_centimes not granted to app_user;
--              view employee_costs (owner/office) for the cost; app.list_employee_faces() for all.
--   step_events: every member, without hourly_cost_centimes.
--   app.run_step_minutes (has labour_centimes): owner only.
--   ai_proposals (AI log): owner only.
--   products, product_steps, production_runs, material_usages: every member reads.
-- Checker writes nothing (plan Global Constraints), so checker cannot send drafts either.
--
-- New error codes: not_found (row missing or in another company), invalid_event.

-- Device FK target: a device row is used together with its company.
ALTER TABLE public.enrolled_devices ADD CONSTRAINT enrolled_devices_company_id_id_key UNIQUE (company_id, id);

CREATE TYPE app.run_status AS ENUM ('open', 'closed', 'cancelled');
CREATE TYPE app.step_event_kind AS ENUM ('start', 'finish', 'auto_pause');
CREATE TYPE app.proposal_status AS ENUM ('proposed', 'confirmed', 'rejected');
CREATE TYPE app.usage_direction AS ENUM ('used', 'returned');
CREATE TYPE app.usage_source AS ENUM ('ai_photo', 'tap_count');
CREATE TYPE app.usage_status AS ENUM ('proposed', 'confirmed', 'rejected', 'needs_check');
ALTER TYPE app.run_status OWNER TO app_owner;
ALTER TYPE app.step_event_kind OWNER TO app_owner;
ALTER TYPE app.proposal_status OWNER TO app_owner;
ALTER TYPE app.usage_direction OWNER TO app_owner;
ALTER TYPE app.usage_source OWNER TO app_owner;
ALTER TYPE app.usage_status OWNER TO app_owner;

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------

-- Hourly cost entered by hand until payroll exists (spec 6.1).
CREATE TABLE public.employees (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           uuid NOT NULL REFERENCES public.companies (id),
  display_name         text NOT NULL CHECK (btrim(display_name) <> ''),
  face_photo_path      text NOT NULL CHECK (btrim(face_photo_path) <> ''),
  hourly_cost_centimes bigint NOT NULL CHECK (hourly_cost_centimes >= 0),
  user_id              uuid,
  active               boolean NOT NULL DEFAULT true,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id)
);

CREATE TABLE public.products (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  name       text NOT NULL CHECK (btrim(name) <> ''),
  photo_path text NOT NULL CHECK (btrim(photo_path) <> ''),
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);

CREATE TABLE public.product_steps (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  product_id uuid NOT NULL,
  position   integer NOT NULL CHECK (position >= 1),
  name       text NOT NULL CHECK (btrim(name) <> ''),
  photo_path text NOT NULL CHECK (btrim(photo_path) <> ''),
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (product_id, position),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, product_id) REFERENCES public.products (company_id, id)
);
CREATE INDEX product_steps_company_idx ON public.product_steps (company_id);

CREATE TABLE public.production_runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  number          integer NOT NULL,
  year            integer NOT NULL,
  product_id      uuid NOT NULL,
  quantity        numeric(14,3) NOT NULL CHECK (quantity > 0),
  project_id      uuid, -- FK added with projects (Task 8)
  status          app.run_status NOT NULL DEFAULT 'open',
  is_abnormal     boolean NOT NULL DEFAULT false,
  abnormal_reason text,
  needs_check     boolean NOT NULL DEFAULT false,
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  closed_by       uuid,
  closed_at       timestamptz,
  UNIQUE (company_id, year, number),
  UNIQUE (company_id, id),
  CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
  FOREIGN KEY (company_id, product_id) REFERENCES public.products (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, closed_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX production_runs_product_idx ON public.production_runs (company_id, product_id, status);

CREATE TABLE public.step_events (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           uuid NOT NULL REFERENCES public.companies (id),
  client_event_id      uuid NOT NULL,
  run_id               uuid NOT NULL,
  step_id              uuid NOT NULL,
  employee_id          uuid NOT NULL,
  device_id            uuid,
  kind                 app.step_event_kind NOT NULL,
  device_at            timestamptz NOT NULL,
  server_at            timestamptz NOT NULL DEFAULT now(),
  hourly_cost_centimes bigint CHECK (hourly_cost_centimes >= 0),
  needs_check          boolean NOT NULL DEFAULT false,
  check_reason         text,
  created_by           uuid NOT NULL,
  UNIQUE (company_id, client_event_id),
  CHECK (needs_check = (check_reason IS NOT NULL)),
  CHECK ((kind = 'start') = (hourly_cost_centimes IS NOT NULL)),
  FOREIGN KEY (company_id, run_id) REFERENCES public.production_runs (company_id, id),
  FOREIGN KEY (company_id, step_id) REFERENCES public.product_steps (company_id, id),
  FOREIGN KEY (company_id, employee_id) REFERENCES public.employees (company_id, id),
  FOREIGN KEY (company_id, device_id) REFERENCES public.enrolled_devices (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX step_events_key_idx ON public.step_events (company_id, run_id, step_id, employee_id, device_at);
CREATE INDEX step_events_employee_idx ON public.step_events (company_id, employee_id, device_at);

-- The log of every AI call (spec 7). Owner-only reading.
CREATE TABLE public.ai_proposals (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  kind           text NOT NULL CHECK (btrim(kind) <> ''),
  source_ref     text,
  model          text NOT NULL CHECK (btrim(model) <> ''),
  input_tokens   integer NOT NULL CHECK (input_tokens >= 0),
  output_tokens  integer NOT NULL CHECK (output_tokens >= 0),
  cost_micro_usd bigint NOT NULL CHECK (cost_micro_usd >= 0),
  payload        jsonb NOT NULL,
  status         app.proposal_status NOT NULL DEFAULT 'proposed',
  decided_by     uuid,
  decided_at     timestamptz,
  created_by     uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, decided_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);

-- proposed_qty_base: what the worker / AI said. qty_base: what was confirmed (NULL until then).
CREATE TABLE public.material_usages (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL REFERENCES public.companies (id),
  client_event_id   uuid NOT NULL,
  run_id            uuid NOT NULL,
  item_id           uuid NOT NULL,
  location_id       uuid NOT NULL,
  batch_id          uuid,
  direction         app.usage_direction NOT NULL,
  proposed_qty_base numeric(14,3) NOT NULL CHECK (proposed_qty_base > 0),
  qty_base          numeric(14,3) CHECK (qty_base > 0),
  source            app.usage_source NOT NULL,
  photo_path        text,
  ai_proposal_id    uuid,
  employee_id       uuid NOT NULL,
  device_id         uuid,
  status            app.usage_status NOT NULL DEFAULT 'proposed',
  check_reason      text,
  decided_by        uuid,
  decided_at        timestamptz,
  stock_movement_id uuid REFERENCES public.stock_movements (id),
  created_by        uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, client_event_id),
  CHECK (source <> 'ai_photo' OR (photo_path IS NOT NULL AND btrim(photo_path) <> '' AND ai_proposal_id IS NOT NULL)),
  CHECK ((status = 'needs_check') = (check_reason IS NOT NULL)),
  CHECK ((status = 'confirmed') = (stock_movement_id IS NOT NULL AND qty_base IS NOT NULL)),
  FOREIGN KEY (company_id, run_id) REFERENCES public.production_runs (company_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, location_id) REFERENCES public.locations (company_id, id),
  FOREIGN KEY (company_id, item_id, batch_id) REFERENCES public.batches (company_id, item_id, id),
  FOREIGN KEY (company_id, ai_proposal_id) REFERENCES public.ai_proposals (company_id, id),
  FOREIGN KEY (company_id, employee_id) REFERENCES public.employees (company_id, id),
  FOREIGN KEY (company_id, device_id) REFERENCES public.enrolled_devices (company_id, id),
  FOREIGN KEY (company_id, decided_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX material_usages_run_idx ON public.material_usages (company_id, run_id, status);

ALTER TABLE public.employees OWNER TO app_owner;
ALTER TABLE public.products OWNER TO app_owner;
ALTER TABLE public.product_steps OWNER TO app_owner;
ALTER TABLE public.production_runs OWNER TO app_owner;
ALTER TABLE public.step_events OWNER TO app_owner;
ALTER TABLE public.ai_proposals OWNER TO app_owner;
ALTER TABLE public.material_usages OWNER TO app_owner;

-- ---------------------------------------------------------------------------------------------
-- Row Level Security and grants
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.production_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.step_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.material_usages ENABLE ROW LEVEL SECURITY;

-- Setup tables products / product_steps: every member reads, owner / office write (catalog pattern).
DO $$
DECLARE
  tb text;
BEGIN
  FOREACH tb IN ARRAY ARRAY['products', 'product_steps'] LOOP
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT TO app_user USING (company_id = (SELECT app.current_company_id()))',
      tb || '_select', tb);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR INSERT TO app_user WITH CHECK ('
      || 'company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) IN (''owner'', ''office''))',
      tb || '_insert', tb);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR UPDATE TO app_user '
      || 'USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) IN (''owner'', ''office'')) '
      || 'WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) IN (''owner'', ''office''))',
      tb || '_update', tb);
    EXECUTE format('GRANT SELECT, INSERT ON public.%I TO app_user', tb);
  END LOOP;
END $$;
GRANT UPDATE (name, photo_path, active) ON public.products TO app_user;
GRANT UPDATE (position, name, photo_path, active) ON public.product_steps TO app_user;

-- employees: rows for owner / office / checker; written by owner / office.
-- hourly_cost_centimes is writable but not readable by app_user (see employee_costs).
CREATE POLICY employees_select ON public.employees FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) IN ('owner', 'office', 'checker'));
CREATE POLICY employees_insert ON public.employees FOR INSERT TO app_user
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) IN ('owner', 'office'));
CREATE POLICY employees_update ON public.employees FOR UPDATE TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) IN ('owner', 'office'))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) IN ('owner', 'office'));
GRANT SELECT (id, company_id, display_name, face_photo_path, user_id, active, created_at) ON public.employees TO app_user;
GRANT INSERT (company_id, display_name, face_photo_path, hourly_cost_centimes, user_id, active) ON public.employees TO app_user;
GRANT UPDATE (display_name, face_photo_path, hourly_cost_centimes, user_id, active) ON public.employees TO app_user;

-- Hourly costs for owner / office (payroll setup). Runs as the view owner, so it filters itself.
CREATE VIEW public.employee_costs WITH (security_barrier = true) AS
  SELECT e.company_id, e.id, e.hourly_cost_centimes
    FROM public.employees e
   WHERE e.company_id = (SELECT app.current_company_id())
     AND (SELECT app.current_role()) IN ('owner', 'office');
ALTER VIEW public.employee_costs OWNER TO app_owner;
GRANT SELECT ON public.employee_costs TO app_user;

-- Runs, events, usages: every member reads; written only through app.* functions.
CREATE POLICY production_runs_select ON public.production_runs FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
GRANT SELECT ON public.production_runs TO app_user;

CREATE POLICY step_events_select ON public.step_events FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
GRANT SELECT (id, company_id, client_event_id, run_id, step_id, employee_id, device_id, kind, device_at, server_at,
              needs_check, check_reason, created_by)
  ON public.step_events TO app_user;

CREATE POLICY material_usages_select ON public.material_usages FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
GRANT SELECT ON public.material_usages TO app_user;

CREATE POLICY ai_proposals_select ON public.ai_proposals FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) = 'owner');
GRANT SELECT ON public.ai_proposals TO app_user;

-- ---------------------------------------------------------------------------------------------
-- Internal time maths (not granted to app_user). Callers pass the company they have checked.
-- ---------------------------------------------------------------------------------------------

-- Every counted start of the company with its end (NULL = still open).
CREATE FUNCTION app._step_intervals(p_company_id uuid)
  RETURNS TABLE (start_id uuid, run_id uuid, step_id uuid, employee_id uuid,
                 started_at timestamptz, ended_at timestamptz, hourly_cost_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH ev AS (
      SELECT e.id, e.run_id, e.step_id, e.employee_id, e.kind, e.device_at, e.hourly_cost_centimes,
             lead(e.kind) OVER w AS next_kind,
             lead(e.device_at) OVER w AS next_at
        FROM public.step_events e
       WHERE e.company_id = p_company_id
         AND (e.check_reason IS NULL OR e.check_reason = 'clock_ahead')
      WINDOW w AS (PARTITION BY e.run_id, e.step_id, e.employee_id ORDER BY e.device_at, e.server_at, e.id)
    )
    SELECT ev.id, ev.run_id, ev.step_id, ev.employee_id, ev.device_at,
           CASE WHEN ev.next_kind IN ('finish', 'auto_pause') THEN ev.next_at END,
           ev.hourly_cost_centimes
      FROM ev
     WHERE ev.kind = 'start'
  $$;

-- Minutes of every closed interval after the overlap split, one row per interval.
CREATE FUNCTION app._interval_minutes(p_company_id uuid)
  RETURNS TABLE (start_id uuid, run_id uuid, step_id uuid, employee_id uuid, minutes numeric, hourly_cost_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH iv AS (
      SELECT * FROM app._step_intervals(p_company_id) i WHERE i.ended_at > i.started_at
    ),
    pts AS (
      SELECT iv.employee_id, iv.started_at AS t FROM iv
      UNION
      SELECT iv.employee_id, iv.ended_at FROM iv
    ),
    slices AS (
      SELECT pts.employee_id, pts.t AS a, lead(pts.t) OVER (PARTITION BY pts.employee_id ORDER BY pts.t) AS b
        FROM pts
    ),
    cover AS (
      SELECT s.employee_id, s.a, s.b, count(*) AS n
        FROM slices s
        JOIN iv ON iv.employee_id = s.employee_id AND iv.started_at <= s.a AND iv.ended_at >= s.b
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

ALTER FUNCTION app._step_intervals(uuid) OWNER TO app_owner;
ALTER FUNCTION app._interval_minutes(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._step_intervals(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._interval_minutes(uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- Runs
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.create_production_run(p_product_id uuid, p_quantity numeric, p_project_id uuid DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_year integer;
    v_id uuid;
  BEGIN
    PERFORM app.require_role('owner', 'office');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.products p WHERE p.company_id = v_company AND p.id = p_product_id AND p.active) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_quantity IS NULL OR p_quantity <= 0 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_year := extract(year FROM (now() AT TIME ZONE 'Africa/Casablanca'))::integer;
    INSERT INTO public.production_runs (company_id, number, year, product_id, quantity, project_id, created_by)
    VALUES (v_company, app.next_document_number(v_company, 'production_run', v_year), v_year,
            p_product_id, p_quantity, p_project_id, app.current_user_id())
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

CREATE FUNCTION app.set_run_abnormal(p_run_id uuid, p_is_abnormal boolean, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_role('owner', 'office');
    IF p_is_abnormal IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.production_runs
       SET is_abnormal = p_is_abnormal,
           abnormal_reason = CASE WHEN p_is_abnormal THEN p_reason END
     WHERE company_id = app.current_company_id() AND id = p_run_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;

-- Needs: run open, no open interval, no usage still proposed or needs_check.
CREATE FUNCTION app.close_production_run(p_run_id uuid) RETURNS void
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
       OR EXISTS (SELECT 1 FROM public.material_usages u
                   WHERE u.company_id = v_company AND u.run_id = p_run_id AND u.status IN ('proposed', 'needs_check')) THEN
      RAISE EXCEPTION 'run_not_closable';
    END IF;
    UPDATE public.production_runs
       SET status = 'closed', closed_by = app.current_user_id(), closed_at = now()
     WHERE company_id = v_company AND id = p_run_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- Step events
-- ---------------------------------------------------------------------------------------------

-- Devices send start / finish. auto_pause is written only by app.auto_pause_open_steps.
CREATE FUNCTION app.record_step_event(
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

    -- Last counted event of the same run / step / employee at or before this device time.
    SELECT e.kind INTO v_prev FROM public.step_events e
     WHERE e.company_id = v_company AND e.run_id = p_run_id AND e.step_id = p_step_id
       AND e.employee_id = p_employee_id AND e.device_at <= p_device_at
       AND (e.check_reason IS NULL OR e.check_reason = 'clock_ahead')
     ORDER BY e.device_at DESC, e.server_at DESC, e.id DESC
     LIMIT 1;

    IF v_status <> 'open' THEN
      v_reason := 'run_closed';
    ELSIF p_kind = 'finish' AND v_prev IS DISTINCT FROM 'start' THEN
      v_reason := 'no_open_start';
    ELSIF p_kind = 'start' AND v_prev = 'start' THEN
      v_reason := 'already_started';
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

-- Closing time: every open interval (start before p_at) on an open run gets an auto_pause at p_at;
-- the run is marked needs_check. Returns how many were paused.
CREATE FUNCTION app.auto_pause_open_steps(p_at timestamptz) RETURNS integer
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
      SELECT i.run_id, i.step_id, i.employee_id
        FROM app._step_intervals(v_company) i
        JOIN public.production_runs r ON r.company_id = v_company AND r.id = i.run_id AND r.status = 'open'
       WHERE i.ended_at IS NULL AND i.started_at < p_at
    ),
    ins AS (
      INSERT INTO public.step_events (company_id, client_event_id, run_id, step_id, employee_id, device_id, kind,
                                      device_at, created_by)
      SELECT v_company, gen_random_uuid(), o.run_id, o.step_id, o.employee_id, NULL, 'auto_pause', p_at, app.current_user_id()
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

-- Minutes and labour per step and employee of one run. Labour is cost data: owner only.
-- labour_centimes = sum over intervals of round(minutes / 60 x hourly cost copied on the start).
CREATE FUNCTION app.run_step_minutes(p_run_id uuid)
  RETURNS TABLE (step_id uuid, employee_id uuid, minutes numeric, labour_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_role('owner');
    RETURN QUERY
      SELECT m.step_id, m.employee_id, sum(m.minutes), sum(round(m.minutes * m.hourly_cost_centimes / 60))::bigint
        FROM app._interval_minutes(app.current_company_id()) m
       WHERE m.run_id = p_run_id
       GROUP BY m.step_id, m.employee_id
       ORDER BY m.step_id, m.employee_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- AI log and material usage
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.log_ai_proposal(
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
    INSERT INTO public.ai_proposals (company_id, kind, source_ref, model, input_tokens, output_tokens, cost_micro_usd,
                                     payload, created_by)
    VALUES (app.current_company_id(), p_kind, p_source_ref, p_model, p_input_tokens, p_output_tokens, p_cost_micro_usd,
            p_payload, app.current_user_id())
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

CREATE FUNCTION app.propose_material_usage(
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

    SELECT r.status INTO v_status FROM public.production_runs r
     WHERE r.company_id = v_company AND r.id = p_run_id FOR SHARE;
    IF v_status IS NULL
       OR NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = p_item_id)
       OR NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.company_id = v_company AND e.id = p_employee_id) THEN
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
    v_qty := app.to_base_qty(p_item_id, p_unit_id, p_qty);

    INSERT INTO public.material_usages (
      company_id, client_event_id, run_id, item_id, location_id, direction, proposed_qty_base, source,
      photo_path, ai_proposal_id, employee_id, device_id, status, check_reason, created_by
    ) VALUES (
      v_company, p_client_event_id, p_run_id, p_item_id, v_location, p_direction, v_qty, p_source,
      p_photo_path, p_ai_proposal_id, p_employee_id, app.current_device_id(),
      CASE WHEN v_status = 'open' THEN 'proposed' ELSE 'needs_check' END::app.usage_status,
      CASE WHEN v_status = 'open' THEN NULL ELSE 'run_closed' END, app.current_user_id()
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

-- Confirms a proposed (or needs_check) line and posts stock through app.post_stock_movement:
-- used -> issue_production, returned -> return_production, carrying the run's project_id.
-- Short stock -> nothing posted, line needs_check / insufficient_stock. Run not open -> stays
-- needs_check / run_closed. Returns the resulting status.
CREATE FUNCTION app.confirm_material_usage(p_usage_id uuid, p_qty_base numeric DEFAULT NULL) RETURNS app.usage_status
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

    v_qty := coalesce(p_qty_base, u.proposed_qty_base)::numeric(14,3);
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

-- Rejects a proposed (or needs_check) line; nothing is posted. A linked AI proposal still
-- 'proposed' becomes 'rejected'. [Call: plan only says confirm marks it confirmed.]
CREATE FUNCTION app.reject_material_usage(p_usage_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    u public.material_usages%ROWTYPE;
  BEGIN
    PERFORM app.require_role('owner', 'office');
    v_company := app.current_company_id();
    SELECT * INTO u FROM public.material_usages mu WHERE mu.company_id = v_company AND mu.id = p_usage_id FOR UPDATE;
    IF u.id IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF u.status IN ('confirmed', 'rejected') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    UPDATE public.material_usages
       SET status = 'rejected', check_reason = NULL, decided_by = app.current_user_id(), decided_at = now()
     WHERE id = u.id;
    IF u.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'rejected', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = u.ai_proposal_id AND status = 'proposed';
    END IF;
  END
  $$;

-- For the worker's "pick your face" screen: active employees, no cost column. Every member.
CREATE FUNCTION app.list_employee_faces() RETURNS TABLE (id uuid, display_name text, face_photo_path text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_role('owner', 'office', 'checker', 'worker', 'warehouse', 'rep', 'driver');
    RETURN QUERY
      SELECT e.id, e.display_name, e.face_photo_path
        FROM public.employees e
       WHERE e.company_id = app.current_company_id() AND e.active
       ORDER BY e.display_name, e.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- Ownership and EXECUTE grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app.create_production_run(uuid, numeric, uuid) OWNER TO app_owner;
ALTER FUNCTION app.set_run_abnormal(uuid, boolean, text) OWNER TO app_owner;
ALTER FUNCTION app.close_production_run(uuid) OWNER TO app_owner;
ALTER FUNCTION app.record_step_event(uuid, uuid, uuid, uuid, app.step_event_kind, timestamptz) OWNER TO app_owner;
ALTER FUNCTION app.auto_pause_open_steps(timestamptz) OWNER TO app_owner;
ALTER FUNCTION app.run_step_minutes(uuid) OWNER TO app_owner;
ALTER FUNCTION app.log_ai_proposal(text, text, text, integer, integer, bigint, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.propose_material_usage(uuid, uuid, uuid, uuid, numeric, app.usage_direction, app.usage_source, uuid, text, uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.confirm_material_usage(uuid, numeric) OWNER TO app_owner;
ALTER FUNCTION app.reject_material_usage(uuid) OWNER TO app_owner;
ALTER FUNCTION app.list_employee_faces() OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.create_production_run(uuid, numeric, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_run_abnormal(uuid, boolean, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.close_production_run(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.record_step_event(uuid, uuid, uuid, uuid, app.step_event_kind, timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.auto_pause_open_steps(timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.run_step_minutes(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.log_ai_proposal(text, text, text, integer, integer, bigint, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.propose_material_usage(uuid, uuid, uuid, uuid, numeric, app.usage_direction, app.usage_source, uuid, text, uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.confirm_material_usage(uuid, numeric) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.reject_material_usage(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.list_employee_faces() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.create_production_run(uuid, numeric, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.set_run_abnormal(uuid, boolean, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.close_production_run(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.record_step_event(uuid, uuid, uuid, uuid, app.step_event_kind, timestamptz) TO app_user;
GRANT EXECUTE ON FUNCTION app.auto_pause_open_steps(timestamptz) TO app_user;
GRANT EXECUTE ON FUNCTION app.run_step_minutes(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.log_ai_proposal(text, text, text, integer, integer, bigint, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.propose_material_usage(uuid, uuid, uuid, uuid, numeric, app.usage_direction, app.usage_source, uuid, text, uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.confirm_material_usage(uuid, numeric) TO app_user;
GRANT EXECUTE ON FUNCTION app.reject_material_usage(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.list_employee_faces() TO app_user;

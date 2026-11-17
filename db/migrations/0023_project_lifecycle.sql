-- 0023: project lifecycle — close, cancel, reopen, and blocks on closed projects (Plan 3 Task 5).
--
--   app.close_project(p)          accepted -> closed, closed_at set. Draft, or an open run on it ->
--                                 project_not_closable; already closed / cancelled -> already_decided.
--   app.cancel_project(p, reason) draft / accepted -> cancelled, cancel_reason stored (trimmed; blank
--                                 -> invalid_event). Open run -> project_not_closable; closed /
--                                 cancelled -> already_decided.
--   app.reopen_project(p)         closed -> accepted, closed_at NULL; the budget stays frozen
--                                 (frozen_at untouched). Cancelled -> already_decided; draft /
--                                 accepted (nothing to reopen) -> invalid_transition.
--   All three: projects.close (requires projects.manage; no template, owner only until ticked).
--   Another company's project -> not_found. One UPDATE per call, so one audit row per change.
--
--   app._require_open_project(p)  internal: NULL passes; closed / cancelled -> project_closed;
--                                 missing / other company -> not_found. Takes a share lock on the
--                                 project row, so it cannot cross a concurrent close / cancel (which
--                                 lock the row for update and then look for open runs).
--   Called by create_production_run, assign_run_to_project (target) and _post_stock_movement (when
--   a project is given; after its own foreign-project check, which still answers invalid_movement).
--   Later document functions (Tasks 7-13) call it too.
--
-- Costs stay on a cancelled or closed project (the work was real) and stay readable.

-- ---------------------------------------------------------------------------------------------
-- 1. Permission and column
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe) VALUES
  ('projects.close', '{projects.manage}', false);

ALTER TABLE public.projects
  ADD COLUMN cancel_reason text,
  ADD CONSTRAINT projects_cancel_reason_check CHECK (
    (cancel_reason IS NULL OR btrim(cancel_reason) <> '')
    AND ((status = 'cancelled') = (cancel_reason IS NOT NULL)));

-- Readable like the other non-price columns of projects.
GRANT SELECT (cancel_reason) ON public.projects TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. The block
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._require_open_project(p_project_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status app.project_status;
  BEGIN
    IF p_project_id IS NULL THEN
      RETURN;
    END IF;
    SELECT p.status INTO v_status FROM public.projects p
     WHERE p.company_id = app.current_company_id() AND p.id = p_project_id
       FOR SHARE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status IN ('closed', 'cancelled') THEN
      RAISE EXCEPTION 'project_closed';
    END IF;
  END
  $$;
ALTER FUNCTION app._require_open_project(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._require_open_project(uuid) FROM PUBLIC;

-- Same as the function in force (0007 body, 0013 guard), plus the block. A project of another
-- company now answers not_found here (it was a raw foreign-key error).
CREATE OR REPLACE FUNCTION app.create_production_run(p_product_id uuid, p_quantity numeric, p_project_id uuid DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_year integer;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('production.manage');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.products p WHERE p.company_id = v_company AND p.id = p_product_id AND p.active) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_quantity IS NULL OR p_quantity <= 0 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._require_open_project(p_project_id);
    v_year := extract(year FROM (now() AT TIME ZONE 'Africa/Casablanca'))::integer;
    INSERT INTO public.production_runs (company_id, number, year, product_id, quantity, project_id, created_by)
    VALUES (v_company, app.next_document_number(v_company, 'production_run', v_year), v_year,
            p_product_id, p_quantity, p_project_id, app.current_user_id())
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- Same as the function in force (0011 body, 0013 guard), plus the block on the target project.
CREATE OR REPLACE FUNCTION app.assign_run_to_project(p_run_id uuid, p_project_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('projects.assign_run');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._require_open_project(p_project_id);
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

-- Same as 0020, plus the block after the foreign-project check (project row before the company
-- row, item_costs and stock_levels: the lock order of the plan).
CREATE OR REPLACE FUNCTION app._post_stock_movement(
  p_item_id uuid,
  p_location_id uuid,
  p_batch_id uuid,
  p_type app.movement_type,
  p_qty_base numeric,
  p_total_value_centimes bigint,
  p_source_type text,
  p_source_id uuid,
  p_project_id uuid DEFAULT NULL,
  p_occurred_at timestamptz DEFAULT now(),
  p_vat_centimes bigint DEFAULT 0
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_basis app.cost_basis;
    v_qty numeric(14,3);   -- signed
    v_value bigint;        -- signed
    v_abs numeric(14,3);
    v_total_qty numeric;
    v_total_value bigint;
    v_level numeric;
    v_price numeric;
    v_id uuid;
  BEGIN
    v_company := app.current_company_id();
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;

    IF p_type IS NULL OR p_qty_base IS NULL OR p_location_id IS NULL
       OR p_type IN ('transfer_out', 'transfer_in', 'to_damaged', 'revaluation', 'reversal') THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    v_abs := abs(p_qty_base)::numeric(14,3);
    IF v_abs = 0 OR (p_type <> 'adjustment' AND p_qty_base < 0) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF p_type IN ('opening', 'receipt') THEN
      -- p_total_value_centimes is the TTC line total; the VAT inside it is 0 .. total.
      IF p_total_value_centimes IS NULL OR p_total_value_centimes < 0
         OR p_vat_centimes IS NULL OR p_vat_centimes < 0 OR p_vat_centimes > p_total_value_centimes THEN
        RAISE EXCEPTION 'invalid_movement';
      END IF;
    ELSIF p_type = 'production_output' THEN
      IF p_total_value_centimes IS NULL OR p_total_value_centimes < 0 OR p_vat_centimes IS DISTINCT FROM 0 THEN
        RAISE EXCEPTION 'invalid_movement';
      END IF;
    ELSIF p_total_value_centimes IS NOT NULL OR p_vat_centimes IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    PERFORM app._check_item_batch(v_company, p_item_id, p_batch_id);
    IF p_project_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    PERFORM app._require_open_project(p_project_id);

    -- Share lock: a concurrent set_company_cost_basis waits for this movement (then basis_locked).
    SELECT c.cost_basis INTO v_basis FROM public.companies c WHERE c.id = v_company FOR SHARE;

    SELECT o_qty, o_value INTO v_total_qty, v_total_value FROM app._lock_item_costs(v_company, p_item_id);
    v_level := app._lock_level(v_company, p_item_id, p_location_id, p_batch_id);

    IF p_type IN ('opening', 'receipt') THEN
      v_qty := v_abs;
      IF v_basis = 'ht' THEN
        v_value := p_total_value_centimes - p_vat_centimes;
      ELSE
        v_value := p_total_value_centimes;
      END IF;
    ELSIF p_type = 'production_output' THEN
      v_qty := v_abs;
      v_value := p_total_value_centimes;
    ELSIF p_type IN ('return_production', 'customer_return') OR (p_type = 'adjustment' AND p_qty_base > 0) THEN
      v_qty := v_abs;
      IF v_total_qty > 0 THEN
        v_value := round(v_abs * v_total_value / v_total_qty)::bigint;
      ELSE
        v_price := app._last_purchase_price(v_company, p_item_id);
        v_value := coalesce(round(v_abs * v_price)::bigint, 0);
      END IF;
    ELSE -- issue_production, delivery, supplier_return, negative adjustment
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
      company_id, item_id, location_id, batch_id, movement_type, qty_base, value_centimes, vat_centimes,
      source_type, source_id, project_id, occurred_at, created_by
    ) VALUES (
      v_company, p_item_id, p_location_id, p_batch_id, p_type, v_qty, v_value, coalesce(p_vat_centimes, 0),
      p_source_type, p_source_id, p_project_id, coalesce(p_occurred_at, now()), app.current_user_id()
    ) RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Close, cancel, reopen
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.close_project(p_project_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_status app.project_status;
  BEGIN
    PERFORM app.require_permission('projects.close');
    v_company := app.current_company_id();
    SELECT p.status INTO v_status FROM public.projects p
     WHERE p.company_id = v_company AND p.id = p_project_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status IN ('closed', 'cancelled') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF v_status <> 'accepted'
       OR EXISTS (SELECT 1 FROM public.production_runs r
                   WHERE r.company_id = v_company AND r.project_id = p_project_id AND r.status = 'open') THEN
      RAISE EXCEPTION 'project_not_closable';
    END IF;
    UPDATE public.projects
       SET status = 'closed', closed_at = now()
     WHERE company_id = v_company AND id = p_project_id;
  END
  $$;

CREATE FUNCTION app.cancel_project(p_project_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_status app.project_status;
  BEGIN
    PERFORM app.require_permission('projects.close');
    v_company := app.current_company_id();
    SELECT p.status INTO v_status FROM public.projects p
     WHERE p.company_id = v_company AND p.id = p_project_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status IN ('closed', 'cancelled') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_reason IS NULL OR btrim(p_reason) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF EXISTS (SELECT 1 FROM public.production_runs r
                WHERE r.company_id = v_company AND r.project_id = p_project_id AND r.status = 'open') THEN
      RAISE EXCEPTION 'project_not_closable';
    END IF;
    UPDATE public.projects
       SET status = 'cancelled', cancel_reason = btrim(p_reason)
     WHERE company_id = v_company AND id = p_project_id;
  END
  $$;

CREATE FUNCTION app.reopen_project(p_project_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_status app.project_status;
  BEGIN
    PERFORM app.require_permission('projects.close');
    v_company := app.current_company_id();
    SELECT p.status INTO v_status FROM public.projects p
     WHERE p.company_id = v_company AND p.id = p_project_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status = 'cancelled' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF v_status <> 'closed' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    UPDATE public.projects
       SET status = 'accepted', closed_at = NULL
     WHERE company_id = v_company AND id = p_project_id;
  END
  $$;

ALTER FUNCTION app.close_project(uuid) OWNER TO app_owner;
ALTER FUNCTION app.cancel_project(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.reopen_project(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.close_project(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.cancel_project(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.reopen_project(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.close_project(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.cancel_project(uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.reopen_project(uuid) TO app_user;

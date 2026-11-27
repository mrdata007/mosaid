-- 0680: Fabrication (trade swarm W2-E) — the run's store, and cancelling a run made by mistake.
--
-- FAB-07.1. Poste de travail sent every material line without a place, so the database put it on
--   the default warehouse; a workshop that keeps its wood in its own store ("Atelier Finition")
--   got "Pas assez de stock à cet emplacement". A run now has a store:
--     * production_runs.location_id (NULL = the default warehouse, as before).
--     * app.create_production_run_once(event, product, qty, project, location): the 4-argument
--       version plus the store (active, not the damaged store, not a chantier's site store; else
--       invalid_movement). NULL ->
--       exactly the 4-argument version (same replay hash).
--     * the shop phone reads the store with the board and sends it with each line; the office
--       entry (0681) and the close dialog default to it.
--
-- FAB-07.3. A run created by mistake could not be cancelled (the 'cancelled' state had no way in).
--   app.cancel_production_run(run, reason) production.manage:
--     * reason required (1-500 characters after trim) -> else invalid_event;
--     * the run must be open -> else invalid_transition;
--     * no confirmed material line (stock moved for it; a reversed line counts as rejected) ->
--       else run_has_usage: reverse the lines first;
--     * nobody on a step right now -> else run_not_closable;
--     * the lines still waiting (proposed / needs_check) are rejected with it;
--     * the step events still waiting a decision (past_event / long_interval, as the close refuses
--       them) are rejected with it, so no labour is added after the cancel. The time really worked
--       stays: app.project_actuals keeps counting a cancelled run's minutes (lead decision, PR #65);
--     * cancelled_by / cancelled_at / cancel_reason are kept on the run (audited row; the status
--       change shows in the chatter).

-- ---------------------------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.production_runs
  ADD COLUMN location_id uuid,
  ADD COLUMN cancelled_by uuid,
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancel_reason text;

ALTER TABLE public.production_runs
  ADD CONSTRAINT production_runs_location_fk FOREIGN KEY (company_id, location_id) REFERENCES public.locations (company_id, id),
  ADD CONSTRAINT production_runs_cancelled_by_fk FOREIGN KEY (company_id, cancelled_by) REFERENCES public.memberships (company_id, user_id),
  -- cancelled_at only on a cancelled run (rows from before keep NULL: always true for them)
  ADD CONSTRAINT production_runs_cancel_check CHECK (cancelled_at IS NULL OR status = 'cancelled');

-- ---------------------------------------------------------------------------------------------
-- 2. A new run with its store
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.create_production_run_once(p_event uuid, p_product_id uuid, p_quantity numeric, p_project_id uuid, p_location_id uuid)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('production.manage');
    IF p_location_id IS NULL THEN
      RETURN app.create_production_run_once(p_event, p_product_id, p_quantity, p_project_id);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.locations l
                    WHERE l.company_id = app.current_company_id() AND l.id = p_location_id
                      AND l.active AND l.kind NOT IN ('damaged', 'site')) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF p_event IS NOT NULL THEN
      h := md5(jsonb_build_array(p_product_id, p_quantity::numeric(14,3), p_project_id, p_location_id)::text);
      v := app._event_begin(p_event, 'run_create', h);
      IF v IS NOT NULL THEN
        RETURN v;
      END IF;
    END IF;
    v := app.create_production_run(p_product_id, p_quantity, p_project_id);
    UPDATE public.production_runs r SET location_id = p_location_id
     WHERE r.company_id = app.current_company_id() AND r.id = v;
    IF p_event IS NOT NULL THEN
      PERFORM app._event_end(p_event, 'run_create', h, v);
    END IF;
    RETURN v;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Cancel an open run
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.cancel_production_run(p_run_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_reason text;
    r public.production_runs%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('production.manage');
    v_company := app.current_company_id();
    v_reason := btrim(coalesce(p_reason, ''));
    IF v_reason = '' OR char_length(v_reason) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- Same lock as close: the run row first (a confirm waits on its share lock, then sees 'cancelled').
    SELECT * INTO r FROM public.production_runs pr
     WHERE pr.company_id = v_company AND pr.id = p_run_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'open' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF EXISTS (SELECT 1 FROM public.material_usages u
                WHERE u.company_id = v_company AND u.run_id = p_run_id AND u.status = 'confirmed') THEN
      RAISE EXCEPTION 'run_has_usage';
    END IF;
    IF EXISTS (SELECT 1 FROM app._step_intervals(v_company) i WHERE i.run_id = p_run_id AND i.ended_at IS NULL) THEN
      RAISE EXCEPTION 'run_not_closable';
    END IF;

    UPDATE public.material_usages
       SET status = 'rejected', check_reason = NULL, decided_by = app.current_user_id(), decided_at = now()
     WHERE company_id = v_company AND run_id = p_run_id AND status IN ('proposed', 'needs_check');
    UPDATE public.step_events e
       SET needs_check = false, decision = 'rejected', decided_by = app.current_user_id(), decided_at = now()
     WHERE e.company_id = v_company AND e.run_id = p_run_id AND e.needs_check
       AND e.check_reason IN ('past_event', 'long_interval') AND e.decision IS NULL;
    UPDATE public.ai_proposals a
       SET status = 'rejected', decided_by = app.current_user_id(), decided_at = now()
     WHERE a.company_id = v_company AND a.status = 'proposed'
       AND a.id IN (SELECT u.ai_proposal_id FROM public.material_usages u
                     WHERE u.company_id = v_company AND u.run_id = p_run_id AND u.ai_proposal_id IS NOT NULL);

    UPDATE public.production_runs
       SET status = 'cancelled', cancelled_by = app.current_user_id(), cancelled_at = now(), cancel_reason = v_reason
     WHERE company_id = v_company AND id = p_run_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Ownership and grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.create_production_run_once(uuid,uuid,numeric,uuid,uuid)',
    'app.cancel_production_run(uuid,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;

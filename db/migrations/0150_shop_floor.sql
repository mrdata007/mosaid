-- 0150: the worker's shop-floor screen (plan 4 Block B, Task 9; web build).
--
-- 1. "Terminé": a finish tap may say "this step is finished for the run". It is the same finish event as
--    app.record_step_event (one client_event_id, same checks, same minutes), with step_events.marks_done set.
--    app.finish_step_done(client_event_id, run, step, employee, device_at), production.draft (shop-safe).
--    Replay: the same client_event_id returns the same event; the mark is set only on a finish row that this
--    caller wrote for that run / step / employee (a start's id, or someone else's id, marks nothing).
-- 2. When is a step done: nobody is on it now (the running rule of app.open_runs, 0039), and a done mark in
--    the sequence (app._step_in_sequence) comes at or after the step's last start in the sequence. A new start
--    opens the step again; the history is kept (nothing is deleted or rewritten).
-- 3. app.shopfloor_board(): what the worker's screen shows in one read (production.draft, the shop phone
--    included): open runs oldest first, product name and photo, the product's active steps in order with
--    their name, photo, who is on them (employee ids) and done. No cost, no stock figure, no price.
--    Every member already reads runs, products, steps and step events (0007), so this read shows nothing new;
--    it is guarded by production.draft because only the shop floor needs it.
-- Guard list (0013's every-function list cannot be edited): finish_step_done and shopfloor_board =
-- app.require_permission('production.draft').

ALTER TABLE public.step_events ADD COLUMN marks_done boolean NOT NULL DEFAULT false;
ALTER TABLE public.step_events ADD CONSTRAINT step_events_marks_done_check CHECK (NOT marks_done OR kind = 'finish');
GRANT SELECT (marks_done) ON public.step_events TO app_user;

CREATE FUNCTION app.finish_step_done(
  p_client_event_id uuid,
  p_run_id uuid,
  p_step_id uuid,
  p_employee_id uuid,
  p_device_at timestamptz
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('production.draft');
    v_id := app.record_step_event(p_client_event_id, p_run_id, p_step_id, p_employee_id, 'finish', p_device_at);
    UPDATE public.step_events e
       SET marks_done = true
     WHERE e.company_id = app.current_company_id() AND e.id = v_id AND e.kind = 'finish' AND NOT e.marks_done
       AND e.run_id = p_run_id AND e.step_id = p_step_id AND e.employee_id = p_employee_id
       AND e.created_by = app.current_user_id();
    RETURN v_id;
  END
  $$;

CREATE FUNCTION app.shopfloor_board()
  RETURNS TABLE (run_id uuid, number integer, year integer, quantity numeric, created_at timestamptz,
                 product_id uuid, product_name text, product_photo_path text, steps jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('production.draft');
    v_company := app.current_company_id();
    RETURN QUERY
      WITH st AS (
        SELECT r.id AS run_id, s.id AS step_id, s.position, s.name, s.photo_path,
               coalesce((
                 SELECT jsonb_agg(l.employee_id ORDER BY l.employee_id)
                   FROM (SELECT DISTINCT ON (e.employee_id) e.employee_id, e.kind
                           FROM public.step_events e
                          WHERE e.company_id = v_company AND e.run_id = r.id AND e.step_id = s.id
                            AND app._step_in_sequence(e.check_reason, e.decision)
                          ORDER BY e.employee_id, e.device_at DESC, e.server_at DESC, e.id DESC) l
                  WHERE l.kind = 'start'), '[]'::jsonb) AS running,
               EXISTS (
                 SELECT 1 FROM public.step_events d
                  WHERE d.company_id = v_company AND d.run_id = r.id AND d.step_id = s.id AND d.marks_done
                    AND app._step_in_sequence(d.check_reason, d.decision)
                    AND d.device_at >= coalesce((
                          SELECT max(b.device_at) FROM public.step_events b
                           WHERE b.company_id = v_company AND b.run_id = r.id AND b.step_id = s.id AND b.kind = 'start'
                             AND app._step_in_sequence(b.check_reason, b.decision)), '-infinity'::timestamptz)
               ) AS marked
          FROM public.production_runs r
          JOIN public.product_steps s ON s.company_id = v_company AND s.product_id = r.product_id AND s.active
         WHERE r.company_id = v_company AND r.status = 'open'
      )
      SELECT r.id, r.number, r.year, r.quantity, r.created_at, p.id, p.name, p.photo_path,
             coalesce((
               SELECT jsonb_agg(jsonb_build_object(
                        'step_id', st.step_id, 'position', st.position, 'name', st.name, 'photo_path', st.photo_path,
                        'running', st.running, 'done', st.marked AND jsonb_array_length(st.running) = 0)
                      ORDER BY st.position)
                 FROM st WHERE st.run_id = r.id), '[]'::jsonb)
        FROM public.production_runs r
        JOIN public.products p ON p.company_id = r.company_id AND p.id = r.product_id
       WHERE r.company_id = v_company AND r.status = 'open'
       ORDER BY r.created_at, r.id;
  END
  $$;

ALTER FUNCTION app.finish_step_done(uuid, uuid, uuid, uuid, timestamptz) OWNER TO app_owner;
ALTER FUNCTION app.shopfloor_board() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.finish_step_done(uuid, uuid, uuid, uuid, timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.shopfloor_board() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.finish_step_done(uuid, uuid, uuid, uuid, timestamptz) TO app_user;
GRANT EXECUTE ON FUNCTION app.shopfloor_board() TO app_user;

-- Fractionner plans work only. Each run keeps its own history, steps, consumption and output.
ALTER TABLE public.production_runs
  ADD COLUMN IF NOT EXISTS split_from_id uuid,
  ADD COLUMN IF NOT EXISTS split_reason text;
DO $constraints$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.production_runs'::regclass AND conname = 'production_runs_split_fk') THEN
    ALTER TABLE public.production_runs ADD CONSTRAINT production_runs_split_fk
      FOREIGN KEY (company_id, split_from_id) REFERENCES public.production_runs (company_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.production_runs'::regclass AND conname = 'production_runs_split_reason') THEN
    ALTER TABLE public.production_runs ADD CONSTRAINT production_runs_split_reason CHECK (
      (split_from_id IS NULL AND split_reason IS NULL)
      OR (split_from_id IS NOT NULL AND split_from_id <> id AND split_reason IS NOT NULL AND char_length(btrim(split_reason)) BETWEEN 1 AND 500)
    );
  END IF;
END
$constraints$;
CREATE INDEX IF NOT EXISTS production_runs_split_children ON public.production_runs (company_id, split_from_id) WHERE split_from_id IS NOT NULL;

-- An estimate line has one production order. Its planned quantity must stay intact.
CREATE OR REPLACE FUNCTION app.run_can_replan(p_run_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp AS $$
    SELECT app.has_permission('production.manage') AND EXISTS (
      SELECT 1 FROM public.production_runs r
       WHERE r.id = p_run_id AND r.company_id = app.current_company_id()
         AND r.status = 'open' AND NOT r.is_abnormal AND NOT r.needs_check
         AND NOT EXISTS (SELECT 1 FROM public.step_events e WHERE e.company_id = r.company_id AND e.run_id = r.id)
         AND NOT EXISTS (SELECT 1 FROM public.material_usages u WHERE u.company_id = r.company_id AND u.run_id = r.id)
         AND NOT EXISTS (SELECT 1 FROM public.calc_run_links l WHERE l.company_id = r.company_id AND l.run_id = r.id)
    )
  $$;

CREATE OR REPLACE FUNCTION app.split_production_run_once(p_event uuid, p_run_id uuid, p_expected numeric, p_quantity numeric, p_reason text)
  RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp AS $$
  DECLARE
    r public.production_runs%ROWTYPE;
    v_reason text := btrim(coalesce(p_reason, ''));
    h text;
    v uuid;
  BEGIN
    PERFORM app.require_permission('production.manage');
    IF p_event IS NULL OR char_length(v_reason) NOT BETWEEN 1 AND 500 OR p_expected IS NULL OR p_quantity IS NULL
       OR p_quantity <= 0 OR p_quantity >= p_expected OR p_expected >= 100000000000
       OR p_quantity <> round(p_quantity, 3) OR p_expected <> round(p_expected, 3) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := md5(jsonb_build_array('split'::text, p_run_id, p_expected::numeric(14,3), p_quantity::numeric(14,3), v_reason)::text);
    v := app._event_begin(p_event, 'run_create', h);
    IF v IS NOT NULL THEN RETURN v; END IF;
    SELECT * INTO r FROM public.production_runs
     WHERE company_id = app.current_company_id() AND id = p_run_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    IF r.quantity <> p_expected OR NOT app.run_can_replan(p_run_id) THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    v := app.create_production_run_once(NULL, r.product_id, p_quantity, r.project_id, r.location_id);
    UPDATE public.production_runs SET quantity = r.quantity - p_quantity
     WHERE company_id = r.company_id AND id = r.id;
    UPDATE public.production_runs SET split_from_id = r.id, split_reason = v_reason
     WHERE company_id = r.company_id AND id = v;
    RETURN app._event_end(p_event, 'run_create', h, v);
  END
  $$;

-- Supprimer is cancellation of an untouched order. Ordinary Annuler keeps the existing checks.
CREATE OR REPLACE FUNCTION app.cancel_production_run(p_run_id uuid, p_reason text, p_untouched_quantity numeric) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp AS $$
  DECLARE
    v_quantity numeric;
  BEGIN
    IF p_untouched_quantity IS NOT NULL THEN
      PERFORM app.require_permission('production.manage');
      SELECT quantity INTO v_quantity FROM public.production_runs
       WHERE company_id = app.current_company_id() AND id = p_run_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
      IF v_quantity <> p_untouched_quantity OR NOT app.run_can_replan(p_run_id) THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    END IF;
    PERFORM app.cancel_production_run(p_run_id, p_reason);
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.run_can_replan(uuid)',
    'app.split_production_run_once(uuid,uuid,numeric,numeric,text)',
    'app.cancel_production_run(uuid,text,numeric)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;

-- W5-2a: Cash forecast switch, permission, and recurring fixed items (spec 2026-12-03-w5-architecture.md §2.1-2.2).
-- Zero ledger postings. All plans. No PIN.
--   * public.companies.cash_forecast boolean DEFAULT false + live app.cash_forecast_enabled() + owner op app.set_cash_forecast(boolean).
--   * Permission cash_forecast.manage (requires payments.view; granted to admin, finance, legacy office; owner has all).
--   * public.cash_recurring_items: RLS enabled & forced, owner app_owner, policy TO app_owner, audited via app.audit_row(),
--     created_by references app.company_record_actors(company_id, user_id) so company clones copy cleanly.
--   * CRUD functions: app.cash_recurring_list, app.cash_recurring_create, app.cash_recurring_update, app.cash_recurring_archive
--     (all plpgsql, SECURITY DEFINER, blocked on AI/connector channels via app._payroll_wall()).

-- ---------------------------------------------------------------------------------------------
-- 1. Company switch (default false, all plans, owner-only toggle)
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.companies ADD COLUMN cash_forecast boolean NOT NULL DEFAULT false;
GRANT SELECT (cash_forecast) ON public.companies TO app_user;

COMMENT ON COLUMN public.companies.cash_forecast IS
  'Per-company rollout switch for W5-2 cash forecast (1190). Default false; written only by app.set_cash_forecast.';

CREATE FUNCTION app.cash_forecast_enabled() RETURNS boolean
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT coalesce((SELECT c.cash_forecast FROM public.companies c WHERE c.id = app.current_company_id()), false)
$$;

CREATE FUNCTION app.set_cash_forecast(p_on boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._payroll_wall();
  IF NOT app.is_owner() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  IF p_on IS NULL THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  UPDATE public.companies SET cash_forecast = p_on
   WHERE id = app.current_company_id() AND cash_forecast IS DISTINCT FROM p_on;
  RETURN p_on;
END $$;

ALTER FUNCTION app.cash_forecast_enabled() OWNER TO app_owner;
ALTER FUNCTION app.set_cash_forecast(boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.cash_forecast_enabled(), app.set_cash_forecast(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cash_forecast_enabled(), app.set_cash_forecast(boolean) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Permission cash_forecast.manage
-- ---------------------------------------------------------------------------------------------
INSERT INTO public.permissions (code, requires, shop_safe, connector_safe) VALUES
  ('cash_forecast.manage', '{payments.view}', false, false);

INSERT INTO public.template_role_permissions (template_key, permission_code) VALUES
  ('admin',   'cash_forecast.manage'),
  ('finance', 'cash_forecast.manage'),
  ('office',  'cash_forecast.manage');

-- Existing companies: grant to admin / finance / office roles that already hold payments.view.
INSERT INTO public.role_permissions (company_id, role_id, permission_code)
SELECT r.company_id, r.id, 'cash_forecast.manage'
  FROM public.company_roles r
 WHERE r.template_key IN ('admin', 'finance', 'office')
   AND EXISTS (
     SELECT 1 FROM public.role_permissions p
      WHERE p.role_id = r.id AND p.permission_code = 'payments.view'
   )
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------------------------
-- 3. Table public.cash_recurring_items
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.cash_recurring_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  label           text NOT NULL CHECK (label = btrim(label) AND char_length(label) BETWEEN 1 AND 200),
  direction       text NOT NULL CHECK (direction IN ('out', 'in')),
  amount_centimes bigint NOT NULL CHECK (amount_centimes > 0 AND amount_centimes <= 1000000000000),
  category        text NOT NULL CHECK (category IN ('rent', 'loan', 'leasing', 'utilities', 'insurance', 'accountant', 'tax', 'other')),
  frequency       text NOT NULL CHECK (frequency IN ('monthly', 'quarterly', 'yearly')),
  day_of_month    smallint NOT NULL CHECK (day_of_month BETWEEN 1 AND 31),
  start_on        date NOT NULL,
  end_on          date CHECK (end_on IS NULL OR end_on >= start_on),
  active          boolean NOT NULL DEFAULT true,
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES app.company_record_actors (company_id, user_id)
);

CREATE INDEX cash_recurring_items_co_active_idx
  ON public.cash_recurring_items (company_id, active, start_on);

ALTER TABLE public.cash_recurring_items OWNER TO app_owner;
ALTER TABLE public.cash_recurring_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_recurring_items FORCE ROW LEVEL SECURITY;
CREATE POLICY cash_recurring_items_company ON public.cash_recurring_items FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()))
  WITH CHECK (company_id = (SELECT app.current_company_id()));
REVOKE ALL ON public.cash_recurring_items FROM PUBLIC, app_user;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.cash_recurring_items
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- 4. Recurring items CRUD functions (plpgsql, SECURITY DEFINER, AI-walled)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app._cash_recurring_guard() RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._payroll_wall();
  PERFORM app.require_permission('cash_forecast.manage');
  IF NOT app.cash_forecast_enabled() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
END $$;

CREATE FUNCTION app.cash_recurring_list(p_include_inactive boolean DEFAULT false) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
BEGIN
  PERFORM app._cash_recurring_guard();
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', i.id,
      'label', i.label,
      'direction', i.direction,
      'amountCentimes', i.amount_centimes,
      'category', i.category,
      'frequency', i.frequency,
      'dayOfMonth', i.day_of_month,
      'startOn', i.start_on,
      'endOn', i.end_on,
      'active', i.active,
      'createdAt', i.created_at
    ) ORDER BY i.active DESC, lower(i.label), i.id), '[]'::jsonb)
      FROM public.cash_recurring_items i
     WHERE i.company_id = c
       AND (coalesce(p_include_inactive, false) OR i.active)
  );
END $$;

CREATE FUNCTION app.cash_recurring_create(
  p_label text,
  p_direction text,
  p_amount_centimes bigint,
  p_category text,
  p_frequency text,
  p_day_of_month integer,
  p_start_on date,
  p_end_on date DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  v_label text := nullif(btrim(p_label), '');
  v_id uuid;
BEGIN
  PERFORM app._cash_recurring_guard();
  IF v_label IS NULL OR char_length(v_label) > 200 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_direction IS NULL OR p_direction NOT IN ('out', 'in') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 OR p_amount_centimes > 1000000000000 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  IF p_category IS NULL OR p_category NOT IN ('rent', 'loan', 'leasing', 'utilities', 'insurance', 'accountant', 'tax', 'other') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_frequency IS NULL OR p_frequency NOT IN ('monthly', 'quarterly', 'yearly') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_day_of_month IS NULL OR p_day_of_month NOT BETWEEN 1 AND 31 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_start_on IS NULL OR (p_end_on IS NOT NULL AND p_end_on < p_start_on) THEN
    RAISE EXCEPTION 'invalid_date';
  END IF;

  INSERT INTO public.cash_recurring_items (
    company_id, label, direction, amount_centimes, category, frequency, day_of_month, start_on, end_on, created_by
  ) VALUES (
    c, v_label, p_direction, p_amount_centimes, p_category, p_frequency, p_day_of_month::smallint, p_start_on, p_end_on, app.current_user_id()
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END $$;

CREATE FUNCTION app.cash_recurring_update(
  p_id uuid,
  p_label text,
  p_direction text,
  p_amount_centimes bigint,
  p_category text,
  p_frequency text,
  p_day_of_month integer,
  p_start_on date,
  p_end_on date DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  v_label text := nullif(btrim(p_label), '');
  v_id uuid;
BEGIN
  PERFORM app._cash_recurring_guard();
  IF p_id IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF v_label IS NULL OR char_length(v_label) > 200 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_direction IS NULL OR p_direction NOT IN ('out', 'in') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 OR p_amount_centimes > 1000000000000 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  IF p_category IS NULL OR p_category NOT IN ('rent', 'loan', 'leasing', 'utilities', 'insurance', 'accountant', 'tax', 'other') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_frequency IS NULL OR p_frequency NOT IN ('monthly', 'quarterly', 'yearly') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_day_of_month IS NULL OR p_day_of_month NOT BETWEEN 1 AND 31 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_start_on IS NULL OR (p_end_on IS NOT NULL AND p_end_on < p_start_on) THEN
    RAISE EXCEPTION 'invalid_date';
  END IF;

  UPDATE public.cash_recurring_items
     SET label = v_label,
         direction = p_direction,
         amount_centimes = p_amount_centimes,
         category = p_category,
         frequency = p_frequency,
         day_of_month = p_day_of_month::smallint,
         start_on = p_start_on,
         end_on = p_end_on
   WHERE company_id = c AND id = p_id
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  RETURN v_id;
END $$;

CREATE FUNCTION app.cash_recurring_archive(p_id uuid, p_active boolean DEFAULT false) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  v_active boolean := coalesce(p_active, false);
  v_found uuid;
BEGIN
  PERFORM app._cash_recurring_guard();
  IF p_id IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  UPDATE public.cash_recurring_items
     SET active = v_active
   WHERE company_id = c AND id = p_id
  RETURNING id INTO v_found;
  IF v_found IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  RETURN v_active;
END $$;

ALTER FUNCTION app._cash_recurring_guard() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cash_recurring_guard() FROM PUBLIC, app_user;

ALTER FUNCTION app.cash_recurring_list(boolean) OWNER TO app_owner;
ALTER FUNCTION app.cash_recurring_create(text, text, bigint, text, text, integer, date, date) OWNER TO app_owner;
ALTER FUNCTION app.cash_recurring_update(uuid, text, text, bigint, text, text, integer, date, date) OWNER TO app_owner;
ALTER FUNCTION app.cash_recurring_archive(uuid, boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION
  app.cash_recurring_list(boolean),
  app.cash_recurring_create(text, text, bigint, text, text, integer, date, date),
  app.cash_recurring_update(uuid, text, text, bigint, text, text, integer, date, date),
  app.cash_recurring_archive(uuid, boolean)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.cash_recurring_list(boolean),
  app.cash_recurring_create(text, text, bigint, text, text, integer, date, date),
  app.cash_recurring_update(uuid, text, text, bigint, text, text, integer, date, date),
  app.cash_recurring_archive(uuid, boolean)
TO app_user;

-- 1200: W5-3a Debt collection settings, pauses, permissions and live switch
-- (docs/superpowers/specs/2026-12-03-w5-architecture.md §3.1, §3.3).
-- REVIEW STOP: MONEY - Fable review. Zero ledger postings; zero AI calls.
--
-- 1. Permissions: collection.view (requires payments.view) & collection.send (requires collection.view).
--    Templates: owner (implicit), admin, finance, legacy office. All plans. No PIN.
-- 2. public.collection_settings (company_id PK): enabled (default false), mode ('prepare'|'auto_email',
--    default 'prepare'), steps integer[] (1..5 strictly ascending values in 1..365, default '{7,30,60}'),
--    attach_pdf (default true), warn_after_days (1..365, default 7).
-- 3. public.collection_pauses: per-customer or per-invoice pause with reason and optional until_on date.
-- 4. Functions (plpgsql SECURITY DEFINER): app.collection_enabled(), app._collection_enabled_for(uuid),
--    app.collection_settings_get(), app.collection_settings_set(jsonb).

-- ---------------------------------------------------------------------------------------------
-- 1. Permissions
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe, connector_safe) VALUES
  ('collection.view', ARRAY['payments.view'], false, false),
  ('collection.send', ARRAY['collection.view'], false, false);

INSERT INTO public.template_role_permissions (template_key, permission_code) VALUES
  ('admin', 'collection.view'),
  ('admin', 'collection.send'),
  ('finance', 'collection.view'),
  ('finance', 'collection.send'),
  ('office', 'collection.view'),
  ('office', 'collection.send');

-- Existing companies: grant collection rights only to template roles (admin, finance, legacy office)
-- that already hold payments.view; customised roles without payments.view stay untouched.
INSERT INTO public.role_permissions (company_id, role_id, permission_code)
SELECT r.company_id, r.id, t.permission_code
  FROM public.company_roles r
  JOIN public.template_role_permissions t ON t.template_key = r.template_key
 WHERE t.permission_code IN ('collection.view', 'collection.send')
   AND EXISTS (
         SELECT 1 FROM public.role_permissions p
          WHERE p.company_id = r.company_id AND p.role_id = r.id AND p.permission_code = 'payments.view'
       )
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------------------------
-- 2. Step array validator
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._collection_steps_valid(p_steps integer[]) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    n integer;
    i integer;
  BEGIN
    IF p_steps IS NULL OR array_ndims(p_steps) IS DISTINCT FROM 1 THEN
      RETURN false;
    END IF;
    n := cardinality(p_steps);
    IF n < 1 OR n > 5 THEN
      RETURN false;
    END IF;
    FOR i IN 1..n LOOP
      IF p_steps[i] IS NULL OR p_steps[i] < 1 OR p_steps[i] > 365 THEN
        RETURN false;
      END IF;
      IF i > 1 AND p_steps[i] <= p_steps[i - 1] THEN
        RETURN false;
      END IF;
    END LOOP;
    RETURN true;
  END
  $$;

ALTER FUNCTION app._collection_steps_valid(integer[]) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._collection_steps_valid(integer[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._collection_steps_valid(integer[]) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.collection_settings (
  company_id      uuid PRIMARY KEY REFERENCES public.companies (id),
  enabled         boolean NOT NULL DEFAULT false,
  mode            text NOT NULL DEFAULT 'prepare' CHECK (mode IN ('prepare', 'auto_email')),
  steps           integer[] NOT NULL DEFAULT ARRAY[7, 30, 60] CHECK (app._collection_steps_valid(steps)),
  attach_pdf      boolean NOT NULL DEFAULT true,
  warn_after_days integer NOT NULL DEFAULT 7 CHECK (warn_after_days BETWEEN 1 AND 365),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid
);

CREATE TABLE public.collection_pauses (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  scope       text NOT NULL CHECK (scope IN ('customer', 'invoice')),
  ref_id      uuid NOT NULL,
  reason      text NOT NULL CHECK (btrim(reason) <> '' AND length(reason) <= 500),
  until_on    date,
  resumed_at  timestamptz,
  resumed_by  uuid,
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, resumed_by) REFERENCES public.memberships (company_id, user_id)
);

CREATE UNIQUE INDEX collection_pauses_active_uidx
  ON public.collection_pauses (company_id, scope, ref_id)
  WHERE resumed_at IS NULL;

CREATE INDEX collection_pauses_company_idx
  ON public.collection_pauses (company_id, scope, ref_id, until_on)
  WHERE resumed_at IS NULL;

ALTER TABLE public.collection_settings OWNER TO app_owner;
ALTER TABLE public.collection_pauses OWNER TO app_owner;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.collection_settings
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('company_id');
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.collection_pauses
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES
  ('collection_settings', 'collection.view'),
  ('collection_pauses', 'collection.view');

ALTER TABLE public.collection_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.collection_pauses ENABLE ROW LEVEL SECURITY;

CREATE POLICY collection_settings_select ON public.collection_settings FOR SELECT TO app_user
  USING (
    company_id = (SELECT app.current_company_id())
    AND ((SELECT app.is_owner()) OR (SELECT app.has_permission('collection.view')))
  );

CREATE POLICY collection_pauses_select ON public.collection_pauses FOR SELECT TO app_user
  USING (
    company_id = (SELECT app.current_company_id())
    AND (SELECT app.has_permission('collection.view'))
  );

REVOKE ALL ON public.collection_settings, public.collection_pauses FROM PUBLIC;
GRANT SELECT ON public.collection_settings, public.collection_pauses TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. Live switch & settings functions
-- ---------------------------------------------------------------------------------------------

-- Internal helper for worker / cross-function handover (not granted to app_user).
CREATE FUNCTION app._collection_enabled_for(p_company uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_on boolean;
  BEGIN
    IF p_company IS NULL THEN
      RETURN false;
    END IF;
    SELECT s.enabled INTO v_on FROM public.collection_settings s WHERE s.company_id = p_company;
    RETURN coalesce(v_on, false);
  END
  $$;

-- Live computed switch for the caller's company (all plans).
CREATE FUNCTION app.collection_enabled() RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    RETURN app._collection_enabled_for(app.current_company_id());
  END
  $$;

CREATE FUNCTION app.collection_settings_get() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    s public.collection_settings%ROWTYPE;
  BEGIN
    PERFORM app.require_member();
    IF NOT (app.is_owner() OR app.has_permission('collection.view')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    SELECT * INTO s FROM public.collection_settings WHERE company_id = c;
    RETURN jsonb_build_object(
      'enabled', coalesce(s.enabled, false),
      'mode', coalesce(s.mode, 'prepare'),
      'steps', coalesce(to_jsonb(s.steps), to_jsonb(ARRAY[7, 30, 60])),
      'attachPdf', coalesce(s.attach_pdf, true),
      'warnAfterDays', coalesce(s.warn_after_days, 7),
      'isOwner', app.is_owner()
    );
  END
  $$;

CREATE FUNCTION app.collection_settings_set(p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.require_owner();
    k text;
    v_enabled boolean;
    v_mode text;
    v_steps integer[];
    v_attach_pdf boolean;
    v_warn integer;
    v_elem jsonb;
    v_num numeric;
    v_int integer;
  BEGIN
    IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    FOR k IN SELECT jsonb_object_keys(p_fields) LOOP
      IF k = 'enabled' THEN
        IF jsonb_typeof(p_fields -> k) <> 'boolean' THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
        v_enabled := (p_fields ->> k)::boolean;
      ELSIF k = 'mode' THEN
        IF jsonb_typeof(p_fields -> k) <> 'string' OR (p_fields ->> k) NOT IN ('prepare', 'auto_email') THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
        v_mode := p_fields ->> k;
      ELSIF k = 'attachPdf' THEN
        IF jsonb_typeof(p_fields -> k) <> 'boolean' THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
        v_attach_pdf := (p_fields ->> k)::boolean;
      ELSIF k = 'warnAfterDays' THEN
        IF jsonb_typeof(p_fields -> k) <> 'number' THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
        v_num := (p_fields ->> k)::numeric;
        v_warn := v_num::integer;
        IF v_warn::numeric <> v_num OR v_warn NOT BETWEEN 1 AND 365 THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
      ELSIF k = 'steps' THEN
        IF jsonb_typeof(p_fields -> k) <> 'array' THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
        v_steps := ARRAY[]::integer[];
        FOR v_elem IN SELECT * FROM jsonb_array_elements(p_fields -> k) LOOP
          IF jsonb_typeof(v_elem) <> 'number' THEN
            RAISE EXCEPTION 'invalid_input';
          END IF;
          v_num := (v_elem #>> '{}')::numeric;
          v_int := v_num::integer;
          IF v_int::numeric <> v_num THEN
            RAISE EXCEPTION 'invalid_input';
          END IF;
          v_steps := array_append(v_steps, v_int);
        END LOOP;
        IF NOT app._collection_steps_valid(v_steps) THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
      ELSE
        RAISE EXCEPTION 'invalid_input';
      END IF;
    END LOOP;

    INSERT INTO public.collection_settings (company_id) VALUES (c) ON CONFLICT (company_id) DO NOTHING;
    UPDATE public.collection_settings s
       SET enabled = coalesce(v_enabled, s.enabled),
           mode = coalesce(v_mode, s.mode),
           steps = coalesce(v_steps, s.steps),
           attach_pdf = coalesce(v_attach_pdf, s.attach_pdf),
           warn_after_days = coalesce(v_warn, s.warn_after_days),
           updated_at = now(),
           updated_by = app.current_user_id()
     WHERE s.company_id = c;
  END
  $$;

ALTER FUNCTION app._collection_enabled_for(uuid) OWNER TO app_owner;
ALTER FUNCTION app.collection_enabled() OWNER TO app_owner;
ALTER FUNCTION app.collection_settings_get() OWNER TO app_owner;
ALTER FUNCTION app.collection_settings_set(jsonb) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION
  app._collection_enabled_for(uuid),
  app.collection_enabled(),
  app.collection_settings_get(),
  app.collection_settings_set(jsonb)
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  app.collection_enabled(),
  app.collection_settings_get(),
  app.collection_settings_set(jsonb)
  TO app_user;

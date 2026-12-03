-- 1250 (W5-7a): Customer portal foundations — plan gating, company switch, portal schema and isolated app_portal role.
--
-- ISOLATION MODEL (docs/superpowers/specs/2026-12-03-w5-architecture.md §7.1):
--   * A portal visitor is NOT a Mosaid user (no membership, no auth.sessions row, no /v1/op access).
--   * Role `app_portal` (NOLOGIN NOBYPASSRLS) holds ZERO privileges on any table in any schema.
--     It may ONLY EXECUTE the explicitly granted `portal.*` SECURITY DEFINER functions.
--   * Plan gating (Ali's decision): Pro and Marchés ONLY (Atelier = false).
--   * Per-company switch: `companies.customer_portal` defaults to false; written only by owner via
--     `app.set_customer_portal(boolean)` (PIN stepUp enforced in contract/executor).
--   * Effective value computed live: `app.customer_portal_enabled()`.
--   * AI wall: every portal.* and app.portal_* function raises `forbidden_role` on app._payroll_ai_channel().

-- ---------------------------------------------------------------------------------------------
-- 1. Plan & company columns
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.plan_tiers ADD COLUMN customer_portal boolean NOT NULL DEFAULT false;
UPDATE public.plan_tiers SET customer_portal = (code IN ('pro', 'marches'));

ALTER TABLE public.companies ADD COLUMN customer_portal boolean NOT NULL DEFAULT false;
ALTER TABLE public.companies ADD COLUMN portal_code text;
ALTER TABLE public.companies ADD CONSTRAINT companies_portal_code_format
  CHECK (portal_code IS NULL OR portal_code ~ '^[a-z0-9]{6,24}$');
CREATE UNIQUE INDEX companies_portal_code_uq ON public.companies (portal_code) WHERE portal_code IS NOT NULL;

GRANT SELECT (customer_portal, portal_code) ON public.companies TO app_user;

COMMENT ON COLUMN public.plan_tiers.customer_portal IS 'The plan includes the read-only customer portal (1250: pro, marches).';
COMMENT ON COLUMN public.companies.customer_portal IS 'Owner switch for the read-only customer portal (1250).';
COMMENT ON COLUMN public.companies.portal_code IS 'Short public code in portail.mosaid.ma/<portal_code> (1250).';

-- ---------------------------------------------------------------------------------------------
-- 2. Permission: portal.manage (owner automatically, office/admin template roles)
-- ---------------------------------------------------------------------------------------------
INSERT INTO public.permissions (code, requires, shop_safe, connector_safe)
VALUES ('portal.manage', ARRAY['partners.view', 'sales.view'], false, false);

INSERT INTO public.template_role_permissions (template_key, permission_code)
VALUES ('admin', 'portal.manage'), ('office', 'portal.manage');

INSERT INTO public.role_permissions (company_id, role_id, permission_code)
SELECT r.company_id, r.id, 'portal.manage'
  FROM public.company_roles r
 WHERE r.template_key IN ('admin', 'office')
   AND EXISTS (SELECT 1 FROM public.role_permissions p WHERE p.role_id = r.id AND p.permission_code = 'partners.view')
   AND EXISTS (SELECT 1 FROM public.role_permissions p WHERE p.role_id = r.id AND p.permission_code = 'sales.view')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------------------------
-- 3. Isolated role app_portal and schema portal
-- ---------------------------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_portal') THEN
    CREATE ROLE app_portal NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

CREATE SCHEMA portal AUTHORIZATION app_owner;
REVOKE ALL ON SCHEMA portal FROM PUBLIC, app_user, app_auth;
GRANT USAGE ON SCHEMA portal TO app_portal;

-- Explicitly revoke default public schema access from app_portal so it can never inspect or touch public tables.
REVOKE ALL ON SCHEMA public FROM app_portal;
REVOKE ALL ON SCHEMA app FROM app_portal;
REVOKE ALL ON SCHEMA auth FROM app_portal;

-- ---------------------------------------------------------------------------------------------
-- 4. Plan / switch helpers and owner toggle
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.customer_portal_in_plan() RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce((SELECT t.customer_portal FROM public.plan_tiers t WHERE t.code = app.company_plan_tier()), false)
  $$;
ALTER FUNCTION app.customer_portal_in_plan() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.customer_portal_in_plan() FROM PUBLIC, app_portal;
GRANT EXECUTE ON FUNCTION app.customer_portal_in_plan() TO app_user;

CREATE FUNCTION app.customer_portal_enabled() RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.customer_portal_in_plan()
       AND coalesce((SELECT c.customer_portal FROM public.companies c WHERE c.id = app.current_company_id()), false)
  $$;
ALTER FUNCTION app.customer_portal_enabled() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.customer_portal_enabled() FROM PUBLIC, app_portal;
GRANT EXECUTE ON FUNCTION app.customer_portal_enabled() TO app_user;

-- Internal helper: generates a unique 8-character lowercase alphanumeric portal code (no 0/o/1/l).
CREATE FUNCTION app._portal_generate_code() RETURNS text
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    alphabet CONSTANT text := 'abcdefghjkmnpqrstuvwxyz23456789';
    raw_hex text;
    candidate text;
    i integer;
    attempt integer := 0;
  BEGIN
    LOOP
      attempt := attempt + 1;
      IF attempt > 20 THEN
        RAISE EXCEPTION 'portal_code_generation_failed';
      END IF;
      raw_hex := replace(gen_random_uuid()::text, '-', '');
      candidate := '';
      FOR i IN 0..7 LOOP
        candidate := candidate || substr(alphabet, (get_byte(decode(substr(raw_hex, i * 2 + 1, 2), 'hex'), 0) % length(alphabet)) + 1, 1);
      END LOOP;
      IF NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.portal_code = candidate) THEN
        RETURN candidate;
      END IF;
    END LOOP;
  END
  $$;
ALTER FUNCTION app._portal_generate_code() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._portal_generate_code() FROM PUBLIC, app_user, app_portal;

-- Owner-only toggle (PIN enforced by contract stepUp + executor).
CREATE FUNCTION app.set_customer_portal(p_on boolean) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_code text;
  BEGIN
    PERFORM app._payroll_wall();
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_on IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_on AND NOT app.customer_portal_in_plan() THEN
      RAISE EXCEPTION 'plan_upgrade_required';
    END IF;
    SELECT c.portal_code INTO v_code FROM public.companies c WHERE c.id = v_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF p_on AND v_code IS NULL THEN
      v_code := app._portal_generate_code();
    END IF;
    UPDATE public.companies
       SET customer_portal = p_on,
           portal_code = coalesce(portal_code, v_code)
     WHERE id = v_company;
    RETURN jsonb_build_object('on', p_on, 'portalCode', v_code);
  END
  $$;
ALTER FUNCTION app.set_customer_portal(boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.set_customer_portal(boolean) FROM PUBLIC, app_portal;
GRANT EXECUTE ON FUNCTION app.set_customer_portal(boolean) TO app_user;

-- Internal helper for portal.* functions: true iff the company has portal enabled in plan + switch and is not blocked.
-- NOT granted to app_portal (callers never pass company_id directly).
CREATE FUNCTION portal.enabled(p_company_id uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  DECLARE
    v_on boolean;
    v_state app.plan_state;
    v_end date;
  BEGIN
    IF app._payroll_ai_channel() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_company_id IS NULL THEN
      RETURN false;
    END IF;
    SELECT (c.customer_portal AND t.customer_portal), c.plan_state, c.trial_ends_on
      INTO v_on, v_state, v_end
      FROM public.companies c
      JOIN public.plan_tiers t ON t.code = c.plan_tier
     WHERE c.id = p_company_id;
    IF NOT FOUND OR NOT coalesce(v_on, false) THEN
      RETURN false;
    END IF;
    -- read_only stays readable; blocked makes the portal unavailable.
    RETURN app._plan_access(v_state, v_end, app._casablanca_day(now())) <> 'blocked';
  END
  $$;
ALTER FUNCTION portal.enabled(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal.enabled(uuid) FROM PUBLIC, app_user, app_portal;

-- Public portal landing lookup by short portal_code (never accepts company_id or customer_id).
-- Returns ONLY { status: 'ok' | 'unavailable', companyName, hasLogo } — blocked/disabled/unknown all return 'unavailable'.
CREATE FUNCTION portal.company_public(p_portal_code text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  DECLARE
    v_code text := lower(btrim(coalesce(p_portal_code, '')));
    v_company uuid;
    v_name text;
    v_has_logo boolean := false;
  BEGIN
    IF app._payroll_ai_channel() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF v_code !~ '^[a-z0-9]{6,24}$' THEN
      RETURN jsonb_build_object('status', 'unavailable', 'companyName', NULL, 'hasLogo', false);
    END IF;
    SELECT c.id, c.name INTO v_company, v_name
      FROM public.companies c
     WHERE c.portal_code = v_code;
    IF NOT FOUND OR NOT portal.enabled(v_company) THEN
      RETURN jsonb_build_object('status', 'unavailable', 'companyName', NULL, 'hasLogo', false);
    END IF;
    PERFORM set_config('portal.company_id', v_company::text, true);
    SELECT EXISTS (
      SELECT 1 FROM public.company_onboarding_metadata m
       WHERE m.company_id = v_company AND m.logo_file_id IS NOT NULL
    ) INTO v_has_logo;
    PERFORM set_config('portal.company_id', '', true);
    RETURN jsonb_build_object('status', 'ok', 'companyName', v_name, 'hasLogo', v_has_logo);
  END
  $$;
ALTER FUNCTION portal.company_public(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal.company_public(text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION portal.company_public(text) TO app_portal;

-- Allow portal SECURITY DEFINER functions (running as app_owner with no internal user_id) to read
-- company_onboarding_metadata for the exact verified portal company. Policy stays TO app_owner only,
-- keeps 0534:5 company.edit permission check for internal sessions, and keeps WITH CHECK unchanged.
ALTER POLICY company_onboarding_metadata_company ON public.company_onboarding_metadata
  USING (
    (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('company.edit')))
    OR (
      nullif(current_setting('app.user_id', true), '') IS NULL
      AND nullif(current_setting('portal.company_id', true), '') IS NOT NULL
      AND company_id = nullif(current_setting('portal.company_id', true), '')::uuid
    )
  );

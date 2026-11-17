-- 0012: permission catalogue, per-company roles, app.has_permission (Plan 2b Task 1).
-- ADDITIVE ONLY: every old check still reads memberships.role / app.require_role. 0013 switches
-- the checks over and drops the fixed enum.
--
-- Rules (Plan 2b Global Constraints):
--   * Company isolation is never expressed through a permission: has_permission is only ever
--     AND-ed to company_id = (SELECT app.current_company_id()).
--   * Default deny: unknown code, inactive role, no role, no membership -> false.
--   * The owner role (is_owner) holds every code and has NO role_permissions rows, so it can never
--     be incomplete; a code added to the catalogue later is held by owners only until granted.
--   * Managing roles and members is NOT a permission: it is hard-wired to app.is_owner() (D5).
--   * The same catalogue lives in db/src/permissions.ts; test/permissions.test.ts keeps them equal.

-- ---------------------------------------------------------------------------------------------
-- Catalogue (global, read-only)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.permissions (
  code      text PRIMARY KEY CHECK (code ~ '^[a-z_]+\.[a-z_]+$'),
  requires  text[] NOT NULL DEFAULT '{}',   -- codes added automatically with this one
  shop_safe boolean NOT NULL DEFAULT false  -- may sit on a draft_only (shared shop phone) role
);
ALTER TABLE public.permissions OWNER TO app_owner;

INSERT INTO public.permissions (code, requires, shop_safe) VALUES
  ('company.edit',          '{}', false),
  ('devices.manage',        '{}', false),
  ('catalog.edit',          '{}', false),
  ('numbering.view',        '{}', false),
  ('stock.view_movements',  '{}', true),
  ('stock.post',            '{stock.view_movements}', false),
  ('stock_value.view',      '{purchase_prices.view}', false),
  ('purchase_prices.view',  '{}', false),
  ('employees.view',        '{}', false),
  ('employees.edit',        '{employees.view}', false),
  ('wages.view',            '{employees.view}', false),
  ('wages.edit',            '{wages.view}', false),
  ('production.draft',      '{}', true),
  ('production.manage',     '{}', false),
  ('production.confirm',    '{}', false),
  ('sale_prices.view',      '{}', false),
  ('projects.manage',       '{sale_prices.view}', false),
  ('projects.assign_run',   '{}', false),
  ('costs.view',            '{wages.view,purchase_prices.view,sale_prices.view}', false),
  ('costs.edit',            '{costs.view}', false),
  ('ai_log.view',           '{}', false),
  ('audit.view',            '{costs.view,stock_value.view}', false);

ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY permissions_select ON public.permissions FOR SELECT TO app_user USING (true);
GRANT SELECT ON public.permissions TO app_user;

-- ---------------------------------------------------------------------------------------------
-- Company roles and their permissions
-- ---------------------------------------------------------------------------------------------

-- template_key: which template the role was created from (NULL for roles the CEO creates).
-- Exactly one is_owner role per company (partial unique index; the lock on editing it comes
-- with the role-management functions in 0014).
CREATE TABLE public.company_roles (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies (id),
  name         text NOT NULL CHECK (btrim(name) <> ''),
  template_key text,
  is_owner     boolean NOT NULL DEFAULT false,
  draft_only   boolean NOT NULL DEFAULT false,
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  CHECK (NOT (is_owner AND draft_only))
);
CREATE UNIQUE INDEX company_roles_name_uq ON public.company_roles (company_id, lower(name));
CREATE UNIQUE INDEX company_roles_one_owner_uq ON public.company_roles (company_id) WHERE is_owner;
CREATE UNIQUE INDEX company_roles_template_uq ON public.company_roles (company_id, template_key) WHERE template_key IS NOT NULL;
ALTER TABLE public.company_roles OWNER TO app_owner;

CREATE TABLE public.role_permissions (
  company_id      uuid NOT NULL,
  role_id         uuid NOT NULL,
  permission_code text NOT NULL REFERENCES public.permissions (code),
  PRIMARY KEY (role_id, permission_code),
  FOREIGN KEY (company_id, role_id) REFERENCES public.company_roles (company_id, id)
);
CREATE INDEX role_permissions_company_idx ON public.role_permissions (company_id, role_id);
ALTER TABLE public.role_permissions OWNER TO app_owner;

-- One role per member per company; the composite key keeps the role inside the same company.
-- Nullable until 0013 (old checks still use memberships.role).
ALTER TABLE public.memberships ADD COLUMN role_id uuid;
ALTER TABLE public.memberships
  ADD CONSTRAINT memberships_role_fk FOREIGN KEY (company_id, role_id) REFERENCES public.company_roles (company_id, id);
CREATE INDEX memberships_role_idx ON public.memberships (company_id, role_id);

-- ---------------------------------------------------------------------------------------------
-- Checks
-- ---------------------------------------------------------------------------------------------

-- True only with a valid company context (active membership, active user), an active role, a
-- code that exists in the catalogue, and the role is the owner role or holds the code.
-- Looked up on every call: a change by the CEO applies on the user's next request.
CREATE FUNCTION app.has_permission(p_code text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1
        FROM public.memberships m
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        JOIN public.permissions p ON p.code = p_code
       WHERE m.company_id = app.current_company_id()
         AND m.user_id = app.current_user_id()
         AND r.active
         AND (r.is_owner OR EXISTS (
               SELECT 1 FROM public.role_permissions rp
                WHERE rp.company_id = r.company_id AND rp.role_id = r.id AND rp.permission_code = p.code))
    )
  $$;

CREATE FUNCTION app.is_owner() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1
        FROM public.memberships m
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
       WHERE m.company_id = app.current_company_id()
         AND m.user_id = app.current_user_id()
         AND r.active
         AND r.is_owner
    )
  $$;

-- Every code the signed-in member holds, sorted (byte order); all codes for an owner, '{}' for
-- no context. For the client to choose which tiles to show — never a security check by itself.
CREATE FUNCTION app.my_permissions() RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(p.code ORDER BY p.code COLLATE "C"), '{}')
      FROM public.permissions p
     WHERE EXISTS (
       SELECT 1
         FROM public.memberships m
         JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        WHERE m.company_id = app.current_company_id()
          AND m.user_id = app.current_user_id()
          AND r.active
          AND (r.is_owner OR EXISTS (
                SELECT 1 FROM public.role_permissions rp
                 WHERE rp.company_id = r.company_id AND rp.role_id = r.id AND rp.permission_code = p.code))
     )
  $$;

-- Guard for any member (no permission needed): raises not_member without a valid company context.
CREATE FUNCTION app.require_member() RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF app.current_company_id() IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
  END
  $$;

-- Guard for business functions: not_member, unknown_permission (a typo in a function must not
-- pass silently), or forbidden_role (error code kept from the fixed-role era).
CREATE FUNCTION app.require_permission(p_code text) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF app.current_company_id() IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.permissions p WHERE p.code = p_code) THEN
      RAISE EXCEPTION 'unknown_permission';
    END IF;
    IF NOT app.has_permission(p_code) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- Template roles
-- ---------------------------------------------------------------------------------------------

-- Creates the 8 template roles of a company with their permissions (Plan 2b D1). Idempotent:
-- a template whose template_key already exists in the company is left as it is (the CEO may have
-- edited it). Templates are a starting copy: changing this function later does not touch
-- companies that already exist. Not granted to app_user (company setup / migrations only).
-- Admin = office + purchase_prices.view; stock value and profit are NOT ticked [Ali 2026-11-17].
CREATE FUNCTION app.create_template_roles(p_company_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    office constant text[] := ARRAY[
      'catalog.edit', 'numbering.view', 'stock.view_movements', 'stock.post', 'employees.view',
      'employees.edit', 'wages.view', 'wages.edit', 'production.draft', 'production.manage',
      'production.confirm', 'sale_prices.view', 'projects.manage'];
    t record;
    rid uuid;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = p_company_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    FOR t IN
      SELECT * FROM (VALUES
        (1, 'owner',     true,  false, '{}'::text[]),
        (2, 'admin',     false, false, office || ARRAY['purchase_prices.view']),
        (3, 'office',    false, false, office),
        (4, 'checker',   false, false, ARRAY['numbering.view', 'stock.view_movements', 'employees.view', 'sale_prices.view']),
        (5, 'worker',    false, true,  ARRAY['production.draft']),
        (6, 'warehouse', false, true,  ARRAY['production.draft', 'stock.view_movements']),
        (7, 'rep',       false, false, ARRAY['production.draft']),
        (8, 'driver',    false, false, ARRAY['production.draft'])
      ) AS v (ord, key, is_owner, draft_only, codes)
      ORDER BY ord
    LOOP
      CONTINUE WHEN EXISTS (
        SELECT 1 FROM public.company_roles r WHERE r.company_id = p_company_id AND r.template_key = t.key);
      INSERT INTO public.company_roles (company_id, name, template_key, is_owner, draft_only)
        VALUES (p_company_id, t.key, t.key, t.is_owner, t.draft_only)
        RETURNING id INTO rid;
      INSERT INTO public.role_permissions (company_id, role_id, permission_code)
        SELECT p_company_id, rid, c FROM unnest(t.codes) AS c;
    END LOOP;
  END
  $$;

ALTER FUNCTION app.has_permission(text) OWNER TO app_owner;
ALTER FUNCTION app.is_owner() OWNER TO app_owner;
ALTER FUNCTION app.my_permissions() OWNER TO app_owner;
ALTER FUNCTION app.require_member() OWNER TO app_owner;
ALTER FUNCTION app.require_permission(text) OWNER TO app_owner;
ALTER FUNCTION app.create_template_roles(uuid) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.has_permission(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.is_owner() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.my_permissions() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.require_member() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.require_permission(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.create_template_roles(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.has_permission(text) TO app_user;
GRANT EXECUTE ON FUNCTION app.is_owner() TO app_user;
GRANT EXECUTE ON FUNCTION app.my_permissions() TO app_user;
GRANT EXECUTE ON FUNCTION app.require_member() TO app_user;
GRANT EXECUTE ON FUNCTION app.require_permission(text) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- Row Level Security: only owners of the current company read roles; nobody writes them
-- directly (the role-management functions of 0014 do, as app_owner).
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.company_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;

CREATE POLICY company_roles_select ON public.company_roles FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.is_owner()));
CREATE POLICY role_permissions_select ON public.role_permissions FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.is_owner()));
GRANT SELECT ON public.company_roles TO app_user;
GRANT SELECT ON public.role_permissions TO app_user;

-- ---------------------------------------------------------------------------------------------
-- Existing companies: create their template roles and point every membership at the template
-- role of the same name.
-- ---------------------------------------------------------------------------------------------

SELECT app.create_template_roles(c.id) FROM public.companies c ORDER BY c.id;

UPDATE public.memberships m
   SET role_id = r.id
  FROM public.company_roles r
 WHERE r.company_id = m.company_id
   AND r.template_key = m.role::text
   AND m.role_id IS NULL;

-- 0002: tenancy — companies, users, memberships, enrolled devices, and the helpers every
-- later policy uses: app.current_company_id(), app.current_role(), app.require_role().
--
-- Pattern for every company table (later migrations copy it):
--   company_id uuid NOT NULL REFERENCES companies(id)
--   ALTER TABLE ... OWNER TO app_owner; ENABLE ROW LEVEL SECURITY (not FORCE)
--   CREATE POLICY ... TO app_user USING (company_id = (SELECT app.current_company_id()))
--   no DELETE grant to app_user (rows are deactivated, never deleted)
--
-- RLS is ENABLEd, not FORCEd: app_owner (owner of tables and of SECURITY DEFINER helpers)
-- bypasses it, so app.current_company_id() can read memberships without recursion.
-- test/rls-meta.test.ts guards the other side (app_user owns nothing, cannot bypass RLS).

GRANT USAGE ON SCHEMA public TO app_owner;

CREATE TYPE app.member_role AS ENUM ('owner', 'office', 'checker', 'worker', 'warehouse', 'rep', 'driver');
ALTER TYPE app.member_role OWNER TO app_owner;

-- Companies. The company's own id plays the part of company_id.
-- overhead_bp: overhead in basis points (1/100 of a percent), used by the estimate (Task 7).
CREATE TABLE public.companies (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (btrim(name) <> ''),
  overhead_bp integer NOT NULL DEFAULT 0 CHECK (overhead_bp >= 0),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Users are global: one person can belong to several companies.
-- is_shop_account: the shared shop phone signs in as one "shop" user (role worker/warehouse);
-- the face picked on screen is recorded per event as attribution, not security [Call, Ali 2026-11-17].
CREATE TABLE public.users (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name    text NOT NULL CHECK (btrim(display_name) <> ''),
  face_photo_path text,
  is_shop_account boolean NOT NULL DEFAULT false,
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.memberships (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  user_id    uuid NOT NULL REFERENCES public.users (id),
  role       app.member_role NOT NULL,
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id)
);
CREATE INDEX memberships_user_idx ON public.memberships (user_id);

-- Devices enrolled by the owner. user_id is set for a personal phone, NULL for a shared one.
-- Composite foreign keys keep the device user and the enroller inside the same company.
CREATE TABLE public.enrolled_devices (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  label       text NOT NULL CHECK (btrim(label) <> ''),
  user_id     uuid,
  enrolled_by uuid NOT NULL DEFAULT app.current_user_id(),
  enrolled_at timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz,
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, enrolled_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX enrolled_devices_company_idx ON public.enrolled_devices (company_id);

ALTER TABLE public.companies OWNER TO app_owner;
ALTER TABLE public.users OWNER TO app_owner;
ALTER TABLE public.memberships OWNER TO app_owner;
ALTER TABLE public.enrolled_devices OWNER TO app_owner;

-- ---------------------------------------------------------------------------------------------
-- Session helpers
-- ---------------------------------------------------------------------------------------------

-- The app.company_id setting, but only if the current user has an active membership there
-- (and is an active user). Anything else -> NULL, so every policy matches nothing.
CREATE FUNCTION app.current_company_id() RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT m.company_id
      FROM public.memberships m
      JOIN public.users u ON u.id = m.user_id
     WHERE m.user_id = app.current_user_id()
       AND m.company_id = nullif(current_setting('app.company_id', true), '')::uuid
       AND m.active
       AND u.active
  $$;

-- Role of that same membership, else NULL.
CREATE FUNCTION app.current_role() RETURNS app.member_role
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT m.role
      FROM public.memberships m
     WHERE m.company_id = app.current_company_id()
       AND m.user_id = app.current_user_id()
  $$;

-- Guard for business functions: raises not_member (no valid company context) or forbidden_role.
CREATE FUNCTION app.require_role(VARIADIC allowed app.member_role[]) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r app.member_role;
  BEGIN
    IF app.current_company_id() IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    r := app.current_role();
    IF r IS NULL OR NOT (r = ANY (allowed)) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
  END
  $$;

ALTER FUNCTION app.current_company_id() OWNER TO app_owner;
ALTER FUNCTION app.current_role() OWNER TO app_owner;
ALTER FUNCTION app.require_role(app.member_role[]) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.current_company_id() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.current_role() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.require_role(app.member_role[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.current_company_id() TO app_user;
GRANT EXECUTE ON FUNCTION app.current_role() TO app_user;
GRANT EXECUTE ON FUNCTION app.require_role(app.member_role[]) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.enrolled_devices ENABLE ROW LEVEL SECURITY;

-- companies: members read their current company; only the owner edits it. Creation is not
-- done by app_user (sign-up / setup flow, later plan).
CREATE POLICY companies_select ON public.companies FOR SELECT TO app_user
  USING (id = (SELECT app.current_company_id()));
CREATE POLICY companies_update ON public.companies FOR UPDATE TO app_user
  USING (id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) = 'owner')
  WITH CHECK (id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) = 'owner');
GRANT SELECT ON public.companies TO app_user;
GRANT UPDATE (name, overhead_bp) ON public.companies TO app_user;

-- users: global table; a member sees only users who share the current company.
-- Writes go through the admin / later login flow, not app_user directly.
CREATE POLICY users_select ON public.users FOR SELECT TO app_user
  USING (EXISTS (
    SELECT 1 FROM public.memberships m
     WHERE m.user_id = users.id
       AND m.company_id = (SELECT app.current_company_id())
  ));
GRANT SELECT ON public.users TO app_user;

-- memberships: members read their company's memberships; only the owner writes them.
CREATE POLICY memberships_select ON public.memberships FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
CREATE POLICY memberships_insert ON public.memberships FOR INSERT TO app_user
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) = 'owner');
CREATE POLICY memberships_update ON public.memberships FOR UPDATE TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) = 'owner')
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) = 'owner');
GRANT SELECT ON public.memberships TO app_user;
GRANT INSERT (company_id, user_id, role, active) ON public.memberships TO app_user;
GRANT UPDATE (role, active) ON public.memberships TO app_user;

-- enrolled_devices: members read; only the owner enrolls or revokes.
CREATE POLICY enrolled_devices_select ON public.enrolled_devices FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
CREATE POLICY enrolled_devices_insert ON public.enrolled_devices FOR INSERT TO app_user
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) = 'owner');
CREATE POLICY enrolled_devices_update ON public.enrolled_devices FOR UPDATE TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) = 'owner')
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) = 'owner');
GRANT SELECT ON public.enrolled_devices TO app_user;
-- enrolled_by is not granted: it always defaults to the signed-in owner.
GRANT INSERT (company_id, label, user_id) ON public.enrolled_devices TO app_user;
GRANT UPDATE (label, user_id, revoked_at) ON public.enrolled_devices TO app_user;

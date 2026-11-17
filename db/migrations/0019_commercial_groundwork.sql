-- 0019: commercial groundwork (Plan 3 Task 1).
--
-- 1. template_role_permissions: what each template role holds when a company is created. Global
--    (no company_id), filled here from the 0012 lists; later Plan 3 tasks only INSERT rows for their
--    own codes. No grant to app_user (company setup / migrations only). The owner template has no
--    rows: is_owner means every code.
-- 2. app.create_template_roles restated to read that table. Role shells (key, is_owner,
--    draft_only) stay in the function. Same result as 0012 for a new company. Companies that
--    already exist keep their roles (templates are a starting copy, Plan 2b rule).
-- 3. app.today(): today's business date in Africa/Casablanca. Every "not in the future" check of
--    the commercial documents uses it.

-- ---------------------------------------------------------------------------------------------
-- 1. Template table
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.template_role_permissions (
  template_key    text NOT NULL CHECK (template_key IN ('admin', 'office', 'checker', 'worker', 'warehouse', 'rep', 'driver')),
  permission_code text NOT NULL REFERENCES public.permissions (code),
  PRIMARY KEY (template_key, permission_code)
);
ALTER TABLE public.template_role_permissions OWNER TO app_owner;
-- RLS on with no policy and no grant: app_user cannot read or write it at all.
ALTER TABLE public.template_role_permissions ENABLE ROW LEVEL SECURITY;

-- Today's lists (0012): admin = office + purchase_prices.view [Ali 2026-11-17].
INSERT INTO public.template_role_permissions (template_key, permission_code)
SELECT k, c
  FROM (VALUES ('office'), ('admin')) AS t (k),
       unnest(ARRAY[
         'catalog.edit', 'numbering.view', 'stock.view_movements', 'stock.post', 'employees.view',
         'employees.edit', 'wages.view', 'wages.edit', 'production.draft', 'production.manage',
         'production.confirm', 'sale_prices.view', 'projects.manage']) AS c
UNION ALL SELECT 'admin', 'purchase_prices.view'
UNION ALL SELECT 'checker', c FROM unnest(ARRAY['numbering.view', 'stock.view_movements', 'employees.view', 'sale_prices.view']) AS c
UNION ALL SELECT 'worker', 'production.draft'
UNION ALL SELECT 'warehouse', c FROM unnest(ARRAY['production.draft', 'stock.view_movements']) AS c
UNION ALL SELECT 'rep', 'production.draft'
UNION ALL SELECT 'driver', 'production.draft';

-- ---------------------------------------------------------------------------------------------
-- 2. app.create_template_roles reads the table
-- ---------------------------------------------------------------------------------------------

-- Same contract as 0012: idempotent (a template_key already in the company is left as it is), not
-- granted to app_user. CREATE OR REPLACE keeps owner and grants.
CREATE OR REPLACE FUNCTION app.create_template_roles(p_company_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t record;
    rid uuid;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = p_company_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    FOR t IN
      SELECT * FROM (VALUES
        (1, 'owner',     true,  false),
        (2, 'admin',     false, false),
        (3, 'office',    false, false),
        (4, 'checker',   false, false),
        (5, 'worker',    false, true),
        (6, 'warehouse', false, true),
        (7, 'rep',       false, false),
        (8, 'driver',    false, false)
      ) AS v (ord, key, is_owner, draft_only)
      ORDER BY ord
    LOOP
      CONTINUE WHEN EXISTS (
        SELECT 1 FROM public.company_roles r WHERE r.company_id = p_company_id AND r.template_key = t.key);
      INSERT INTO public.company_roles (company_id, name, template_key, is_owner, draft_only)
        VALUES (p_company_id, t.key, t.key, t.is_owner, t.draft_only)
        RETURNING id INTO rid;
      IF NOT t.is_owner THEN
        INSERT INTO public.role_permissions (company_id, role_id, permission_code)
          SELECT p_company_id, rid, tp.permission_code
            FROM public.template_role_permissions tp
           WHERE tp.template_key = t.key;
      END IF;
    END LOOP;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. app.today()
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.today() RETURNS date
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date
  $$;
ALTER FUNCTION app.today() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.today() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.today() TO app_user;

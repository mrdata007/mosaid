-- 0017: permission fixes after the Plan 2b review.
--
-- 1. production.confirm now requires stock.post. Confirming a usage line (confirm_material_usage)
--    posts a stock movement, and post_stock_movement checks stock.post; a role holding
--    production.confirm alone got forbidden_role half-way. The catalogue entry gains the
--    dependency (same change in db/src/permissions.ts), and every existing role is closed again
--    under `requires` (templates already were: office and admin hold both). Rows added here go
--    through the role_permissions guard and audit triggers like any other write.
-- 2. app.set_company_cost_basis(NULL) raises invalid_event (our code) instead of the raw
--    NOT NULL violation of companies.cost_basis.

-- ---------------------------------------------------------------------------------------------
-- 1. production.confirm -> stock.post
-- ---------------------------------------------------------------------------------------------

UPDATE public.permissions SET requires = '{stock.post}' WHERE code = 'production.confirm';

-- Close every non-owner role under `requires` (transitively), so no role keeps a code without
-- what it needs. Owner roles have no rows (is_owner means everything).
DO $$
DECLARE
  n integer;
BEGIN
  LOOP
    INSERT INTO public.role_permissions (company_id, role_id, permission_code)
      SELECT DISTINCT rp.company_id, rp.role_id, req
        FROM public.role_permissions rp
        JOIN public.permissions p ON p.code = rp.permission_code,
             unnest(p.requires) AS req
       WHERE NOT EXISTS (
         SELECT 1 FROM public.role_permissions x WHERE x.role_id = rp.role_id AND x.permission_code = req)
      ON CONFLICT (role_id, permission_code) DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT;
    EXIT WHEN n = 0;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. set_company_cost_basis(NULL) -> invalid_event
-- ---------------------------------------------------------------------------------------------

-- Same body as 0016, plus the NULL check (after the permission check, so a caller without
-- costs.edit still gets forbidden_role). CREATE OR REPLACE keeps owner and grants.
CREATE OR REPLACE FUNCTION app.set_company_cost_basis(p_basis app.cost_basis) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('costs.edit');
    v_company := app.current_company_id();
    IF p_basis IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM 1 FROM public.companies c WHERE c.id = v_company FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = v_company) THEN
      RAISE EXCEPTION 'basis_locked';
    END IF;
    UPDATE public.companies SET cost_basis = p_basis WHERE id = v_company;
  END
  $$;

-- 0037: the admin template no longer sees stock value or profit by default [Ali 2026-11-17].
-- The CEO ticks those codes on his admin role if he wants them.
--
-- 1. Template: admin = every code of the catalogue EXCEPT costs.view, stock_value.view and every
--    code whose `requires` chain (transitively) reaches one of them. Today that removes 5 codes:
--    costs.view, costs.edit, stock_value.view, audit.view, stock.correct. Same list in
--    src/permissions.ts (TEMPLATE_ROLES.admin). stock_value.view is removed too: it is what opens
--    item_costs, item_cmup and the non-purchase values of stock_movement_values (stock value).
--    Admin keeps purchase_prices.view, so it still sees receipt / opening values (purchase prices).
-- 2. Existing companies: an admin role (template_key 'admin') whose codes are EXACTLY the 0036
--    admin template set (the template rows as they stand before this migration) is untouched by the
--    CEO: it loses those codes. Any other admin role (the CEO added or removed anything) is left as
--    it is. Roles created before 0036 hold the older admin list (no costs codes): not the 0036 set,
--    so not touched, and they had none of these codes anyway.
-- 3. Owner (no rows, is_owner = everything) and every other template (finance keeps costs.view)
--    are unchanged. Deleting the 5 codes together keeps the role closed under `requires` (no code
--    left behind requires one of them).

CREATE TEMP TABLE _admin_removed ON COMMIT DROP AS
  WITH RECURSIVE reach (code) AS (
    SELECT unnest(ARRAY['costs.view', 'stock_value.view'])
    UNION
    SELECT p.code FROM public.permissions p JOIN reach r ON r.code = ANY (p.requires)
  )
  SELECT code FROM reach;

-- 2 first: compare against the 0036 template set, before the template rows change.
DELETE FROM public.role_permissions rp
 USING public.company_roles r
 WHERE r.company_id = rp.company_id AND r.id = rp.role_id
   AND r.template_key = 'admin' AND NOT r.is_owner
   AND rp.permission_code IN (SELECT code FROM _admin_removed)
   AND NOT EXISTS (
     SELECT permission_code FROM public.role_permissions x WHERE x.role_id = r.id
     EXCEPT
     SELECT permission_code FROM public.template_role_permissions WHERE template_key = 'admin')
   AND NOT EXISTS (
     SELECT permission_code FROM public.template_role_permissions WHERE template_key = 'admin'
     EXCEPT
     SELECT permission_code FROM public.role_permissions x WHERE x.role_id = r.id);

-- 1.
DELETE FROM public.template_role_permissions
 WHERE template_key = 'admin' AND permission_code IN (SELECT code FROM _admin_removed);

DROP TABLE _admin_removed;

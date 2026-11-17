-- 0013: every check switched from fixed role lists to permissions (Plan 2b Task 2).
-- A pure re-expression for the six old non-owner roles (office, checker, worker, warehouse, rep,
-- driver): their templates (0012) hold exactly what the old lists allowed, so allow / deny and the
-- error code (forbidden_role) stay the same. Two deliberate widenings [Ali 2026-11-17]: the admin
-- template exists, and receipt / opening values are shown to a role with purchase_prices.view.
--
-- Order matters:
--   1. policies (ALTER POLICY: company term first, permission AND-ed, both wrapped in (SELECT ...))
--   2. views (CREATE OR REPLACE, same columns: owner and grants stay)
--   3. business functions: guard line rewritten in place from pg_get_functiondef (the body in
--      force, including 0011's versions); raises unless exactly one app.require_role( per function
--   4. last-owner guard on company_roles.is_owner; its UPDATE trigger names role_id
--   5. memberships.role_id NOT NULL, grants on role_id
--   6. drops WITHOUT CASCADE: require_role, current_role, memberships.role, app.member_role
--      (fails if anything still depends on them)
-- Old audit_log rows for memberships keep their `role` key (history is not rewritten).

-- ---------------------------------------------------------------------------------------------
-- 1. Policies
-- ---------------------------------------------------------------------------------------------

ALTER POLICY companies_update ON public.companies
  USING (id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('company.edit')))
  WITH CHECK (id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('company.edit')));

-- Managing members is not a permission: owners only, hard-wired (D5).
ALTER POLICY memberships_insert ON public.memberships
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.is_owner()));
ALTER POLICY memberships_update ON public.memberships
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.is_owner()))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.is_owner()));

ALTER POLICY enrolled_devices_insert ON public.enrolled_devices
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('devices.manage')));
ALTER POLICY enrolled_devices_update ON public.enrolled_devices
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('devices.manage')))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('devices.manage')));

ALTER POLICY document_counters_select ON public.document_counters
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('numbering.view')));

-- Setup tables (0005, 0007): read by every member, written with catalog.edit.
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['units', 'items', 'item_unit_conversions', 'locations', 'batches', 'products', 'product_steps']
  LOOP
    EXECUTE format(
      'ALTER POLICY %I ON public.%I WITH CHECK ('
      || 'company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission(''catalog.edit'')))',
      tbl || '_insert', tbl);
    EXECUTE format(
      'ALTER POLICY %I ON public.%I '
      || 'USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission(''catalog.edit''))) '
      || 'WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission(''catalog.edit'')))',
      tbl || '_update', tbl);
  END LOOP;
END
$$;

ALTER POLICY stock_movements_select ON public.stock_movements
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('stock.view_movements')));
ALTER POLICY item_costs_select ON public.item_costs
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('stock_value.view')));

ALTER POLICY employees_select ON public.employees
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('employees.view')));
ALTER POLICY employees_insert ON public.employees
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('employees.edit')));
ALTER POLICY employees_update ON public.employees
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('employees.edit')))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('employees.edit')));

ALTER POLICY ai_proposals_select ON public.ai_proposals
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ai_log.view')));

ALTER POLICY project_budgets_select ON public.project_budgets
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('costs.view')));
ALTER POLICY project_budget_lines_select ON public.project_budget_lines
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('costs.view')));
ALTER POLICY project_budget_lines_insert ON public.project_budget_lines
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('costs.edit')));
ALTER POLICY project_budget_lines_update ON public.project_budget_lines
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('costs.edit')))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('costs.edit')));

ALTER POLICY audit_log_select ON public.audit_log
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('audit.view')));

-- ---------------------------------------------------------------------------------------------
-- 2. Views (owned by app_owner, filter company + permission themselves; same columns)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE VIEW public.employee_costs WITH (security_barrier = true) AS
  SELECT e.company_id, e.id, e.hourly_cost_centimes
    FROM public.employees e
   WHERE e.company_id = (SELECT app.current_company_id())
     AND (SELECT app.has_permission('wages.view'));

CREATE OR REPLACE VIEW public.project_sale_prices WITH (security_barrier = true) AS
  SELECT p.id, p.sale_price_centimes
    FROM public.projects p
   WHERE p.company_id = (SELECT app.current_company_id())
     AND (SELECT app.has_permission('sale_prices.view'));

-- All values with stock_value.view; receipt / opening values (purchase prices) with
-- purchase_prices.view alone.
CREATE OR REPLACE VIEW public.stock_movement_values WITH (security_barrier = true) AS
  SELECT m.id, m.item_id, m.value_centimes
    FROM public.stock_movements m
   WHERE m.company_id = (SELECT app.current_company_id())
     AND (
       (SELECT app.has_permission('stock_value.view'))
       OR (m.movement_type IN ('receipt', 'opening') AND (SELECT app.has_permission('purchase_prices.view')))
     );

-- ---------------------------------------------------------------------------------------------
-- 3. Business functions: guard line rewritten in place
-- ---------------------------------------------------------------------------------------------
-- For each (signature, new guard): take the definition in force, require exactly one
-- app.require_role(...) call, replace it, and re-create the function. CREATE OR REPLACE keeps
-- the owner and the EXECUTE grants. Any mismatch raises and rolls the whole migration back.

DO $$
DECLARE
  f record;
  fn regprocedure;
  def text;
  n integer;
BEGIN
  FOR f IN
    SELECT * FROM (VALUES
      ('app.company_overhead_bp()',                               'app.require_permission(''costs.view'')'),
      ('app.run_step_minutes(uuid)',                              'app.require_permission(''costs.view'')'),
      ('app.estimate_product_lines(uuid,numeric)',                'app.require_permission(''costs.view'')'),
      ('app.estimate_product_cost(uuid,numeric)',                 'app.require_permission(''costs.view'')'),
      ('app.project_actuals(uuid)',                               'app.require_permission(''costs.view'')'),
      ('app.project_budget_totals(uuid)',                         'app.require_permission(''costs.view'')'),
      ('app.set_company_overhead_bp(integer)',                    'app.require_permission(''costs.edit'')'),
      ('app.add_estimate_to_budget(uuid,uuid,numeric)',           'app.require_permission(''costs.edit'')'),
      ('app.post_stock_movement(uuid,uuid,uuid,app.movement_type,numeric,bigint,text,uuid,uuid,timestamptz)',
                                                                  'app.require_permission(''stock.post'')'),
      ('app.transfer_stock(uuid,uuid,uuid,uuid,numeric)',         'app.require_permission(''stock.post'')'),
      ('app.item_last_purchase_price(uuid)',                      'app.require_permission(''purchase_prices.view'')'),
      ('app.create_production_run(uuid,numeric,uuid)',            'app.require_permission(''production.manage'')'),
      ('app.set_run_abnormal(uuid,boolean,text)',                 'app.require_permission(''production.manage'')'),
      ('app.close_production_run(uuid)',                          'app.require_permission(''production.manage'')'),
      ('app.auto_pause_open_steps(timestamptz)',                  'app.require_permission(''production.manage'')'),
      ('app.record_step_event(uuid,uuid,uuid,uuid,app.step_event_kind,timestamptz)',
                                                                  'app.require_permission(''production.draft'')'),
      ('app.propose_material_usage(uuid,uuid,uuid,uuid,numeric,app.usage_direction,app.usage_source,uuid,text,uuid,uuid)',
                                                                  'app.require_permission(''production.draft'')'),
      ('app.log_ai_proposal(text,text,text,integer,integer,bigint,jsonb)',
                                                                  'app.require_permission(''production.draft'')'),
      ('app.confirm_material_usage(uuid,numeric)',                'app.require_permission(''production.confirm'')'),
      ('app.reject_material_usage(uuid)',                         'app.require_permission(''production.confirm'')'),
      ('app.decide_step_event(uuid,boolean)',                     'app.require_permission(''production.confirm'')'),
      ('app.create_project(text,text)',                           'app.require_permission(''projects.manage'')'),
      ('app.accept_project(uuid,bigint)',                         'app.require_permission(''projects.manage'')'),
      ('app.assign_run_to_project(uuid,uuid)',                    'app.require_permission(''projects.assign_run'')'),
      ('app.list_employee_faces()',                               'app.require_member()')
    ) AS v (sig, guard)
  LOOP
    fn := to_regprocedure(f.sig);
    IF fn IS NULL THEN
      RAISE EXCEPTION 'guard_rewrite: function % not found', f.sig;
    END IF;
    def := pg_get_functiondef(fn);
    SELECT count(*) INTO n FROM regexp_matches(def, 'app\.require_role\(', 'g');
    IF n <> 1 THEN
      RAISE EXCEPTION 'guard_rewrite: % has % app.require_role( calls, expected exactly 1', f.sig, n;
    END IF;
    -- The arguments are role literals only (no parentheses), so [^)]* stops at the call's end.
    def := regexp_replace(def, 'app\.require_role\([^)]*\)', f.guard);
    IF position('require_role' IN def) > 0 OR position(f.guard IN def) = 0 THEN
      RAISE EXCEPTION 'guard_rewrite: % not rewritten cleanly', f.sig;
    END IF;
    EXECUTE def;
  END LOOP;

  -- Nothing may still call the old guard (bodies are not dependency-tracked, so the DROP below
  -- would not catch it).
  SELECT count(*) INTO n
    FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
   WHERE ns.nspname = 'app'
     AND p.proname NOT IN ('require_role', 'current_role')
     AND (position('require_role' IN p.prosrc) > 0 OR position('current_role(' IN p.prosrc) > 0);
  IF n <> 0 THEN
    RAISE EXCEPTION 'guard_rewrite: % app function(s) still use require_role / current_role', n;
  END IF;
END
$$;

-- ---------------------------------------------------------------------------------------------
-- 4. Last active owner guard, now on company_roles.is_owner (same rule, same code last_owner)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.assert_company_has_owner(p_company_id uuid, p_except_user uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM 1 FROM public.companies WHERE id = p_company_id FOR UPDATE;
    IF NOT EXISTS (
      SELECT 1
        FROM public.memberships m
        JOIN public.users u ON u.id = m.user_id
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
       WHERE m.company_id = p_company_id
         AND r.is_owner
         AND r.active
         AND m.active
         AND u.active
         AND m.user_id IS DISTINCT FROM p_except_user
    ) THEN
      RAISE EXCEPTION 'last_owner';
    END IF;
  END
  $$;

CREATE OR REPLACE FUNCTION app.tg_memberships_keep_owner() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    was_owner boolean;
    is_owner_now boolean;
  BEGIN
    SELECT EXISTS (
      SELECT 1 FROM public.company_roles r
       WHERE r.company_id = OLD.company_id AND r.id = OLD.role_id AND r.is_owner AND r.active
    ) INTO was_owner;
    IF was_owner AND OLD.active THEN
      IF TG_OP = 'DELETE' THEN
        PERFORM app.assert_company_has_owner(OLD.company_id, OLD.user_id);
        RETURN OLD;
      END IF;
      SELECT EXISTS (
        SELECT 1 FROM public.company_roles r
         WHERE r.company_id = NEW.company_id AND r.id = NEW.role_id AND r.is_owner AND r.active
      ) INTO is_owner_now;
      IF NOT is_owner_now OR NOT NEW.active OR NEW.company_id <> OLD.company_id THEN
        PERFORM app.assert_company_has_owner(OLD.company_id, NULL);
      END IF;
    END IF;
    -- Same control flow as 0004 (kept unchanged on purpose: behaviour-preserving switch).
    RETURN NULL;
  END
  $$;

CREATE OR REPLACE FUNCTION app.tg_users_keep_owner() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
  BEGIN
    IF OLD.active AND NOT NEW.active THEN
      FOR c IN
        SELECT m.company_id
          FROM public.memberships m
          JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
         WHERE m.user_id = NEW.id AND r.is_owner AND r.active AND m.active
         ORDER BY m.company_id
      LOOP
        PERFORM app.assert_company_has_owner(c, NULL);
      END LOOP;
    END IF;
    RETURN NULL;
  END
  $$;

-- The old UPDATE trigger names column `role`: it must go before the column.
DROP TRIGGER memberships_keep_owner_upd ON public.memberships;
DROP TRIGGER memberships_keep_owner_del ON public.memberships;
-- UPDATE: AFTER, so a multi-row statement is judged on the final state.
-- DELETE: BEFORE, so it runs ahead of the foreign-key checks and reports last_owner.
CREATE TRIGGER memberships_keep_owner_upd
  AFTER UPDATE OF role_id, active, company_id ON public.memberships
  FOR EACH ROW EXECUTE FUNCTION app.tg_memberships_keep_owner();
CREATE TRIGGER memberships_keep_owner_del
  BEFORE DELETE ON public.memberships
  FOR EACH ROW EXECUTE FUNCTION app.tg_memberships_keep_owner();

-- ---------------------------------------------------------------------------------------------
-- 5. memberships.role_id required; grants move from role to role_id
-- ---------------------------------------------------------------------------------------------

-- Rows written between 0012 and 0013 with only `role`: point them at the template role.
UPDATE public.memberships m
   SET role_id = r.id
  FROM public.company_roles r
 WHERE r.company_id = m.company_id
   AND r.template_key = m.role::text
   AND m.role_id IS NULL;

ALTER TABLE public.memberships ALTER COLUMN role_id SET NOT NULL;

REVOKE INSERT (role), UPDATE (role) ON public.memberships FROM app_user;
GRANT INSERT (company_id, user_id, role_id, active) ON public.memberships TO app_user;
GRANT UPDATE (role_id, active) ON public.memberships TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 6. Drop the fixed enum, WITHOUT CASCADE (fails if anything still depends on it)
-- ---------------------------------------------------------------------------------------------

DROP FUNCTION app.require_role(app.member_role[]);
DROP FUNCTION app.current_role();
ALTER TABLE public.memberships DROP COLUMN role;
DROP TYPE app.member_role;

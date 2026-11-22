-- 0405: Enforce app.can_see_project in app.chatter_require for 'project' and 'project_task' (R2-T11-001).
--
-- Previously, app._chatter_require_before_crm (0130_contracts.sql, wrapped by 0145_crm.sql's
-- app.chatter_require) ran SECURITY DEFINER and checked only row existence + projects.manage /
-- tasks.manage for 'project' and 'project_task', bypassing 0235's app.can_see_project(...)
-- visibility wall. Because app.drive_doc_visible (0064_drive.sql) delegates linked record
-- visibility to app._chatter_visible -> app.chatter_require, a non-member without sites.view_all
-- could read chatter threads, post notes/activities, and read linked Drive documents of hidden
-- chantiers and their tasks.
--
-- Fix: restate app._chatter_require_before_crm (preserving 0145_crm.sql's 'opportunity' wrapper)
-- so that for 'project' and 'project_task', if NOT app.can_see_project(v_project_id), it raises
-- 'not_found' (indistinguishable from a nonexistent ID; app._chatter_visible catches
-- raise_exception and returns false, hiding linked Drive documents cleanly).

CREATE OR REPLACE FUNCTION app._chatter_require_before_crm(p_type app.chatter_record_type, p_id uuid, p_write boolean) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_found boolean;
    v_code text;
    v_dir text;
    v_extra boolean := true;
    v_project_id uuid;
  BEGIN
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF p_type IS NULL OR p_id IS NULL OR p_write IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    CASE p_type
      WHEN 'quote' THEN v_found := EXISTS (SELECT 1 FROM public.quotes x WHERE x.company_id = c AND x.id = p_id); v_code := 'sales.view';
      WHEN 'sales_order' THEN v_found := EXISTS (SELECT 1 FROM public.sales_orders x WHERE x.company_id = c AND x.id = p_id); v_code := 'sales.view';
      WHEN 'delivery_note' THEN v_found := EXISTS (SELECT 1 FROM public.delivery_notes x WHERE x.company_id = c AND x.id = p_id); v_code := 'sales.view';
      WHEN 'invoice' THEN v_found := EXISTS (SELECT 1 FROM public.invoices x WHERE x.company_id = c AND x.id = p_id); v_code := 'sales.view';
      WHEN 'customer' THEN v_found := EXISTS (SELECT 1 FROM public.customers x WHERE x.company_id = c AND x.id = p_id); v_code := 'partners.view';
      WHEN 'supplier' THEN v_found := EXISTS (SELECT 1 FROM public.suppliers x WHERE x.company_id = c AND x.id = p_id); v_code := 'partners.view';
      WHEN 'purchase_order' THEN v_found := EXISTS (SELECT 1 FROM public.purchase_orders x WHERE x.company_id = c AND x.id = p_id); v_code := 'purchases.view';
      WHEN 'receipt' THEN v_found := EXISTS (SELECT 1 FROM public.receipts x WHERE x.company_id = c AND x.id = p_id); v_code := 'purchases.view';
      WHEN 'supplier_invoice' THEN v_found := EXISTS (SELECT 1 FROM public.supplier_invoices x WHERE x.company_id = c AND x.id = p_id); v_code := 'purchases.view';
      WHEN 'payment' THEN
        SELECT x.direction::text INTO v_dir FROM public.payments x WHERE x.company_id = c AND x.id = p_id;
        v_found := v_dir IS NOT NULL;
        v_code := CASE WHEN v_dir = 'in' THEN 'payments.view' ELSE 'supplier_payments.view' END;
      WHEN 'expense' THEN v_found := EXISTS (SELECT 1 FROM public.expenses x WHERE x.company_id = c AND x.id = p_id); v_code := 'expenses.view';
      WHEN 'product' THEN v_found := EXISTS (SELECT 1 FROM public.products x WHERE x.company_id = c AND x.id = p_id); v_code := NULL;
      WHEN 'item' THEN v_found := EXISTS (SELECT 1 FROM public.items x WHERE x.company_id = c AND x.id = p_id); v_code := NULL;
      WHEN 'production_run' THEN v_found := EXISTS (SELECT 1 FROM public.production_runs x WHERE x.company_id = c AND x.id = p_id); v_code := NULL;
      WHEN 'project' THEN
        SELECT x.id INTO v_project_id FROM public.projects x WHERE x.company_id = c AND x.id = p_id;
        v_found := v_project_id IS NOT NULL;
        v_code := 'projects.manage';
      WHEN 'employee' THEN v_found := EXISTS (SELECT 1 FROM public.employees x WHERE x.company_id = c AND x.id = p_id); v_code := 'employees.view';
      WHEN 'drive_document' THEN
        v_found := EXISTS (SELECT 1 FROM public.drive_documents x WHERE x.company_id = c AND x.id = p_id);
        v_code := 'drive.view';
        v_extra := v_found AND app.drive_can_read(p_id);
      WHEN 'project_task' THEN
        SELECT x.project_id INTO v_project_id FROM public.project_tasks x WHERE x.company_id = c AND x.id = p_id;
        v_found := v_project_id IS NOT NULL;
        v_code := 'tasks.manage';
      WHEN 'tender' THEN
        v_found := EXISTS (SELECT 1 FROM public.tenders x WHERE x.company_id = c AND x.id = p_id);
        v_code := 'tenders.view';
      WHEN 'guarantee' THEN
        v_found := EXISTS (SELECT 1 FROM public.guarantees x WHERE x.company_id = c AND x.id = p_id);
        v_code := 'tenders.view';
      WHEN 'public_contract' THEN
        v_found := EXISTS (SELECT 1 FROM public.contracts x WHERE x.company_id = c AND x.id = p_id);
        v_code := 'contracts.view';
      WHEN 'decompte' THEN
        v_found := EXISTS (SELECT 1 FROM public.decomptes x WHERE x.company_id = c AND x.id = p_id);
        v_code := 'contracts.view';
      ELSE
        -- 0063 values whose table does not exist yet.
        v_found := false;
    END CASE;
    IF NOT v_found THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF (v_code IS NOT NULL AND NOT app.has_permission(v_code)) OR NOT v_extra THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    -- Hidden chantiers / projects the caller may not see answer as nonexistent (same as 0145/0235).
    IF v_project_id IS NOT NULL AND NOT app.can_see_project(v_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_write THEN
      PERFORM app.require_permission('chatter.post');
    END IF;
  END
  $$;

ALTER FUNCTION app._chatter_require_before_crm(app.chatter_record_type, uuid, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._chatter_require_before_crm(app.chatter_record_type, uuid, boolean) FROM PUBLIC, app_user;

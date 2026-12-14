-- The existing 2-argument entry point can also cancel sent orders. The gear's
-- soft delete has its own precondition and event digest, checked under the row lock.
CREATE OR REPLACE FUNCTION app.cancel_purchase_order_once(p_event uuid, p_po_id uuid, p_draft_only boolean) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    v_status app.po_status;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    IF p_draft_only IS FALSE THEN
      RETURN app.cancel_purchase_order_once(p_event, p_po_id);
    END IF;
    h := md5(jsonb_build_array('draft_only'::text, p_po_id)::text);
    v := app._event_begin(p_event, 'po_cancel', h);
    IF v IS NOT NULL THEN RETURN v; END IF;
    SELECT p.status INTO v_status FROM public.purchase_orders p
     WHERE p.company_id = app.current_company_id() AND p.id = p_po_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    IF v_status <> 'draft' THEN RAISE EXCEPTION 'invalid_transition'; END IF;
    PERFORM app.cancel_purchase_order(p_po_id);
    RETURN app._event_end(p_event, 'po_cancel', h, p_po_id);
  END
  $$;

ALTER FUNCTION app.cancel_purchase_order_once(uuid, uuid, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.cancel_purchase_order_once(uuid, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cancel_purchase_order_once(uuid, uuid, boolean) TO app_user;

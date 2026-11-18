-- 0052: idempotent Achats writes for the app (Plan 4b, REVIEW STOP: stock moves). The 0025 functions
-- (create / update / send / cancel_purchase_order, update_receipt_draft, post_receipt, cancel_receipt)
-- take no client event id; these wrappers add one exactly as 0047 does for money, WITHOUT changing a
-- rule: the same permission first, then app._event_begin (per-(company, event) transaction lock;
-- the same event with the same content -> the first result, with another kind or other content ->
-- invalid_event), then the original function, then app._event_end. app.draft_receipt is not wrapped:
-- it is idempotent on its own client_event_id (0025, shop phones).
-- A replayed send / post returns the number the document got the first time.

ALTER TABLE public.client_events DROP CONSTRAINT client_events_kind_check;
ALTER TABLE public.client_events ADD CONSTRAINT client_events_kind_check CHECK (kind IN (
  'customer_payment', 'supplier_payment', 'credit_note', 'bill_confirm',
  'po_create', 'po_update', 'po_send', 'po_cancel', 'receipt_update', 'receipt_post', 'receipt_cancel'));

CREATE FUNCTION app.create_purchase_order_once(p_event uuid, p_supplier_id uuid, p_lines jsonb, p_expected_date date) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    h := md5(jsonb_build_array(p_supplier_id, p_lines, p_expected_date)::text);
    v := app._event_begin(p_event, 'po_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.create_purchase_order(p_supplier_id, p_lines, p_expected_date);
    RETURN app._event_end(p_event, 'po_create', h, v);
  END
  $$;

CREATE FUNCTION app.update_purchase_order_once(p_event uuid, p_po_id uuid, p_lines jsonb, p_expected_date date) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    h := md5(jsonb_build_array(p_po_id, p_lines, p_expected_date)::text);
    v := app._event_begin(p_event, 'po_update', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app.update_purchase_order(p_po_id, p_lines, p_expected_date);
    RETURN app._event_end(p_event, 'po_update', h, p_po_id);
  END
  $$;

CREATE FUNCTION app.send_purchase_order_once(p_event uuid, p_po_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    n integer;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    h := md5(jsonb_build_array(p_po_id)::text);
    v := app._event_begin(p_event, 'po_send', h);
    IF v IS NOT NULL THEN
      SELECT p.number INTO n FROM public.purchase_orders p WHERE p.company_id = app.current_company_id() AND p.id = v;
      RETURN n;
    END IF;
    n := app.send_purchase_order(p_po_id);
    PERFORM app._event_end(p_event, 'po_send', h, p_po_id);
    RETURN n;
  END
  $$;

CREATE FUNCTION app.cancel_purchase_order_once(p_event uuid, p_po_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    h := md5(jsonb_build_array(p_po_id)::text);
    v := app._event_begin(p_event, 'po_cancel', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app.cancel_purchase_order(p_po_id);
    RETURN app._event_end(p_event, 'po_cancel', h, p_po_id);
  END
  $$;

CREATE FUNCTION app.update_receipt_draft_once(p_event uuid, p_receipt_id uuid, p_header jsonb, p_lines jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    h := md5(jsonb_build_array(p_receipt_id, p_header, p_lines)::text);
    v := app._event_begin(p_event, 'receipt_update', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app.update_receipt_draft(p_receipt_id, p_header, p_lines);
    RETURN app._event_end(p_event, 'receipt_update', h, p_receipt_id);
  END
  $$;

CREATE FUNCTION app.post_receipt_once(p_event uuid, p_receipt_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    n integer;
  BEGIN
    PERFORM app.require_permission('purchases.post');
    h := md5(jsonb_build_array(p_receipt_id)::text);
    v := app._event_begin(p_event, 'receipt_post', h);
    IF v IS NOT NULL THEN
      SELECT r.number INTO n FROM public.receipts r WHERE r.company_id = app.current_company_id() AND r.id = v;
      RETURN n;
    END IF;
    n := app.post_receipt(p_receipt_id);
    PERFORM app._event_end(p_event, 'receipt_post', h, p_receipt_id);
    RETURN n;
  END
  $$;

CREATE FUNCTION app.cancel_receipt_once(p_event uuid, p_receipt_id uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('purchases.post');
    h := md5(jsonb_build_array(p_receipt_id, p_reason)::text);
    v := app._event_begin(p_event, 'receipt_cancel', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app.cancel_receipt(p_receipt_id, p_reason);
    RETURN app._event_end(p_event, 'receipt_cancel', h, p_receipt_id);
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.create_purchase_order_once(uuid,uuid,jsonb,date)',
    'app.update_purchase_order_once(uuid,uuid,jsonb,date)',
    'app.send_purchase_order_once(uuid,uuid)',
    'app.cancel_purchase_order_once(uuid,uuid)',
    'app.update_receipt_draft_once(uuid,uuid,jsonb,jsonb)',
    'app.post_receipt_once(uuid,uuid)',
    'app.cancel_receipt_once(uuid,uuid,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;

-- A manual bill is recorded with its source in one transaction. The existing bill operation
-- handles file eligibility, replay and normal draft validation. The linked item retains all pages.
CREATE INDEX IF NOT EXISTS inbox_supplier_bill_source ON public.inbox_items (company_id, linked_id)
  WHERE linked_type = 'supplier_invoice' AND binned_at IS NULL;

CREATE OR REPLACE FUNCTION app.propose_supplier_bill_with_source_once(
  p_event uuid, p_file_id uuid, p_kind app.payable_kind, p_header jsonb, p_lines jsonb,
  p_po_id uuid, p_item uuid
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
AS $$
DECLARE
  r public.inbox_items%ROWTYPE;
  v_file uuid;
  v_supplier uuid;
  v_bill uuid;
BEGIN
  IF p_item IS NULL THEN
    RETURN app.propose_supplier_bill_once(p_event, p_file_id, p_kind, p_header, p_lines, p_po_id);
  END IF;
  PERFORM app.require_permission('inbox.process');
  PERFORM app.require_permission('purchases.draft');
  PERFORM app.require_permission('purchases.view');
  IF p_kind IS DISTINCT FROM 'invoice' OR p_po_id IS NOT NULL OR p_file_id IS NOT NULL THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;

  r := app._inbox_lock(p_item);
  IF r.hr_gate <> 'clear' THEN RAISE EXCEPTION 'hr_gate_blocked'; END IF;
  IF r.external AND r.accepted_at IS NULL THEN RAISE EXCEPTION 'not_ready'; END IF;
  IF r.linked_id IS NOT NULL THEN
    IF r.linked_type <> 'supplier_invoice' OR NOT EXISTS (
      SELECT 1 FROM public.supplier_invoices s
       WHERE s.company_id = r.company_id AND s.id = r.linked_id AND s.client_event_id = p_event
    ) THEN RAISE EXCEPTION 'already_decided'; END IF;
  ELSIF r.status NOT IN ('received', 'not_read', 'failed')
      OR r.duplicate_of IS NOT NULL
      OR (r.class IS NOT NULL AND r.class NOT IN ('supplier_invoice', 'other', 'unreadable')) THEN
    RAISE EXCEPTION 'already_decided';
  END IF;

  SELECT s.id INTO v_supplier FROM public.suppliers s
   WHERE s.company_id = r.company_id AND s.id = app._j_uuid(p_header, 'supplier_id');
  IF v_supplier IS NULL THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT f.file_id INTO v_file FROM public.inbox_item_files f
   WHERE f.company_id = r.company_id AND f.item_id = r.id ORDER BY f.page_no LIMIT 1;
  IF v_file IS NULL THEN RAISE EXCEPTION 'not_found'; END IF;
  v_bill := app.propose_supplier_bill_once(p_event, v_file, p_kind, p_header, p_lines, NULL);
  IF r.linked_id IS NULL THEN
    UPDATE public.inbox_items SET class = 'supplier_invoice', status = 'drafted',
           partner_type = 'supplier', partner_id = v_supplier,
           match_basis = 'manual', linked_type = 'supplier_invoice', linked_id = v_bill
     WHERE id = r.id AND company_id = r.company_id;
  END IF;
  RETURN v_bill;
END $$;

ALTER FUNCTION app.propose_supplier_bill_with_source_once(uuid, uuid, app.payable_kind, jsonb, jsonb, uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.propose_supplier_bill_with_source_once(uuid, uuid, app.payable_kind, jsonb, jsonb, uuid, uuid) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.propose_supplier_bill_with_source_once(uuid, uuid, app.payable_kind, jsonb, jsonb, uuid, uuid) TO app_user;

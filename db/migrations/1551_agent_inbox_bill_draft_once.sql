-- Keep existing manual inbox calls unchanged. An approved invoice must match
-- its extraction under lock, even when another person made a draft meanwhile.
CREATE OR REPLACE FUNCTION app.inbox_create_bill_draft_once(
  p_item uuid, p_supplier uuid, p_event uuid, p_expected jsonb
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  r public.inbox_items%ROWTYPE;
  s public.suppliers%ROWTYPE;
  f jsonb;
  h text;
  v uuid;
  v_file uuid;
BEGIN
  IF p_event IS NULL AND p_expected IS NULL THEN
    RETURN app.inbox_create_draft(p_item, p_supplier);
  END IF;
  PERFORM app.require_permission('inbox.process');
  PERFORM app.require_permission('purchases.view');
  PERFORM app.require_permission('purchases.draft');
  PERFORM app.require_permission('partners.view');
  IF p_event IS NULL OR p_expected IS NULL OR p_supplier IS NULL OR p_item IS NULL THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  PERFORM app._json_keys(p_expected, ARRAY['fields','supplier','fileId']);
  r := app._inbox_lock(p_item);
  IF r.hr_gate IS DISTINCT FROM 'clear' OR (r.external AND r.accepted_at IS NULL)
     OR r.class IS DISTINCT FROM 'supplier_invoice' THEN RAISE EXCEPTION 'value_changed'; END IF;
  h := encode(sha256(convert_to(jsonb_build_array(app.current_user_id(), p_item, p_supplier, p_expected)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, 'inbox_bill_draft', h);
  IF v IS NOT NULL THEN
    IF r.linked_id IS DISTINCT FROM v OR r.linked_type IS DISTINCT FROM 'supplier_invoice' THEN
      RAISE EXCEPTION 'value_changed';
    END IF;
    RETURN v;
  END IF;

  f := r.extracted;
  IF r.status <> 'needs_check' OR r.linked_id IS NOT NULL OR r.linked_type IS NOT NULL
     OR r.duplicate_of IS NOT NULL OR r.ai_proposal_id IS NULL
     OR r.partner_type IS DISTINCT FROM 'supplier' OR r.partner_id IS DISTINCT FROM p_supplier
     OR ((r.match_basis = 'name' AND r.check_reason = 'partner_suggested')
       OR (r.match_basis = 'ice' AND r.check_reason = 'no_draft_right')) IS NOT TRUE
     OR f IS NULL OR f IS DISTINCT FROM jsonb_strip_nulls(p_expected->'fields')
     OR f->'lowConfidence' IS DISTINCT FROM '[]'::jsonb
     OR nullif(btrim(f->>'reference'), '') IS NULL OR f->>'documentDate' IS NULL
     OR f->>'vatCentimes' IS NULL OR coalesce((f->>'totalCentimes')::bigint, 0) <= 0
     OR coalesce(jsonb_array_length(f->'lines'), 0) = 0 THEN
    RAISE EXCEPTION 'value_changed';
  END IF;

  SELECT * INTO s FROM public.suppliers WHERE company_id=r.company_id AND id=p_supplier AND active FOR UPDATE;
  IF NOT FOUND OR coalesce(nullif(s.legal_name, ''), s.name) IS DISTINCT FROM p_expected->>'supplier'
     OR (f->>'partnerIce' IS NOT NULL AND s.ice IS DISTINCT FROM f->>'partnerIce')
     OR (r.match_basis='ice' AND f->>'partnerIce' IS NULL)
     OR (r.match_basis='name' AND ((f->>'partnerName' IN (s.name, s.legal_name)) IS NOT TRUE OR EXISTS (
       SELECT 1 FROM public.suppliers other WHERE other.company_id=r.company_id AND other.id<>s.id AND other.active
         AND app._norm_partner_name(f->>'partnerName') IN (app._norm_partner_name(other.name),app._norm_partner_name(other.legal_name))
     ))) THEN RAISE EXCEPTION 'value_changed'; END IF;
  SELECT file_id INTO v_file FROM public.inbox_item_files
    WHERE company_id=r.company_id AND item_id=r.id ORDER BY page_no LIMIT 1 FOR SHARE;
  IF v_file IS NULL OR v_file::text IS DISTINCT FROM p_expected->>'fileId' OR EXISTS (
    SELECT 1 FROM public.supplier_invoices b WHERE b.company_id=r.company_id AND b.supplier_id=p_supplier
      AND lower(b.supplier_ref)=lower(f->>'reference') AND b.status <> 'rejected'
  ) THEN RAISE EXCEPTION 'value_changed'; END IF;

  v := app.inbox_create_draft(p_item, p_supplier);
  IF NOT EXISTS (
    SELECT 1 FROM public.supplier_invoices b WHERE b.company_id=r.company_id AND b.id=v AND b.kind='invoice'
      AND b.status IN ('proposed','needs_check') AND b.number IS NULL AND b.supplier_id=p_supplier
      AND b.ai_proposal_id=r.ai_proposal_id AND b.photo_path='file:' || v_file::text
      AND b.proposed_by=app.current_user_id() AND b.client_event_id=app._inbox_draft_event(p_item)
      AND b.total_centimes=(f->>'totalCentimes')::bigint AND b.vat_centimes=(f->>'vatCentimes')::bigint
      AND b.supplier_ref=f->>'reference' AND b.invoice_date=(f->>'documentDate')::date
      AND b.due_date IS NOT DISTINCT FROM (f->>'dueDate')::date
  ) THEN RAISE EXCEPTION 'value_changed'; END IF;
  RETURN app._event_end(p_event, 'inbox_bill_draft', h, v);
END
$$;

ALTER FUNCTION app.inbox_create_bill_draft_once(uuid,uuid,uuid,jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.inbox_create_bill_draft_once(uuid,uuid,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.inbox_create_bill_draft_once(uuid,uuid,uuid,jsonb) TO app_user;

-- Only invoice arithmetic for an eligible draft. No change to inbox.get or proposal RLS.
CREATE OR REPLACE FUNCTION app.inbox_bill_arithmetic(p_item uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  r public.inbox_items%ROWTYPE;
  doc jsonb;
  revision bigint;
  lines jsonb := '[]';
  line jsonb;
  n integer := 0;
BEGIN
  PERFORM app.require_permission('inbox.process');
  PERFORM app.require_permission('purchases.view');
  PERFORM app.require_permission('purchases.draft');
  PERFORM app.require_permission('partners.view');
  SELECT * INTO r FROM public.inbox_items
    WHERE company_id=app.current_company_id() AND id=p_item AND binned_at IS NULL;
  IF NOT FOUND OR r.hr_gate IS DISTINCT FROM 'clear'
     OR app._inbox_access(r.company_id,r.sender_user_id,r.class,r.hr_gate) IS DISTINCT FROM 'full'
     OR (r.external AND r.accepted_at IS NULL) OR r.class IS DISTINCT FROM 'supplier_invoice'
     OR r.status IS DISTINCT FROM 'needs_check' OR r.linked_id IS NOT NULL OR r.duplicate_of IS NOT NULL
     OR r.partner_type IS DISTINCT FROM 'supplier' OR r.partner_id IS NULL OR r.linked_type IS NOT NULL
     OR ((r.match_basis='name' AND r.check_reason='partner_suggested')
        OR (r.match_basis='ice' AND r.check_reason='no_draft_right')) IS NOT TRUE
     OR jsonb_typeof(r.extracted->'lines') IS DISTINCT FROM 'array' THEN RETURN NULL; END IF;

  -- Reject superseded or ambiguous readings. The microsecond revision binds a new
  -- reading even when a second scan prints exactly the same numbers.
  SELECT p.payload, (extract(epoch FROM p.created_at)*1000000)::bigint INTO doc,revision
    FROM public.ai_proposals p
    WHERE p.company_id=r.company_id AND p.id=r.ai_proposal_id AND p.kind='inbox_read'
      AND p.source_ref='inbox:'||r.id::text AND p.status='proposed'
      AND p.payload->>'class'='supplier_invoice' AND NOT EXISTS (
        SELECT 1 FROM public.ai_proposals newer WHERE newer.company_id=p.company_id
          AND newer.kind=p.kind AND newer.source_ref=p.source_ref AND newer.id<>p.id
          AND newer.created_at>=p.created_at);
  IF NOT FOUND OR jsonb_typeof(doc->'lines') IS DISTINCT FROM 'array'
     OR jsonb_typeof(doc#>'{fields,htCentimes}') IS DISTINCT FROM 'number'
     OR (doc#>>'{fields,htCentimes}') !~ '^[0-9]{1,13}$'
     OR jsonb_typeof(doc#>'{fields,vatCentimes}') IS DISTINCT FROM 'number'
     OR (doc#>>'{fields,vatCentimes}') !~ '^[0-9]{1,13}$'
     OR doc#>'{fields,vatCentimes}' IS DISTINCT FROM r.extracted->'vatCentimes'
     OR doc#>'{fields,totalCentimes}' IS DISTINCT FROM r.extracted->'totalCentimes' THEN RETURN NULL; END IF;
  IF jsonb_array_length(doc->'lines') NOT BETWEEN 1 AND 200
     OR jsonb_array_length(doc->'lines') IS DISTINCT FROM jsonb_array_length(r.extracted->'lines') THEN RETURN NULL; END IF;
  FOR line IN SELECT value FROM jsonb_array_elements(doc->'lines') LOOP
    IF jsonb_typeof(line->'htCentimes') IS DISTINCT FROM 'number' OR (line->>'htCentimes') !~ '^[0-9]{1,13}$'
       OR jsonb_typeof(line->'unitHtCentimes') IS DISTINCT FROM 'number' OR (line->>'unitHtCentimes') !~ '^[0-9]{1,13}$'
       OR jsonb_typeof(line->'vatRateBp') IS DISTINCT FROM 'number' OR (line->>'vatRateBp') !~ '^[0-9]{1,5}$'
       OR line->'qty' IS DISTINCT FROM r.extracted->'lines'->n->'qty'
       OR line->'totalCentimes' IS DISTINCT FROM r.extracted->'lines'->n->'totalCentimes' THEN RETURN NULL; END IF;
    IF app.vat_2026_rate_ok((line->>'vatRateBp')::integer) IS NOT TRUE THEN RETURN NULL; END IF;
    lines := lines || jsonb_build_object('ht',line->'htCentimes','unit',line->'unitHtCentimes','rate',line->'vatRateBp');
    n := n+1;
  END LOOP;
  RETURN jsonb_build_object('revision',revision,'ht',doc#>'{fields,htCentimes}','vat',doc#>'{fields,vatCentimes}','lines',lines);
END $$;
ALTER FUNCTION app.inbox_bill_arithmetic(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.inbox_bill_arithmetic(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.inbox_bill_arithmetic(uuid) TO app_user;

-- Restate the 1551 checks with the complete arithmetic in the event hash.
-- An identical replay returns the linked draft before reading new evidence.
CREATE OR REPLACE FUNCTION app.inbox_verified_bill_once(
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
  PERFORM app._json_keys(p_expected, ARRAY['fields','supplier','fileId','arithmetic']);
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

  PERFORM 1 FROM public.ai_proposals WHERE company_id=r.company_id AND id=r.ai_proposal_id FOR SHARE;
  IF NOT FOUND OR jsonb_typeof(p_expected->'arithmetic') IS DISTINCT FROM 'object'
     OR app.inbox_bill_arithmetic(p_item) IS DISTINCT FROM p_expected->'arithmetic' THEN
    RAISE EXCEPTION 'value_changed';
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

ALTER FUNCTION app.inbox_verified_bill_once(uuid,uuid,uuid,jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.inbox_verified_bill_once(uuid,uuid,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.inbox_verified_bill_once(uuid,uuid,uuid,jsonb) TO app_user;

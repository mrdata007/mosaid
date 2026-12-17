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

-- Preserve the manual path and the existing idempotent event/field checks in 1551.
CREATE OR REPLACE FUNCTION app.inbox_verified_bill_once(p_item uuid,p_supplier uuid,p_event uuid,p_expected jsonb)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE r public.inbox_items%ROWTYPE;
BEGIN
  IF p_expected IS NOT NULL THEN
    IF jsonb_typeof(p_expected->'arithmetic') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'value_changed'; END IF;
    PERFORM app.require_permission('inbox.process');
    PERFORM app.require_permission('purchases.view');
    PERFORM app.require_permission('purchases.draft');
    PERFORM app.require_permission('partners.view');
    r := app._inbox_lock(p_item);
    IF r.linked_id IS NULL THEN
      PERFORM 1 FROM public.ai_proposals WHERE company_id=r.company_id AND id=r.ai_proposal_id FOR SHARE;
      IF NOT FOUND OR app.inbox_bill_arithmetic(p_item) IS DISTINCT FROM p_expected->'arithmetic' THEN
        RAISE EXCEPTION 'value_changed';
      END IF;
    END IF;
    p_expected := p_expected - 'arithmetic';
  END IF;
  RETURN app.inbox_create_bill_draft_once(p_item,p_supplier,p_event,p_expected);
END $$;
ALTER FUNCTION app.inbox_verified_bill_once(uuid,uuid,uuid,jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.inbox_verified_bill_once(uuid,uuid,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.inbox_verified_bill_once(uuid,uuid,uuid,jsonb) TO app_user;

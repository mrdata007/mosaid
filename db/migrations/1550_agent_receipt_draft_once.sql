-- Existing web and shop calls keep 1498's receipt event semantics. An approved
-- full-PO draft also binds its actor, warehouse, date and exact remaining lines.
CREATE OR REPLACE FUNCTION app.draft_receipt_once(
  p_event uuid, p_supplier uuid, p_photo text, p_lines jsonb, p_po uuid,
  p_expected_location uuid DEFAULT NULL, p_expected_date date DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  v_company uuid;
  v_actor uuid;
  v_hash text;
  v_id uuid;
  v_order public.purchase_orders%ROWTYPE;
  v_line jsonb;
  v_expected jsonb;
  v_saved jsonb;
BEGIN
  IF p_expected_location IS NULL AND p_expected_date IS NULL THEN
    RETURN app.draft_receipt(p_event, p_supplier, p_photo, NULL, p_lines, p_po);
  END IF;

  PERFORM app.require_permission('purchases.manage');
  PERFORM app.require_permission('purchases.view');
  v_company := app.current_company_id();
  v_actor := app.current_user_id();
  IF p_expected_location IS NULL OR p_expected_date IS NULL OR p_po IS NULL
     OR p_supplier IS NULL OR p_photo IS NOT NULL THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  PERFORM app._json_array(p_lines);
  IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    -- The receipt contract supplies null defaults for these three optional fields.
    PERFORM app._json_keys(v_line, ARRAY['item_id','unit_id','qty','po_line_id','description','batch_number','expiry_date']);
    IF jsonb_typeof(v_line->'qty') IS DISTINCT FROM 'number'
       OR jsonb_typeof(v_line->'item_id') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_line->'unit_id') IS DISTINCT FROM 'string'
       OR jsonb_typeof(v_line->'po_line_id') IS DISTINCT FROM 'string'
       OR v_line->>'description' IS NOT NULL OR v_line->>'batch_number' IS NOT NULL
       OR v_line->>'expiry_date' IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END LOOP;

  v_hash := encode(sha256(convert_to(jsonb_build_array(
    v_actor, p_supplier, p_photo, p_lines, p_po, p_expected_location, p_expected_date
  )::text, 'UTF8')), 'hex');
  v_id := app._event_begin(p_event, 'receipt_draft', v_hash);
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  -- A legacy receipt key has no authenticated content hash. Never adopt it.
  IF EXISTS (SELECT 1 FROM public.receipts WHERE company_id=v_company AND client_event_id=p_event) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;

  -- Different approvals for the same order must recheck its drafts after
  -- waiting for the previous transaction, even when their event keys differ.
  SELECT * INTO v_order FROM public.purchase_orders
    WHERE company_id=v_company AND id=p_po FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  IF v_order.status <> 'sent' OR v_order.project_id IS NOT NULL
     OR v_order.supplier_id IS DISTINCT FROM p_supplier OR p_expected_date <> app.today() THEN
    RAISE EXCEPTION 'value_changed';
  END IF;
  PERFORM 1 FROM public.suppliers WHERE company_id=v_company AND id=p_supplier AND active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'value_changed'; END IF;
  PERFORM 1 FROM public.locations WHERE company_id=v_company AND id=p_expected_location
    AND kind='warehouse' AND active AND is_default FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'value_changed'; END IF;

  PERFORM 1 FROM public.purchase_order_lines
    WHERE company_id=v_company AND purchase_order_id=p_po ORDER BY id FOR UPDATE;
  IF EXISTS (
    SELECT 1 FROM public.receipts r
    WHERE r.company_id=v_company AND r.status='draft'
      AND (r.purchase_order_id=p_po OR EXISTS (
        SELECT 1 FROM public.receipt_lines rl
        JOIN public.purchase_order_lines pl ON pl.company_id=rl.company_id AND pl.id=rl.po_line_id
        WHERE rl.company_id=v_company AND rl.receipt_id=r.id AND pl.purchase_order_id=p_po
      ))
  ) THEN RAISE EXCEPTION 'value_changed'; END IF;

  PERFORM 1 FROM public.items i JOIN public.purchase_order_lines pl
    ON pl.company_id=i.company_id AND pl.item_id=i.id
    WHERE pl.company_id=v_company AND pl.purchase_order_id=p_po ORDER BY i.id FOR SHARE OF i;
  IF EXISTS (
    SELECT 1 FROM public.purchase_order_lines pl
    LEFT JOIN public.items i ON i.company_id=pl.company_id AND i.id=pl.item_id
    WHERE pl.company_id=v_company AND pl.purchase_order_id=p_po
      AND (pl.service_label IS NOT NULL OR i.item_type IS DISTINCT FROM 'stockable'
           OR i.active IS NOT TRUE OR i.tracks_batches IS NOT FALSE)
  ) THEN RAISE EXCEPTION 'value_changed'; END IF;

  -- 1502 nets posted receipts and uncredited returns per PO line. Compare
  -- exact numeric quantities in base units before 1498 can round or convert.
  SELECT jsonb_agg(jsonb_build_object(
    'po_line_id', pl.id, 'item_id', pl.item_id, 'unit_id', i.base_unit_id, 'qty', rem.remaining_qty_base
  ) ORDER BY pl.position) INTO v_expected
  FROM app.po_remaining(p_po) rem
  JOIN public.purchase_order_lines pl ON pl.company_id=v_company AND pl.id=rem.po_line_id
  JOIN public.items i ON i.company_id=pl.company_id AND i.id=pl.item_id
  WHERE pl.purchase_order_id=p_po AND rem.remaining_qty_base > 0;
  IF v_expected IS DISTINCT FROM jsonb_strip_nulls(p_lines) THEN
    RAISE EXCEPTION 'value_changed';
  END IF;

  -- Unlike the legacy ON CONFLICT replay, a race with an unbound key fails.
  INSERT INTO public.receipts (company_id, supplier_id, purchase_order_id, receipt_date,
                               location_id, client_event_id, drafted_by)
  VALUES (v_company, p_supplier, p_po, p_expected_date, p_expected_location, p_event, v_actor)
  ON CONFLICT (company_id, client_event_id) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF app._insert_receipt_lines(v_id, p_po, v_expected, true) IS NOT NULL THEN
    RAISE EXCEPTION 'value_changed';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.receipts r WHERE r.company_id=v_company AND r.id=v_id
      AND r.client_event_id=p_event AND r.drafted_by=v_actor AND r.status='draft'
      AND r.number IS NULL AND NOT r.needs_check AND r.supplier_id=p_supplier AND r.purchase_order_id=p_po
      AND r.location_id=p_expected_location AND r.receipt_date=p_expected_date
      AND r.photo_path IS NULL AND r.supplier_ref IS NULL AND r.ai_proposal_id IS NULL
  ) THEN RAISE EXCEPTION 'value_changed'; END IF;
  SELECT jsonb_agg(CASE WHEN l.qty=l.qty_base AND l.description IS NULL AND l.batch_number IS NULL
      AND l.expiry_date IS NULL AND l.batch_id IS NULL AND l.stock_movement_id IS NULL
      AND l.line_total_centimes IS NULL AND l.vat_centimes IS NULL
    THEN jsonb_build_object('po_line_id', l.po_line_id, 'item_id', l.item_id, 'unit_id', l.unit_id, 'qty', l.qty)
    END ORDER BY l.position) INTO v_saved
  FROM public.receipt_lines l WHERE l.company_id=v_company AND l.receipt_id=v_id;
  IF v_saved IS DISTINCT FROM v_expected THEN RAISE EXCEPTION 'value_changed'; END IF;
  RETURN app._event_end(p_event, 'receipt_draft', v_hash, v_id);
END
$$;

ALTER FUNCTION app.draft_receipt_once(uuid,uuid,text,jsonb,uuid,uuid,date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.draft_receipt_once(uuid,uuid,text,jsonb,uuid,uuid,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.draft_receipt_once(uuid,uuid,text,jsonb,uuid,uuid,date) TO app_user;

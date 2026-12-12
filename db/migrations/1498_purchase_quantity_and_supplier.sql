-- Persist the same three-decimal quantity used for conversion and pricing.
-- The PO supplier and linked lines are one invariant, including header-only edits.
CREATE OR REPLACE FUNCTION app._insert_po_lines(p_po_id uuid, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    l jsonb;
    pos integer := 0;
    v_item uuid;
    v_unit uuid;
    v_qty numeric;
    v_qty_base numeric(14,3);
    v_total bigint;
    v_vat bigint;
    v_price bigint;
    v_rate integer;
    v_priced boolean;
  BEGIN
    PERFORM app._json_array(p_lines);
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      PERFORM app._json_keys(l, ARRAY['item_id', 'unit_id', 'service_label', 'service_unit', 'qty', 'unit_price_centimes', 'vat_rate_bp', 'line_total_centimes', 'vat_centimes']);
      v_priced := l ? 'unit_price_centimes' OR l ? 'vat_rate_bp';
      IF v_priced = (l ? 'line_total_centimes' OR l ? 'vat_centimes') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_item := app._j_uuid(l, 'item_id');
      v_unit := app._j_uuid(l, 'unit_id');
      v_qty := round(app._j_num(l, 'qty'), 3);
      v_total := app._j_bigint(l, 'line_total_centimes');
      v_vat := app._j_bigint(l, 'vat_centimes');
      v_price := app._j_bigint(l, 'unit_price_centimes');
      v_rate := app._j_int(l, 'vat_rate_bp');
      IF (v_item IS NULL AND (nullif(btrim(l->>'service_label'),'') IS NULL OR v_unit IS NOT NULL OR NOT v_priced))
         OR (v_item IS NOT NULL AND (v_unit IS NULL OR l ? 'service_label' OR l ? 'service_unit')) OR v_qty IS NULL
         OR (v_priced AND (v_price IS NULL OR v_rate IS NULL))
         OR (NOT v_priced AND (v_total IS NULL OR v_vat IS NULL)) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF (v_item IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = v_item))
         OR (v_unit IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.units u WHERE u.company_id = v_company AND u.id = v_unit)) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_qty <= 0 OR v_qty >= 100000000000 OR v_qty::numeric(14,3) <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_qty_base := CASE WHEN v_item IS NULL THEN v_qty ELSE app.to_base_qty(v_item, v_unit, v_qty) END;
      IF v_qty_base <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      IF v_priced THEN
        IF v_price < 0 OR v_price > 1000000000000 OR v_price::numeric * v_qty::numeric(14,3) > 1000000000000 THEN
          RAISE EXCEPTION 'invalid_amount';
        END IF;
        IF NOT app._rate_active(v_rate) THEN
          RAISE EXCEPTION 'invalid_rate';
        END IF;
        -- line_total_centimes / vat_centimes: filled by purchase_order_lines_amounts (app._line_amounts).
        INSERT INTO public.purchase_order_lines (company_id, purchase_order_id, position, item_id, unit_id, qty, qty_base,
                                                 unit_price_centimes, vat_rate_bp, price_source, service_label, service_unit)
        VALUES (v_company, p_po_id, pos, v_item, v_unit, v_qty, v_qty_base, v_price, v_rate, 'unit_price', btrim(l->>'service_label'), l->>'service_unit');
      ELSE
        IF v_total < 0 OR v_vat < 0 OR v_vat > v_total THEN
          RAISE EXCEPTION 'invalid_amount';
        END IF;
        INSERT INTO public.purchase_order_lines (company_id, purchase_order_id, position, item_id, unit_id, qty, qty_base,
                                                 line_total_centimes, vat_centimes, price_source)
        VALUES (v_company, p_po_id, pos, v_item, v_unit, v_qty, v_qty_base, v_total, v_vat, 'typed_total');
      END IF;
    END LOOP;
  END
  $$;

CREATE OR REPLACE FUNCTION app._insert_receipt_lines(p_receipt_id uuid, p_po_id uuid, p_lines jsonb, p_strict boolean) RETURNS text
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    l jsonb;
    pos integer := 0;
    v_reason text;
    v_item uuid;
    v_unit uuid;
    v_qty numeric;
    v_qty_base numeric(14,3);
    v_po_line uuid;
    v_total bigint;
    v_vat bigint;
    v_desc text;
    v_batch text;
    v_expiry date;
    v_note text;
  BEGIN
    PERFORM app._json_array(p_lines);
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      v_note := NULL;
      PERFORM app._json_keys(l,
        ARRAY['item_id', 'description', 'unit_id', 'qty', 'batch_number', 'expiry_date', 'po_line_id']
        || CASE WHEN p_strict THEN ARRAY['line_total_centimes', 'vat_centimes'] ELSE '{}'::text[] END);
      v_item := app._j_uuid(l, 'item_id');
      v_unit := app._j_uuid(l, 'unit_id');
      v_qty := round(app._j_num(l, 'qty'), 3);
      v_desc := app._j_text(l, 'description');
      v_batch := app._j_text(l, 'batch_number');
      v_expiry := app._j_date(l, 'expiry_date');
      v_po_line := app._j_uuid(l, 'po_line_id');
      v_total := app._j_bigint(l, 'line_total_centimes');
      v_vat := app._j_bigint(l, 'vat_centimes');

      IF v_item IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = v_item) THEN
        IF p_strict THEN RAISE EXCEPTION 'not_found'; END IF;
        v_item := NULL;
        v_note := 'unknown_item';
      END IF;
      IF v_item IS NULL THEN
        IF p_strict THEN RAISE EXCEPTION 'invalid_event'; END IF;
        v_note := coalesce(v_note, 'unknown_item');
      END IF;
      IF v_unit IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.units u WHERE u.company_id = v_company AND u.id = v_unit) THEN
        IF p_strict THEN RAISE EXCEPTION 'not_found'; END IF;
        v_unit := NULL;
        v_note := coalesce(v_note, 'unknown_unit');
      END IF;
      IF v_unit IS NULL AND v_item IS NOT NULL THEN
        SELECT i.base_unit_id INTO v_unit FROM public.items i WHERE i.company_id = v_company AND i.id = v_item;
      END IF;
      IF v_qty IS NULL OR v_qty <= 0 OR v_qty >= 100000000000 THEN
        IF p_strict THEN RAISE EXCEPTION 'invalid_quantity'; END IF;
        v_qty := NULL;
        v_note := coalesce(v_note, 'invalid_qty');
      END IF;
      v_qty_base := NULL;
      IF v_item IS NOT NULL AND v_unit IS NOT NULL AND v_qty IS NOT NULL THEN
        BEGIN
          v_qty_base := app.to_base_qty(v_item, v_unit, v_qty);
          IF v_qty_base <= 0 THEN
            v_qty_base := NULL;
            IF p_strict THEN RAISE EXCEPTION 'invalid_quantity'; END IF;
            v_note := coalesce(v_note, 'invalid_qty');
          END IF;
        EXCEPTION WHEN raise_exception THEN
          IF p_strict OR SQLERRM <> 'no_conversion' THEN RAISE; END IF;
          v_qty_base := NULL;
          v_note := coalesce(v_note, 'no_conversion');
        END;
      END IF;
      IF v_po_line IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM public.purchase_order_lines pl
            WHERE pl.company_id = v_company AND pl.id = v_po_line AND pl.purchase_order_id = p_po_id
              AND pl.item_id IS NOT DISTINCT FROM coalesce(v_item, pl.item_id)) THEN
        IF p_strict THEN RAISE EXCEPTION 'invalid_event'; END IF;
        v_po_line := NULL;
        v_note := coalesce(v_note, 'unknown_po_line');
      END IF;
      IF (v_total IS NULL) <> (v_vat IS NULL) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF v_total IS NOT NULL AND (v_total < 0 OR v_vat < 0 OR v_vat > v_total) THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;

      INSERT INTO public.receipt_lines (company_id, receipt_id, position, item_id, description, unit_id, qty, qty_base,
                                        batch_number, expiry_date, line_total_centimes, vat_centimes, po_line_id)
      VALUES (v_company, p_receipt_id, pos, v_item, v_desc, v_unit, v_qty, v_qty_base,
              v_batch, v_expiry, v_total, v_vat, v_po_line);
      v_reason := coalesce(v_reason, v_note);
    END LOOP;
    RETURN v_reason;
  END
  $$;

CREATE OR REPLACE FUNCTION app._insert_supplier_invoice_lines(p_invoice_id uuid, p_kind app.payable_kind, p_lines jsonb, p_strict boolean)
  RETURNS text
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    l jsonb;
    pos integer := 0;
    v_reason text;
    v_note text;
    v_item uuid;
    v_unit uuid;
    v_qty numeric;
    v_ret numeric;
    v_total bigint;
    v_vat bigint;
    v_rate integer;
    v_rline uuid;
    v_project uuid;
    v_service_project uuid;
    v_unver boolean;
  BEGIN
    PERFORM app._json_array(p_lines);
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      v_note := NULL;
      PERFORM app._json_keys(l, ARRAY['item_id', 'description', 'unit_id', 'qty', 'line_total_centimes', 'vat_centimes',
                                      'vat_rate_bp', 'receipt_line_id', 'return_qty', 'project_id', 'vat_unverified', 'po_service_line_id']);
      v_item := app._j_uuid(l, 'item_id');
      v_unit := app._j_uuid(l, 'unit_id');
      v_qty := round(app._j_num(l, 'qty'), 3);
      v_ret := round(app._j_num(l, 'return_qty'), 3);
      v_total := app._j_bigint(l, 'line_total_centimes');
      v_vat := app._j_bigint(l, 'vat_centimes');
      v_rate := app._j_int(l, 'vat_rate_bp');
      v_rline := app._j_uuid(l, 'receipt_line_id');
      v_project := app._j_uuid(l, 'project_id');
      v_unver := coalesce(app._j_bool(l, 'vat_unverified'), false);

      IF v_item IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = v_item) THEN
        IF p_strict THEN RAISE EXCEPTION 'not_found'; END IF;
        v_item := NULL;
        v_note := 'unknown_item';
      END IF;
      IF v_unit IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.units u WHERE u.company_id = v_company AND u.id = v_unit) THEN
        IF p_strict THEN RAISE EXCEPTION 'not_found'; END IF;
        v_unit := NULL;
        v_note := coalesce(v_note, 'unknown_unit');
      END IF;
      IF v_unit IS NULL AND v_item IS NOT NULL THEN
        SELECT i.base_unit_id INTO v_unit FROM public.items i WHERE i.company_id = v_company AND i.id = v_item;
      END IF;
      IF v_qty IS NOT NULL AND (v_qty <= 0 OR v_qty >= 100000000000) THEN
        IF p_strict THEN RAISE EXCEPTION 'invalid_quantity'; END IF;
        v_qty := NULL;
        v_note := coalesce(v_note, 'invalid_qty');
      END IF;
      IF v_ret IS NOT NULL AND (v_ret <= 0 OR v_ret >= 100000000000 OR v_item IS NULL OR p_kind <> 'credit_note') THEN
        IF p_strict THEN
          RAISE EXCEPTION '%', CASE WHEN v_ret <= 0 OR v_ret >= 100000000000 THEN 'invalid_quantity' ELSE 'invalid_event' END;
        END IF;
        v_ret := NULL;
        v_note := coalesce(v_note, 'invalid_line');
      END IF;
      IF (v_total IS NOT NULL AND v_total < 0) OR (v_vat IS NOT NULL AND v_vat < 0)
         OR (v_total IS NOT NULL AND v_vat IS NOT NULL AND v_vat > v_total) THEN
        IF p_strict THEN RAISE EXCEPTION 'invalid_amount'; END IF;
        v_total := NULL;
        v_vat := NULL;
        v_note := coalesce(v_note, 'invalid_amount');
      END IF;
      IF v_rate IS NOT NULL AND (v_rate < 0 OR v_rate > 10000) THEN
        IF p_strict THEN RAISE EXCEPTION 'invalid_rate'; END IF;
        v_rate := NULL;
        v_note := coalesce(v_note, 'invalid_rate');
      END IF;
      IF v_rline IS NOT NULL AND (
           p_kind <> 'invoice' OR v_item IS NULL
           OR NOT EXISTS (SELECT 1 FROM public.receipt_lines rl WHERE rl.company_id = v_company AND rl.id = v_rline)) THEN
        IF p_strict THEN
          RAISE EXCEPTION '%', CASE WHEN p_kind <> 'invoice' OR v_item IS NULL THEN 'invalid_event' ELSE 'not_found' END;
        END IF;
        v_rline := NULL;
        v_note := coalesce(v_note, 'unknown_receipt_line');
      END IF;
      IF v_project IS NOT NULL AND (
           v_item IS NOT NULL
           OR NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.company_id = v_company AND p.id = v_project)) THEN
        IF p_strict THEN
          RAISE EXCEPTION '%', CASE WHEN v_item IS NOT NULL THEN 'invalid_event' ELSE 'not_found' END;
        END IF;
        v_project := NULL;
        v_note := coalesce(v_note, 'invalid_project');
      END IF;
      IF l ? 'po_service_line_id' THEN
        SELECT o.project_id INTO v_service_project FROM public.purchase_order_lines pl
          JOIN public.purchase_orders o ON o.company_id = pl.company_id AND o.id = pl.purchase_order_id
          JOIN public.supplier_invoices si ON si.company_id = o.company_id AND si.id = p_invoice_id
         WHERE pl.company_id = v_company AND pl.id = app._j_uuid(l,'po_service_line_id') AND pl.service_label IS NOT NULL
           AND v_item IS NULL AND p_kind='invoice' AND o.status IN ('sent','closed') AND si.supplier_id=o.supplier_id
           AND pl.qty = v_qty AND v_rline IS NULL AND v_ret IS NULL FOR UPDATE OF o;
        IF NOT FOUND OR (v_project IS NOT NULL AND v_project IS DISTINCT FROM v_service_project) THEN RAISE EXCEPTION 'invalid_event'; END IF;
        v_project := v_service_project;
        IF EXISTS (SELECT 1 FROM public.supplier_invoice_lines b JOIN public.supplier_invoices si ON si.id=b.supplier_invoice_id
                    WHERE b.company_id=v_company AND b.po_service_line_id=app._j_uuid(l,'po_service_line_id')
                      AND si.status IN ('proposed','needs_check','confirmed')) THEN RAISE EXCEPTION 'already_decided'; END IF;
      END IF;
      IF v_unver THEN
        v_note := coalesce(v_note, 'vat_unverified');
      END IF;

      INSERT INTO public.supplier_invoice_lines (company_id, supplier_invoice_id, position, item_id, description, unit_id, qty,
                                                 line_total_centimes, vat_centimes, vat_rate_bp, receipt_line_id, return_qty, project_id,
                                                 vat_unverified, po_service_line_id, cost_kind)
      VALUES (v_company, p_invoice_id, pos, v_item, app._j_text(l, 'description'), v_unit, v_qty,
              v_total, v_vat, v_rate, v_rline, v_ret, v_project, v_unver, app._j_uuid(l,'po_service_line_id'), CASE WHEN l ? 'po_service_line_id' THEN 'subcontracting' END);
      v_reason := coalesce(v_reason, v_note);
    END LOOP;
    RETURN v_reason;
  END
  $$;

CREATE OR REPLACE FUNCTION app.draft_receipt(
  p_client_event_id uuid,
  p_supplier_id uuid,
  p_photo_path text,
  p_ai_proposal_id uuid,
  p_lines jsonb,
  p_purchase_order_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    v_supplier uuid;
    v_po uuid;
    v_po_supplier uuid;
    v_location uuid;
    v_reason text;
    v_line_reason text;
  BEGIN
    PERFORM app.require_any_permission(ARRAY['purchases.draft', 'purchases.manage']);
    v_company := app.current_company_id();
    IF p_client_event_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT r.id INTO v_id FROM public.receipts r WHERE r.company_id = v_company AND r.client_event_id = p_client_event_id;
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;
    PERFORM app._json_array(p_lines);
    IF p_ai_proposal_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.ai_proposals a WHERE a.company_id = v_company AND a.id = p_ai_proposal_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    SELECT s.id INTO v_supplier FROM public.suppliers s WHERE s.company_id = v_company AND s.id = p_supplier_id;
    IF p_purchase_order_id IS NOT NULL THEN
      SELECT p.id, p.supplier_id INTO v_po, v_po_supplier
        FROM public.purchase_orders p WHERE p.company_id = v_company AND p.id = p_purchase_order_id;
    END IF;
    IF v_po IS NOT NULL AND p_supplier_id IS NOT NULL AND v_supplier IS DISTINCT FROM v_po_supplier THEN
      RAISE EXCEPTION 'partner_mismatch';
    END IF;
    IF v_supplier IS NULL AND p_supplier_id IS NULL AND v_po IS NOT NULL THEN
      v_supplier := v_po_supplier;
    END IF;
    IF v_supplier IS NULL THEN
      v_reason := 'no_supplier';
    ELSIF p_purchase_order_id IS NOT NULL AND v_po IS NULL THEN
      v_reason := 'unknown_po';
    END IF;
    SELECT l.id INTO v_location FROM public.locations l WHERE l.company_id = v_company AND l.is_default AND l.active;

    INSERT INTO public.receipts (company_id, supplier_id, purchase_order_id, receipt_date, location_id, photo_path,
                                 ai_proposal_id, client_event_id, needs_check, check_reason, drafted_by)
    VALUES (v_company, v_supplier, v_po, app.today(), v_location, nullif(btrim(p_photo_path), ''),
            p_ai_proposal_id, p_client_event_id, v_reason IS NOT NULL, v_reason, app.current_user_id())
    ON CONFLICT (company_id, client_event_id) DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      SELECT r.id INTO v_id FROM public.receipts r WHERE r.company_id = v_company AND r.client_event_id = p_client_event_id;
      RETURN v_id;
    END IF;

    v_line_reason := app._insert_receipt_lines(v_id, v_po, p_lines, false);
    IF v_reason IS NULL AND v_line_reason IS NOT NULL THEN
      UPDATE public.receipts SET needs_check = true, check_reason = v_line_reason WHERE id = v_id;
    END IF;
    RETURN v_id;
  END
  $$;

CREATE OR REPLACE FUNCTION app.update_receipt_draft(p_receipt_id uuid, p_header jsonb, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    r public.receipts%ROWTYPE;
    v_date date;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    v_company := app.current_company_id();
    SELECT * INTO r FROM public.receipts rc WHERE rc.company_id = v_company AND rc.id = p_receipt_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._json_keys(coalesce(p_header, '{}'::jsonb),
      ARRAY['supplier_id', 'receipt_date', 'location_id', 'supplier_ref', 'purchase_order_id']);
    p_header := coalesce(p_header, '{}'::jsonb);

    IF p_header ? 'supplier_id' THEN
      v_id := app._j_uuid(p_header, 'supplier_id');
      IF v_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.company_id = v_company AND s.id = v_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      r.supplier_id := v_id;
    END IF;
    IF p_header ? 'receipt_date' THEN
      v_date := app._j_date(p_header, 'receipt_date');
      IF v_date IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF v_date > app.today() THEN
        RAISE EXCEPTION 'invalid_date';
      END IF;
      r.receipt_date := v_date;
    END IF;
    IF p_header ? 'location_id' THEN
      v_id := app._j_uuid(p_header, 'location_id');
      IF v_id IS NOT NULL THEN
        IF NOT EXISTS (SELECT 1 FROM public.locations l WHERE l.company_id = v_company AND l.id = v_id) THEN
          RAISE EXCEPTION 'not_found';
        END IF;
      ELSE
        SELECT l.id INTO v_id FROM public.locations l WHERE l.company_id = v_company AND l.is_default AND l.active;
      END IF;
      r.location_id := v_id;
    ELSIF r.location_id IS NULL THEN
      SELECT l.id INTO r.location_id FROM public.locations l WHERE l.company_id = v_company AND l.is_default AND l.active;
    END IF;
    IF p_header ? 'supplier_ref' THEN
      r.supplier_ref := app._j_text(p_header, 'supplier_ref');
    END IF;
    IF p_header ? 'purchase_order_id' THEN
      v_id := app._j_uuid(p_header, 'purchase_order_id');
      IF v_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.purchase_orders p WHERE p.company_id = v_company AND p.id = v_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      r.purchase_order_id := v_id;
    END IF;

    IF r.purchase_order_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.purchase_orders p WHERE p.company_id = v_company
        AND p.id = r.purchase_order_id AND p.supplier_id = r.supplier_id
    ) THEN RAISE EXCEPTION 'partner_mismatch'; END IF;
    IF p_lines IS NULL AND EXISTS (
      SELECT 1 FROM public.receipt_lines l JOIN public.purchase_order_lines pl
        ON pl.company_id = l.company_id AND pl.id = l.po_line_id
      WHERE l.company_id = v_company AND l.receipt_id = p_receipt_id
        AND (pl.purchase_order_id IS DISTINCT FROM r.purchase_order_id OR pl.item_id IS DISTINCT FROM l.item_id)
    ) THEN RAISE EXCEPTION 'invalid_event'; END IF;

    IF p_lines IS NOT NULL THEN
      PERFORM app._json_array(p_lines);
      DELETE FROM public.receipt_lines WHERE company_id = v_company AND receipt_id = p_receipt_id;
      PERFORM app._insert_receipt_lines(p_receipt_id, r.purchase_order_id, p_lines, true);
    END IF;

    UPDATE public.receipts
       SET supplier_id = r.supplier_id, receipt_date = r.receipt_date, location_id = r.location_id,
           supplier_ref = r.supplier_ref, purchase_order_id = r.purchase_order_id,
           needs_check = false, check_reason = NULL
     WHERE id = p_receipt_id;
  END
  $$;

CREATE OR REPLACE FUNCTION app._post_receipt(p_receipt_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    r public.receipts%ROWTYPE;
    l public.receipt_lines%ROWTYPE;
    pl public.purchase_order_lines%ROWTYPE;
    v_po_status app.po_status;
    v_tracks boolean;
    v_qty_base numeric(14,3);
    v_total bigint;
    v_vat bigint;
    v_year integer;
    v_number integer;
    v_batch uuid;
    v_expiry date;
    v_move uuid;
    v_n integer := 0;
    v_item uuid;
  BEGIN
    SELECT * INTO r FROM public.receipts rc WHERE rc.company_id = v_company AND rc.id = p_receipt_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF r.supplier_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF r.location_id IS NULL THEN
      SELECT loc.id INTO r.location_id FROM public.locations loc WHERE loc.company_id = v_company AND loc.is_default AND loc.active;
      IF r.location_id IS NULL THEN
        RAISE EXCEPTION 'no_default_location';
      END IF;
      UPDATE public.receipts SET location_id = r.location_id WHERE id = r.id;
    END IF;
    IF r.receipt_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF r.purchase_order_id IS NOT NULL THEN
      SELECT p.status INTO v_po_status FROM public.purchase_orders p WHERE p.company_id = v_company AND p.id = r.purchase_order_id
        AND p.supplier_id = r.supplier_id FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'partner_mismatch'; END IF;
      IF v_po_status NOT IN ('sent', 'closed') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    END IF;

    -- Pass 1: check every line, fill in its base quantity and its price.
    FOR l IN SELECT * FROM public.receipt_lines x WHERE x.company_id = v_company AND x.receipt_id = r.id ORDER BY x.position LOOP
      v_n := v_n + 1;
      IF l.item_id IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF l.qty IS NULL OR l.qty <= 0 OR l.unit_id IS NULL THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_qty_base := app.to_base_qty(l.item_id, l.unit_id, l.qty);
      IF v_qty_base <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_total := l.line_total_centimes;
      v_vat := l.vat_centimes;
      IF v_total IS NULL THEN
        IF l.po_line_id IS NULL THEN
          RAISE EXCEPTION 'price_required';
        END IF;
        SELECT * INTO pl FROM public.purchase_order_lines x WHERE x.company_id = v_company AND x.id = l.po_line_id;
        IF pl.purchase_order_id IS DISTINCT FROM r.purchase_order_id OR pl.item_id <> l.item_id THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        v_total := round(pl.line_total_centimes * v_qty_base / pl.qty_base)::bigint;
        v_vat := round(pl.vat_centimes * v_qty_base / pl.qty_base)::bigint;
      END IF;
      SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = l.item_id;
      IF v_tracks AND l.batch_number IS NULL THEN
        RAISE EXCEPTION 'batch_required';
      END IF;
      IF NOT v_tracks AND l.batch_number IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      UPDATE public.receipt_lines
         SET qty_base = v_qty_base, line_total_centimes = v_total, vat_centimes = v_vat
       WHERE id = l.id;
    END LOOP;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;

    -- Number (lock order: document row -> counter -> item_costs).
    v_year := extract(year FROM r.receipt_date)::integer;
    v_number := app.next_document_number(v_company, 'receipt', v_year);

    -- 0756: lock the item_costs rows of every line item in item_id order before posting (see
    -- app._post_delivery_note); same order as app.transfer_stock_batch_once.
    FOR v_item IN
      SELECT DISTINCT x.item_id AS id FROM public.receipt_lines x
       WHERE x.company_id = v_company AND x.receipt_id = r.id
       ORDER BY 1
    LOOP
      PERFORM app._lock_item_costs(v_company, v_item);
    END LOOP;

    -- Pass 2: post.
    FOR l IN SELECT * FROM public.receipt_lines x WHERE x.company_id = v_company AND x.receipt_id = r.id ORDER BY x.position LOOP
      v_batch := NULL;
      IF l.batch_number IS NOT NULL THEN
        -- 1240 (P1-1): an existing lot keeps its expiry; another expiry on the line is refused, as run close
        -- (0931). A NULL expiry on the line keeps the stored one.
        SELECT b.id, b.expiry_date INTO v_batch, v_expiry FROM public.batches b
         WHERE b.company_id = v_company AND b.item_id = l.item_id AND b.batch_number = l.batch_number;
        IF v_batch IS NULL THEN
          INSERT INTO public.batches (company_id, item_id, batch_number, expiry_date)
          VALUES (v_company, l.item_id, l.batch_number, l.expiry_date)
          ON CONFLICT (company_id, item_id, batch_number) DO NOTHING
          RETURNING id INTO v_batch;
          IF v_batch IS NULL THEN
            SELECT b.id, b.expiry_date INTO v_batch, v_expiry FROM public.batches b
             WHERE b.company_id = v_company AND b.item_id = l.item_id AND b.batch_number = l.batch_number;
            IF l.expiry_date IS NOT NULL AND l.expiry_date IS DISTINCT FROM v_expiry THEN
              RAISE EXCEPTION 'batch_expiry_conflict';
            END IF;
          END IF;
        ELSIF l.expiry_date IS NOT NULL AND l.expiry_date IS DISTINCT FROM v_expiry THEN
          RAISE EXCEPTION 'batch_expiry_conflict';
        END IF;
      END IF;
      v_move := app._post_stock_movement(
        l.item_id, r.location_id, v_batch, 'receipt', l.qty_base, l.line_total_centimes,
        'receipt_line', l.id, NULL, now(), l.vat_centimes);
      UPDATE public.receipt_lines SET batch_id = v_batch, stock_movement_id = v_move WHERE id = l.id;
    END LOOP;

    UPDATE public.receipts
       SET status = 'posted', number = v_number, year = v_year, posted_by = app.current_user_id(), posted_at = now(),
           needs_check = false, check_reason = NULL
     WHERE id = r.id;
    IF r.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = r.ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN v_number;
  END
  $$;

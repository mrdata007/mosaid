-- Preserve service order links while the buyer corrects a proposed supplier bill.
-- Restated from 0026_supplier_invoices.sql.
CREATE OR REPLACE FUNCTION app.update_supplier_invoice(p_id uuid, p_header jsonb, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    s public.supplier_invoices%ROWTYPE;
    h jsonb;
    v_id uuid;
    v_reason text;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    v_company := app.current_company_id();
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status NOT IN ('proposed', 'needs_check') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    h := coalesce(p_header, '{}'::jsonb);
    PERFORM app._json_keys(h, ARRAY['supplier_id', 'supplier_ref', 'invoice_date', 'due_date', 'total_centimes',
                                    'vat_centimes', 'corrects_id']);
    IF h ? 'supplier_id' THEN
      v_id := app._j_uuid(h, 'supplier_id');
      IF v_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.suppliers x WHERE x.company_id = v_company AND x.id = v_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_id IS DISTINCT FROM s.supplier_id AND EXISTS (
        SELECT 1 FROM public.supplier_invoice_lines il WHERE il.company_id=v_company
           AND il.supplier_invoice_id=p_id AND il.po_service_line_id IS NOT NULL
      ) THEN RAISE EXCEPTION 'invalid_event'; END IF;
      s.supplier_id := v_id;
    END IF;
    IF h ? 'corrects_id' THEN
      v_id := app._j_uuid(h, 'corrects_id');
      IF v_id IS NOT NULL THEN
        IF s.kind <> 'credit_note' THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = v_id AND x.kind = 'invoice') THEN
          RAISE EXCEPTION 'not_found';
        END IF;
      END IF;
      s.corrects_id := v_id;
    END IF;
    IF h ? 'supplier_ref' THEN s.supplier_ref := app._j_text(h, 'supplier_ref'); END IF;
    IF h ? 'invoice_date' THEN s.invoice_date := app._j_date(h, 'invoice_date'); END IF;
    IF h ? 'due_date' THEN s.due_date := app._j_date(h, 'due_date'); END IF;
    IF h ? 'total_centimes' THEN s.total_centimes := app._j_bigint(h, 'total_centimes'); END IF;
    IF h ? 'vat_centimes' THEN s.vat_centimes := app._j_bigint(h, 'vat_centimes'); END IF;
    IF s.total_centimes < 0 OR s.vat_centimes < 0 OR s.vat_centimes > s.total_centimes THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;

    IF p_lines IS NOT NULL THEN
      PERFORM app._json_array(p_lines);
      -- Older clients submit ordinary service lines. Keep the originating order on an edited
      -- amount at the same position. Current clients send the id even on a rename or reorder.
      IF EXISTS (SELECT 1 FROM public.supplier_invoice_lines il WHERE il.company_id=v_company
                    AND il.supplier_invoice_id=p_id AND il.po_service_line_id IS NOT NULL) THEN
        SELECT coalesce(jsonb_agg(CASE WHEN old.po_service_line_id IS NOT NULL THEN
                 entry.doc || jsonb_build_object('po_service_line_id',old.po_service_line_id) ELSE entry.doc END ORDER BY entry.pos),'[]')
          INTO p_lines
          FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS entry(doc,pos)
          LEFT JOIN public.supplier_invoice_lines old ON old.company_id=v_company AND old.supplier_invoice_id=p_id
            AND old.position=entry.pos AND old.po_service_line_id IS NOT NULL AND NOT (entry.doc ? 'po_service_line_id')
            AND entry.doc->>'item_id' IS NULL AND (entry.doc->>'description') IS NOT DISTINCT FROM old.description;
      END IF;
      DELETE FROM public.supplier_invoice_lines WHERE company_id = v_company AND supplier_invoice_id = p_id;
      PERFORM app._insert_supplier_invoice_lines(p_id, s.kind, p_lines, true);
    END IF;

    UPDATE public.supplier_invoices
       SET supplier_id = s.supplier_id, corrects_id = s.corrects_id, supplier_ref = s.supplier_ref,
           invoice_date = s.invoice_date, due_date = s.due_date, total_centimes = s.total_centimes,
           vat_centimes = s.vat_centimes
     WHERE id = p_id;
    v_reason := app._supplier_invoice_reason(p_id);
    UPDATE public.supplier_invoices
       SET status = CASE WHEN v_reason IS NULL THEN 'proposed' ELSE 'needs_check' END::app.proposal_doc_status,
           check_reason = v_reason
     WHERE id = p_id;
  END
  $$;

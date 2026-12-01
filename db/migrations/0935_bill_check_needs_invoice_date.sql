-- G10 (Ali's live test, 2026-11-30): a supplier bill without an invoice date could be sent for verification and
-- approved by the Checker, and was refused only at posting (confirm_supplier_invoice: invoice_date NULL or in the
-- future -> invalid_date). "Demander la vérification" (bills.request_check) now refuses it with that same rule and
-- code, before any check is opened. Posting keeps its own check unchanged.
--
-- app.request_supplier_invoice_check: copied from 0329_settlement_journals_and_vat.sql, the body the database really
-- runs: db/src/migrate.ts applies 0329 AFTER 0563 / 0564 (0329 combines the supplier credit review, its
-- credit_note_reason snapshot, with Wave 1's PO attachment rule), so 0329's body supersedes 0564's. Its helpers
-- (_supplier_invoice_content_hash 0328, _open_text_check) are not redefined here. Only the invoice-date lines are new.
-- Order of refusals kept: not_found, already_decided, invalid_event (no check needed), then invalid_date.

CREATE OR REPLACE FUNCTION app.request_supplier_invoice_check(p_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    s public.supplier_invoices%ROWTYPE;
    v_hash text;
    v_id uuid;
    v_status app.check_status;
    v_rev integer;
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
    IF s.kind = 'opening' OR (s.photo_path IS NOT NULL AND (s.from_purchase_order OR NOT s.made_without_file)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- G10 (2026-11-30): the posting rule on the invoice date (app.confirm_supplier_invoice, 0901), checked here too, so
    -- a bill that could never be confirmed is not sent to the Checker (it was approved, then blocked only at posting).
    IF s.invoice_date IS NULL OR s.invoice_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    v_hash := app._supplier_invoice_content_hash(s.id);
    SELECT c.id, c.status INTO v_id, v_status FROM public.text_checks c
     WHERE c.company_id = v_company AND c.subject_type = 'supplier_invoice' AND c.subject_id = s.id
       AND c.snapshot ->> 'hash' = v_hash
     ORDER BY c.subject_rev DESC LIMIT 1;
    IF v_id IS NOT NULL THEN
      IF v_status IN ('waiting', 'approved') THEN
        RETURN v_id;
      END IF;
      IF v_status = 'rejected' THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
    END IF;
    SELECT coalesce(max(c.subject_rev), 0) + 1 INTO v_rev FROM public.text_checks c
     WHERE c.company_id = v_company AND c.subject_type = 'supplier_invoice' AND c.subject_id = s.id;
    RETURN app._open_text_check('supplier_invoice', s.id, v_rev,
      jsonb_build_object(
        'hash', v_hash, 'kind', s.kind, 'supplier_id', s.supplier_id,
        'credit_note_reason', CASE WHEN s.kind = 'credit_note' THEN coalesce((
          SELECT o.credit_note_reason FROM public.ledger_document_options o
           WHERE o.company_id = v_company AND o.target_type = 'supplier_invoice' AND o.target_id = s.id), 'return') END,
        'supplier_name', (SELECT x.name FROM public.suppliers x WHERE x.company_id = v_company AND x.id = s.supplier_id),
        'supplier_ref', s.supplier_ref, 'invoice_date', s.invoice_date, 'due_date', s.due_date,
        'total_centimes', s.total_centimes, 'vat_centimes', s.vat_centimes, 'file_attached', s.photo_path IS NOT NULL,
        'lines', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
                   'description', coalesce(l.description, i.name), 'qty', l.qty::text,
                   'unit_price_centimes', CASE WHEN l.qty > 0 AND l.line_total_centimes IS NOT NULL
                                               THEN round(l.line_total_centimes / l.qty)::bigint END,
                   'vat_centimes', l.vat_centimes, 'vat_rate_bp', l.vat_rate_bp, 'line_total_centimes', l.line_total_centimes)
                 ORDER BY l.position)
            FROM public.supplier_invoice_lines l
            LEFT JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
           WHERE l.company_id = v_company AND l.supplier_invoice_id = s.id), '[]'::jsonb)));
  END
  $$;

ALTER FUNCTION app.request_supplier_invoice_check(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.request_supplier_invoice_check(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.request_supplier_invoice_check(uuid) TO app_user;

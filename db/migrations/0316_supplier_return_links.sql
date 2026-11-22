-- A supplier-return line reverses one original line's accounts. An explicit link
-- disambiguates otherwise identical lines. Existing unlinked Checker hashes stay valid.
ALTER TABLE public.supplier_invoice_lines
  ADD COLUMN original_line_id uuid,
  ADD FOREIGN KEY (company_id, original_line_id)
    REFERENCES public.supplier_invoice_lines (company_id, id);
CREATE INDEX supplier_invoice_lines_original_line_idx
  ON public.supplier_invoice_lines (company_id, original_line_id) WHERE original_line_id IS NOT NULL;

-- Keep the existing bill update path. Link-only edits leave item and receipt
-- fields in place and can be made before requesting the Checker.
CREATE FUNCTION app.update_supplier_invoice(p_id uuid, p_header jsonb, p_lines jsonb, p_links jsonb)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  s public.supplier_invoices;
  v_link jsonb;
  v_line_id uuid;
  v_original_id uuid;
BEGIN
  IF p_links IS NULL THEN
    PERFORM app.update_supplier_invoice(p_id, p_header, p_lines);
    RETURN;
  END IF;

  PERFORM app.require_permission('purchases.manage');
  SELECT * INTO s FROM public.supplier_invoices x
   WHERE x.company_id = app.current_company_id() AND x.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  IF s.status NOT IN ('proposed', 'needs_check') THEN RAISE EXCEPTION 'already_decided'; END IF;
  IF s.kind <> 'credit_note' OR s.corrects_id IS NULL OR p_lines IS NOT NULL
     OR coalesce(p_header, '{}'::jsonb) <> '{}'::jsonb THEN
    RAISE EXCEPTION 'supplier_return_link_invalid';
  END IF;

  PERFORM app._json_array(p_links);
  FOR v_link IN SELECT value FROM jsonb_array_elements(p_links) LOOP
    PERFORM app._json_keys(v_link, ARRAY['line_id', 'original_line_id']);
    v_line_id := app._j_uuid(v_link, 'line_id');
    v_original_id := app._j_uuid(v_link, 'original_line_id');
    UPDATE public.supplier_invoice_lines l SET original_line_id = v_original_id
     WHERE l.company_id = s.company_id AND l.supplier_invoice_id = s.id AND l.id = v_line_id
       AND (v_original_id IS NULL OR EXISTS (
         SELECT 1 FROM public.supplier_invoice_lines o
         JOIN public.supplier_invoices b ON b.company_id = o.company_id AND b.id = o.supplier_invoice_id
          WHERE o.company_id = s.company_id AND o.supplier_invoice_id = s.corrects_id
            AND b.supplier_id = s.supplier_id AND b.kind = 'invoice' AND b.status = 'confirmed'
            AND o.id = v_original_id AND o.item_id IS NOT DISTINCT FROM l.item_id
            AND o.vat_rate_bp IS NOT DISTINCT FROM l.vat_rate_bp
       ));
    IF NOT FOUND THEN RAISE EXCEPTION 'supplier_return_link_invalid'; END IF;
  END LOOP;
END
$$;

ALTER FUNCTION app.update_supplier_invoice(uuid, jsonb, jsonb, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.update_supplier_invoice(uuid, jsonb, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.update_supplier_invoice(uuid, jsonb, jsonb, jsonb) TO app_user;

CREATE OR REPLACE FUNCTION app._supplier_invoice_content_hash(p_id uuid) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT md5(jsonb_build_array(
             s.kind, s.supplier_id, s.supplier_ref, s.invoice_date, s.due_date, s.total_centimes, s.vat_centimes, s.corrects_id,
             s.photo_path,
             coalesce((SELECT jsonb_agg(jsonb_build_array(l.position, l.item_id, l.description, l.unit_id, l.qty, l.return_qty,
                                                          l.line_total_centimes, l.vat_centimes, l.vat_rate_bp)
                             || CASE WHEN l.original_line_id IS NULL THEN '[]'::jsonb
                                     ELSE jsonb_build_array(l.original_line_id) END ORDER BY l.position)
                         FROM public.supplier_invoice_lines l
                        WHERE l.company_id = s.company_id AND l.supplier_invoice_id = s.id), '[]'::jsonb))::text)
      FROM public.supplier_invoices s
     WHERE s.id = p_id
  $$;
-- Used both at confirmation (including when the ledger is off) and on replay.
CREATE FUNCTION app._supplier_return_original_line(p_bill uuid, p_line_id uuid) RETURNS uuid
LANGUAGE plpgsql STABLE
SET search_path = app, public, pg_temp
AS $$
DECLARE
  l public.supplier_invoice_lines;
  v_ids uuid[];
BEGIN
  SELECT * INTO STRICT l FROM public.supplier_invoice_lines x WHERE x.id = p_line_id;
  WITH candidates AS (
    SELECT o.id, CASE
      WHEN l.item_id IS NOT NULL AND o.project_id IS NOT DISTINCT FROM l.project_id THEN 1
      WHEN l.item_id IS NOT NULL THEN 2
      WHEN btrim(coalesce(l.description, '')) <> ''
       AND lower(btrim(o.description)) = lower(btrim(l.description)) THEN 3
      ELSE 4 END AS priority
      FROM public.supplier_invoice_lines o
     WHERE o.company_id = l.company_id AND o.supplier_invoice_id = p_bill
       AND o.item_id IS NOT DISTINCT FROM l.item_id
       AND o.vat_rate_bp IS NOT DISTINCT FROM l.vat_rate_bp
       AND (l.original_line_id IS NULL OR o.id = l.original_line_id)
  )
  SELECT array_agg(id) INTO v_ids FROM candidates
   WHERE priority = (SELECT min(priority) FROM candidates);
  IF v_ids IS NULL AND l.original_line_id IS NOT NULL THEN
    RAISE EXCEPTION 'supplier_return_link_invalid' USING DETAIL = format('Line %s', l.position);
  ELSIF cardinality(v_ids) > 1 THEN
    RAISE EXCEPTION 'supplier_return_link_required' USING DETAIL = format('Line %s', l.position);
  END IF;
  RETURN v_ids[1];
END
$$;

CREATE FUNCTION app.tg_supplier_return_confirmation_links() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
BEGIN
  IF NEW.kind = 'credit_note' AND NEW.corrects_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.ledger_document_options o
     WHERE o.company_id = NEW.company_id AND o.target_type = 'supplier_invoice' AND o.target_id = NEW.id
       AND o.credit_note_reason = 'discount'
  ) THEN
    PERFORM app._supplier_return_original_line(NEW.corrects_id, l.id)
      FROM public.supplier_invoice_lines l
     WHERE l.company_id = NEW.company_id AND l.supplier_invoice_id = NEW.id;
  END IF;
  RETURN NEW;
END
$$;

ALTER FUNCTION app._supplier_return_original_line(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.tg_supplier_return_confirmation_links() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._supplier_return_original_line(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_supplier_return_confirmation_links() FROM PUBLIC;

CREATE TRIGGER supplier_return_confirmation_links
  BEFORE UPDATE OF status ON public.supplier_invoices
  FOR EACH ROW WHEN (NEW.status = 'confirmed' AND OLD.status <> 'confirmed')
  EXECUTE FUNCTION app.tg_supplier_return_confirmation_links();

CREATE OR REPLACE FUNCTION app._ledger_lines_supplier_invoice(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s            public.supplier_invoices;
    v_sup        uuid;
    v_open       uuid;
    v_ht         boolean;
    v_swap       boolean;
    v_p          text;
    v_o          text;
    v_reason     text;
    v_lines      jsonb := '[]'::jsonb;
    v_src        jsonb := '[]'::jsonb;
    l            record;
    v_original_line uuid;
    v_count      integer;
    v_acc        uuid;
    v_ded        boolean;
    v_class2     boolean;
    v_goods      boolean;
    v_base       bigint;
    v_vatacc     uuid;
    v_proj       uuid;
    v_label      text;
    v_orig_entry uuid;
    v_orig_acc   uuid;
  BEGIN
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_sup := (app._ledger_rule(s.company_id, 'suppliers')).account_id;

    IF s.kind = 'opening' THEN
      v_open := (app._ledger_rule(s.company_id, 'opening_balance')).account_id;
      RETURN jsonb_build_object(
        'journal', 'AN', 'date', s.invoice_date, 'doc_date', s.invoice_date, 'origin', 'opening', 'late', 'refuse',
        'label', 'Solde fournisseur d''ouverture',
        'lines', jsonb_build_array(
          jsonb_build_object('account_id', v_open, 'debit', s.total_centimes, 'label', 'Solde d''ouverture'),
          jsonb_build_object('account_id', v_sup, 'credit', s.total_centimes, 'supplier_id', s.supplier_id, 'label', 'Solde d''ouverture')));
    END IF;

    SELECT c.cost_basis = 'ht' INTO v_ht FROM public.companies c WHERE c.id = s.company_id;
    v_swap := s.kind = 'credit_note';
    v_p := CASE WHEN v_swap THEN 'debit' ELSE 'credit' END;
    v_o := CASE WHEN v_swap THEN 'credit' ELSE 'debit' END;
    v_reason := 'return';
    IF v_swap THEN
      SELECT o.credit_note_reason INTO v_reason FROM public.ledger_document_options o
       WHERE o.company_id = s.company_id AND o.target_type = 'supplier_invoice' AND o.target_id = s.id;
      v_reason := coalesce(v_reason, 'return');
    END IF;
    v_label := CASE WHEN v_swap THEN 'Avoir fournisseur ' ELSE 'Facture fournisseur ' END || coalesce(s.supplier_ref, '');

    -- Linked supplier return (not a commercial discount): the original bill's posted entry and its recorded lines.
    IF v_swap AND v_reason <> 'discount' AND s.corrects_id IS NOT NULL THEN
      SELECT e.id INTO v_orig_entry
        FROM public.ledger_entries e
       WHERE e.company_id = s.company_id AND e.origin = 'auto'
         AND e.source_type = 'supplier_invoice' AND e.source_id = s.corrects_id AND e.source_event = 'confirm'
       ORDER BY e.created_at, e.id LIMIT 1;
      IF v_orig_entry IS NOT NULL THEN
        SELECT ll.account_id INTO v_orig_acc
          FROM public.ledger_lines ll
         WHERE ll.company_id = s.company_id AND ll.entry_id = v_orig_entry AND ll.supplier_id IS NOT NULL AND ll.credit_centimes > 0
         ORDER BY ll.line_no LIMIT 1;
        IF v_orig_acc IS NOT NULL THEN
          v_sup := v_orig_acc;
        END IF;
      END IF;
    END IF;

    v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_sup, v_p, s.total_centimes, 'supplier_id', s.supplier_id, 'label', v_label));

    FOR l IN SELECT x.id, x.position, x.item_id, x.description, x.line_total_centimes AS total, x.vat_centimes AS vat, x.vat_rate_bp AS rate, x.project_id
               FROM public.supplier_invoice_lines x WHERE x.supplier_invoice_id = s.id ORDER BY x.position LOOP
      v_acc := NULL;
      v_vatacc := NULL;
      v_ded := false;
      v_proj := l.project_id;

      IF v_swap AND v_reason <> 'discount' AND s.corrects_id IS NOT NULL THEN
        v_original_line := app._supplier_return_original_line(s.corrects_id, l.id);
        IF v_original_line IS NULL AND v_orig_entry IS NOT NULL THEN
          RAISE EXCEPTION 'supplier_return_link_invalid' USING DETAIL = format('Line %s', l.position);
        END IF;
        SELECT r.account_id, r.vat_account_id, r.project_id INTO v_acc, v_vatacc, v_proj
          FROM public.ledger_source_line_postings r
         WHERE r.company_id = s.company_id AND r.source_type = 'supplier_invoice'
           AND r.source_id = s.corrects_id AND r.source_line_id = v_original_line;

        IF v_acc IS NULL AND v_orig_entry IS NOT NULL THEN
          -- Older entries lack per-line provenance. A single cost posting and no
          -- conflicting VAT posting are sufficient only on a single-line bill.
          IF EXISTS (
            SELECT 1 FROM public.supplier_invoice_lines o
             WHERE o.company_id = s.company_id AND o.supplier_invoice_id = s.corrects_id
               AND o.id <> v_original_line
          ) THEN
            RAISE EXCEPTION 'supplier_return_posting_unavailable';
          END IF;
          SELECT count(*), (array_agg(ll.account_id))[1], (array_agg(ll.project_id))[1]
            INTO v_count, v_acc, v_proj
            FROM public.ledger_lines ll
           WHERE ll.company_id = s.company_id AND ll.entry_id = v_orig_entry AND ll.supplier_id IS NULL
             AND ll.vat_base_centimes IS NULL AND ll.debit_centimes > ll.credit_centimes;
          IF v_count <> 1 THEN
            RAISE EXCEPTION 'supplier_return_posting_unavailable';
          END IF;
          SELECT count(*), (array_agg(ll.account_id))[1] INTO v_count, v_vatacc
            FROM public.ledger_lines ll
           WHERE ll.company_id = s.company_id AND ll.entry_id = v_orig_entry AND ll.vat_base_centimes IS NOT NULL
             AND ll.vat_rate_bp IS NOT DISTINCT FROM l.rate AND ll.debit_centimes > 0;
          IF v_count > 1 THEN
            RAISE EXCEPTION 'supplier_return_posting_unavailable';
          END IF;
        END IF;

        IF v_acc IS NOT NULL THEN
          IF v_vatacc IS NOT NULL THEN
            v_lines := v_lines || jsonb_build_array(
              jsonb_build_object('account_id', v_acc, v_o, l.total - l.vat, 'project_id', v_proj, 'label', v_label),
              jsonb_build_object('account_id', v_vatacc, v_o, l.vat, 'vat_rate_bp', l.rate, 'vat_base', l.total - l.vat, 'label', 'TVA récupérable'));
          ELSE
            v_lines := v_lines || jsonb_build_array(
              jsonb_build_object('account_id', v_acc, v_o, l.total, 'project_id', v_proj, 'label', v_label));
          END IF;
          CONTINUE;
        END IF;
        v_proj := l.project_id;
      END IF;

      IF l.item_id IS NOT NULL THEN
        PERFORM app._item_nature(l.item_id);   -- freezes the nature (plan D3), like the sales builder
      END IF;
      SELECT g.acc_id, g.deductible INTO v_acc, v_ded FROM app._ledger_bill_line_rule(l.id) g;
      SELECT left(a.code, 1) = '2' INTO v_class2 FROM public.ledger_accounts a WHERE a.company_id = s.company_id AND a.id = v_acc;
      IF v_swap AND v_reason = 'discount' THEN
        v_goods := l.item_id IS NOT NULL AND app._ledger_item_nature_peek(l.item_id) IN ('goods', 'finished');
        v_acc := (app._ledger_rule(s.company_id, CASE WHEN v_goods THEN 'purchase_discount_goods' ELSE 'purchase_discount_materials' END)).account_id;
      END IF;

      IF v_ht AND v_ded AND l.vat > 0 THEN
        v_base := l.total - l.vat;
        v_vatacc := (app._ledger_rule(s.company_id, CASE WHEN v_class2 THEN 'vat_deductible_assets' ELSE 'vat_deductible' END, NULL, NULL, l.rate)).account_id;
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object('account_id', v_acc, v_o, v_base, 'project_id', v_proj, 'label', v_label),
          jsonb_build_object('account_id', v_vatacc, v_o, l.vat, 'vat_rate_bp', l.rate, 'vat_base', v_base, 'label', 'TVA récupérable'));
        IF s.kind = 'invoice' THEN
          v_src := v_src || jsonb_build_array(jsonb_build_object(
            'line_id', l.id, 'position', l.position, 'item_id', l.item_id, 'description', l.description, 'vat_rate_bp', l.rate,
            'account_id', v_acc, 'project_id', v_proj, 'vat_account_id', v_vatacc, 'amount', v_base, 'vat', l.vat));
        END IF;
      ELSE
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object('account_id', v_acc, v_o, l.total, 'project_id', v_proj, 'label', v_label));
        IF s.kind = 'invoice' THEN
          v_src := v_src || jsonb_build_array(jsonb_build_object(
            'line_id', l.id, 'position', l.position, 'item_id', l.item_id, 'description', l.description, 'vat_rate_bp', l.rate,
            'account_id', v_acc, 'project_id', v_proj, 'amount', l.total, 'vat', 0));
        END IF;
      END IF;
    END LOOP;

    RETURN jsonb_build_object('journal', 'AC', 'date', s.invoice_date, 'doc_date', s.invoice_date, 'origin', 'auto', 'late', 'slide',
                              'label', v_label, 'lines', v_lines, 'source_lines', v_src);
  END
  $$;

-- L2 ACH-03 / ACH-04. Account prefixes and statutory discount destinations are data.
-- A NULL destination keeps the original account (capitalised purchase).
CREATE TABLE public.ledger_supplier_discount_accounts (
  original_prefix text PRIMARY KEY,
  discount_account_code text REFERENCES public.cgnc_accounts(code)
);
ALTER TABLE public.ledger_supplier_discount_accounts OWNER TO app_owner;
ALTER TABLE public.ledger_supplier_discount_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ledger_supplier_discount_accounts FROM PUBLIC;

INSERT INTO public.ledger_supplier_discount_accounts (original_prefix, discount_account_code) VALUES
  ('611', '6119'), ('612', '6129'), ('613', '6149'), ('614', '6149'), ('23', NULL);
CREATE TRIGGER ledger_supplier_discount_accounts_immutable
  BEFORE UPDATE OR DELETE ON public.ledger_supplier_discount_accounts
  FOR EACH ROW EXECUTE FUNCTION app.tg_rule_defaults_immutable();

CREATE FUNCTION app._ledger_supplier_discount_account(p_company uuid, p_original uuid) RETURNS uuid
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_account uuid;
  BEGIN
    SELECT dest.id INTO v_account
      FROM public.ledger_accounts orig
      JOIN public.ledger_supplier_discount_accounts m ON orig.code LIKE m.original_prefix || '%'
      JOIN public.ledger_accounts dest ON dest.company_id = orig.company_id
        AND dest.code = coalesce(m.discount_account_code, orig.code)
     WHERE orig.company_id = p_company AND orig.id = p_original AND dest.active AND NOT dest.is_group;
    IF v_account IS NULL THEN
      RAISE EXCEPTION 'supplier_discount_account_unavailable';
    END IF;
    RETURN v_account;
  END
  $$;
ALTER FUNCTION app._ledger_supplier_discount_account(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_supplier_discount_account(uuid, uuid) FROM PUBLIC;

-- Restated from 0316. Returns still use 0316's original-line rules and historical fallback.
-- Off-invoice discounts require the original posting so a later rule edit cannot change the route.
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

    -- A linked credit note follows the original payable and per-line posting.
    IF v_swap AND v_reason = 'discount' AND s.corrects_id IS NULL THEN
      RAISE EXCEPTION 'supplier_discount_original_required';
    END IF;
    IF v_swap AND s.corrects_id IS NOT NULL THEN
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

      IF v_swap AND s.corrects_id IS NOT NULL THEN
        v_original_line := app._supplier_return_original_line(s.corrects_id, l.id);
        IF v_original_line IS NULL AND (v_orig_entry IS NOT NULL OR v_reason = 'discount') THEN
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

        IF v_reason = 'discount' THEN
          IF v_acc IS NULL THEN
            RAISE EXCEPTION 'supplier_return_posting_unavailable';
          END IF;
          v_acc := app._ledger_supplier_discount_account(s.company_id, v_acc);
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

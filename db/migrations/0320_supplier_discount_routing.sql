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

-- Linkage and stock semantics can be checked before the original has a ledger entry.
CREATE FUNCTION app._validate_supplier_discount(p_company uuid, p_credit uuid, p_original uuid) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    l record;
  BEGIN
    IF p_original IS NULL THEN
      RAISE EXCEPTION 'supplier_discount_original_required';
    END IF;
    FOR l IN SELECT id, position, return_qty FROM public.supplier_invoice_lines
              WHERE company_id = p_company AND supplier_invoice_id = p_credit ORDER BY position
    LOOP
      IF l.return_qty IS NOT NULL THEN
        RAISE EXCEPTION 'supplier_discount_stock_return';
      END IF;
      IF app._supplier_return_original_line(p_original, l.id) IS NULL THEN
        RAISE EXCEPTION 'supplier_return_link_invalid' USING DETAIL = format('Line %s', l.position);
      END IF;
    END LOOP;
  END
  $$;
ALTER FUNCTION app._validate_supplier_discount(uuid, uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._validate_supplier_discount(uuid, uuid, uuid) FROM PUBLIC;

-- p_start is the first-activation cutoff. While off, or during resume, a still-unhandled
-- original can replay even when its invoice date precedes the established books start.
CREATE FUNCTION app._supplier_discount_original_pending(p_company uuid, p_original uuid, p_start date) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.supplier_invoices b
       WHERE b.company_id = p_company AND b.id = p_original AND b.kind = 'invoice' AND b.status = 'confirmed'
         AND (p_start IS NULL OR b.invoice_date >= p_start)
         AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events e
                          WHERE e.company_id = b.company_id AND e.source_type = 'supplier_invoice'
                            AND e.source_id = b.id AND e.source_event = 'confirm'))
  $$;
ALTER FUNCTION app._supplier_discount_original_pending(uuid, uuid, date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._supplier_discount_original_pending(uuid, uuid, date) FROM PUBLIC;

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
    v_original_explicit record;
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
    IF v_swap AND v_reason = 'discount' THEN
      PERFORM app._validate_supplier_discount(s.company_id, s.id, s.corrects_id);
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
          IF v_acc IS NULL AND v_orig_entry IS NULL THEN
            -- Before the ledger starts there is no posted provenance. An original line's
            -- explicit account is frozen at its confirmation and will also drive its replay.
            SELECT a.account_id, a.vat_deductible, o.vat_centimes, o.vat_rate_bp, o.project_id,
                   m.discount_account_code IS NULL AS capitalized
              INTO v_original_explicit
              FROM public.supplier_invoice_lines o
              JOIN public.ledger_line_accounts a ON (a.company_id, a.supplier_invoice_line_id) = (o.company_id, o.id)
              JOIN public.ledger_accounts ac ON (ac.company_id, ac.id) = (a.company_id, a.account_id)
              JOIN public.ledger_supplier_discount_accounts m ON ac.code LIKE m.original_prefix || '%'
             WHERE o.company_id = s.company_id AND o.id = v_original_line AND ac.active AND NOT ac.is_group;
            IF FOUND THEN
              v_acc := v_original_explicit.account_id;
              v_proj := v_original_explicit.project_id;
              IF v_ht AND v_original_explicit.vat_deductible AND v_original_explicit.vat_centimes > 0 THEN
                v_vatacc := (app._ledger_rule(s.company_id,
                  CASE WHEN v_original_explicit.capitalized THEN 'vat_deductible_assets' ELSE 'vat_deductible' END,
                  NULL, NULL, v_original_explicit.vat_rate_bp)).account_id;
              END IF;
            END IF;
          END IF;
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

-- A draft using the old default return keeps its Checker hash. Each change to an explicit
-- reason invalidates the current approval, including a change back to a previously approved reason.
ALTER TABLE public.ledger_document_options
  ADD COLUMN supplier_credit_reason_revision integer NOT NULL DEFAULT 0;

CREATE FUNCTION app.tg_supplier_credit_reason_revision() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NEW.target_type = 'supplier_invoice' THEN
      IF TG_OP = 'INSERT' THEN
        NEW.supplier_credit_reason_revision := CASE WHEN NEW.credit_note_reason = 'discount' THEN 1 ELSE 0 END;
      ELSIF OLD.credit_note_reason IS DISTINCT FROM NEW.credit_note_reason THEN
        NEW.supplier_credit_reason_revision := OLD.supplier_credit_reason_revision + 1;
      END IF;
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_supplier_credit_reason_revision() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_supplier_credit_reason_revision() FROM PUBLIC;
CREATE TRIGGER supplier_credit_reason_revision BEFORE INSERT OR UPDATE OF credit_note_reason ON public.ledger_document_options
  FOR EACH ROW EXECUTE FUNCTION app.tg_supplier_credit_reason_revision();

CREATE FUNCTION app.supplier_credit_note_reason(p_id uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(o.credit_note_reason, 'return')
      FROM public.supplier_invoices b
      LEFT JOIN public.ledger_document_options o
        ON o.company_id = b.company_id AND o.target_type = 'supplier_invoice' AND o.target_id = b.id
     WHERE b.company_id = app.current_company_id() AND b.id = p_id AND b.kind = 'credit_note'
       AND app.has_permission('purchases.view')
  $$;
ALTER FUNCTION app.supplier_credit_note_reason(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.supplier_credit_note_reason(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.supplier_credit_note_reason(uuid) TO app_user;

-- This checks the same provenance and quantity requirements even while the ledger is off.
CREATE FUNCTION app.tg_supplier_discount_confirmation() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_live boolean;
  BEGIN
    IF EXISTS (SELECT 1 FROM public.ledger_document_options o
                WHERE o.company_id = NEW.company_id AND o.target_type = 'supplier_invoice'
                  AND o.target_id = NEW.id AND o.credit_note_reason = 'discount') THEN
      SELECT s.live INTO v_live FROM public.ledger_settings s WHERE s.company_id = NEW.company_id FOR SHARE;
      IF NOT v_live AND app._supplier_discount_original_pending(NEW.company_id, NEW.corrects_id, NULL) THEN
        PERFORM app._validate_supplier_discount(NEW.company_id, NEW.id, NEW.corrects_id);
      ELSE
        PERFORM app._ledger_lines_supplier_invoice(NEW.id);
      END IF;
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_supplier_discount_confirmation() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_supplier_discount_confirmation() FROM PUBLIC;
CREATE TRIGGER supplier_discount_confirmation
  BEFORE UPDATE OF status ON public.supplier_invoices
  FOR EACH ROW WHEN (NEW.kind = 'credit_note' AND NEW.status = 'confirmed' AND OLD.status <> 'confirmed')
  EXECUTE FUNCTION app.tg_supplier_discount_confirmation();

-- Existing unresolved credits stay confirmed. Report the blocker before activation or resume
-- builds any entry, in stable document order. Already handled events retain their postings.
CREATE FUNCTION app.tg_supplier_discount_activation_preflight() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_credit record;
    v_cutoff date := CASE WHEN OLD.books_start IS NULL THEN NEW.books_start END;
  BEGIN
    FOR v_credit IN
      SELECT s.id, s.corrects_id
        FROM public.ledger_document_options o
        JOIN public.supplier_invoices s ON (s.company_id, s.id) = (o.company_id, o.target_id)
       WHERE o.company_id = NEW.company_id AND o.target_type = 'supplier_invoice' AND o.credit_note_reason = 'discount'
         AND s.kind = 'credit_note' AND s.status = 'confirmed'
         AND (v_cutoff IS NULL OR s.invoice_date >= v_cutoff)
         AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events e
                          WHERE e.company_id = s.company_id AND e.source_type = 'supplier_invoice'
                            AND e.source_id = s.id AND e.source_event = 'confirm')
       ORDER BY s.invoice_date, s.id
    LOOP
      BEGIN
        IF app._supplier_discount_original_pending(NEW.company_id, v_credit.corrects_id, v_cutoff) THEN
          PERFORM app._validate_supplier_discount(NEW.company_id, v_credit.id, v_credit.corrects_id);
        ELSE
          PERFORM app._ledger_lines_supplier_invoice(v_credit.id);
        END IF;
      EXCEPTION WHEN raise_exception THEN
        RAISE EXCEPTION 'supplier_discount_activation_blocked' USING DETAIL = v_credit.id::text || ' ' || SQLERRM;
      END;
    END LOOP;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_supplier_discount_activation_preflight() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_supplier_discount_activation_preflight() FROM PUBLIC;
CREATE TRIGGER supplier_discount_activation_preflight
  BEFORE UPDATE OF live ON public.ledger_settings
  FOR EACH ROW WHEN (NEW.live AND NOT OLD.live)
  EXECUTE FUNCTION app.tg_supplier_discount_activation_preflight();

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
                        WHERE l.company_id = s.company_id AND l.supplier_invoice_id = s.id), '[]'::jsonb))::text ||
             CASE WHEN c.supplier_credit_reason_revision > 0 OR c.credit_note_reason = 'discount'
                  THEN jsonb_build_array(c.credit_note_reason, c.supplier_credit_reason_revision)::text ELSE '' END)
      FROM public.supplier_invoices s
      LEFT JOIN public.ledger_document_options c
        ON c.company_id = s.company_id AND c.target_type = 'supplier_invoice' AND c.target_id = s.id
     WHERE s.id = p_id
  $$;

-- Replay the original before its discount, even if the supplied document dates are inverted.
CREATE OR REPLACE FUNCTION app._ledger_replay(p_company uuid, p_from date) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r   record;
    v_n integer := 0;
  BEGIN
    -- Speed (Fix A): the whole replay is one transaction, so autovacuum never analyzes the rows it writes and the planner keeps
    -- the row counts of the empty tables (every insert then scans the whole ledger: quadratic). ANALYZE (owner = app_owner, allowed
    -- in a transaction) before the loop, every 1 000 events, and once after it so the checks that follow plan on real numbers.
    ANALYZE public.ledger_entries; ANALYZE public.ledger_lines; ANALYZE public.ledger_source_events;
    FOR r IN
      SELECT p.source_type, p.source_id, p.source_event, o.target_id IS NOT NULL AS is_discount
        FROM app._ledger_pending_events(p_company) p
        LEFT JOIN public.ledger_document_options o
          ON p.source_type = 'supplier_invoice' AND o.company_id = p_company AND o.target_type = 'supplier_invoice'
         AND o.target_id = p.source_id AND o.credit_note_reason = 'discount'
        LEFT JOIN public.supplier_invoices cn ON (cn.company_id, cn.id) = (p_company, o.target_id)
        LEFT JOIN public.supplier_invoices orig ON (orig.company_id, orig.id) = (p_company, cn.corrects_id)
       WHERE p.event_date >= p_from OR p.source_type IN ('supplier_invoice', 'expense')   -- bills / expenses typed during a pause slide (H2)
          -- cash rows that only get a skip row (written by an expense / a payment), whatever their date (X2)
          OR (p.source_type = 'cash_movement' AND EXISTS (SELECT 1 FROM public.cash_movements m
                                                           WHERE m.id = p.source_id AND m.kind IN ('expense', 'reversal', 'payment_in', 'payment_out')))
       ORDER BY greatest(p.event_date, orig.invoice_date), CASE WHEN orig.id IS NOT NULL THEN 1 ELSE p.rnk END, p.ord1, p.ord2, p.source_type, p.source_id
    LOOP
      IF r.is_discount THEN
        BEGIN
          PERFORM app._ledger_event_post(r.source_type, r.source_id, r.source_event);
        EXCEPTION WHEN raise_exception THEN
          RAISE EXCEPTION 'supplier_discount_activation_blocked' USING DETAIL = r.source_id::text || ' ' || SQLERRM;
        END;
      ELSE
        PERFORM app._ledger_event_post(r.source_type, r.source_id, r.source_event);
      END IF;
      v_n := v_n + 1;
      IF v_n % 1000 = 0 THEN
        ANALYZE public.ledger_entries; ANALYZE public.ledger_lines; ANALYZE public.ledger_source_events;
      END IF;
      -- A cancel with no confirm entry to reverse writes no row of its own (0234): inside a replay the confirm came first, so
      -- if it is still missing there is nothing to reverse and the event is handled.
      IF r.source_type = 'expense' AND r.source_event = 'cancel'
         AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                          WHERE ev.company_id = p_company AND ev.source_type = r.source_type AND ev.source_id = r.source_id
                            AND ev.source_event = r.source_event) THEN
        PERFORM app._ledger_skip(p_company, r.source_type, r.source_id, r.source_event, 'no_confirm_entry');
      END IF;
    END LOOP;
    ANALYZE public.ledger_entries; ANALYZE public.ledger_lines; ANALYZE public.ledger_source_events;
    RETURN v_n;
  END
  $$;

-- Carry-in reads only the supplier balance for pre-start discounts. It does not post (or guess) a charge or VAT account.
CREATE OR REPLACE FUNCTION app._ledger_event_lines(p_type text, p_id uuid, p_event text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_opening_credit jsonb;
  BEGIN
    IF p_type = 'invoice' THEN
      RETURN app._ledger_lines_invoice(p_id);
    ELSIF p_type = 'invoice_holdback' THEN
      RETURN app._ledger_lines_holdback_release(p_id);
    ELSIF p_type = 'supplier_invoice' THEN
      SELECT jsonb_build_object('lines', jsonb_build_array(jsonb_build_object(
               'account_id', (app._ledger_rule(s.company_id, 'suppliers')).account_id,
               'debit', s.total_centimes, 'supplier_id', s.supplier_id)))
        INTO v_opening_credit
        FROM public.supplier_invoices s
        JOIN public.ledger_document_options o ON (o.company_id, o.target_id) = (s.company_id, s.id)
       WHERE s.id = p_id AND s.kind = 'credit_note' AND o.target_type = 'supplier_invoice' AND o.credit_note_reason = 'discount';
      IF FOUND THEN RETURN v_opening_credit; END IF;
      RETURN app._ledger_lines_supplier_invoice(p_id);
    ELSIF p_type = 'payment' THEN
      RETURN app._ledger_lines_payment_status(substr(p_event, 8)::bigint);
    ELSIF p_type = 'vat_withholding' THEN
      RETURN app._ledger_lines_vat_withholding(p_id, p_event);
    END IF;
    RETURN NULL;
  END
  $$;

-- The Checker sees the treatment both as requested and as it is now.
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
    IF s.kind = 'opening' OR (s.photo_path IS NOT NULL AND NOT s.made_without_file) THEN
      RAISE EXCEPTION 'invalid_event';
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

CREATE OR REPLACE FUNCTION app.text_check_get(p_check_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    c public.text_checks%ROWTYPE;
    s public.supplier_invoices%ROWTYPE;
    v_bill jsonb;
    v_proposed_by_name text;
  BEGIN
    PERFORM app.require_permission('text.check');
    v_company := app.current_company_id();
    SELECT * INTO c FROM public.text_checks x WHERE x.company_id = v_company AND x.id = p_check_id;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    IF c.subject_type = 'supplier_invoice' THEN
      SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = c.subject_id;
      IF FOUND THEN
        SELECT u.display_name INTO v_proposed_by_name FROM public.users u WHERE u.id = s.proposed_by;
        v_bill := jsonb_build_object(
          'id', s.id, 'kind', s.kind, 'status', s.status,
          'supplierName', (SELECT x.name FROM public.suppliers x WHERE x.company_id = v_company AND x.id = s.supplier_id),
          'supplierRef', s.supplier_ref, 'invoiceDate', s.invoice_date, 'dueDate', s.due_date,
          'totalCentimes', s.total_centimes, 'vatCentimes', s.vat_centimes, 'fileAttached', s.photo_path IS NOT NULL,
          'proposedBy', s.proposed_by, 'proposedByName', v_proposed_by_name,
          'contentChanged', (c.snapshot ->> 'hash') IS DISTINCT FROM app._supplier_invoice_content_hash(s.id),
          'lines', coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                     'position', l.position, 'description', coalesce(l.description, i.name), 'qty', l.qty::text,
                     'unitPriceCentimes', CASE WHEN l.qty > 0 AND l.line_total_centimes IS NOT NULL
                                               THEN round(l.line_total_centimes / l.qty)::bigint END,
                     'vatCentimes', l.vat_centimes, 'vatRateBp', l.vat_rate_bp, 'lineTotalCentimes', l.line_total_centimes)
                   ORDER BY l.position)
              FROM public.supplier_invoice_lines l
              LEFT JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
             WHERE l.company_id = v_company AND l.supplier_invoice_id = s.id), '[]'::jsonb));
        IF s.kind = 'credit_note' THEN
          v_bill := v_bill || jsonb_build_object('creditNoteReason', coalesce((
            SELECT o.credit_note_reason FROM public.ledger_document_options o
             WHERE o.company_id = v_company AND o.target_type = 'supplier_invoice' AND o.target_id = s.id), 'return'));
          IF c.snapshot ->> 'credit_note_reason' IS NOT NULL THEN
            v_bill := v_bill || jsonb_build_object('requestedCreditNoteReason', c.snapshot ->> 'credit_note_reason');
          END IF;
        END IF;
      END IF;
    END IF;
    RETURN jsonb_build_object(
      'id', c.id, 'subjectType', c.subject_type, 'subjectId', c.subject_id, 'subjectRev', c.subject_rev,
      'status', c.status, 'requestedBy', c.requested_by,
      'requestedByName', (SELECT u.display_name FROM public.users u WHERE u.id = c.requested_by),
      'requestedAt', c.requested_at, 'decidedBy', c.decided_by,
      'decidedByName', (SELECT u.display_name FROM public.users u WHERE u.id = c.decided_by),
      'decidedAt', c.decided_at,
      'selfApproved', c.decided_by IS NOT NULL
                      AND (c.decided_by = c.requested_by OR (c.subject_type = 'supplier_invoice' AND c.decided_by = s.proposed_by)),
      'bill', v_bill);
  END
  $$;

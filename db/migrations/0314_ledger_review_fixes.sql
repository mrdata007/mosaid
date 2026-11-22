-- 0314: Ledger integration review fixes (Codex review 7ebc0a08 — findings 1, 2, 3, 4, 5).
--
-- 1. Finding 1 (VAT on instalments): compute cumulative VAT entitlement from exact cumulative
--    settled amounts, bounded by invoiced VAT, and emit only the delta from prior declarations
--    (both sales _ledger_vat_sales and purchases _ledger_vat_ded_rows).
-- 2. Finding 2 (Returns): linked sales and supplier credit notes (when reason <> 'discount')
--    reuse the original posted ledger entry's accounts and dimensions (customer/supplier,
--    revenue/purchase, project_id, VAT account) instead of resolving today's rules.
-- 3. Finding 3 (Audit leak): register all 14 audited ledger tables in public.audit_read_rules
--    with permission_code = 'ledger.view'.
-- 4. Finding 4 (Cash ceiling as-of date): _ledger_vat_cash_over evaluates supplier cash spend
--    as of p_as_of so later cancellations never rewrite past months and are recognised in
--    their own period.
-- 5. Finding 5 (CLI-only activation gate): add ledger_settings.cli_activation_required and
--    app._ledger_requires_cli_activation; enforce ledger_cli_required at the start of
--    app.ledger_activate BEFORE any work when app.ledger_cli <> 'on'.

-- ---------------------------------------------------------------------------------------------
-- 1. Finding 3: register all 14 audited ledger tables in public.audit_read_rules
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES
  ('ledger_accounts',             'ledger.view'),
  ('ledger_journals',             'ledger.view'),
  ('fiscal_years',                'ledger.view'),
  ('fiscal_periods',              'ledger.view'),
  ('ledger_settings',             'ledger.view'),
  ('ledger_account_rules',        'ledger.view'),
  ('ledger_item_natures',         'ledger.view'),
  ('ledger_document_options',     'ledger.view'),
  ('ledger_line_accounts',        'ledger.view'),
  ('ledger_vat_withholdings',     'ledger.view'),
  ('ledger_activations',          'ledger.view'),
  ('ledger_opening_vat',          'ledger.view'),
  ('ledger_vat_settings_history', 'ledger.view'),
  ('vat_returns',                 'ledger.view')
ON CONFLICT (table_name) DO UPDATE SET permission_code = EXCLUDED.permission_code;

-- ---------------------------------------------------------------------------------------------
-- 2. Finding 2: returns reuse original posting accounts and dimensions (sales & purchases)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._ledger_lines_invoice(p_invoice_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    i            public.invoices;
    v_cust       uuid;
    v_open       uuid;
    v_swap       boolean;
    v_dr         text;
    v_cr         text;
    v_reason     text;
    v_lines      jsonb := '[]'::jsonb;
    l            record;
    h            record;
    v_nature     text;
    v_key        text;
    v_acc        uuid;
    v_proj       uuid;
    v_hacc       uuid;
    v_label      text;
    v_orig_entry uuid;
    v_orig_cnt   integer := 0;
    v_orig_ord   integer;
    v_orig_acc   uuid;
    v_orig_proj  uuid;
  BEGIN
    SELECT * INTO i FROM public.invoices x WHERE x.id = p_invoice_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_cust := (app._ledger_rule(i.company_id, 'customers')).account_id;

    IF i.kind = 'opening' THEN
      v_open := (app._ledger_rule(i.company_id, 'opening_balance')).account_id;
      RETURN jsonb_build_object(
        'journal', 'AN', 'date', i.invoice_date, 'doc_date', i.invoice_date, 'origin', 'opening', 'late', 'refuse',
        'label', 'Solde client d''ouverture',
        'lines', jsonb_build_array(
          jsonb_build_object('account_id', v_cust, 'debit', i.ttc_centimes, 'customer_id', i.customer_id, 'label', 'Solde d''ouverture'),
          jsonb_build_object('account_id', v_open, 'credit', i.ttc_centimes, 'label', 'Solde d''ouverture')));
    END IF;

    v_swap := i.kind = 'credit_note';
    v_dr := CASE WHEN v_swap THEN 'credit' ELSE 'debit' END;   -- side of the customer line
    v_cr := CASE WHEN v_swap THEN 'debit' ELSE 'credit' END;   -- side of revenue and VAT lines
    v_reason := 'return';
    IF v_swap THEN
      SELECT o.credit_note_reason INTO v_reason FROM public.ledger_document_options o
       WHERE o.company_id = i.company_id AND o.target_type = 'invoice' AND o.target_id = i.id;
      v_reason := coalesce(v_reason, 'return');
    END IF;
    v_label := CASE WHEN v_swap THEN 'Avoir' ELSE 'Facture' END
               || CASE WHEN i.number IS NOT NULL THEN ' ' || i.year::text || '/' || i.number::text ELSE '' END;

    -- Linked sales return (not commercial discount): locate the original posted invoice entry.
    IF v_swap AND v_reason <> 'discount' AND i.corrects_invoice_id IS NOT NULL THEN
      SELECT e.id INTO v_orig_entry
        FROM public.ledger_entries e
       WHERE e.company_id = i.company_id AND e.origin = 'auto'
         AND e.source_type = 'invoice' AND e.source_id = i.corrects_invoice_id AND e.source_event = 'post'
       ORDER BY e.created_at, e.id LIMIT 1;
      IF v_orig_entry IS NOT NULL THEN
        SELECT count(*)::integer INTO v_orig_cnt
          FROM public.invoice_lines x
         WHERE x.company_id = i.company_id AND x.invoice_id = i.corrects_invoice_id;
        SELECT ll.account_id INTO v_orig_acc
          FROM public.ledger_lines ll
         WHERE ll.company_id = i.company_id AND ll.entry_id = v_orig_entry AND ll.line_no = 1;
        IF v_orig_acc IS NOT NULL THEN
          v_cust := v_orig_acc;
        END IF;
      END IF;
    END IF;

    v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_cust, v_dr, i.ttc_centimes, 'customer_id', i.customer_id, 'label', v_label));

    FOR l IN SELECT x.item_id, x.vat_rate_bp, x.ht_centimes, x.corrects_line_id
               FROM public.invoice_lines x WHERE x.invoice_id = i.id ORDER BY x.position LOOP
      v_acc := NULL;
      v_proj := i.project_id;

      IF v_orig_entry IS NOT NULL AND l.corrects_line_id IS NOT NULL THEN
        SELECT q.ord INTO v_orig_ord
          FROM (
            SELECT ol.id, row_number() OVER (ORDER BY ol.position)::integer AS ord
              FROM public.invoice_lines ol
             WHERE ol.company_id = i.company_id AND ol.invoice_id = i.corrects_invoice_id
          ) q
         WHERE q.id = l.corrects_line_id;
        IF v_orig_ord IS NOT NULL THEN
          SELECT ll.account_id, ll.project_id INTO v_orig_acc, v_orig_proj
            FROM public.ledger_lines ll
           WHERE ll.company_id = i.company_id AND ll.entry_id = v_orig_entry AND ll.line_no = 1 + v_orig_ord;
          IF v_orig_acc IS NOT NULL THEN
            v_acc := v_orig_acc;
            v_proj := v_orig_proj;
          END IF;
        END IF;
      END IF;

      IF v_acc IS NULL THEN
        v_nature := NULL;
        IF l.item_id IS NOT NULL THEN
          v_nature := (app._item_nature(l.item_id)).nature;
        END IF;
        IF v_swap AND v_reason = 'discount' THEN
          v_key := CASE WHEN l.item_id IS NOT NULL AND v_nature <> 'finished' THEN 'sales_discount_goods' ELSE 'sales_discount_other' END;
        ELSIF l.item_id IS NULL THEN
          v_key := 'sales_no_item';
        ELSIF v_nature = 'finished' THEN
          v_key := 'sales_finished';
        ELSE
          v_key := 'sales_goods';
        END IF;
        v_acc := (CASE WHEN l.item_id IS NULL OR v_key LIKE 'sales\_discount%' THEN app._ledger_rule(i.company_id, v_key, NULL, NULL, l.vat_rate_bp)
                       ELSE app._ledger_rule(i.company_id, v_key, 'item', l.item_id, l.vat_rate_bp) END).account_id;
      END IF;

      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_acc, v_cr, l.ht_centimes, 'project_id', v_proj,
                                                                  'vat_rate_bp', l.vat_rate_bp, 'label', v_label));
    END LOOP;

    FOR l IN SELECT x.vat_rate_bp, sum(x.ht_centimes)::bigint AS base, sum(x.vat_centimes)::bigint AS vat
               FROM public.invoice_lines x WHERE x.invoice_id = i.id GROUP BY x.vat_rate_bp HAVING sum(x.vat_centimes) > 0 ORDER BY x.vat_rate_bp LOOP
      v_acc := NULL;
      IF v_orig_entry IS NOT NULL THEN
        SELECT ll.account_id INTO v_acc
          FROM public.ledger_lines ll
         WHERE ll.company_id = i.company_id AND ll.entry_id = v_orig_entry
           AND ll.line_no > 1 + v_orig_cnt
           AND ll.vat_base_centimes IS NOT NULL
           AND ll.vat_rate_bp = l.vat_rate_bp
         ORDER BY ll.line_no LIMIT 1;
      END IF;
      IF v_acc IS NULL THEN
        v_acc := (app._ledger_rule(i.company_id, 'vat_collected', NULL, NULL, l.vat_rate_bp)).account_id;
      END IF;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_acc, v_cr, l.vat, 'vat_rate_bp', l.vat_rate_bp,
                                                                  'vat_base', l.base, 'label', 'TVA facturée'));
    END LOOP;

    IF i.kind = 'invoice' THEN
      FOR h IN SELECT x.kind, x.amount_centimes FROM public.invoice_holdbacks x
                WHERE x.invoice_id = i.id AND x.kind IN ('retenue_garantie', 'penalite', 'autre') ORDER BY x.kind LOOP
        v_hacc := (app._ledger_rule(i.company_id,
                                    CASE h.kind WHEN 'retenue_garantie' THEN 'customer_holdbacks' WHEN 'penalite' THEN 'contract_penalties' ELSE 'holdback_other' END)).account_id;
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object('account_id', v_hacc, 'debit', greatest(h.amount_centimes, 0), 'credit', greatest(-h.amount_centimes, 0),
                             'customer_id', CASE WHEN h.kind = 'retenue_garantie' THEN i.customer_id END, 'label', v_label),
          jsonb_build_object('account_id', v_cust, 'credit', greatest(h.amount_centimes, 0), 'debit', greatest(-h.amount_centimes, 0),
                             'customer_id', i.customer_id, 'label', v_label));
      END LOOP;
    END IF;

    RETURN jsonb_build_object('journal', 'VT', 'date', i.invoice_date, 'doc_date', i.invoice_date, 'origin', 'auto', 'late', 'refuse',
                              'label', v_label, 'lines', v_lines);
  END
  $$;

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
    l            record;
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
    v_orig_map   jsonb := '[]'::jsonb;
    v_matched    jsonb;
    ol           record;
    v_lno        integer;
    v_ll         record;
    v_ll_next    record;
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

    -- Linked supplier return (not commercial discount): reconstruct each original bill line's posted accounts.
    IF v_swap AND v_reason <> 'discount' AND s.corrects_id IS NOT NULL THEN
      SELECT e.id INTO v_orig_entry
        FROM public.ledger_entries e
       WHERE e.company_id = s.company_id AND e.origin = 'auto'
         AND e.source_type = 'supplier_invoice' AND e.source_id = s.corrects_id AND e.source_event = 'confirm'
       ORDER BY e.created_at, e.id LIMIT 1;
      IF v_orig_entry IS NOT NULL THEN
        SELECT ll.account_id INTO v_orig_acc
          FROM public.ledger_lines ll
         WHERE ll.company_id = s.company_id AND ll.entry_id = v_orig_entry AND ll.line_no = 1;
        IF v_orig_acc IS NOT NULL THEN
          v_sup := v_orig_acc;
        END IF;

        v_lno := 2;
        FOR ol IN SELECT x.position, x.item_id, x.description, x.vat_rate_bp, x.project_id
                    FROM public.supplier_invoice_lines x
                   WHERE x.supplier_invoice_id = s.corrects_id
                   ORDER BY x.position LOOP
          SELECT ll.account_id, ll.project_id INTO v_ll
            FROM public.ledger_lines ll
           WHERE ll.company_id = s.company_id AND ll.entry_id = v_orig_entry AND ll.line_no = v_lno;
          EXIT WHEN NOT FOUND;
          SELECT ll.account_id, ll.vat_base_centimes INTO v_ll_next
            FROM public.ledger_lines ll
           WHERE ll.company_id = s.company_id AND ll.entry_id = v_orig_entry AND ll.line_no = v_lno + 1;
          IF FOUND AND v_ll_next.vat_base_centimes IS NOT NULL THEN
            v_orig_map := v_orig_map || jsonb_build_array(jsonb_build_object(
              'position', ol.position, 'item_id', ol.item_id, 'description', ol.description,
              'vat_rate_bp', ol.vat_rate_bp, 'project_id', v_ll.project_id,
              'account_id', v_ll.account_id, 'deductible', true, 'vat_account_id', v_ll_next.account_id));
            v_lno := v_lno + 2;
          ELSE
            v_orig_map := v_orig_map || jsonb_build_array(jsonb_build_object(
              'position', ol.position, 'item_id', ol.item_id, 'description', ol.description,
              'vat_rate_bp', ol.vat_rate_bp, 'project_id', v_ll.project_id,
              'account_id', v_ll.account_id, 'deductible', false, 'vat_account_id', NULL));
            v_lno := v_lno + 1;
          END IF;
        END LOOP;
      END IF;
    END IF;

    v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_sup, v_p, s.total_centimes, 'supplier_id', s.supplier_id, 'label', v_label));

    FOR l IN SELECT x.id, x.position, x.item_id, x.description, x.line_total_centimes AS total, x.vat_centimes AS vat, x.vat_rate_bp AS rate, x.project_id
               FROM public.supplier_invoice_lines x WHERE x.supplier_invoice_id = s.id ORDER BY x.position LOOP
      v_acc := NULL;
      v_vatacc := NULL;
      v_ded := false;
      v_proj := l.project_id;
      v_matched := NULL;

      IF v_orig_entry IS NOT NULL AND jsonb_array_length(v_orig_map) > 0 THEN
        SELECT m INTO v_matched
          FROM jsonb_array_elements(v_orig_map) WITH ORDINALITY AS t(m, ord)
         ORDER BY
           ((m ->> 'item_id')::uuid IS NOT DISTINCT FROM l.item_id
             AND (m ->> 'vat_rate_bp')::integer IS NOT DISTINCT FROM l.rate
             AND (m ->> 'project_id')::uuid IS NOT DISTINCT FROM l.project_id) DESC,
           ((m ->> 'item_id')::uuid IS NOT DISTINCT FROM l.item_id
             AND (m ->> 'vat_rate_bp')::integer IS NOT DISTINCT FROM l.rate) DESC,
           ((m ->> 'description') = l.description) DESC,
           ((m ->> 'position')::integer = l.position) DESC,
           t.ord ASC
         LIMIT 1;
        IF v_matched IS NOT NULL
           AND (jsonb_array_length(v_orig_map) = 1
                OR ((v_matched ->> 'item_id')::uuid IS NOT DISTINCT FROM l.item_id
                    AND (v_matched ->> 'vat_rate_bp')::integer IS NOT DISTINCT FROM l.rate)
                OR (v_matched ->> 'position')::integer = l.position) THEN
          v_acc := (v_matched ->> 'account_id')::uuid;
          v_ded := coalesce((v_matched ->> 'deductible')::boolean, false);
          v_vatacc := (v_matched ->> 'vat_account_id')::uuid;
          v_proj := (v_matched ->> 'project_id')::uuid;
        END IF;
      END IF;

      IF v_acc IS NULL THEN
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
          v_vatacc := (app._ledger_rule(s.company_id, CASE WHEN v_class2 THEN 'vat_deductible_assets' ELSE 'vat_deductible' END, NULL, NULL, l.rate)).account_id;
        END IF;
      END IF;

      IF v_ht AND v_ded AND l.vat > 0 THEN
        v_base := l.total - l.vat;
        IF v_vatacc IS NULL THEN
          SELECT left(a.code, 1) = '2' INTO v_class2 FROM public.ledger_accounts a WHERE a.company_id = s.company_id AND a.id = v_acc;
          v_vatacc := (app._ledger_rule(s.company_id, CASE WHEN v_class2 THEN 'vat_deductible_assets' ELSE 'vat_deductible' END, NULL, NULL, l.rate)).account_id;
        END IF;
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object('account_id', v_acc, v_o, v_base, 'project_id', v_proj, 'label', v_label),
          jsonb_build_object('account_id', v_vatacc, v_o, l.vat, 'vat_rate_bp', l.rate, 'vat_base', v_base, 'label', 'TVA récupérable'));
      ELSE
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object('account_id', v_acc, v_o, l.total, 'project_id', v_proj, 'label', v_label));
      END IF;
    END LOOP;

    RETURN jsonb_build_object('journal', 'AC', 'date', s.invoice_date, 'doc_date', s.invoice_date, 'origin', 'auto', 'late', 'slide',
                              'label', v_label, 'lines', v_lines);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3 + 4. Finding 4 (cash ceiling as of p_as_of) and Finding 1 (exact cumulative VAT on instalments): the final definitions of
-- app._ledger_vat_cash_over (7 arguments), app._ledger_vat_sales and app._ledger_vat_ded_rows are in 0311_ledger_vat.sql (merged
-- by hand with the set-based speed rewrite; the ledger was never live, so 0311 is edited in place). They are not restated here:
-- a CREATE OR REPLACE here would put the slow per-document loops back.

-- ---------------------------------------------------------------------------------------------
-- 5. Finding 5: CLI-only activation enforced on the server BEFORE any work
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.ledger_settings
  ADD COLUMN cli_activation_required boolean NOT NULL DEFAULT false;

-- Returns true when the company is explicitly classified as CLI-only (cli_activation_required)
-- OR its replayable business-event workload from p_books_start exceeds p_max_events (default 3000, ~10 s D6 bound).
CREATE FUNCTION app._ledger_requires_cli_activation(
  p_company uuid, p_books_start date, p_max_events integer DEFAULT 3000
) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_flag boolean;
    v_cnt  bigint := 0;
    v_n    bigint;
  BEGIN
    SELECT s.cli_activation_required INTO v_flag
      FROM public.ledger_settings s WHERE s.company_id = p_company;
    IF coalesce(v_flag, false) THEN
      RETURN true;
    END IF;
    SELECT count(*) INTO v_n FROM public.invoices i
     WHERE i.company_id = p_company AND i.status::text = 'posted' AND i.invoice_date >= p_books_start;
    v_cnt := v_cnt + v_n;
    IF v_cnt > p_max_events THEN RETURN true; END IF;

    SELECT count(*) INTO v_n FROM public.supplier_invoices s
     WHERE s.company_id = p_company AND s.status::text = 'confirmed' AND s.invoice_date >= p_books_start;
    v_cnt := v_cnt + v_n;
    IF v_cnt > p_max_events THEN RETURN true; END IF;

    SELECT count(*) INTO v_n FROM public.payments p
     WHERE p.company_id = p_company AND p.paid_on >= p_books_start;
    v_cnt := v_cnt + v_n;
    IF v_cnt > p_max_events THEN RETURN true; END IF;

    SELECT count(*) INTO v_n FROM public.expenses e
     WHERE e.company_id = p_company AND e.status::text IN ('confirmed', 'cancelled') AND e.expense_date >= p_books_start;
    v_cnt := v_cnt + v_n;
    IF v_cnt > p_max_events THEN RETURN true; END IF;

    SELECT count(*) INTO v_n FROM public.cash_movements m
     WHERE m.company_id = p_company AND m.occurred_on >= p_books_start;
    v_cnt := v_cnt + v_n;
    IF v_cnt > p_max_events THEN RETURN true; END IF;

    SELECT count(*) INTO v_n FROM public.stock_movements sm
     WHERE sm.company_id = p_company AND app._casablanca_day(sm.occurred_at) >= p_books_start;
    v_cnt := v_cnt + v_n;
    RETURN v_cnt > p_max_events;
  END
  $$;

CREATE OR REPLACE FUNCTION app.ledger_activate(p_books_start date, p_recovers_vat boolean, p_dry_run boolean DEFAULT false) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company  uuid;
    v_set      public.ledger_settings;
    v_basis    text;
    v_t0       timestamptz := clock_timestamp();
    v_carry    integer := 0;
    v_replayed integer := 0;
    v_totals   jsonb := '[]'::jsonb;
    v_all      jsonb;
    v_bad      jsonb;
    v_ok       boolean;
    v_res      jsonb;
    v_ms       bigint;
    v_id       uuid;
  BEGIN
    PERFORM app.require_permission('periods.close');
    v_company := app.require_owner();
    IF p_books_start IS NULL OR p_recovers_vat IS NULL OR p_dry_run IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF extract(day FROM p_books_start) <> 1 OR p_books_start > app.today() OR p_books_start < DATE '2000-01-01' THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    -- First lock: the company's switch row. Only reads of documents follow (lock rule above).
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_set.live THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF EXISTS (SELECT 1 FROM public.ledger_activations a WHERE a.company_id = v_company) THEN
      RAISE EXCEPTION 'invalid_transition';   -- paused: switch back on with ledger_resume_once
    END IF;
    SELECT c.cost_basis::text INTO v_basis FROM public.companies c WHERE c.id = v_company;
    IF v_basis = 'ttc' AND (p_recovers_vat OR EXISTS (SELECT 1 FROM public.invoices i
                                                       WHERE i.company_id = v_company AND i.status = 'posted' AND i.vat_centimes > 0)) THEN
      RAISE EXCEPTION 'basis_conflict';
    END IF;
    -- Enforce CLI-only activation BEFORE any fiscal-year, carry-in or replay work (D6 / Finding 5).
    IF coalesce(current_setting('app.ledger_cli', true), '') <> 'on'
       AND app._ledger_requires_cli_activation(v_company, p_books_start) THEN
      RAISE EXCEPTION 'ledger_cli_required';
    END IF;

    BEGIN
      -- books start + live first: the posters and the checks read both; a dry run rolls all of this back.
      UPDATE public.ledger_settings s SET books_start = p_books_start, live = true, live_at = now(), updated_at = now()
       WHERE s.company_id = v_company;
      -- Step 2: freeze the nature of every item that has movements; the fiscal years from the start to the next one.
      PERFORM app._item_nature(x.item_id)
        FROM (SELECT DISTINCT m.item_id FROM public.stock_movements m WHERE m.company_id = v_company) x;
      PERFORM app._ledger_ensure_period(v_company, p_books_start);
      PERFORM app._ledger_ensure_period(v_company, (p_books_start + interval '1 year')::date);
      -- Steps 3 and 4.
      v_carry := app._ledger_carry_in(v_company, p_books_start);
      SELECT coalesce(jsonb_agg(jsonb_build_object('account', q.code, 'name', q.name, 'debit', q.dr, 'credit', q.cr) ORDER BY q.code), '[]'::jsonb) INTO v_totals
        FROM (SELECT a.code, a.name, sum(l.debit_centimes)::bigint AS dr, sum(l.credit_centimes)::bigint AS cr
                FROM public.ledger_lines l
                JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
                JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
               WHERE l.company_id = v_company AND e.source_type = 'ledger_carry_in'
               GROUP BY a.code, a.name) q;
      v_replayed := app._ledger_replay(v_company, p_books_start);
      -- Step 5.
      SELECT c.p_all, c.p_bad INTO v_all, v_bad FROM app._ledger_checks_json() c;
      v_ok := jsonb_array_length(v_bad) = 0;
      v_res := jsonb_build_object('ok', v_ok, 'dry_run', p_dry_run, 'books_start', p_books_start,
                                  'carry_in_entries', v_carry, 'carry_in_totals', v_totals, 'events_replayed', v_replayed,
                                  'checks', v_all, 'diffs', v_bad);
      IF p_dry_run THEN
        RAISE EXCEPTION 'dry run' USING ERRCODE = 'P0A01';
      END IF;
    EXCEPTION WHEN SQLSTATE 'P0A01' THEN
      NULL;   -- the sub-transaction is rolled back; v_res keeps its value
    END;

    v_ms := round(extract(epoch FROM clock_timestamp() - v_t0) * 1000)::bigint;
    IF p_dry_run THEN
      -- D6: a dry run exceeding 10 s classifies the dossier as CLI-only for subsequent HTTP calls.
      IF v_ms > 10000 THEN
        UPDATE public.ledger_settings s SET cli_activation_required = true, updated_at = now()
         WHERE s.company_id = v_company;
      END IF;
      RETURN v_res || jsonb_build_object('ms', v_ms);
    END IF;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'ledger_mismatch' USING DETAIL = (SELECT string_agg(d ->> 'code', ', ') FROM jsonb_array_elements(v_bad) d);
    END IF;
    v_res := v_res || jsonb_build_object('ms', v_ms);
    INSERT INTO public.ledger_activations (company_id, books_start, recovers_vat, result, by)
    VALUES (v_company, p_books_start, p_recovers_vat, v_res, app.current_user_id())
    RETURNING id INTO v_id;
    RETURN v_res || jsonb_build_object('activation_id', v_id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Ownership and privileges
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._ledger_requires_cli_activation(uuid, date, integer) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._ledger_requires_cli_activation(uuid, date, integer) FROM PUBLIC;

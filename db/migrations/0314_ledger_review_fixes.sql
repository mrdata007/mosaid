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
-- 3. Finding 4: cash ceiling evaluated as of p_as_of (later cancellations stay in their period)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._ledger_vat_cash_over(
  p_company uuid, p_supplier uuid, p_date date, p_ts timestamptz, p_id uuid, p_amount bigint, p_as_of date
) RETURNS bigint
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    g       public.ledger_vat_settings_history := app._ledger_vat_cfg(p_company, p_date);
    v_as_of date := coalesce(p_as_of, p_date);
    v_day   bigint;
    v_month bigint;
    v_over  bigint;
  BEGIN
    IF g.cash_deduction_mode = 'off' OR p_supplier IS NULL THEN
      RETURN 0;
    END IF;
    SELECT coalesce(sum(ev.amt) FILTER (WHERE ev.d = p_date AND (ev.ts, ev.id) < (p_ts, p_id)), 0),
           coalesce(sum(ev.amt) FILTER (WHERE date_trunc('month', ev.d) = date_trunc('month', p_date::timestamp)
                                          AND (ev.d, ev.ts, ev.id) < (p_date, p_ts, p_id)), 0)
      INTO v_day, v_month
      FROM (
        SELECT p.paid_on AS d, p.created_at AS ts, p.id, p.amount_centimes AS amt
          FROM public.payments p
          CROSS JOIN LATERAL (SELECT app._ledger_vat_pay_eff(p.company_id, p.id) AS eff,
                                     app._ledger_vat_pay_end(p.company_id, p.id) AS ended) x
         WHERE p.company_id = p_company AND p.direction = 'out' AND p.supplier_id = p_supplier AND p.method::text = 'cash'
           AND x.eff IS NOT NULL AND x.eff <= v_as_of
           AND (x.ended IS NULL OR x.ended > v_as_of)
        UNION ALL
        SELECT e.expense_date, coalesce(e.decided_at, e.proposed_at), e.id, e.total_centimes
          FROM public.expenses e
         WHERE e.company_id = p_company AND e.supplier_id = p_supplier AND e.paid_from = 'cash'
           AND e.expense_date <= v_as_of
           AND (e.status::text = 'confirmed'
                OR (e.status::text = 'cancelled' AND e.cancelled_at IS NOT NULL AND app._casablanca_day(e.cancelled_at) > v_as_of))
      ) ev;
    v_over := greatest(
      least(p_amount, greatest(0, v_day + p_amount - g.cash_deduction_day_limit_centimes)),
      least(p_amount, greatest(0, v_month + p_amount - g.cash_deduction_month_limit_centimes)));
    IF g.cash_deduction_mode = 'all' AND v_over > 0 THEN
      RETURN p_amount;
    END IF;
    RETURN v_over;
  END
  $$;

CREATE OR REPLACE FUNCTION app._ledger_vat_cash_over(
  p_company uuid, p_supplier uuid, p_date date, p_ts timestamptz, p_id uuid, p_amount bigint
) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app._ledger_vat_cash_over(p_company, p_supplier, p_date, p_ts, p_id, p_amount, p_date)
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Finding 1 (+ Finding 4 wiring): exact cumulative VAT entitlement on instalments
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._ledger_vat_sales(p_company uuid, p_as_of date)
  RETURNS TABLE (r_line text, r_rate integer, r_base bigint, r_vat bigint, r_flag text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    b          date;
    d          record;
    a          record;
    g          public.ledger_vat_settings_history;
    v_cn_ttc   bigint;
    v_cn_vat   bigint;
    v_t        bigint;
    v_v        bigint;
    v_rs       bigint;
    v_tp       bigint;
    v_vp       bigint;
    v_n        integer;
    v_sum_a    bigint;
    v_pen      bigint;
    v_pen_full bigint;
    v_full     boolean;
    v_tot_a    bigint;
    v_s        bigint;
    v_rates    integer[];
    v_vats     bigint[];
    v_bases    bigint[];
    v_kinds    text[];
    v_shares   bigint[];
    v_flag     text;
    v_rate     integer;
    v_ov       public.ledger_opening_vat;
    v_alloc    bigint;
    v_un       bigint;
    v_vat      bigint;
    i          integer;
  BEGIN
    SELECT s.books_start INTO b FROM public.ledger_settings s WHERE s.company_id = p_company;
    IF b IS NULL THEN
      RETURN;
    END IF;

    -- Regime debit: the VAT lines of the documents of the period (credit notes negative).
    RETURN QUERY
      SELECT CASE WHEN x.rate = 0 THEN 'exempt:' || x.kind ELSE 'sales' END, x.rate, sum(x.base)::bigint, sum(x.vat)::bigint, NULL::text
        FROM (
          SELECT l.vat_rate_bp AS rate,
                 CASE WHEN l.vat_rate_bp = 0
                      THEN coalesce(app._ledger_vat_exempt_kind(i.company_id, l.id, l.invoice_id, l.position, l.description),
                                    (app._ledger_vat_cfg(i.company_id, i.invoice_date)).default_exemption_kind) END AS kind,
                 CASE WHEN i.kind::text = 'credit_note' THEN -l.ht_centimes ELSE l.ht_centimes END AS base,
                 CASE WHEN i.kind::text = 'credit_note' THEN -l.vat_centimes ELSE l.vat_centimes END AS vat
            FROM public.invoices i
            JOIN public.invoice_lines l ON l.company_id = i.company_id AND l.invoice_id = i.id
           WHERE i.company_id = p_company AND i.status::text = 'posted' AND i.kind::text IN ('invoice', 'credit_note')
             AND i.invoice_date >= b AND i.invoice_date <= p_as_of
             AND (app._ledger_vat_cfg(i.company_id, i.invoice_date)).vat_regime = 'debit'
        ) x
       GROUP BY x.rate, x.kind;

    -- Regime encaissement: per document, exact cumulative VAT settled at p_as_of (bounded by invoiced VAT).
    FOR d IN
      SELECT i.id, i.kind::text AS kind, i.invoice_date, i.ttc_centimes AS ttc, i.vat_centimes AS vat
        FROM public.invoices i
       WHERE i.company_id = p_company AND i.status::text = 'posted' AND i.kind::text IN ('invoice', 'opening')
         AND i.invoice_date <= p_as_of
         AND (app._ledger_vat_cfg(i.company_id, i.invoice_date)).vat_regime = 'encaissement'
       ORDER BY i.invoice_date, i.id
    LOOP
      g := app._ledger_vat_cfg(p_company, d.invoice_date);
      v_flag := NULL;
      SELECT coalesce(sum(c.ttc_centimes), 0), coalesce(sum(c.vat_centimes), 0) INTO v_cn_ttc, v_cn_vat
        FROM public.invoices c
       WHERE c.company_id = p_company AND c.kind::text = 'credit_note' AND c.status::text = 'posted'
         AND c.corrects_invoice_id = d.id AND c.invoice_date <= p_as_of;
      v_t := d.ttc - v_cn_ttc;
      v_v := d.vat - v_cn_vat;
      IF d.kind = 'opening' THEN
        SELECT * INTO v_ov FROM public.ledger_opening_vat o WHERE o.company_id = p_company AND o.invoice_id = d.id;
        IF FOUND THEN
          v_v := least(v_ov.vat_centimes, d.ttc);
          v_rate := v_ov.vat_rate_bp;
        ELSE
          v_rate := g.advance_vat_rate_bp;
          v_v := round(d.ttc::numeric * v_rate / (10000 + v_rate))::bigint;
          v_flag := 'opening_vat_unconfirmed';
        END IF;
        v_t := d.ttc;
      END IF;

      -- VAT withheld at source on this invoice: the recorded withholdings counted at p_as_of, else the décompte's holdback.
      v_rs := 0;
      IF d.kind = 'invoice' THEN
        SELECT coalesce(sum(w.amount_centimes), 0) INTO v_rs FROM public.ledger_vat_withholdings w
         WHERE w.company_id = p_company AND w.invoice_id = d.id AND w.withheld_on >= b AND w.withheld_on <= p_as_of
           AND (w.cancelled_on IS NULL OR w.cancelled_on > p_as_of);
        IF v_rs = 0 THEN
          SELECT coalesce(max(h.amount_centimes), 0) INTO v_rs FROM public.invoice_holdbacks h
           WHERE h.company_id = p_company AND h.invoice_id = d.id AND h.kind = 'retenue_source' AND h.amount_centimes > 0;
        END IF;
      END IF;
      v_tp := v_t - v_rs;
      v_vp := greatest(v_v - v_rs, 0);
      CONTINUE WHEN v_tp <= 0;

      SELECT count(*), coalesce(sum(al.amount_centimes), 0)
        INTO v_n, v_sum_a
        FROM public.payment_allocations al
        CROSS JOIN LATERAL (SELECT app._ledger_vat_pay_eff(al.company_id, al.payment_id) AS eff,
                                   app._ledger_vat_pay_end(al.company_id, al.payment_id) AS ended) x
       WHERE al.company_id = p_company AND al.invoice_id = d.id
         AND x.eff IS NOT NULL AND x.eff >= b AND x.eff <= p_as_of
         AND (x.ended IS NULL OR x.ended > p_as_of)
         AND (al.released_at IS NULL
              OR (coalesce(al.released_on, app._casablanca_day(al.released_at)) > p_as_of
                  AND coalesce(al.released_on, app._casablanca_day(al.released_at)) > x.eff));
      CONTINUE WHEN v_n = 0;

      v_pen := 0;
      v_pen_full := 0;
      IF d.kind = 'invoice' THEN
        SELECT coalesce(max(h.amount_centimes), 0) INTO v_pen_full FROM public.invoice_holdbacks h
         WHERE h.company_id = p_company AND h.invoice_id = d.id AND h.kind = 'penalite' AND h.amount_centimes > 0;
        IF g.penalty_vat_due THEN
          v_pen := v_pen_full;
        END IF;
      END IF;
      v_tot_a := v_sum_a + v_pen;
      v_full := v_sum_a + v_pen_full >= v_tp;
      IF d.kind = 'invoice' AND v_full AND v_rs > 0 AND NOT EXISTS (
           SELECT 1 FROM public.ledger_vat_withholdings w
            WHERE w.company_id = p_company AND w.invoice_id = d.id AND w.withheld_on >= b AND w.withheld_on <= p_as_of
              AND (w.cancelled_on IS NULL OR w.cancelled_on > p_as_of)) THEN
        r_line := 'flag:withholding_not_recorded'; r_rate := 0; r_base := 0; r_vat := v_rs; r_flag := 'withholding_not_recorded';
        RETURN NEXT;
      END IF;
      -- Exact cumulative VAT entitlement bounded by v_vp (never accumulates per-allocation rounding drift).
      v_s := CASE WHEN v_full THEN v_vp
                  ELSE least(v_vp, greatest(0, round(v_tot_a::numeric * v_vp / v_tp)::bigint)) END;

      IF d.kind = 'opening' THEN
        v_rates := ARRAY[v_rate]; v_vats := ARRAY[v_v]; v_bases := ARRAY[d.ttc - v_v]; v_kinds := ARRAY[NULL::text];
      ELSE
        SELECT array_agg(y.rate ORDER BY y.rate, y.kind NULLS FIRST), array_agg(y.v ORDER BY y.rate, y.kind NULLS FIRST),
               array_agg(y.b ORDER BY y.rate, y.kind NULLS FIRST), array_agg(y.kind ORDER BY y.rate, y.kind NULLS FIRST)
          INTO v_rates, v_vats, v_bases, v_kinds
          FROM (
            SELECT z.rate, z.kind, sum(z.vat)::bigint AS v, sum(z.ht)::bigint AS b
              FROM (
                SELECT l.vat_rate_bp AS rate,
                       CASE WHEN l.vat_rate_bp = 0
                            THEN coalesce(app._ledger_vat_exempt_kind(l.company_id, l.id, l.invoice_id, l.position, l.description), g.default_exemption_kind) END AS kind,
                       l.vat_centimes AS vat, l.ht_centimes AS ht
                  FROM public.invoice_lines l WHERE l.company_id = p_company AND l.invoice_id = d.id
                UNION ALL
                SELECT l.vat_rate_bp,
                       CASE WHEN l.vat_rate_bp = 0
                            THEN coalesce(app._ledger_vat_exempt_kind(l.company_id, l.id, l.invoice_id, l.position, l.description), g.default_exemption_kind) END,
                       -l.vat_centimes, -l.ht_centimes
                  FROM public.invoices c
                  JOIN public.invoice_lines l ON l.company_id = c.company_id AND l.invoice_id = c.id
                 WHERE c.company_id = p_company AND c.corrects_invoice_id = d.id AND c.kind::text = 'credit_note'
                   AND c.status::text = 'posted' AND c.invoice_date <= p_as_of
              ) z GROUP BY z.rate, z.kind
          ) y;
      END IF;
      v_shares := app._ledger_vat_split(v_s, v_vats);
      FOR i IN 1 .. coalesce(array_length(v_rates, 1), 0) LOOP
        r_line := CASE WHEN d.kind = 'opening' THEN 'old_invoice' WHEN v_rates[i] = 0 THEN 'exempt:' || v_kinds[i] ELSE 'sales' END;
        r_rate := v_rates[i];
        r_base := CASE WHEN v_full THEN v_bases[i]
                       ELSE least(v_bases[i], greatest(0, round(v_bases[i]::numeric * v_tot_a / v_tp)::bigint)) END;
        r_vat := v_shares[i];
        r_flag := v_flag;
        RETURN NEXT;
      END LOOP;
    END LOOP;

    -- (b) Advances: the part of a counted customer payment not allocated at p_as_of, taxed on its day at its own rate.
    FOR a IN
      SELECT p.id, p.amount_centimes AS amt, x.eff
        FROM public.payments p
        CROSS JOIN LATERAL (SELECT app._ledger_vat_pay_eff(p.company_id, p.id) AS eff,
                                   app._ledger_vat_pay_end(p.company_id, p.id) AS ended) x
       WHERE p.company_id = p_company AND p.direction = 'in' AND x.eff IS NOT NULL AND x.eff >= b AND x.eff <= p_as_of
         AND (x.ended IS NULL OR x.ended > p_as_of)
         AND (app._ledger_vat_cfg(p.company_id, x.eff)).vat_regime = 'encaissement'
       ORDER BY x.eff, p.id
    LOOP
      SELECT coalesce(sum(al.amount_centimes), 0) INTO v_alloc
        FROM public.payment_allocations al
        JOIN public.invoices iv ON iv.company_id = al.company_id AND iv.id = al.invoice_id
       WHERE al.company_id = p_company AND al.payment_id = a.id AND iv.status::text = 'posted' AND iv.invoice_date <= p_as_of
         AND (al.released_at IS NULL
              OR (coalesce(al.released_on, app._casablanca_day(al.released_at)) > p_as_of
                  AND coalesce(al.released_on, app._casablanca_day(al.released_at)) > a.eff));
      v_un := a.amt - v_alloc;
      CONTINUE WHEN v_un <= 0;
      g := app._ledger_vat_cfg(p_company, a.eff);
      SELECT o.advance_vat_rate_bp INTO v_rate FROM public.ledger_document_options o
       WHERE o.company_id = p_company AND o.target_type = 'payment' AND o.target_id = a.id;
      IF v_rate IS NULL THEN
        v_rate := g.advance_vat_rate_bp;
        v_flag := 'advance_rate_unconfirmed';
      ELSE
        v_flag := NULL;
      END IF;
      v_vat := round(v_un::numeric * v_rate / (10000 + v_rate))::bigint;
      r_line := 'advance'; r_rate := v_rate; r_base := v_un - v_vat; r_vat := v_vat; r_flag := v_flag;
      RETURN NEXT;
    END LOOP;

    -- (d) VAT withheld at source, on its own date: collected (encaissement documents) and already paid (all documents).
    RETURN QUERY
      SELECT 'withheld_collected'::text, 0, 0::bigint, sum(w.amount_centimes)::bigint, NULL::text
        FROM public.ledger_vat_withholdings w
        JOIN public.invoices i ON i.company_id = w.company_id AND i.id = w.invoice_id
       WHERE w.company_id = p_company AND w.withheld_on >= b AND w.withheld_on <= p_as_of
         AND (w.cancelled_on IS NULL OR w.cancelled_on > p_as_of)
         AND (app._ledger_vat_cfg(i.company_id, i.invoice_date)).vat_regime = 'encaissement'
      HAVING sum(w.amount_centimes) > 0;
    RETURN QUERY
      SELECT 'withheld'::text, 0, 0::bigint, sum(w.amount_centimes)::bigint, NULL::text
        FROM public.ledger_vat_withholdings w
       WHERE w.company_id = p_company AND w.withheld_on >= b AND w.withheld_on <= p_as_of
         AND (w.cancelled_on IS NULL OR w.cancelled_on > p_as_of)
      HAVING sum(w.amount_centimes) > 0;
  END
  $$;

CREATE OR REPLACE FUNCTION app._ledger_vat_ded_rows(p_company uuid, p_as_of date, p_decl date)
  RETURNS TABLE (r_kind text, r_doc uuid, r_pay uuid, r_eff date, r_rate integer, r_assets boolean,
                 r_base bigint, r_vat bigint, r_lost bigint, r_prorata integer, r_excluded text, r_flag text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    b          date;
    v_acc_all  uuid[];
    v_acc_ass  uuid[];
    d          record;
    a          record;
    v_ids      uuid[];
    v_rates    integer[];
    v_assets   boolean[];
    v_vats     bigint[];
    v_bases    bigint[];
    v_t        bigint;
    v_v        bigint;
    v_cn_total bigint;
    v_cum_a    bigint;
    v_s_cum    bigint;
    v_s_prev   bigint;
    v_l_cum    bigint;
    v_sp       bigint[];
    v_sc       bigint[];
    v_lp       bigint[];
    v_lc       bigint[];
    v_share    bigint;
    v_over     bigint;
    v_lost_i   bigint;
    v_miss     text;
    v_flag     text;
    v_ov       public.ledger_opening_vat;
    v_n        integer;
    i          integer;
  BEGIN
    SELECT s.books_start INTO b FROM public.ledger_settings s WHERE s.company_id = p_company;
    IF b IS NULL THEN
      RETURN;
    END IF;
    SELECT coalesce(array_agg(DISTINCT r.account_id), '{}'),
           coalesce(array_agg(DISTINCT r.account_id) FILTER (WHERE r.key = 'vat_deductible_assets'), '{}')
      INTO v_acc_all, v_acc_ass
      FROM public.ledger_account_rules r
     WHERE r.company_id = p_company AND r.key IN ('vat_deductible', 'vat_deductible_assets');

    -- Supplier bills (regular and opening).
    FOR d IN
      SELECT s.id, s.kind::text AS kind, s.supplier_id, s.supplier_ref, s.invoice_date, s.total_centimes AS total
        FROM public.supplier_invoices s
       WHERE s.company_id = p_company AND s.status::text = 'confirmed' AND s.kind::text IN ('invoice', 'opening')
         AND s.invoice_date <= p_as_of
       ORDER BY s.invoice_date, s.id
    LOOP
      v_flag := NULL;
      v_miss := NULL;
      IF d.kind = 'opening' THEN
        SELECT * INTO v_ov FROM public.ledger_opening_vat o WHERE o.company_id = p_company AND o.supplier_invoice_id = d.id;
        IF FOUND THEN
          v_rates := ARRAY[v_ov.vat_rate_bp]; v_assets := ARRAY[false]; v_vats := ARRAY[least(v_ov.vat_centimes, d.total)];
          v_bases := ARRAY[d.total - least(v_ov.vat_centimes, d.total)];
        ELSE
          v_rates := ARRAY[0]; v_assets := ARRAY[false]; v_vats := ARRAY[0::bigint]; v_bases := ARRAY[d.total];
          v_flag := 'opening_vat_unconfirmed';
        END IF;
        v_t := d.total;
        v_miss := app._ledger_vat_missing(p_company, d.supplier_id, NULL, false);
      ELSE
        SELECT coalesce(array_agg(c.id), '{}') INTO v_ids FROM public.supplier_invoices c
         WHERE c.company_id = p_company AND c.corrects_id = d.id AND c.kind::text = 'credit_note' AND c.status::text = 'confirmed'
           AND c.invoice_date <= p_as_of;
        SELECT array_agg(y.rate ORDER BY y.rate, y.assets), array_agg(y.assets ORDER BY y.rate, y.assets),
               array_agg(y.v ORDER BY y.rate, y.assets), array_agg(y.b ORDER BY y.rate, y.assets)
          INTO v_rates, v_assets, v_vats, v_bases
          FROM (
            SELECT l.vat_rate_bp AS rate, (l.account_id = ANY (v_acc_ass)) AS assets,
                   sum(l.debit_centimes - l.credit_centimes)::bigint AS v,
                   sum(CASE WHEN l.debit_centimes > 0 THEN 1 ELSE -1 END * coalesce(l.vat_base_centimes, 0))::bigint AS b
              FROM public.ledger_entries e
              JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
             WHERE e.company_id = p_company AND e.origin = 'auto' AND e.source_type = 'supplier_invoice' AND e.source_event = 'confirm'
               AND (e.source_id = d.id OR e.source_id = ANY (v_ids))
               AND l.account_id = ANY (v_acc_all) AND l.vat_rate_bp IS NOT NULL
             GROUP BY l.vat_rate_bp, (l.account_id = ANY (v_acc_ass))
          ) y;
        CONTINUE WHEN v_rates IS NULL;
        SELECT coalesce(sum(c.total_centimes), 0) INTO v_cn_total FROM public.supplier_invoices c WHERE c.id = ANY (v_ids);
        v_t := d.total - v_cn_total;
        v_miss := app._ledger_vat_missing(p_company, d.supplier_id, d.supplier_ref, true);
      END IF;
      SELECT coalesce(sum(x), 0) INTO v_v FROM unnest(v_vats) x;
      CONTINUE WHEN v_t <= 0;
      v_n := array_length(v_rates, 1);
      v_cum_a := 0; v_s_prev := 0; v_l_cum := 0;
      v_sp := array_fill(0::bigint, ARRAY[v_n]); v_lp := array_fill(0::bigint, ARRAY[v_n]);

      FOR a IN
        SELECT al.id AS aid, al.amount_centimes AS amt, al.payment_id AS pid, x.eff, p.method::text AS method,
               p.paid_on, p.amount_centimes AS pamt, p.created_at AS pts
          FROM public.payment_allocations al
          JOIN public.payments p ON p.company_id = al.company_id AND p.id = al.payment_id
          CROSS JOIN LATERAL (SELECT app._ledger_vat_pay_eff(al.company_id, al.payment_id) AS eff,
                                     app._ledger_vat_pay_end(al.company_id, al.payment_id) AS ended) x
         WHERE al.company_id = p_company AND al.supplier_invoice_id = d.id
           AND x.eff IS NOT NULL AND x.eff >= b AND x.eff <= p_as_of
           AND (x.ended IS NULL OR x.ended > p_as_of)
           AND (al.released_at IS NULL
                OR (coalesce(al.released_on, app._casablanca_day(al.released_at)) > p_as_of
                    AND coalesce(al.released_on, app._casablanca_day(al.released_at)) > x.eff))
         ORDER BY x.eff, p.created_at, al.id
      LOOP
        v_cum_a := v_cum_a + a.amt;
        -- Exact cumulative VAT entitlement bounded by v_v (never accumulates per-allocation rounding drift).
        v_s_cum := CASE WHEN v_cum_a >= v_t THEN v_v
                        ELSE least(v_v, greatest(0, round(v_cum_a::numeric * v_v / v_t)::bigint)) END;
        v_share := v_s_cum - v_s_prev;
        v_over := 0;
        IF a.method = 'cash' THEN
          v_over := app._ledger_vat_cash_over(p_company, d.supplier_id, a.paid_on, a.pts, a.pid, a.pamt, p_as_of);
        END IF;
        v_lost_i := CASE WHEN v_over > 0 THEN round(v_share::numeric * v_over / a.pamt)::bigint ELSE 0 END;
        v_l_cum := v_l_cum + v_lost_i;
        v_sc := app._ledger_vat_split(v_s_cum, v_vats);
        v_lc := app._ledger_vat_split(v_l_cum, v_vats);
        FOR i IN 1 .. v_n LOOP
          r_kind := CASE WHEN d.kind = 'opening' THEN 'old_bill' ELSE 'bill' END;
          r_doc := d.id; r_pay := a.pid; r_eff := a.eff; r_rate := v_rates[i]; r_assets := v_assets[i];
          r_base := (CASE WHEN v_cum_a >= v_t THEN v_bases[i] ELSE least(v_bases[i], greatest(0, round(v_bases[i]::numeric * v_cum_a / v_t)::bigint)) END)
                    - (CASE WHEN v_cum_a - a.amt >= v_t THEN v_bases[i] ELSE least(v_bases[i], greatest(0, round(v_bases[i]::numeric * (v_cum_a - a.amt) / v_t)::bigint)) END);
          r_vat := v_sc[i] - v_sp[i];
          r_lost := v_lc[i] - v_lp[i];
          r_prorata := (app._ledger_vat_cfg(p_company, a.eff)).vat_prorata_bp;
          r_excluded := v_miss;
          r_flag := v_flag;
          RETURN NEXT;
        END LOOP;
        v_s_prev := v_s_cum; v_sp := v_sc; v_lp := v_lc;
      END LOOP;
    END LOOP;

    -- Expenses: paid on the spot, so deducted on their own date; a cancelled one nets to zero from its cancel day.
    FOR d IN
      SELECT e.id, e.supplier_id, e.expense_date, e.paid_from, e.total_centimes AS total, e.number, e.year, e.status::text AS status,
             e.category_id, coalesce(e.decided_at, e.proposed_at) AS ts,
             CASE WHEN e.status::text = 'cancelled' THEN app._casablanca_day(e.cancelled_at) END AS cancel_day
        FROM public.expenses e
       WHERE e.company_id = p_company AND e.status::text IN ('confirmed', 'cancelled')
         AND e.expense_date >= b AND e.expense_date <= p_as_of
       ORDER BY e.expense_date, e.id
    LOOP
      SELECT array_agg(y.rate ORDER BY y.rate, y.assets), array_agg(y.assets ORDER BY y.rate, y.assets),
             array_agg(y.v ORDER BY y.rate, y.assets), array_agg(y.b ORDER BY y.rate, y.assets)
        INTO v_rates, v_assets, v_vats, v_bases
        FROM (
          SELECT l.vat_rate_bp AS rate, (l.account_id = ANY (v_acc_ass)) AS assets,
                 sum(l.debit_centimes - l.credit_centimes)::bigint AS v,
                 sum(CASE WHEN l.debit_centimes > 0 THEN 1 ELSE -1 END * coalesce(l.vat_base_centimes, 0))::bigint AS b
            FROM public.ledger_entries e
            JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
           WHERE e.company_id = p_company AND e.origin = 'auto' AND e.source_type = 'expense' AND e.source_id = d.id
             AND ((e.source_event = 'confirm') OR (e.source_event = 'cancel' AND d.cancel_day <= p_as_of))
             AND l.account_id = ANY (v_acc_all) AND l.vat_rate_bp IS NOT NULL
           GROUP BY l.vat_rate_bp, (l.account_id = ANY (v_acc_ass))
          HAVING sum(l.debit_centimes - l.credit_centimes) <> 0
        ) y;
      CONTINUE WHEN v_rates IS NULL;
      v_miss := app._ledger_vat_missing(p_company, d.supplier_id, NULL, false);
      v_over := 0;
      IF d.paid_from = 'cash' AND d.supplier_id IS NOT NULL AND d.total > 0 THEN
        v_over := app._ledger_vat_cash_over(p_company, d.supplier_id, d.expense_date, d.ts, d.id, d.total, p_as_of);
      END IF;
      FOR i IN 1 .. array_length(v_rates, 1) LOOP
        r_kind := 'expense'; r_doc := d.id; r_pay := NULL; r_eff := d.expense_date; r_rate := v_rates[i]; r_assets := v_assets[i];
        r_base := v_bases[i]; r_vat := v_vats[i];
        r_lost := CASE WHEN v_over > 0 THEN round(v_vats[i]::numeric * v_over / d.total)::bigint ELSE 0 END;
        r_prorata := (app._ledger_vat_cfg(p_company, d.expense_date)).vat_prorata_bp;
        r_excluded := v_miss;
        r_flag := NULL;
        RETURN NEXT;
      END LOOP;
    END LOOP;
  END
  $$;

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

ALTER FUNCTION app._ledger_vat_cash_over(uuid, uuid, date, timestamptz, uuid, bigint, date) OWNER TO app_owner;
ALTER FUNCTION app._ledger_requires_cli_activation(uuid, date, integer) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._ledger_vat_cash_over(uuid, uuid, date, timestamptz, uuid, bigint, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_requires_cli_activation(uuid, date, integer) FROM PUBLIC;

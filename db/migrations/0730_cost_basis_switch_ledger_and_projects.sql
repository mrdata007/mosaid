-- 0730 (W3-A5, GA-01 phase 2, spec specs/w3a-money-2026-11-27.md addendum B.3, C, and Phase 2 note; money, REVIEW STOP):
-- 1. Ledger rule key 'stock_correction_prior_years' (seed 6588, CGNC: Autres charges non courantes des exercices
--    antérieurs) and restated app._ledger_lines_stock_movement (from 0306_ledger_post_stock.sql:38): a revaluation
--    with reason 'cost_basis_switch_prior_year' routes its counter account to stock_correction_prior_years (6588),
--    while 'cost_basis_switch' keeps the item's variation account (6114 / 6124x). No account number in code.
-- 2. Restate app.ledger_activate (from 0314_ledger_review_fixes.sql:440): take the company row lock FOR NO KEY UPDATE
--    before ledger_settings FOR UPDATE so an owner cost-basis change (0727 / 0728) and a ledger activation can
--    never cross without blocking FK FOR KEY SHARE checks (Phase 2 note, Fable #76 re-check & PR #82 blocker #4).
-- 3. Restate app.project_actuals, app.project_cost_lines, app.project_other_by_kind (from 0404:386-506):
--    - Each non-stock bill line and expense reads the basis in force at its own date/confirmation time
--      (app._cost_basis_at_project_doc), so closed projects never change when a company switches to HT.
--    - Open projects at the switch subtract their stored cost_basis_switch_project_adjustments (materials_vat_centimes
--      from materials, other_vat_centimes from other & otherByKind.other) and display dated "Passage en hors taxe"
--      lines in app.project_cost_lines split into kind 'materials' and kind 'other' so lines and otherByKind match.
-- 4. Project markers for projects.list / projects.get (app.project_cost_basis_marker / _markers):
--    'ttc_before_switch' (existed and was closed/cancelled before switch), 'restated_at_switch' (open at switch),
--    or NULL (never switched, or created after switch), with the switch date.

-- ---------------------------------------------------------------------------------------------
-- 1. Ledger rule key stock_correction_prior_years (6588) + _ledger_lines_stock_movement
-- ---------------------------------------------------------------------------------------------

-- Only once 0329 is installed (live, and any database migrated in order). The upgrade tests replay 0319-0329 after
-- every 04xx+ migration, and 0329 restates this CHECK without the new key: adding the key or its rows before that
-- would make 0329 fail on them. A database in that state never reaches the switch, so it needs no key.
DO $key$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '0329') THEN RETURN; END IF;
  INSERT INTO public.ledger_rule_defaults (key, code, allowed_prefixes)
  VALUES ('stock_correction_prior_years', '6588', '{6}')
  ON CONFLICT (key) DO NOTHING;

  ALTER TABLE public.ledger_account_rules
    DROP CONSTRAINT ledger_account_rules_key_check,
    ADD CONSTRAINT ledger_account_rules_key_check CHECK (key IN (
      'customers', 'customer_notes', 'customer_holdbacks', 'suppliers', 'supplier_notes', 'supplier_accruals',
      'customer_advances', 'supplier_advances',
      'vat_collected', 'vat_deductible', 'vat_deductible_assets', 'vat_due', 'vat_credit', 'vat_withheld', 'vat_on_advances',
      'vat_withholding_payable', 'vat_lost_charge',
      'bank', 'cash', 'cheques_in_hand', 'cheques_deposited', 'notes_deposited', 'cheques_issued',
      'sales_goods', 'sales_finished', 'sales_no_item', 'sales_discount_goods', 'sales_discount_other',
      'purchase_discount_goods', 'purchase_discount_materials', 'purchase_goods', 'purchase_raw', 'purchase_consumable',
      'purchase_packaging', 'purchase_no_item',
      'stock_goods', 'stock_raw', 'stock_consumable', 'stock_packaging', 'stock_finished',
      'var_goods', 'var_raw', 'var_consumable', 'var_packaging', 'var_finished',
      'stock_correction_prior_years',
      'expense_default', 'contract_penalties', 'holdback_other', 'cash_shortage', 'cash_surplus',
      'opening_balance', 'result_profit', 'result_loss'));

  INSERT INTO public.ledger_account_rules (company_id, key, account_id, from_seed)
  SELECT a.company_id, 'stock_correction_prior_years', a.id, true
    FROM public.ledger_accounts a
   WHERE a.code = '6588' AND a.active AND NOT a.is_group
  ON CONFLICT DO NOTHING;
END
$key$;

-- Restated from 0306_ledger_post_stock.sql:38 (+ cost_basis_switch_prior_year branch -> stock_correction_prior_years).
CREATE OR REPLACE FUNCTION app._ledger_lines_stock_movement(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    m          public.stock_movements;
    v_code     text;
    v_nature   text;
    v_stock    uuid;
    v_var      uuid;
    v_counter  uuid;
    v_is_open  boolean := false;
    v_orig     public.stock_movements;
    v_entry    uuid;
    v_lines    jsonb;
    v_abs      bigint;
  BEGIN
    SELECT * INTO m FROM public.stock_movements x WHERE x.id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF m.movement_type IN ('transfer_out', 'transfer_in', 'to_damaged') THEN
      RETURN jsonb_build_object('skip', 'transfer');
    END IF;
    IF m.value_centimes = 0 THEN
      RETURN jsonb_build_object('skip', 'zero');
    END IF;
    SELECT i.code INTO v_code FROM public.items i WHERE i.company_id = m.company_id AND i.id = m.item_id;
    v_nature := (app._item_nature(m.item_id)).nature;
    v_stock := (app._ledger_rule(m.company_id, app._ledger_nature_key('stock_', v_nature))).account_id;
    v_var := (app._ledger_rule(m.company_id, app._ledger_nature_key('var_', v_nature))).account_id;
    v_abs := abs(m.value_centimes);

    IF m.movement_type = 'reversal' THEN
      SELECT * INTO v_orig FROM public.stock_movements o WHERE o.company_id = m.company_id AND o.id = m.reverses_id;
      v_is_open := coalesce(v_orig.movement_type = 'opening', false);
      SELECT e.id INTO v_entry FROM public.ledger_entries e
       WHERE e.company_id = m.company_id AND e.source_type = 'stock_movement' AND e.source_id = m.reverses_id AND e.source_event = 'move';
      IF v_entry IS NOT NULL THEN
        -- The variation (P and L) side is copied as it was; the stock side goes to the stock account of the item's CURRENT
        -- frozen nature, because a reclass (set_item_ledger_nature_once) may have moved the value there since.
        SELECT jsonb_agg(jsonb_build_object('account_id',
                                            CASE WHEN EXISTS (SELECT 1 FROM public.ledger_account_rules r
                                                               WHERE r.company_id = m.company_id AND r.account_id = l.account_id AND r.key LIKE 'stock\_%')
                                                 THEN v_stock ELSE l.account_id END,
                                            'debit', l.credit_centimes, 'credit', l.debit_centimes,
                                            'label', l.label, 'project_id', l.project_id) ORDER BY l.line_no)
          INTO v_lines
          FROM public.ledger_lines l WHERE l.company_id = m.company_id AND l.entry_id = v_entry;
        RETURN jsonb_build_object('journal', CASE WHEN v_is_open THEN 'AN' ELSE 'ST' END,
                                  'date', app._casablanca_day(m.occurred_at), 'doc_date', app._casablanca_day(m.occurred_at),
                                  'label', left('Stock : annulation ' || coalesce(v_code, ''), 500),
                                  'origin', 'auto', 'late', 'slide', 'lines', v_lines);
      END IF;
    END IF;

    -- Generic rule, by the sign of the stored value.
    IF m.movement_type = 'opening' OR v_is_open THEN
      v_counter := (app._ledger_rule(m.company_id, 'opening_balance')).account_id;
    ELSIF m.movement_type = 'revaluation' AND m.reason = 'cost_basis_switch_prior_year' THEN
      v_counter := (app._ledger_rule(m.company_id, 'stock_correction_prior_years')).account_id;
    ELSE
      v_counter := v_var;
    END IF;
    IF m.value_centimes > 0 THEN
      v_lines := jsonb_build_array(
        jsonb_build_object('account_id', v_stock, 'debit', v_abs, 'label', coalesce(v_code, '')),
        jsonb_build_object('account_id', v_counter, 'credit', v_abs, 'label', coalesce(v_code, ''),
                           'project_id', CASE WHEN v_counter = v_var THEN m.project_id END));
    ELSE
      v_lines := jsonb_build_array(
        jsonb_build_object('account_id', v_counter, 'debit', v_abs, 'label', coalesce(v_code, ''),
                           'project_id', CASE WHEN v_counter = v_var THEN m.project_id END),
        jsonb_build_object('account_id', v_stock, 'credit', v_abs, 'label', coalesce(v_code, '')));
    END IF;
    RETURN jsonb_build_object('journal', CASE WHEN m.movement_type = 'opening' OR v_is_open THEN 'AN' ELSE 'ST' END,
                              'date', app._casablanca_day(m.occurred_at), 'doc_date', app._casablanca_day(m.occurred_at),
                              'label', left('Stock : ' || m.movement_type::text || ' ' || coalesce(v_code, ''), 500),
                              'origin', 'auto', 'late', 'slide', 'lines', v_lines);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. app.ledger_activate: lock the company row FOR NO KEY UPDATE first (Phase 2 note, Fable #76 & #82)
-- ---------------------------------------------------------------------------------------------

-- Restated from 0314_ledger_review_fixes.sql:440 (+ PERFORM 1 FROM public.companies FOR NO KEY UPDATE before ledger_settings).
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
    -- First lock: the company row FOR NO KEY UPDATE (0730 / W3-A5: serializes with set_company_cost_basis_once
    -- and switch_cost_basis_to_ht without blocking FK FOR KEY SHARE checks on concurrent company inserts),
    -- then the company's ledger_settings switch row.
    PERFORM 1 FROM public.companies c WHERE c.id = v_company FOR NO KEY UPDATE;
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
-- 3. Project costs: basis per cost line + open-project switch restatement (Addendum C)
-- ---------------------------------------------------------------------------------------------

-- Restated from 0404_project_rpc_site_visibility.sql:386.
CREATE OR REPLACE FUNCTION app.project_actuals(p_project_id uuid) RETURNS app.project_actuals
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    res app.project_actuals;
    v_company uuid;
    v_found boolean;
    v_base bigint;
    ts record;
  BEGIN
    PERFORM app.require_permission('costs.view');
    v_company := app.current_company_id();
    SELECT true, p.sale_price_centimes, p.sale_vat_centimes
      INTO v_found, res.sale_price_centimes, res.sale_vat_centimes
      FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id;
    IF v_found IS NULL OR NOT app.can_see_project(p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    SELECT coalesce(-sum(m.value_centimes), 0)::bigint INTO res.materials_centimes
      FROM public.stock_movements m
     WHERE m.company_id = v_company AND m.project_id = p_project_id;
    -- 0730: open projects at a TTC -> HT switch subtract the actual VAT removed from their pre-switch material issues.
    res.materials_centimes := res.materials_centimes - coalesce((
      SELECT sum(a.materials_vat_centimes)::bigint
        FROM public.cost_basis_switch_project_adjustments a
       WHERE a.company_id = v_company AND a.project_id = p_project_id
    ), 0);

    SELECT coalesce(round(sum(i.minutes), 3), 0),
           coalesce(sum(i.labour_centimes), 0)::bigint
      INTO res.labour_minutes, res.labour_centimes
      FROM app._run_minutes(v_company) i
      JOIN public.production_runs r ON r.company_id = v_company AND r.id = i.run_id
     WHERE r.project_id = p_project_id;

    SELECT * INTO ts FROM app._timesheet_labour(v_company, p_project_id);
    IF ts.minutes > 0 THEN
      res.labour_minutes := res.labour_minutes + ts.minutes;
      res.labour_centimes := res.labour_centimes + ts.centimes;
    END IF;

    -- 0730: each bill line and expense uses the cost basis in force at its own date/confirmation time,
    -- plus any open-project restatement adjustment recorded at the switch (nothing counted twice).
    SELECT coalesce(sum(x.amount), 0)::bigint INTO res.other_centimes
      FROM (
        SELECT CASE s.kind WHEN 'credit_note' THEN -1 ELSE 1 END
               * (coalesce(l.line_total_centimes, 0)
                  - CASE WHEN app._cost_basis_at_project_doc(v_company, l.id, s.decided_at, s.invoice_date) = 'ht'
                         THEN coalesce(l.vat_centimes, 0) ELSE 0 END) AS amount
          FROM public.supplier_invoice_lines l
          JOIN public.supplier_invoices s ON s.id = l.supplier_invoice_id
         WHERE l.company_id = v_company AND l.project_id = p_project_id AND l.item_id IS NULL
           AND s.status = 'confirmed' AND s.kind IN ('invoice', 'credit_note')
        UNION ALL
        SELECT e.total_centimes
               - CASE WHEN app._cost_basis_at_project_doc(v_company, e.id, e.decided_at, e.expense_date) = 'ht'
                      THEN e.vat_centimes ELSE 0 END
          FROM public.expenses e
         WHERE e.company_id = v_company AND e.project_id = p_project_id AND e.status = 'confirmed'
      ) x;
    res.other_centimes := res.other_centimes - coalesce((
      SELECT sum(a.other_vat_centimes)::bigint
        FROM public.cost_basis_switch_project_adjustments a
       WHERE a.company_id = v_company AND a.project_id = p_project_id
    ), 0);

    res.total_cost_centimes := res.materials_centimes + res.labour_centimes + res.other_centimes;
    v_base := res.sale_price_centimes - res.sale_vat_centimes;   -- NULL when no sale price
    res.gross_margin_centimes := v_base - res.total_cost_centimes;
    IF v_base > 0 THEN
      res.gross_margin_bp := round(res.gross_margin_centimes::numeric * 10000 / v_base)::integer;
    END IF;
    RETURN res;
  END
  $$;

-- Restated from 0404_project_rpc_site_visibility.sql:449.
CREATE OR REPLACE FUNCTION app.project_cost_lines(p_project_id uuid)
  RETURNS TABLE (source text, id uuid, doc_id uuid, doc_date date, label text, kind text, kind_set boolean, amount_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('costs.view');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id)
       OR NOT app.can_see_project(p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY
      SELECT x.source, x.id, x.doc_id, x.doc_date, x.label, x.kind, x.kind_set, x.amount
        FROM (
          SELECT 'supplier_invoice_line'::text AS source, l.id, s.id AS doc_id, s.invoice_date AS doc_date,
                 coalesce(nullif(btrim(l.description), ''), su.name, s.supplier_ref) AS label,
                 coalesce(l.cost_kind, 'other') AS kind, l.cost_kind IS NOT NULL AS kind_set,
                 (CASE s.kind WHEN 'credit_note' THEN -1 ELSE 1 END
                  * (coalesce(l.line_total_centimes, 0)
                     - CASE WHEN app._cost_basis_at_project_doc(v_company, l.id, s.decided_at, s.invoice_date) = 'ht'
                            THEN coalesce(l.vat_centimes, 0) ELSE 0 END))::bigint AS amount
            FROM public.supplier_invoice_lines l
            JOIN public.supplier_invoices s ON s.id = l.supplier_invoice_id
            LEFT JOIN public.suppliers su ON su.company_id = s.company_id AND su.id = s.supplier_id
           WHERE l.company_id = v_company AND l.project_id = p_project_id AND l.item_id IS NULL
             AND s.status = 'confirmed' AND s.kind IN ('invoice', 'credit_note')
          UNION ALL
          SELECT 'expense', e.id, e.id, e.expense_date, coalesce(cat.name, su.name),
                 coalesce(e.cost_kind, cat.cost_kind, 'other'), e.cost_kind IS NOT NULL,
                 (e.total_centimes
                  - CASE WHEN app._cost_basis_at_project_doc(v_company, e.id, e.decided_at, e.expense_date) = 'ht'
                         THEN e.vat_centimes ELSE 0 END)::bigint
            FROM public.expenses e
            LEFT JOIN public.expense_categories cat ON cat.company_id = e.company_id AND cat.id = e.category_id
            LEFT JOIN public.suppliers su ON su.company_id = e.company_id AND su.id = e.supplier_id
           WHERE e.company_id = v_company AND e.project_id = p_project_id AND e.status = 'confirmed'
          UNION ALL
          -- 0730 (Fable fix #7): materials part of the TTC -> HT switch adjustment (kind 'materials').
          SELECT 'cost_basis_switch'::text, a.id, a.switch_id, a.switched_on, 'Passage en hors taxe'::text,
                 'materials'::text, false, (-a.materials_vat_centimes)::bigint
            FROM public.cost_basis_switch_project_adjustments a
           WHERE a.company_id = v_company AND a.project_id = p_project_id
             AND a.materials_vat_centimes <> 0
          UNION ALL
          -- 0730 (Fable fix #7): non-stock / other part of the TTC -> HT switch adjustment (kind 'other').
          SELECT 'cost_basis_switch'::text, a.id, a.switch_id, a.switched_on, 'Passage en hors taxe'::text,
                 'other'::text, false, (-a.other_vat_centimes)::bigint
            FROM public.cost_basis_switch_project_adjustments a
           WHERE a.company_id = v_company AND a.project_id = p_project_id
             AND a.other_vat_centimes <> 0
        ) x
       ORDER BY x.doc_date NULLS LAST, x.source, x.id, x.kind;
  END
  $$;

-- Restated from 0404_project_rpc_site_visibility.sql:491.
-- Because project_cost_lines splits the switch adjustment into kind 'materials' and kind 'other',
-- summing the six "other" kinds directly matches project_actuals.other_centimes with no special case.
CREATE OR REPLACE FUNCTION app.project_other_by_kind(p_project_id uuid) RETURNS TABLE (kind text, amount_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('costs.view');
    IF NOT app.can_see_project(p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY
      WITH lines AS MATERIALIZED (SELECT * FROM app.project_cost_lines(p_project_id))
      SELECT k.kind, coalesce((SELECT sum(l.amount_centimes) FROM lines l WHERE l.kind = k.kind), 0)::bigint
        FROM unnest(ARRAY['subcontracting', 'equipment', 'transport', 'bank_fees', 'penalties', 'other']) WITH ORDINALITY AS k (kind, n)
       ORDER BY k.n;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Project cost-basis markers for projects.list / projects.get (Addendum C items 4 & 5)
-- ---------------------------------------------------------------------------------------------

-- Batched (one call per page): returns ('ttc_before_switch' | 'restated_at_switch' | NULL, switch_date) per project.
-- Readable by any member so projects.list / projects.get can show the marker without exposing cost amounts.
CREATE FUNCTION app.project_cost_basis_markers(p_project_ids uuid[])
  RETURNS TABLE (project_id uuid, marker text, switch_date date)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    s         public.cost_basis_switches;
  BEGIN
    PERFORM app.require_member();
    v_company := app.current_company_id();
    IF p_project_ids IS NULL OR cardinality(p_project_ids) = 0 THEN
      RETURN;
    END IF;
    SELECT * INTO s
      FROM public.cost_basis_switches x
     WHERE x.company_id = v_company
     ORDER BY x.switched_at DESC, x.id DESC
     LIMIT 1;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    RETURN QUERY
      SELECT p.id,
             CASE
               WHEN a.id IS NOT NULL THEN 'restated_at_switch'::text
               WHEN p.created_at < s.switched_at OR (p.created_at = s.switched_at AND p.id = ANY (s.tied_project_ids))
                 THEN 'ttc_before_switch'::text
               ELSE NULL::text
             END AS marker,
             CASE
               WHEN a.id IS NOT NULL
                 OR p.created_at < s.switched_at
                 OR (p.created_at = s.switched_at AND p.id = ANY (s.tied_project_ids))
                 THEN s.switched_on
               ELSE NULL::date
             END AS switch_date
        FROM public.projects p
        LEFT JOIN public.cost_basis_switch_project_adjustments a
          ON a.company_id = p.company_id AND a.switch_id = s.id AND a.project_id = p.id
       WHERE p.company_id = v_company
         AND p.id = ANY (p_project_ids);
  END
  $$;

ALTER FUNCTION app.project_cost_basis_markers(uuid[]) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.project_cost_basis_markers(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.project_cost_basis_markers(uuid[]) TO app_user;

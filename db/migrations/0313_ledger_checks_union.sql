-- 0313_ledger_checks_union.sql
-- Integration of Tasks 4, 5, 6 (and 7): the ONLY file that restates app.ledger_checks. Later tasks ship their own
-- app._ledger_checks_<area> function and the lead adds one UNION line here (edited in place while the range is unmerged).
--   core rows (balanced, unbalanced_entries) UNION ALL _ledger_checks_sales / _purchases / _treasury / _stock / _activation (Task 8: events_posted, opening_account) / _periods (Task 10: number_gaps, unnumbered_locked) / _vat (Task 13: vat_returns_entry, vat_withheld_account).
--   The area functions keep their grants to app_user (each one requires ledger.view itself and reads the caller's company);
--   tests read them directly.
-- Restated here (verdict-t6 I2 / I3, verdict-t5 L1 / L2):
--   _ledger_checks_sales      receivables: payment status AS OF the date, VAT withholdings (withheld <= D, cancelled <= D back)
--   _ledger_checks_purchases  payables: same as-of shape; new blocking row purchase_vat_docs
-- The 0302 allowed_prefixes (sales_* {71}, contract_penalties {6}, purchase item and discount keys {61},
-- purchase_no_item / expense_default {2,6}) are edited in 0302 itself: ledger_rule_defaults is immutable after 0302.

-- ---------------------------------------------------------------------------------------------
-- app.ledger_checks: core rows + every area
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.ledger_checks(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_dr      bigint;
    v_cr      bigint;
    v_bad     bigint;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT coalesce(sum(l.debit_centimes), 0), coalesce(sum(l.credit_centimes), 0) INTO v_dr, v_cr
      FROM public.ledger_lines l
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of);
    SELECT count(*) INTO v_bad
      FROM public.ledger_unbalanced u
      JOIN public.ledger_entries e ON e.company_id = u.company_id AND e.id = u.entry_id
     WHERE u.company_id = v_company AND (p_as_of IS NULL OR e.entry_date <= p_as_of);
    RETURN QUERY SELECT 'balanced'::text, 'Total des débits = total des crédits'::text, v_dr, v_cr, v_cr - v_dr, true;
    RETURN QUERY SELECT 'unbalanced_entries'::text, 'Écritures déséquilibrées'::text, 0::bigint, v_bad, v_bad, true;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_sales(p_as_of) a;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_purchases(p_as_of) a;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_treasury(p_as_of) a;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_stock(p_as_of) a;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_activation(p_as_of) a;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_periods(p_as_of) a;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_vat(p_as_of) a;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- Sales area (receivables restated)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._ledger_checks_sales(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_zero    uuid[] := app._ledger_zeroing_ids(app.current_company_id(), p_as_of);
    v_set     public.ledger_settings;
    v_start   date;
    v_exp     bigint;
    v_act     bigint;
    v_manual  bigint;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR NOT v_set.live THEN
      RETURN;
    END IF;
    v_start := coalesce(v_set.books_start, date '0001-01-01');

    -- Receivables: every customer partner account together (3421, 3423, 3425, 4421 ...).
    SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
      FROM public.ledger_lines l
      JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'customer'
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)));
    SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_manual
      FROM public.ledger_lines l
      JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin = 'manual'
      JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'customer'
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of);
    SELECT
      coalesce((SELECT sum(CASE WHEN i.kind = 'credit_note' THEN -i.ttc_centimes ELSE i.ttc_centimes END)
                  FROM public.invoices i
                 WHERE i.company_id = v_company AND i.status = 'posted' AND (p_as_of IS NULL OR i.invoice_date <= p_as_of)), 0)
      - coalesce((SELECT sum(h.amount_centimes)
                    FROM public.invoice_holdbacks h
                    JOIN public.invoices i ON i.company_id = h.company_id AND i.id = h.invoice_id
                   WHERE h.company_id = v_company AND h.kind IN ('penalite', 'autre') AND i.status = 'posted' AND i.kind = 'invoice'
                     AND (p_as_of IS NULL OR i.invoice_date <= p_as_of)), 0)
      -- Customer payments that have LEFT the customer accounts on p_as_of: status on that day = the last history row with
      -- on_day <= p_as_of (highest seq; no row = not counted). Counted when cleared, deposited, or recorded and not an LCN.
      -- Not counted: bounced, cancelled, and an LCN still recorded (it sits on 3425, a customer account, already in "actual";
      -- it has its own `notes` row). A cheque bounced next month therefore does not change an earlier month.
      - coalesce((SELECT sum(p.amount_centimes)
                    FROM public.payments p
                    JOIN LATERAL (SELECT h.status FROM public.payment_status_history h
                                   WHERE h.company_id = p.company_id AND h.payment_id = p.id AND (p_as_of IS NULL OR h.on_day <= p_as_of)
                                   ORDER BY h.seq DESC LIMIT 1) st ON true
                   WHERE p.company_id = v_company AND p.direction = 'in'
                     AND (st.status::text IN ('cleared', 'deposited') OR (st.status::text = 'recorded' AND p.method::text <> 'lcn'))), 0)
      -- VAT withheld at source: minus those withheld on or before p_as_of, plus back those cancelled on or before it
      -- (the mirror entry is dated cancelled_on).
      - coalesce((SELECT sum(w.amount_centimes) FROM public.ledger_vat_withholdings w
                   WHERE w.company_id = v_company AND (p_as_of IS NULL OR w.withheld_on <= p_as_of)), 0)
      + coalesce((SELECT sum(w.amount_centimes) FROM public.ledger_vat_withholdings w
                   WHERE w.company_id = v_company AND w.cancelled_on IS NOT NULL AND (p_as_of IS NULL OR w.cancelled_on <= p_as_of)), 0)
      + v_manual
      INTO v_exp;
    RETURN QUERY SELECT 'receivables'::text, 'Clients : écritures = factures, avoirs, règlements'::text, v_exp, v_act, v_act - v_exp, true;

    -- Sales HT per month (class 7 lines of invoice entries) and collected VAT per month and rate (VAT lines carry a base).
    RETURN QUERY
      WITH docs AS (
        SELECT to_char(i.invoice_date, 'YYYY-MM') AS m,
               sum(CASE WHEN i.kind = 'credit_note' THEN -i.ht_centimes ELSE i.ht_centimes END)::bigint AS v
          FROM public.invoices i
         WHERE i.company_id = v_company AND i.status = 'posted' AND i.kind IN ('invoice', 'credit_note')
           AND i.invoice_date >= v_start AND (p_as_of IS NULL OR i.invoice_date <= p_as_of)
         GROUP BY 1),
      booked AS (
        SELECT to_char(l.entry_date, 'YYYY-MM') AS m, sum(l.credit_centimes - l.debit_centimes)::bigint AS v
          FROM public.ledger_lines l
          JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin = 'auto' AND e.source_type = 'invoice'
          JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.code LIKE '7%'
         WHERE l.company_id = v_company AND l.entry_date >= v_start AND (p_as_of IS NULL OR l.entry_date <= p_as_of)
         GROUP BY 1)
      SELECT ('sales_ht:' || coalesce(d.m, b.m))::text, ('Ventes HT ' || coalesce(d.m, b.m))::text,
             coalesce(d.v, 0)::bigint, coalesce(b.v, 0)::bigint, (coalesce(b.v, 0) - coalesce(d.v, 0))::bigint, true
        FROM docs d FULL JOIN booked b ON b.m = d.m
       ORDER BY 1;
    RETURN QUERY
      WITH docs AS (
        SELECT to_char(i.invoice_date, 'YYYY-MM') AS m, x.vat_rate_bp AS r,
               sum(CASE WHEN i.kind = 'credit_note' THEN -x.vat_centimes ELSE x.vat_centimes END)::bigint AS v
          FROM public.invoices i
          JOIN public.invoice_lines x ON x.company_id = i.company_id AND x.invoice_id = i.id
         WHERE i.company_id = v_company AND i.status = 'posted' AND i.kind IN ('invoice', 'credit_note')
           AND i.invoice_date >= v_start AND (p_as_of IS NULL OR i.invoice_date <= p_as_of)
         GROUP BY 1, 2
        HAVING sum(x.vat_centimes) > 0),
      booked AS (
        SELECT to_char(l.entry_date, 'YYYY-MM') AS m, l.vat_rate_bp AS r, sum(l.credit_centimes - l.debit_centimes)::bigint AS v
          FROM public.ledger_lines l
          JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin = 'auto' AND e.source_type = 'invoice'
         WHERE l.company_id = v_company AND l.vat_base_centimes IS NOT NULL AND l.entry_date >= v_start
           AND (p_as_of IS NULL OR l.entry_date <= p_as_of)
         GROUP BY 1, 2)
      SELECT ('vat_collected:' || coalesce(d.m, b.m) || ':' || coalesce(d.r, b.r)::text)::text,
             ('TVA facturée ' || coalesce(d.m, b.m) || ' taux ' || coalesce(d.r, b.r)::text)::text,
             coalesce(d.v, 0)::bigint, coalesce(b.v, 0)::bigint, (coalesce(b.v, 0) - coalesce(d.v, 0))::bigint, true
        FROM docs d FULL JOIN booked b ON b.m = d.m AND b.r = d.r
       ORDER BY 1;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- Purchases area (payables restated, purchase_vat_docs added)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._ledger_checks_purchases(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_zero    uuid[] := app._ledger_zeroing_ids(app.current_company_id(), p_as_of);
    v_set     public.ledger_settings;
    v_start   date;
    v_ht      boolean;
    v_exp     bigint;
    v_act     bigint;
    v_manual  bigint;
    v_accrual bigint;
    v_n       bigint;
    v_missing bigint := 0;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR NOT v_set.live THEN
      RETURN;
    END IF;
    v_start := coalesce(v_set.books_start, date '0001-01-01');
    SELECT c.cost_basis = 'ht' INTO v_ht FROM public.companies c WHERE c.id = v_company;

    -- Payables.
    SELECT coalesce(sum(l.credit_centimes - l.debit_centimes), 0) INTO v_act
      FROM public.ledger_lines l
      JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'supplier'
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)));
    SELECT coalesce(sum(l.credit_centimes - l.debit_centimes) FILTER (WHERE e.origin = 'manual'), 0),
           coalesce(sum(l.credit_centimes - l.debit_centimes) FILTER (WHERE e.origin = 'accrual'), 0)
      INTO v_manual, v_accrual
      FROM public.ledger_lines l
      JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin IN ('manual', 'accrual')
      JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'supplier'
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of);
    SELECT
      coalesce((SELECT sum(CASE WHEN s.kind = 'credit_note' THEN -s.total_centimes ELSE s.total_centimes END)
                  FROM public.supplier_invoices s
                 WHERE s.company_id = v_company AND s.status = 'confirmed' AND (p_as_of IS NULL OR s.invoice_date <= p_as_of)), 0)
      -- Supplier payments by their status on p_as_of (last history row with on_day <= p_as_of, highest seq; no row = not
      -- counted). Counted when cleared, or a cheque recorded / deposited (the money left 441x for 51419 / the bank). Not
      -- counted: bounced, cancelled, and an LCN recorded / deposited (it sits on supplier_notes 4415, a SUPPLIER partner
      -- account (prefix 441), so it is still in "actual"; keep this in step with the account class of that key).
      - coalesce((SELECT sum(p.amount_centimes)
                    FROM public.payments p
                    JOIN LATERAL (SELECT h.status FROM public.payment_status_history h
                                   WHERE h.company_id = p.company_id AND h.payment_id = p.id AND (p_as_of IS NULL OR h.on_day <= p_as_of)
                                   ORDER BY h.seq DESC LIMIT 1) st ON true
                   WHERE p.company_id = v_company AND p.direction = 'out'
                     AND (st.status::text = 'cleared' OR (p.method::text = 'cheque' AND st.status::text IN ('recorded', 'deposited')))), 0)
      + v_manual + v_accrual
      INTO v_exp;
    RETURN QUERY SELECT 'payables'::text, 'Fournisseurs : écritures = factures, avoirs, règlements'::text, v_exp, v_act, v_act - v_exp, true;

    -- Deductible VAT of bills and expenses.
    SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
      FROM public.ledger_lines l
      JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin = 'auto'
                                  AND e.source_type IN ('supplier_invoice', 'expense')
     WHERE l.company_id = v_company
       AND l.account_id IN (SELECT r.account_id FROM public.ledger_account_rules r
                             WHERE r.company_id = v_company AND r.key IN ('vat_deductible', 'vat_deductible_assets'))
       AND e.doc_date >= v_start AND (p_as_of IS NULL OR e.doc_date <= p_as_of);
    -- Expected = what is booked + the deductible VAT of documents whose event was never handled (no source-event row):
    -- a rule, a supplier's IF or a setting changed after posting never makes this row differ, a missing entry does.
    v_exp := v_act;
    IF v_ht THEN
      SELECT coalesce(sum(CASE WHEN s.kind = 'credit_note' THEN -x.vat_centimes ELSE x.vat_centimes END), 0) INTO v_missing
        FROM public.supplier_invoices s
        JOIN public.supplier_invoice_lines x ON x.company_id = s.company_id AND x.supplier_invoice_id = s.id
        CROSS JOIN LATERAL app._ledger_bill_line_rule(x.id) g
       WHERE s.company_id = v_company AND s.status = 'confirmed' AND s.kind IN ('invoice', 'credit_note')
         AND s.invoice_date >= v_start AND (p_as_of IS NULL OR s.invoice_date <= p_as_of)
         AND g.deductible
         AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                          WHERE ev.company_id = s.company_id AND ev.source_type = 'supplier_invoice' AND ev.source_id = s.id AND ev.source_event = 'confirm');
      v_missing := v_missing
        + coalesce((SELECT sum(x.vat_centimes)
                      FROM public.expenses x CROSS JOIN LATERAL app._ledger_expense_rule(x.id) g
                     WHERE x.company_id = v_company AND x.status::text IN ('confirmed', 'cancelled') AND g.deductible
                       AND x.expense_date >= v_start AND (p_as_of IS NULL OR x.expense_date <= p_as_of)
                       AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                                        WHERE ev.company_id = x.company_id AND ev.source_type = 'expense' AND ev.source_id = x.id AND ev.source_event = 'confirm')), 0)
        - coalesce((SELECT sum(x.vat_centimes)
                      FROM public.expenses x CROSS JOIN LATERAL app._ledger_expense_rule(x.id) g
                     WHERE x.company_id = v_company AND x.status::text = 'cancelled' AND g.deductible
                       AND x.expense_date >= v_start
                       AND app._casablanca_day(x.cancelled_at) >= v_start
                       AND (p_as_of IS NULL OR app._casablanca_day(x.cancelled_at) <= p_as_of)
                       AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                                        WHERE ev.company_id = x.company_id AND ev.source_type = 'expense' AND ev.source_id = x.id AND ev.source_event = 'cancel')), 0);
      v_exp := v_exp + v_missing;
    END IF;
    RETURN QUERY SELECT 'purchase_vat'::text, 'TVA récupérable : écritures = factures et dépenses'::text, v_exp, v_act, v_act - v_exp, true;

    -- Blocking, needs no rule: the VAT of every bill / expense entry is bounded by the document itself (V = sum of debit - credit
    -- of the lines that carry a VAT base). Catches VAT booked for more than the document, a wrong sign, VAT on a bill that
    -- should carry none. Under-booking (deductible VAT left in the charge) stays invisible by design.
    --   bill invoice: 0 <= V <= vat;  credit note: -vat <= V <= 0;  opening: V = 0;
    --   expense confirm: V in (0, vat);  expense cancel: V = -(V of the confirm entry).
    SELECT count(*) INTO v_n
      FROM (SELECT en.id, en.source_type, en.source_id, en.source_event,
                   coalesce((SELECT sum(l.debit_centimes - l.credit_centimes) FROM public.ledger_lines l
                              WHERE l.company_id = en.company_id AND l.entry_id = en.id AND l.vat_base_centimes IS NOT NULL), 0) AS v
              FROM public.ledger_entries en
             WHERE en.company_id = v_company AND en.source_type IN ('supplier_invoice', 'expense') AND en.source_event IN ('confirm', 'cancel')
               AND (p_as_of IS NULL OR en.entry_date <= p_as_of)) q
      LEFT JOIN public.supplier_invoices s ON q.source_type = 'supplier_invoice' AND s.company_id = v_company AND s.id = q.source_id
      LEFT JOIN public.expenses x ON q.source_type = 'expense' AND x.company_id = v_company AND x.id = q.source_id
      LEFT JOIN LATERAL (SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) AS v, count(DISTINCT c.id) AS n
                           FROM public.ledger_entries c
                           JOIN public.ledger_lines l ON l.company_id = c.company_id AND l.entry_id = c.id AND l.vat_base_centimes IS NOT NULL
                          WHERE c.company_id = v_company AND c.source_type = 'expense' AND c.source_id = q.source_id AND c.source_event = 'confirm'
                            AND q.source_type = 'expense' AND q.source_event = 'cancel') cv ON true
     WHERE CASE
             WHEN q.source_type = 'supplier_invoice' THEN
               CASE s.kind::text
                 WHEN 'invoice'     THEN NOT (q.v >= 0 AND q.v <= s.vat_centimes)
                 WHEN 'credit_note' THEN NOT (q.v <= 0 AND q.v >= -s.vat_centimes)
                 WHEN 'opening'     THEN q.v <> 0
                 ELSE false
               END
             WHEN q.source_event = 'confirm' THEN q.v NOT IN (0, x.vat_centimes)
             -- Task 8: the confirm was carried in at activation (source row before_start, no entry): the cancel reverses the
             -- deductible VAT of the document, so 0 >= V >= -vat, like a bill credit note.
             WHEN cv.n = 0 AND EXISTS (SELECT 1 FROM public.ledger_source_events ev
                                        WHERE ev.company_id = v_company AND ev.source_type = 'expense' AND ev.source_id = q.source_id
                                          AND ev.source_event = 'confirm' AND ev.reason = 'before_start')
               THEN NOT (q.v <= 0 AND q.v >= -x.vat_centimes)
             ELSE q.v <> -cv.v
           END;
    RETURN QUERY SELECT 'purchase_vat_docs'::text, 'TVA récupérable : écritures bornées par les documents'::text, 0::bigint, v_n, v_n, true;

    -- Information: expenses booked on the default account because their category is not mapped yet.
    SELECT count(*) INTO v_n
      FROM public.expenses x
     WHERE x.company_id = v_company AND x.status::text = 'confirmed' AND x.expense_date >= v_start
       AND (p_as_of IS NULL OR x.expense_date <= p_as_of)
       AND NOT EXISTS (SELECT 1 FROM public.ledger_account_rules r
                        WHERE r.company_id = x.company_id AND r.key = 'expense_default'
                          AND r.scope_type = 'expense_category' AND r.scope_id = x.category_id);
    RETURN QUERY SELECT 'expenses_on_default_account'::text, 'Dépenses sur le compte par défaut (catégorie non reliée)'::text, v_n, v_n, 0::bigint, false;
  END
  $$;

-- Owners and grants (CREATE OR REPLACE keeps them; stated again so this file is complete)
ALTER FUNCTION app.ledger_checks(date) OWNER TO app_owner;
ALTER FUNCTION app._ledger_checks_sales(date) OWNER TO app_owner;
ALTER FUNCTION app._ledger_checks_purchases(date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.ledger_checks(date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_checks_sales(date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_checks_purchases(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ledger_checks(date) TO app_user;
GRANT EXECUTE ON FUNCTION app._ledger_checks_sales(date) TO app_user;
GRANT EXECUTE ON FUNCTION app._ledger_checks_purchases(date) TO app_user;

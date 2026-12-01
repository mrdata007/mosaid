-- AI channels never see payroll ledger entries (lead decision 2026-11-30: pay data never reaches any AI model).
--
-- C6 (0959-0961) posts ONE aggregated OD per pay run (source pay_run). In a one-employee company that entry is the
-- person's pay, and the ledger reads (lists, balances, checks) showed it to any caller holding ledger.view. The payroll
-- wall (app._payroll_ai_channel, 0950: app.ai_channel = '1' or a connector device) now covers the ledger too.
--
-- ONE rule, one function: app._ledger_ai_hidden_entries(company) -> the ids of the entries an AI caller never sees
-- ('{}' for a person: humans see everything as before, at the cost of one call that answers at once; '{}' too for any
-- company but the caller's own, so no caller learns another company's entry ids). Hidden, whole:
--   (a) every entry whose source is a pay run (source_type 'pay_run': the posting and its reversal);
--   (b) every entry that reverses such an entry (any other reversal path, now or later);
--   (c) the year-close entries that carry a line on a payroll account: origin 'closing' / 'carry_forward', every
--       entry of source year_close (the next year's a-nouveaux opening has origin 'opening'), and their reopen
--       mirrors: the closing line of 61711 is the year's gross pay, the a-nouveaux line of 4432 the net pay still due.
--       Payroll accounts = the accounts of the payroll_* rules now, and every account a pay-run entry ever used (a rule
--       moved later still hides the old account's closing line).
-- Whole entries, never single lines: each hidden entry is balanced, so every balance an AI caller reads stays
-- internally consistent (debits = credits, bilan = CPC result) and no total can be subtracted to find the pay.
-- Hiding a closing entry changes nothing else: the reports already compute the result of a year without a closing
-- entry (RNC row / bilan line), and the a-nouveaux pair is left out of every balance (0310).
--
-- Applied in:
--   * the row policies of ledger_entries and ledger_lines (direct reads by app_user, and the view ledger_unbalanced,
--     security_invoker): ALTER POLICY, + the AI term;
--   * app._ledger_rep_lines (every report: trial balance, grand livre, livre des tiers, bilan, CPC), restated from
--     0310_ledger_reports.sql:169;
--   * app.ledger_entries_list, restated from 0310_ledger_reports.sql:337;
--   * app.ledger_entry, restated from 0319_ledger_cash_differences.sql:637 (a hidden entry answers not_found);
--   * app._ledger_checks_payroll, restated from 0961_payroll_post_reads_checks.sql:100 (no row for an AI caller);
--   * app.ledger_checks, restated from 0961_payroll_post_reads_checks.sql:135 (balanced and unbalanced_entries
--     without the hidden entries: otherwise total debits minus the trial balance would give the pay back).
-- Not changed (read, no pay figure for an AI caller): ledger_periods (entry counts), ledger_close_checklist (67
-- accounts, production runs, stock), ledger_checks_by_partner and the other check rows (partner, bank, stock, VAT
-- and 8900 accounts: no payroll line), the VAT return (VAT accounts and documents), ledger_source_events (ids, no
-- amount). api/test/ai-ledger-payroll-scan.test.ts walks every AI-reachable op and every ledger read op down to the
-- functions that read ledger_lines / ledger_entries and fails on one that does not apply this rule (or is not listed
-- there with its reason).

-- ---------------------------------------------------------------------------------------------
-- 1. The rule
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app._ledger_ai_hidden_entries(p_company uuid) RETURNS uuid[]
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    -- Only the caller's own company: the argument is checked, never trusted (a definer function granted to app_user).
    c uuid := app.current_company_id();
  BEGIN
    IF NOT app._payroll_ai_channel() OR c IS NULL OR p_company IS DISTINCT FROM c THEN
      RETURN '{}'::uuid[];
    END IF;
    RETURN coalesce((
      SELECT array_agg(DISTINCT h.id)
        FROM (
          SELECT e.id FROM public.ledger_entries e
           WHERE e.company_id = c AND e.source_type = 'pay_run'
          UNION ALL
          SELECT r.id FROM public.ledger_entries o
            JOIN public.ledger_entries r ON r.company_id = o.company_id AND r.reverses_id = o.id
           WHERE o.company_id = c AND o.source_type = 'pay_run'
          UNION ALL
          SELECT e.id FROM public.ledger_entries e
            LEFT JOIN public.ledger_entries o ON o.company_id = e.company_id AND o.id = e.reverses_id
           WHERE e.company_id = c
             AND (e.origin IN ('closing', 'carry_forward') OR e.source_type = 'year_close' OR o.source_type = 'year_close')
             AND EXISTS (SELECT 1 FROM public.ledger_lines l
                          WHERE l.company_id = e.company_id AND l.entry_id = e.id
                            AND l.account_id IN (SELECT k.account_id FROM public.ledger_account_rules k
                                                  WHERE k.company_id = c AND k.key LIKE 'payroll\_%'
                                                 UNION
                                                 SELECT pl.account_id FROM public.ledger_entries pe
                                                   JOIN public.ledger_lines pl ON pl.company_id = pe.company_id AND pl.entry_id = pe.id
                                                  WHERE pe.company_id = c AND pe.source_type = 'pay_run'))
        ) h), '{}'::uuid[]);
  END
  $$;
ALTER FUNCTION app._ledger_ai_hidden_entries(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_ai_hidden_entries(uuid) FROM PUBLIC;
-- app_user runs it inside the two row policies below (a policy runs with the reader's rights).
GRANT EXECUTE ON FUNCTION app._ledger_ai_hidden_entries(uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Direct reads (row policies of 0300_ledger_core.sql:365 / :367, + the AI term)
-- ---------------------------------------------------------------------------------------------
ALTER POLICY ledger_entries_select ON public.ledger_entries
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view'))
         AND id <> ALL ((SELECT app._ledger_ai_hidden_entries((SELECT app.current_company_id())))::uuid[]));
ALTER POLICY ledger_lines_select ON public.ledger_lines
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view'))
         AND entry_id <> ALL ((SELECT app._ledger_ai_hidden_entries((SELECT app.current_company_id())))::uuid[]));

-- ---------------------------------------------------------------------------------------------
-- 3. Every report line (restated from 0310_ledger_reports.sql:169; one change: + the AI term)
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app._ledger_rep_lines(p_company uuid)
  RETURNS TABLE (entry_id uuid, line_id uuid, line_no integer, seq bigint, entry_date date, journal text, origin text,
                 number integer, account_id uuid, code text, partner_kind text, customer_id uuid, supplier_id uuid,
                 debit bigint, credit bigint, label text, pair boolean)
  LANGUAGE sql STABLE
  AS $$
    SELECT l.entry_id, l.id, l.line_no, e.seq, l.entry_date, j.code, e.origin, e.number, l.account_id, a.code, a.partner_kind,
           l.customer_id, l.supplier_id, l.debit_centimes, l.credit_centimes, l.label,
           app._ledger_is_pair(l.company_id, e.origin, j.code, e.entry_date)
      FROM public.ledger_lines l
      JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
      JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
      JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
     WHERE l.company_id = p_company
       AND l.entry_id <> ALL ((SELECT app._ledger_ai_hidden_entries(p_company))::uuid[])
  $$;
ALTER FUNCTION app._ledger_rep_lines(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ledger_rep_lines(uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 4. Journal listing (restated from 0310_ledger_reports.sql:337; one change: + the AI term)
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.ledger_entries_list(p_journal text, p_from date, p_to date, p_after text DEFAULT NULL, p_limit integer DEFAULT 200)
  RETURNS TABLE (row_cursor text, entry_id uuid, seq bigint, journal text, number integer, fiscal_year_start date,
                 entry_date date, doc_date date, origin text, label text, total_centimes bigint, source_type text,
                 source_id uuid, source_event text, reverses_id uuid, crossed_year boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_limit   integer := coalesce(p_limit, 200);
    v_jid     uuid;
    v_hidden  uuid[];
  BEGIN
    PERFORM app.require_permission('ledger.view');
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to OR v_limit NOT BETWEEN 1 AND 1000
       OR (p_after IS NOT NULL AND p_after !~ '^[0-9]\|[0-9]{4}-[0-9]{2}-[0-9]{2}\|[0-9]{9}\|[0-9]{4}-[0-9]{2}-[0-9]{2}\|[0-9]{19}$') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_journal IS NOT NULL THEN
      SELECT j.id INTO v_jid FROM public.ledger_journals j WHERE j.company_id = v_company AND j.code = p_journal;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    v_hidden := app._ledger_ai_hidden_entries(v_company);
    RETURN QUERY
    WITH k AS (
      SELECT e.id AS eid, e.seq AS eseq, j.code AS jcode, e.number AS enumber, y.start_date AS ystart,
             e.entry_date AS edate, e.doc_date AS ddate, e.origin AS eorigin, e.label AS elabel, e.total_centimes AS etotal,
             e.source_type AS stype, e.source_id AS sid, e.source_event AS sevent, e.reverses_id AS erev, e.crossed_year AS ecross,
             array_position(ARRAY['VT', 'AC', 'BQ', 'CS', 'ST', 'OD', 'AN'], j.code)::text || '|'
               || coalesce(to_char(y.start_date, 'YYYY-MM-DD'), '9999-12-31') || '|'
               || lpad(coalesce(e.number, 999999999)::text, 9, '0') || '|'
               || to_char(e.entry_date, 'YYYY-MM-DD') || '|' || lpad(e.seq::text, 19, '0') AS key
        FROM public.ledger_entries e
        JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
        LEFT JOIN public.fiscal_years y ON y.company_id = e.company_id AND y.id = e.fiscal_year_id
       WHERE e.company_id = v_company AND e.entry_date BETWEEN p_from AND p_to
         AND (v_jid IS NULL OR e.journal_id = v_jid)
         AND e.id <> ALL (v_hidden)
    )
    SELECT k.key, k.eid, k.eseq, k.jcode, k.enumber, k.ystart, k.edate, k.ddate, k.eorigin, k.elabel, k.etotal, k.stype,
           k.sid, k.sevent, k.erev, k.ecross
      FROM k
     WHERE p_after IS NULL OR k.key COLLATE "C" > p_after COLLATE "C"
     ORDER BY k.key COLLATE "C"
     LIMIT v_limit;
  END
  $$;
ALTER FUNCTION app.ledger_entries_list(text, date, date, text, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.ledger_entries_list(text, date, date, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ledger_entries_list(text, date, date, text, integer) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 5. One entry (restated from 0319_ledger_cash_differences.sql:637; one change: a hidden entry is not_found)
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.ledger_entry(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_out     jsonb;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    IF p_id = ANY (app._ledger_ai_hidden_entries(v_company)) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT jsonb_build_object(
             'id', e.id, 'seq', e.seq, 'journal', j.code, 'number', e.number, 'fiscal_year_start', y.start_date,
             'entry_date', e.entry_date, 'doc_date', e.doc_date, 'origin', e.origin, 'label', e.label,
             'total_centimes', e.total_centimes, 'source_type', e.source_type, 'source_id', e.source_id,
             'source_event', e.source_event, 'reverses_id', e.reverses_id, 'crossed_year', e.crossed_year,
             'created_at', e.created_at, 'cash_count_id', link.count_id,
             'lines', coalesce((
               SELECT jsonb_agg(jsonb_build_object(
                        'line_no', l.line_no, 'account_id', l.account_id, 'account_code', a.code, 'account_name', a.name,
                        'debit_centimes', l.debit_centimes, 'credit_centimes', l.credit_centimes, 'label', l.label,
                        'customer_id', l.customer_id, 'supplier_id', l.supplier_id, 'project_id', l.project_id,
                        'cash_register_id', l.cash_register_id, 'vat_rate_bp', l.vat_rate_bp,
                        'vat_base_centimes', l.vat_base_centimes) ORDER BY l.line_no)
                 FROM public.ledger_lines l
                 JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
                WHERE l.company_id = e.company_id AND l.entry_id = e.id), '[]'::jsonb))
      INTO v_out
      FROM public.ledger_entries e
      JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
      LEFT JOIN public.fiscal_years y ON y.company_id = e.company_id AND y.id = e.fiscal_year_id
      LEFT JOIN app.ledger_cash_count_explanations link ON link.company_id = e.company_id AND link.entry_id = coalesce(e.reverses_id, e.id)
     WHERE e.company_id = v_company AND e.id = p_id;
    IF v_out IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN v_out;
  END
  $$;
ALTER FUNCTION app.ledger_entry(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.ledger_entry(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ledger_entry(uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 6. Check rows (restated from 0961_payroll_post_reads_checks.sql:100 and :135)
-- ---------------------------------------------------------------------------------------------
-- One change: an AI caller gets no payroll row (the balance of 4432 against the net pay of the runs).
CREATE OR REPLACE FUNCTION app._ledger_checks_payroll(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_zero    uuid[] := app._ledger_zeroing_ids(app.current_company_id(), p_as_of);
    v_set     public.ledger_settings;
    v_exp     bigint;
    v_act     bigint;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    IF app._payroll_ai_channel() THEN
      RETURN;
    END IF;
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR NOT v_set.live OR NOT EXISTS (SELECT 1 FROM public.ledger_pay_run_events e WHERE e.company_id = v_company) THEN
      RETURN;
    END IF;
    SELECT coalesce(sum(coalesce((x ->> 'credit')::bigint, 0) - coalesce((x ->> 'debit')::bigint, 0)), 0) INTO v_exp
      FROM public.ledger_pay_run_events e
      CROSS JOIN LATERAL jsonb_array_elements(e.lines) x
     WHERE e.company_id = v_company AND x ->> 'key' = 'payroll_net'
       AND e.event_date >= coalesce(v_set.books_start, date '0001-01-01') AND (p_as_of IS NULL OR e.event_date <= p_as_of);
    SELECT coalesce(sum(l.credit_centimes - l.debit_centimes), 0) INTO v_act
      FROM public.ledger_lines l
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)))
       AND l.account_id IN (SELECT r.account_id FROM public.ledger_account_rules r WHERE r.company_id = v_company AND r.key = 'payroll_net');
    RETURN QUERY SELECT 'payroll_net_due'::text, 'Rémunérations dues : solde = paie validée non payée'::text, v_exp, v_act, v_act - v_exp, false;
  END
  $$;
ALTER FUNCTION app._ledger_checks_payroll(date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ledger_checks_payroll(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._ledger_checks_payroll(date) TO app_user;

-- One change: the two core rows leave the hidden entries out for an AI caller (whole balanced entries: still balanced).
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
    v_hidden  uuid[];
  BEGIN
    PERFORM app.require_permission('ledger.view');
    v_hidden := app._ledger_ai_hidden_entries(v_company);
    SELECT coalesce(sum(l.debit_centimes), 0), coalesce(sum(l.credit_centimes), 0) INTO v_dr, v_cr
      FROM public.ledger_lines l
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of) AND l.entry_id <> ALL (v_hidden);
    SELECT count(*) INTO v_bad
      FROM public.ledger_unbalanced u
      JOIN public.ledger_entries e ON e.company_id = u.company_id AND e.id = u.entry_id
     WHERE u.company_id = v_company AND (p_as_of IS NULL OR e.entry_date <= p_as_of) AND u.entry_id <> ALL (v_hidden);
    RETURN QUERY SELECT 'balanced'::text, 'Total des débits = total des crédits'::text, v_dr, v_cr, v_cr - v_dr, true;
    RETURN QUERY SELECT 'unbalanced_entries'::text, 'Écritures déséquilibrées'::text, 0::bigint, v_bad, v_bad, true;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_sales(p_as_of) a;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_purchases(p_as_of) a;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_treasury(p_as_of) a;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_stock(p_as_of) a;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_activation(p_as_of) a;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_periods(p_as_of) a;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_vat(p_as_of) a;
    RETURN QUERY SELECT a.code, a.label, a.expected_centimes, a.actual_centimes, a.diff_centimes, a.blocking FROM app._ledger_checks_payroll(p_as_of) a;
  END
  $$;
ALTER FUNCTION app.ledger_checks(date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.ledger_checks(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ledger_checks(date) TO app_user;

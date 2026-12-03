-- W4-5: Reports, journal listing ordering, and treasury checks for per-bank-account ledger sub-accounts and journals.

-- ---------------------------------------------------------------------------------------------
-- 1. Journal listing (restated from 0971_ledger_ai_payroll_wall.sql:118)
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.ledger_entries_list(
  p_journal text, p_from date, p_to date, p_after text DEFAULT NULL, p_limit integer DEFAULT 200
)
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
             (CASE WHEN j.code LIKE 'BQ%' THEN 3
                   ELSE array_position(ARRAY['VT', 'AC', 'BQ', 'CS', 'ST', 'OD', 'AN'], j.code) END)::text || '|'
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

-- ---------------------------------------------------------------------------------------------
-- 2. AI wall (restated from 1035_payroll_c8_shared_hooks.sql:345) & Treasury checks (1035:393)
-- ---------------------------------------------------------------------------------------------
-- Restated from 1035_payroll_c8_shared_hooks.sql:345: widens bank/cash exclusion to include 5141x
-- bank sub-accounts (excluding reserved 51419) so settlement credits on 5141x never hide normal
-- year-close / carry-forward entries from AI.
CREATE OR REPLACE FUNCTION app._ledger_ai_hidden_entries(p_company uuid) RETURNS uuid[]
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
  BEGIN
    IF NOT app._payroll_ai_channel() OR c IS NULL OR p_company IS DISTINCT FROM c THEN
      RETURN '{}'::uuid[];
    END IF;
    RETURN coalesce((
      SELECT array_agg(DISTINCT h.id)
        FROM (
          SELECT e.id FROM public.ledger_entries e
           WHERE e.company_id = c AND e.source_type IN ('pay_run', 'occasional_payment')
          UNION ALL
          SELECT r.id FROM public.ledger_entries o
            JOIN public.ledger_entries r ON r.company_id = o.company_id AND r.reverses_id = o.id
           WHERE o.company_id = c AND o.source_type IN ('pay_run', 'occasional_payment')
          UNION ALL
          SELECT e.id FROM public.ledger_entries e
            LEFT JOIN public.ledger_entries o ON o.company_id = e.company_id AND o.id = e.reverses_id
           WHERE e.company_id = c
             AND (e.origin IN ('closing', 'carry_forward') OR e.source_type = 'year_close' OR o.source_type = 'year_close')
             AND EXISTS (SELECT 1 FROM public.ledger_lines l
                          WHERE l.company_id = e.company_id AND l.entry_id = e.id
                            AND l.account_id IN (SELECT k.account_id FROM public.ledger_account_rules k
                                                  WHERE k.company_id = c AND (k.key LIKE 'payroll\_%' OR k.key = 'occasional_pay')
                                                 UNION
                                                 SELECT pl.account_id FROM public.ledger_entries pe
                                                   JOIN public.ledger_lines pl ON pl.company_id = pe.company_id AND pl.entry_id = pe.id
                                                  WHERE pe.company_id = c AND pe.source_type = 'pay_run'
                                                    AND pl.account_id NOT IN (
                                                      SELECT b.account_id FROM public.ledger_account_rules b
                                                       WHERE b.company_id = c AND b.key IN ('bank', 'cash')
                                                      UNION
                                                      SELECT a.id FROM public.ledger_accounts a
                                                       WHERE a.company_id = c AND a.code LIKE '5141%' AND a.code <> '51419'
                                                    )
                                                 UNION
                                                 SELECT pl.account_id FROM public.ledger_entries pe
                                                   JOIN public.ledger_lines pl ON pl.company_id = pe.company_id AND pl.entry_id = pe.id
                                                  WHERE pe.company_id = c AND pe.source_type = 'occasional_payment'
                                                    AND pl.account_id NOT IN (
                                                      SELECT b.account_id FROM public.ledger_account_rules b
                                                       WHERE b.company_id = c AND b.key = 'bank'
                                                      UNION
                                                      SELECT a.id FROM public.ledger_accounts a
                                                       WHERE a.company_id = c AND a.code LIKE '5141%' AND a.code <> '51419'
                                                    )))
        ) h), '{}'::uuid[]);
  END
  $$;

-- Restated from 1035_payroll_c8_shared_hooks.sql:393 (+ per-bank 5141x typed balance checks; preserves
-- 1035 AI suppression wall across both per-bank bank_vs_typed:<id> and total bank_vs_typed).
CREATE OR REPLACE FUNCTION app._ledger_checks_treasury(p_as_of date DEFAULT NULL)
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
    v_cutoff  date := coalesce(p_as_of, app.today());
    v_exp     bigint;
    v_act     bigint;
    v_multi   boolean;
    v_g_as_of date;
    v_g_amt   bigint;
    v_hide_ai boolean;
    r         record;
    b         record;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR NOT v_set.live THEN
      RETURN;
    END IF;
    v_start := coalesce(v_set.books_start, date '0001-01-01');

    -- Cash boxes.
    FOR r IN SELECT x.id, x.name FROM public.cash_registers x WHERE x.company_id = v_company ORDER BY x.created_at, x.id LOOP
      SELECT coalesce(sum(m.amount_centimes), 0) INTO v_exp
        FROM public.cash_movements m
       WHERE m.company_id = v_company AND m.register_id = r.id AND (p_as_of IS NULL OR greatest(m.occurred_on, v_start) <= p_as_of);
      SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
        FROM public.ledger_lines l
       WHERE l.company_id = v_company AND l.cash_register_id = r.id AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)));
      RETURN QUERY SELECT ('cash:' || r.id::text)::text, ('Caisse ' || r.name || ' : écritures = mouvements')::text, v_exp, v_act, v_act - v_exp, true;
    END LOOP;

    -- Instruments: (code, label, rule key, direction, method, statuses, sign of the balance).
    FOR b IN
      SELECT * FROM (VALUES
        ('cheques_in_hand',   'Chèques en portefeuille',        'cheques_in_hand', 'in',  'cheque', ARRAY['recorded']::text[],               1),
        ('cheques_deposited', 'Chèques à l''encaissement',      'cheques_deposited', 'in', 'cheque', ARRAY['deposited']::text[],             1),
        ('notes',             'Effets à recevoir en portefeuille', 'customer_notes', 'in', 'lcn',   ARRAY['recorded']::text[],               1),
        ('notes_deposited',   'Effets à l''encaissement',       'notes_deposited', 'in',  'lcn',    ARRAY['deposited']::text[],              1),
        ('cheques_issued',    'Chèques émis non débités',       'cheques_issued',  'out', 'cheque', ARRAY['recorded', 'deposited']::text[], -1),
        ('notes_issued',      'Effets à payer',                 'supplier_notes',  'out', 'lcn',    ARRAY['recorded', 'deposited']::text[], -1)
      ) AS q (code, label, key, direction, method, statuses, sign)
    LOOP
      IF b.key = 'cheques_issued' AND EXISTS (
           SELECT 1 FROM public.ledger_account_rules x
             JOIN public.ledger_account_rules y ON y.company_id = x.company_id AND y.account_id = x.account_id AND y.key = 'bank'
            WHERE x.company_id = v_company AND x.key = 'cheques_issued') THEN
        CONTINUE;
      END IF;
      SELECT coalesce(sum(p.amount_centimes), 0) INTO v_exp
        FROM (SELECT DISTINCT ON (hh.payment_id) hh.payment_id, hh.status
                FROM public.payment_status_history hh
               WHERE hh.company_id = v_company AND (p_as_of IS NULL OR hh.on_day <= p_as_of)
               ORDER BY hh.payment_id, hh.seq DESC) lst
        JOIN public.payments p ON p.company_id = v_company AND p.id = lst.payment_id
       WHERE p.direction = b.direction AND p.method::text = b.method AND lst.status::text = ANY (b.statuses);
      SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) * b.sign INTO v_act
        FROM public.ledger_lines l
       WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)))
         AND l.account_id IN (SELECT x.account_id FROM public.ledger_account_rules x WHERE x.company_id = v_company AND x.key = b.key);
      RETURN QUERY SELECT b.code::text, b.label::text, v_exp, v_act, v_act - v_exp, true;
    END LOOP;

    v_hide_ai := app._payroll_ai_channel()
      AND (EXISTS (SELECT 1 FROM public.ledger_occasional_payment_events oe WHERE oe.company_id = v_company)
           OR EXISTS (SELECT 1 FROM public.ledger_payroll_settlement_events se WHERE se.company_id = v_company));

    IF NOT v_hide_ai THEN
      -- Information: per-bank manual balance (when multi-bank and typed per account) and total bank vs typed.
      SELECT count(*) > 1 INTO v_multi FROM public.bank_accounts ba WHERE ba.company_id = v_company;
      IF v_multi THEN
        FOR r IN
          SELECT ba.id, ba.label, e.as_of, e.amount_centimes,
                 coalesce(j.carries_legacy_5141, false) AS carries_legacy_5141,
                 (SELECT r0.account_id FROM public.ledger_account_rules r0
                   WHERE r0.company_id = v_company AND r0.key = 'bank' AND r0.scope_type IS NULL) AS base_account_id,
                 coalesce(
                   (SELECT r2.account_id FROM public.ledger_account_rules r2
                     WHERE r2.company_id = v_company AND r2.key = 'bank' AND r2.scope_type = 'bank_account' AND r2.scope_id = ba.id),
                   (SELECT r0.account_id FROM public.ledger_account_rules r0
                     WHERE r0.company_id = v_company AND r0.key = 'bank' AND r0.scope_type IS NULL)
                 ) AS account_id
            FROM public.bank_accounts ba
            LEFT JOIN public.ledger_journals j
              ON j.company_id = ba.company_id AND j.bank_account_id = ba.id
            JOIN LATERAL (
              SELECT x.as_of, x.amount_centimes FROM public.bank_balance_entries x
               WHERE x.company_id = v_company AND x.bank_account_id = ba.id AND x.as_of <= v_cutoff
               ORDER BY x.as_of DESC, x.entered_at DESC, x.id DESC LIMIT 1
            ) e ON true
           WHERE ba.company_id = v_company
           ORDER BY ba.is_default DESC, ba.label, ba.id
        LOOP
          SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
            FROM public.ledger_lines l
           WHERE l.company_id = v_company AND l.entry_date <= r.as_of
             AND (l.account_id = r.account_id OR (r.carries_legacy_5141 AND l.account_id = r.base_account_id));
          RETURN QUERY SELECT ('bank_vs_typed:' || r.id::text)::text,
                              ('Banque ' || r.label || ' : écritures vs solde saisi (information)')::text,
                              r.amount_centimes::bigint, v_act, v_act - r.amount_centimes::bigint, false;
        END LOOP;
      END IF;

      SELECT e.as_of, e.amount_centimes INTO v_g_as_of, v_g_amt
        FROM public.bank_balance_entries e
       WHERE e.company_id = v_company AND e.bank_account_id IS NULL AND e.as_of <= v_cutoff
       ORDER BY e.as_of DESC, e.entered_at DESC, e.id DESC LIMIT 1;

      IF v_multi AND EXISTS (
        SELECT 1 FROM public.bank_balance_entries e
         WHERE e.company_id = v_company AND e.bank_account_id IS NOT NULL AND e.as_of <= v_cutoff
      ) AND (v_g_as_of IS NULL OR EXISTS (
        SELECT 1 FROM public.bank_balance_entries e
         WHERE e.company_id = v_company AND e.bank_account_id IS NOT NULL AND e.as_of <= v_cutoff AND e.as_of > v_g_as_of
      )) THEN
        SELECT coalesce(sum(e.amount_centimes), 0)::bigint INTO v_exp
          FROM (SELECT DISTINCT ON (x.bank_account_id) x.amount_centimes
                  FROM public.bank_balance_entries x
                 WHERE x.company_id = v_company AND x.bank_account_id IS NOT NULL AND x.as_of <= v_cutoff
                 ORDER BY x.bank_account_id, x.as_of DESC, x.entered_at DESC, x.id DESC) e;
        SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
          FROM public.ledger_lines l
         WHERE l.company_id = v_company AND l.entry_date <= v_cutoff
           AND l.account_id IN (SELECT x.account_id FROM public.ledger_account_rules x WHERE x.company_id = v_company AND x.key = 'bank');
        RETURN QUERY SELECT 'bank_vs_typed'::text, 'Banque : écritures vs solde saisi (information)'::text,
                            v_exp, v_act, v_act - v_exp, false;
      ELSE
        SELECT e.as_of, e.amount_centimes INTO r
          FROM public.bank_balance_entries e
         WHERE e.company_id = v_company AND e.as_of <= v_cutoff
         ORDER BY e.as_of DESC, e.entered_at DESC, e.id DESC LIMIT 1;
        IF FOUND THEN
          SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
            FROM public.ledger_lines l
           WHERE l.company_id = v_company AND l.entry_date <= r.as_of
             AND l.account_id IN (SELECT x.account_id FROM public.ledger_account_rules x WHERE x.company_id = v_company AND x.key = 'bank');
          RETURN QUERY SELECT 'bank_vs_typed'::text, 'Banque : écritures vs solde saisi (information)'::text,
                              r.amount_centimes::bigint, v_act, v_act - r.amount_centimes::bigint, false;
        END IF;
      END IF;
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Per-bank-account reconciliation report (per account and in total)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.ledger_bank_reconciliation(p_as_of date DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_as_of   date := coalesce(p_as_of, app.today());
    v_set     public.ledger_settings;
    v_live    boolean;
    v_multi   boolean;
    v_hide_ai boolean;
    v_hidden  uuid[];
    v_zero    uuid[];
    v_base_id uuid;
    v_legacy_bank_id uuid;
    v_accounts jsonb := '[]'::jsonb;
    v_legacy_bal bigint := 0;
    v_legacy_cnt bigint := 0;
    v_total_ledger bigint := 0;
    v_total_stmt bigint;
    v_total_unrec_cnt bigint := 0;
    v_total_unrec_net bigint;
    v_total_typed bigint;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    v_live := coalesce(v_set.live, false);
    v_hidden := app._ledger_ai_hidden_entries(v_company);
    v_zero := app._ledger_zeroing_ids(v_company, v_as_of);
    v_hide_ai := app._payroll_ai_channel()
      AND (EXISTS (SELECT 1 FROM public.ledger_occasional_payment_events oe WHERE oe.company_id = v_company)
           OR EXISTS (SELECT 1 FROM public.ledger_payroll_settlement_events se WHERE se.company_id = v_company));

    SELECT (app._ledger_rule(v_company, 'bank')).account_id INTO v_base_id;
    SELECT count(*) > 1 INTO v_multi FROM public.bank_accounts b WHERE b.company_id = v_company;

    IF NOT EXISTS (SELECT 1 FROM public.bank_accounts b WHERE b.company_id = v_company) THEN
      SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_legacy_bal
        FROM public.ledger_lines l
       WHERE v_live AND l.company_id = v_company AND l.account_id = v_base_id
         AND l.entry_date <= v_as_of AND l.entry_id <> ALL (v_zero) AND l.entry_id <> ALL (v_hidden);

      SELECT jsonb_build_array(jsonb_build_object(
        'bankAccountId', NULL,
        'bankLabel', 'Banque (5141)',
        'bankName', NULL,
        'ribLast4', NULL,
        'isDefault', true,
        'active', true,
        'isLegacy', true,
        'accountId', v_base_id,
        'accountCode', coalesce((SELECT a.code FROM public.ledger_accounts a WHERE a.id = v_base_id), '5141'),
        'journalCode', 'BQ',
        'ledgerBalanceCentimes', v_legacy_bal::text,
        'legacyBalanceCentimes', NULL,
        'legacyLabel', NULL,
        'latestStatementId', NULL,
        'latestStatementEnd', NULL,
        'statementBalanceCentimes', NULL,
        'unreconciledStatementLinesCount', 0,
        'unreconciledStatementNetCentimes', CASE WHEN v_hide_ai THEN NULL ELSE '0' END,
        'typedBalanceCentimes', CASE WHEN v_hide_ai THEN NULL ELSE (
          SELECT x.amount_centimes::text FROM public.bank_balance_entries x
           WHERE x.company_id = v_company AND x.as_of <= v_as_of
           ORDER BY x.as_of DESC, x.entered_at DESC, x.id DESC LIMIT 1) END,
        'typedBalanceAsOf', CASE WHEN v_hide_ai THEN NULL ELSE (
          SELECT x.as_of FROM public.bank_balance_entries x
           WHERE x.company_id = v_company AND x.as_of <= v_as_of
           ORDER BY x.as_of DESC, x.entered_at DESC, x.id DESC LIMIT 1) END,
        'varianceCentimes', NULL
      )) INTO v_accounts;
    ELSE
      IF v_multi THEN
        SELECT j.bank_account_id INTO v_legacy_bank_id
          FROM public.ledger_journals j
         WHERE j.company_id = v_company AND j.carries_legacy_5141
         LIMIT 1;
        IF v_live THEN
          SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0), count(*)
            INTO v_legacy_bal, v_legacy_cnt
            FROM public.ledger_lines l
           WHERE l.company_id = v_company AND l.account_id = v_base_id
             AND l.entry_date <= v_as_of AND l.entry_id <> ALL (v_zero) AND l.entry_id <> ALL (v_hidden);
        END IF;
      END IF;

      WITH banks AS (
        SELECT b.id AS bank_account_id,
               b.label AS bank_label,
               b.bank_name,
               b.rib_last4,
               b.is_default,
               b.active,
               false AS is_legacy,
               coalesce(r.account_id, v_base_id) AS account_id,
               a.code AS account_code,
               coalesce(j.code, 'BQ') AS journal_code,
               (v_multi AND v_legacy_bank_id = b.id) AS carries_legacy,
               (CASE WHEN v_live THEN coalesce((
                 SELECT sum(l.debit_centimes - l.credit_centimes)::bigint
                   FROM public.ledger_lines l
                  WHERE l.company_id = v_company AND l.account_id = coalesce(r.account_id, v_base_id)
                    AND l.entry_date <= v_as_of AND l.entry_id <> ALL (v_zero) AND l.entry_id <> ALL (v_hidden)
               ), 0) ELSE 0 END)
               + (CASE WHEN v_multi AND v_live AND v_legacy_bank_id = b.id THEN v_legacy_bal ELSE 0 END) AS ledger_balance,
               st.id AS latest_statement_id,
               st.period_end AS latest_statement_end,
               st.closing_centimes AS statement_balance,
               coalesce(unrec.cnt, 0)::bigint AS unrec_cnt,
               coalesce(unrec.net, 0)::bigint AS unrec_net,
               typed.amount_centimes AS typed_balance,
               typed.as_of AS typed_as_of
          FROM public.bank_accounts b
          LEFT JOIN public.ledger_account_rules r
            ON r.company_id = b.company_id AND r.key = 'bank' AND r.scope_type = 'bank_account' AND r.scope_id = b.id
           AND v_multi
          LEFT JOIN public.ledger_accounts a
            ON a.company_id = b.company_id AND a.id = coalesce(r.account_id, v_base_id)
          LEFT JOIN public.ledger_journals j
            ON j.company_id = b.company_id AND j.bank_account_id = b.id
           AND v_multi
          LEFT JOIN LATERAL (
            SELECT s.id, s.period_end, s.closing_centimes
              FROM public.bank_statements s
             WHERE s.company_id = b.company_id AND s.account_id = b.id
               AND s.status IN ('balanced', 'reconciled') AND s.period_end <= v_as_of
             ORDER BY s.period_end DESC, s.created_at DESC, s.id DESC LIMIT 1
          ) st ON true
          LEFT JOIN LATERAL (
            SELECT count(*)::bigint AS cnt,
                   coalesce(sum(CASE WHEN bl.amount_centimes >= 0 THEN rem ELSE -rem END), 0)::bigint AS net
              FROM (
                SELECT bl.amount_centimes,
                       abs(bl.amount_centimes::numeric) - coalesce((
                         SELECT sum(m.amount_centimes) FROM public.bank_matches m
                          WHERE m.company_id = v_company AND m.line_id = bl.id AND m.undone_at IS NULL
                       ), 0) AS rem
                  FROM public.bank_statement_lines bl
                  JOIN public.bank_statements s ON s.company_id = bl.company_id AND s.id = bl.statement_id
                 WHERE bl.company_id = v_company AND s.account_id = b.id
                   AND s.status IN ('balanced', 'reconciled') AND s.period_end <= v_as_of
                   AND NOT bl.personal
              ) bl
             WHERE bl.rem > 0
          ) unrec ON true
          LEFT JOIN LATERAL (
            SELECT e.amount_centimes, e.as_of
              FROM public.bank_balance_entries e
             WHERE e.company_id = v_company AND e.as_of <= v_as_of
               AND (e.bank_account_id = b.id OR (NOT v_multi AND e.bank_account_id IS NULL))
             ORDER BY (e.bank_account_id = b.id) DESC, e.as_of DESC, e.entered_at DESC, e.id DESC LIMIT 1
          ) typed ON true
         WHERE b.company_id = v_company
      )
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'bankAccountId', bank_account_id,
               'bankLabel', bank_label,
               'bankName', bank_name,
               'ribLast4', rib_last4,
               'isDefault', is_default,
               'active', active,
               'isLegacy', false,
               'accountId', account_id,
               'accountCode', account_code,
               'journalCode', journal_code,
               'ledgerBalanceCentimes', ledger_balance::text,
               'legacyBalanceCentimes', CASE WHEN carries_legacy AND (v_legacy_cnt > 0 OR v_legacy_bal <> 0) THEN v_legacy_bal::text END,
               'legacyLabel', CASE WHEN carries_legacy AND (v_legacy_cnt > 0 OR v_legacy_bal <> 0) THEN 'Historique 5141 inclus' END,
               'latestStatementId', latest_statement_id,
               'latestStatementEnd', latest_statement_end,
               'statementBalanceCentimes', CASE WHEN v_hide_ai THEN NULL ELSE statement_balance::text END,
               'unreconciledStatementLinesCount', unrec_cnt,
               'unreconciledStatementNetCentimes', CASE WHEN v_hide_ai THEN NULL ELSE unrec_net::text END,
               'typedBalanceCentimes', CASE WHEN v_hide_ai THEN NULL ELSE typed_balance::text END,
               'typedBalanceAsOf', CASE WHEN v_hide_ai THEN NULL ELSE typed_as_of END,
               'varianceCentimes', CASE WHEN NOT v_hide_ai AND statement_balance IS NOT NULL THEN (ledger_balance - statement_balance)::text END
             ) ORDER BY active DESC, is_default DESC, bank_label, bank_account_id), '[]'::jsonb)
        INTO v_accounts
        FROM banks;

      -- Fallback row only if historical 5141 exists on a company that had multiple banks before this feature
      -- (no single pre-switch bank could be unambiguously tagged carries_legacy_5141).
      IF v_multi AND v_live AND v_legacy_bank_id IS NULL AND (v_legacy_cnt > 0 OR v_legacy_bal <> 0) THEN
        v_accounts := v_accounts || jsonb_build_array(jsonb_build_object(
          'bankAccountId', NULL,
          'bankLabel', 'Historique commun (5141)',
          'bankName', NULL,
          'ribLast4', NULL,
          'isDefault', false,
          'active', true,
          'isLegacy', true,
          'accountId', v_base_id,
          'accountCode', coalesce((SELECT a.code FROM public.ledger_accounts a WHERE a.id = v_base_id), '5141'),
          'journalCode', 'BQ',
          'ledgerBalanceCentimes', v_legacy_bal::text,
          'legacyBalanceCentimes', v_legacy_bal::text,
          'legacyLabel', 'Historique commun (5141)',
          'latestStatementId', NULL,
          'latestStatementEnd', NULL,
          'statementBalanceCentimes', NULL,
          'unreconciledStatementLinesCount', 0,
          'unreconciledStatementNetCentimes', CASE WHEN v_hide_ai THEN NULL ELSE '0' END,
          'typedBalanceCentimes', NULL,
          'typedBalanceAsOf', NULL,
          'varianceCentimes', NULL
        ));
      END IF;
    END IF;

    SELECT coalesce(sum((r ->> 'ledgerBalanceCentimes')::bigint), 0),
           CASE WHEN NOT v_hide_ai AND count(r ->> 'statementBalanceCentimes') > 0
                THEN sum((r ->> 'statementBalanceCentimes')::bigint) END,
           coalesce(sum((r ->> 'unreconciledStatementLinesCount')::bigint), 0),
           CASE WHEN NOT v_hide_ai
                THEN coalesce(sum((r ->> 'unreconciledStatementNetCentimes')::bigint), 0) END,
           CASE WHEN NOT v_hide_ai AND count(r ->> 'typedBalanceCentimes') > 0
                THEN sum((r ->> 'typedBalanceCentimes')::bigint) END
      INTO v_total_ledger, v_total_stmt, v_total_unrec_cnt, v_total_unrec_net, v_total_typed
      FROM jsonb_array_elements(v_accounts) AS r;

    RETURN jsonb_build_object(
      'asOf', v_as_of,
      'live', v_live,
      'accounts', v_accounts,
      'total', jsonb_build_object(
        'ledgerBalanceCentimes', v_total_ledger::text,
        'statementBalanceCentimes', v_total_stmt::text,
        'unreconciledStatementLinesCount', v_total_unrec_cnt,
        'unreconciledStatementNetCentimes', v_total_unrec_net::text,
        'typedBalanceCentimes', v_total_typed::text,
        'varianceCentimes', CASE WHEN NOT v_hide_ai AND v_total_stmt IS NOT NULL THEN (v_total_ledger - v_total_stmt)::text END
      )
    );
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Bank Grand Livre (all 5141* bank accounts in total, or filtered to one bank account)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.ledger_bank_lines(
  p_bank_account_id uuid DEFAULT NULL,
  p_from date DEFAULT NULL,
  p_to date DEFAULT NULL,
  p_after text DEFAULT NULL,
  p_limit integer DEFAULT 200
)
  RETURNS TABLE (row_cursor text, entry_id uuid, entry_date date, doc_date date, journal text, entry_number integer,
                 account_id uuid, account_code text, bank_account_id uuid, bank_label text,
                 entry_label text, line_label text, debit_centimes bigint, credit_centimes bigint,
                 running_balance_centimes bigint, opening_balance_centimes bigint,
                 closing_balance_centimes bigint, source_type text, source_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_from    date := coalesce(p_from, date '1900-01-01');
    v_to      date := coalesce(p_to, app.today());
    v_limit   integer := coalesce(p_limit, 200);
    v_multi   boolean;
    v_base_id uuid;
    v_sub_id  uuid;
    v_carries boolean := false;
    v_acc_ids uuid[];
    v_opening bigint;
    v_closing bigint;
    v_hidden  uuid[];
    v_zero    uuid[];
  BEGIN
    PERFORM app.require_permission('ledger.view');
    IF v_from > v_to OR v_limit NOT BETWEEN 1 AND 1000
       OR (p_after IS NOT NULL AND p_after !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}\|[0-9]{19}\|[0-9]{10}$') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_bank_account_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.bank_accounts b WHERE b.company_id = v_company AND b.id = p_bank_account_id
    ) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    v_hidden := app._ledger_ai_hidden_entries(v_company);
    v_zero := app._ledger_zeroing_ids(v_company, v_to);
    SELECT (app._ledger_rule(v_company, 'bank')).account_id INTO v_base_id;
    SELECT count(*) > 1 INTO v_multi FROM public.bank_accounts b WHERE b.company_id = v_company;

    IF p_bank_account_id IS NOT NULL THEN
      IF v_multi THEN
        SELECT EXISTS (
          SELECT 1 FROM public.ledger_journals j
           WHERE j.company_id = v_company AND j.bank_account_id = p_bank_account_id AND j.carries_legacy_5141
        ) INTO v_carries;
        SELECT coalesce(
          (SELECT r.account_id FROM public.ledger_account_rules r
            WHERE r.company_id = v_company AND r.key = 'bank' AND r.scope_type = 'bank_account' AND r.scope_id = p_bank_account_id),
          v_base_id
        ) INTO v_sub_id;
        IF v_carries AND v_sub_id <> v_base_id THEN
          v_acc_ids := ARRAY[v_sub_id, v_base_id];
        ELSE
          v_acc_ids := ARRAY[v_sub_id];
        END IF;
      ELSE
        v_acc_ids := ARRAY[v_base_id];
      END IF;
    ELSE
      SELECT coalesce(array_agg(DISTINCT r.account_id), ARRAY[v_base_id]) INTO v_acc_ids
        FROM public.ledger_account_rules r
       WHERE r.company_id = v_company AND r.key = 'bank';
    END IF;

    SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::bigint INTO v_opening
      FROM public.ledger_lines l
      JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
      JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
     WHERE l.company_id = v_company AND l.account_id = ANY (v_acc_ids)
       AND l.entry_date < v_from AND e.id <> ALL (v_hidden) AND NOT app._ledger_is_pair(e.company_id, e.origin, j.code, e.entry_date);

    SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::bigint INTO v_closing
      FROM public.ledger_lines l
      JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
      JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
     WHERE l.company_id = v_company AND l.account_id = ANY (v_acc_ids)
       AND l.entry_date <= v_to AND e.id <> ALL (v_zero) AND e.id <> ALL (v_hidden)
       AND NOT app._ledger_is_pair(e.company_id, e.origin, j.code, e.entry_date);

    RETURN QUERY
    WITH scoped AS (
      SELECT l.entry_date AS edate, e.seq AS eseq, l.line_no AS lno, e.id AS eid, e.doc_date AS ddate,
             j.code AS jcode, e.number AS enum, a.id AS aid, a.code AS acode,
             j.bank_account_id AS jbank, ba.label AS blabel,
             e.label AS elab, l.label AS llab,
             l.debit_centimes AS dr, l.credit_centimes AS cr,
             e.source_type AS stype, e.source_id AS sid,
             to_char(l.entry_date, 'YYYY-MM-DD') || '|' || lpad(e.seq::text, 19, '0') || '|' || lpad(l.line_no::text, 10, '0') AS key,
             (v_opening + sum(l.debit_centimes - l.credit_centimes) OVER (ORDER BY l.entry_date, e.seq, l.line_no))::bigint AS run_bal
        FROM public.ledger_lines l
        JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
        JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
        JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
        LEFT JOIN public.bank_accounts ba ON ba.company_id = j.company_id AND ba.id = j.bank_account_id
       WHERE l.company_id = v_company AND l.account_id = ANY (v_acc_ids)
         AND l.entry_date BETWEEN v_from AND v_to
         AND e.id <> ALL (v_hidden)
         AND NOT app._ledger_is_pair(e.company_id, e.origin, j.code, e.entry_date)
    )
    SELECT s.key, s.eid, s.edate, s.ddate, s.jcode, s.enum, s.aid, s.acode, s.jbank, s.blabel,
           s.elab, s.llab, s.dr, s.cr, s.run_bal, v_opening, v_closing, s.stype, s.sid
      FROM scoped s
     WHERE p_after IS NULL OR s.key COLLATE "C" > p_after COLLATE "C"
     ORDER BY s.key COLLATE "C"
     LIMIT v_limit;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Owners, revokes, grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app.ledger_entries_list(text, date, date, text, integer) OWNER TO app_owner;
ALTER FUNCTION app._ledger_ai_hidden_entries(uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_checks_treasury(date) OWNER TO app_owner;
ALTER FUNCTION app.ledger_bank_reconciliation(date) OWNER TO app_owner;
ALTER FUNCTION app.ledger_bank_lines(uuid, date, date, text, integer) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.ledger_entries_list(text, date, date, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ledger_entries_list(text, date, date, text, integer) TO app_user;

REVOKE ALL ON FUNCTION app._ledger_ai_hidden_entries(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._ledger_ai_hidden_entries(uuid) TO app_user;

REVOKE EXECUTE ON FUNCTION app._ledger_checks_treasury(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._ledger_checks_treasury(date) TO app_user;

REVOKE ALL ON FUNCTION app.ledger_bank_reconciliation(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ledger_bank_reconciliation(date) TO app_user;

REVOKE ALL ON FUNCTION app.ledger_bank_lines(uuid, date, date, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ledger_bank_lines(uuid, date, date, text, integer) TO app_user;

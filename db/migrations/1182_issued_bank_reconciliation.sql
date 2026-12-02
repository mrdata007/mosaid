-- W4-7a (MONEY - Fable review): keep app.ledger_bank_reconciliation unreconciled statement line counts
-- and net amounts consistent when a free-beneficiary issued cheque/LCN is linked via
-- issued_instrument_bank_links (bank_match_id IS NULL).
--
-- Restated functions (APPLIED LAST sources):
--   * app.ledger_bank_reconciliation(date) <- 1166_ledger_per_bank_reports.sql:276
-- Preserves PR #250 per-bank 5141x, legacy 5141 attribution, and AI payroll suppression wall verbatim.

CREATE OR REPLACE FUNCTION app.ledger_bank_reconciliation(p_as_of date DEFAULT NULL) RETURNS jsonb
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
                       abs(bl.amount_centimes::numeric)
                         - coalesce((
                           SELECT sum(m.amount_centimes) FROM public.bank_matches m
                            WHERE m.company_id = v_company AND m.line_id = bl.id AND m.undone_at IS NULL
                         ), 0)
                         - coalesce((
                           SELECT sum(il.amount_centimes) FROM public.issued_instrument_bank_links il
                            WHERE il.company_id = v_company AND il.line_id = bl.id
                              AND il.bank_match_id IS NULL AND il.unlinked_at IS NULL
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

ALTER FUNCTION app.ledger_bank_reconciliation(date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.ledger_bank_reconciliation(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ledger_bank_reconciliation(date) TO app_user;

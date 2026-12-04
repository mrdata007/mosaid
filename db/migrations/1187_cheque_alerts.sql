-- 1187 (W4-7b, MONEY - Fable review): cheque & LCN treasury alerts.
--
-- Exposes `app.cheques_alerts(p_as_of date DEFAULT NULL) RETURNS jsonb`:
--   1. `lcnDueThisWeek`:
--      - `outgoing` (when caller holds supplier_payments.view): pending outgoing LCNs (payments in
--        recorded/deposited + standalone non-supplier given issued_instruments without outcome) with
--        due_date in [asOf, asOf + 6]. Payroll-category non-supplier LCNs are excluded unless caller
--        holds payroll.view/payroll.pay or is owner.
--      - `incoming` (when caller holds payments.view): pending incoming customer LCNs with due_date
--        in [asOf, asOf + 6].
--   2. `circulationVsBalance` (when caller holds supplier_payments.view):
--      - Sum & count of all outgoing cheques in circulation (recorded/deposited supplier cheque
--        payments + non-supplier given issued_instruments without payment_id/outcome — zero double
--        counting).
--      - Compared against available bank balance (from bank_statements closings / bank_balance_entries,
--        matching 0565 app.cash_position_detail logic, ONLY when caller holds cash.view).
--      - Per-account breakdown when active bank_accounts exist and caller holds cash.view.
--      - alertLevel: 'danger' (circulation > balance), 'warning' (remaining cushion < 20% of balance),
--        'unknown_balance' (cheques out but no recorded bank balance), 'ok'.
--   3. DB-enforced AI wall: refuses on app._payroll_ai_channel() ('forbidden_role').

CREATE FUNCTION app.cheques_alerts(p_as_of date DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_as_of date := coalesce(p_as_of, app.today());
    v_week_end date := v_as_of + 6;
    v_can_in boolean;
    v_can_out boolean;
    v_can_cash boolean;
    v_out_lcn jsonb := NULL;
    v_in_lcn jsonb := NULL;
    v_circ jsonb := NULL;
    v_circ_count integer := 0;
    v_circ_centimes bigint := 0;
    v_bank_centimes bigint := NULL;
    v_bank_as_of date := NULL;
    v_projected bigint := NULL;
    v_level text := 'ok';
    v_accounts jsonb := '[]'::jsonb;
  BEGIN
    PERFORM app.require_member();
    IF app._payroll_ai_channel()
       OR EXISTS (SELECT 1 FROM public.enrolled_devices d WHERE d.id = app.current_device_id() AND d.kind = 'shop')
       OR EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    v_can_in := app.has_permission('payments.view');
    v_can_out := app.has_permission('supplier_payments.view');
    v_can_cash := app.has_permission('cash.view');
    IF NOT v_can_in AND NOT v_can_out THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;

    IF v_can_out THEN
      WITH out_rows AS (
        SELECT p.id, 'payment'::text AS source, p.instrument_number, s.name AS partner_name,
               p.bank_name, p.due_date, p.amount_centimes, (p.due_date - v_as_of)::integer AS days_until_due
          FROM public.payments p
          JOIN public.suppliers s ON s.company_id = p.company_id AND s.id = p.supplier_id
         WHERE p.company_id = c AND p.direction = 'out' AND p.method = 'lcn'
           AND p.status IN ('recorded', 'deposited')
           AND p.due_date BETWEEN v_as_of AND v_week_end
        UNION ALL
        SELECT i.id, 'issued'::text AS source, l.number AS instrument_number, i.payee_name AS partner_name,
               ba.bank_name, i.due_date, i.amount_centimes, (i.due_date - v_as_of)::integer AS days_until_due
          FROM public.issued_instruments i
          LEFT JOIN public.instrument_leaves l ON (l.company_id, l.id) = (i.company_id, i.leaf_id)
          LEFT JOIN public.bank_accounts ba ON (ba.company_id, ba.id) = (i.company_id, i.bank_account_id)
         WHERE i.company_id = c AND i.kind = 'lcn' AND i.state = 'given'
           AND i.payment_id IS NULL AND i.outcome IS NULL
           AND i.due_date BETWEEN v_as_of AND v_week_end
           AND app._cheque_payroll_allowed(i.non_supplier_category, false)
      )
      SELECT jsonb_build_object(
        'count', count(*)::int,
        'totalCentimes', coalesce(sum(r.amount_centimes), 0)::bigint,
        'items', coalesce(jsonb_agg(jsonb_build_object(
          'id', r.id,
          'source', r.source,
          'instrumentNumber', r.instrument_number,
          'partnerName', r.partner_name,
          'bankName', r.bank_name,
          'dueDate', r.due_date,
          'amountCentimes', r.amount_centimes,
          'daysUntilDue', r.days_until_due
        ) ORDER BY r.due_date, r.id), '[]'::jsonb)
      ) INTO v_out_lcn
      FROM out_rows r;
    END IF;

    IF v_can_in THEN
      WITH in_rows AS (
        SELECT p.id, 'payment'::text AS source, p.instrument_number, cu.name AS partner_name,
               p.bank_name, p.due_date, p.amount_centimes, (p.due_date - v_as_of)::integer AS days_until_due
          FROM public.payments p
          JOIN public.customers cu ON cu.company_id = p.company_id AND cu.id = p.customer_id
         WHERE p.company_id = c AND p.direction = 'in' AND p.method = 'lcn'
           AND p.status IN ('recorded', 'deposited')
           AND p.due_date BETWEEN v_as_of AND v_week_end
      )
      SELECT jsonb_build_object(
        'count', count(*)::int,
        'totalCentimes', coalesce(sum(r.amount_centimes), 0)::bigint,
        'items', coalesce(jsonb_agg(jsonb_build_object(
          'id', r.id,
          'source', r.source,
          'instrumentNumber', r.instrument_number,
          'partnerName', r.partner_name,
          'bankName', r.bank_name,
          'dueDate', r.due_date,
          'amountCentimes', r.amount_centimes,
          'daysUntilDue', r.days_until_due
        ) ORDER BY r.due_date, r.id), '[]'::jsonb)
      ) INTO v_in_lcn
      FROM in_rows r;
    END IF;

    IF v_can_out THEN
      -- Aggregate cheques in circulation (zero double-counting: issued_instruments with payment_id are counted via payments).
      WITH circ AS (
        SELECT p.amount_centimes, ii.bank_account_id
          FROM public.payments p
          LEFT JOIN public.issued_instruments ii ON ii.company_id = p.company_id AND ii.payment_id = p.id
         WHERE p.company_id = c AND p.direction = 'out' AND p.method = 'cheque'
           AND p.status IN ('recorded', 'deposited')
        UNION ALL
        SELECT i.amount_centimes, i.bank_account_id
          FROM public.issued_instruments i
         WHERE i.company_id = c AND i.kind = 'cheque' AND i.state = 'given'
           AND i.payment_id IS NULL AND i.outcome IS NULL
           AND app._cheque_payroll_allowed(i.non_supplier_category, false)
      )
      SELECT count(*)::int, coalesce(sum(amount_centimes), 0)::bigint
        INTO v_circ_count, v_circ_centimes
        FROM circ;

      IF v_can_cash THEN
        SELECT d.bank_centimes, d.bank_as_of
          INTO v_bank_centimes, v_bank_as_of
          FROM app.cash_position_detail() d;

        WITH circ_per_acc AS (
          SELECT ii.bank_account_id, count(*)::int AS cnt, coalesce(sum(p.amount_centimes), 0)::bigint AS amt
            FROM public.payments p
            JOIN public.issued_instruments ii ON ii.company_id = p.company_id AND ii.payment_id = p.id
           WHERE p.company_id = c AND p.direction = 'out' AND p.method = 'cheque'
             AND p.status IN ('recorded', 'deposited')
           GROUP BY ii.bank_account_id
          UNION ALL
          SELECT i.bank_account_id, count(*)::int AS cnt, coalesce(sum(i.amount_centimes), 0)::bigint AS amt
            FROM public.issued_instruments i
           WHERE i.company_id = c AND i.kind = 'cheque' AND i.state = 'given'
             AND i.payment_id IS NULL AND i.outcome IS NULL
             AND app._cheque_payroll_allowed(i.non_supplier_category, false)
           GROUP BY i.bank_account_id
        ),
        circ_agg AS (
          SELECT bank_account_id, sum(cnt)::int AS cnt, sum(amt)::bigint AS amt
            FROM circ_per_acc
           GROUP BY bank_account_id
        ),
        acc_rows AS (
          SELECT a.id AS bank_account_id, a.label, a.bank_name,
                 s.closing_centimes AS balance_centimes, s.period_end AS balance_as_of,
                 coalesce(ca.cnt, 0)::int AS circ_count, coalesce(ca.amt, 0)::bigint AS circ_centimes
            FROM public.bank_accounts a
            LEFT JOIN LATERAL (
              SELECT b.period_end, b.closing_centimes
                FROM public.bank_statements b
               WHERE b.company_id = a.company_id AND b.account_id = a.id AND b.status IN ('balanced', 'reconciled')
               ORDER BY b.period_end DESC, b.created_at DESC, b.id DESC LIMIT 1
            ) s ON true
            LEFT JOIN circ_agg ca ON ca.bank_account_id = a.id
           WHERE a.company_id = c AND a.active
        )
        SELECT coalesce(jsonb_agg(jsonb_build_object(
          'bankAccountId', r.bank_account_id,
          'label', r.label,
          'bankName', r.bank_name,
          'balanceCentimes', r.balance_centimes,
          'balanceAsOf', r.balance_as_of,
          'inCirculationCount', r.circ_count,
          'inCirculationCentimes', r.circ_centimes,
          'projectedBalanceCentimes', CASE WHEN r.balance_centimes IS NOT NULL THEN r.balance_centimes - r.circ_centimes END,
          'threatensBalance', (r.balance_centimes IS NOT NULL AND r.circ_centimes > 0 AND r.circ_centimes > r.balance_centimes)
        ) ORDER BY lower(r.label), r.bank_account_id), '[]'::jsonb)
          INTO v_accounts
          FROM acc_rows r;
      END IF;

      IF v_bank_centimes IS NOT NULL THEN
        v_projected := v_bank_centimes - v_circ_centimes;
      END IF;

      v_level := CASE
        WHEN v_circ_centimes = 0 THEN 'ok'
        WHEN v_bank_centimes IS NULL THEN 'unknown_balance'
        WHEN v_circ_centimes > v_bank_centimes THEN 'danger'
        WHEN v_bank_centimes > 0 AND (v_bank_centimes - v_circ_centimes) * 5 < v_bank_centimes THEN 'warning'
        ELSE 'ok'
      END;

      v_circ := jsonb_build_object(
        'inCirculationCount', v_circ_count,
        'inCirculationCentimes', v_circ_centimes,
        'bankBalanceCentimes', v_bank_centimes,
        'bankBalanceAsOf', v_bank_as_of,
        'projectedBalanceCentimes', v_projected,
        'alertLevel', v_level,
        'accounts', v_accounts
      );
    END IF;

    RETURN jsonb_build_object(
      'asOf', v_as_of,
      'weekEnd', v_week_end,
      'lcnDueThisWeek', jsonb_build_object(
        'outgoing', v_out_lcn,
        'incoming', v_in_lcn
      ),
      'circulationVsBalance', v_circ
    );
  END
  $$;

ALTER FUNCTION app.cheques_alerts(date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.cheques_alerts(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cheques_alerts(date) TO app_user;

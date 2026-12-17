-- Weekly points for the accounting dashboard. Same choice as cash_position_detail
-- (0565) at each cut-off, without exposing the accounts or their individual balances.
CREATE OR REPLACE FUNCTION app.accounting_cash_history() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  d date := app.today();
BEGIN
  PERFORM app.require_permission('cash.view');
  RETURN (
    WITH points AS (
      SELECT d - 7 * i AS snapshot FROM generate_series(0, 5) AS days(i)
    ), cash AS (
      -- No movement yet means unknown. A register brought back to zero is known.
      SELECT p.snapshot, sum(m.amount_centimes) AS total
        FROM points p LEFT JOIN public.cash_movements m
          ON m.company_id = c AND m.occurred_on <= p.snapshot
       GROUP BY p.snapshot
    ), balances AS (
      SELECT p.snapshot, p.total, manual.amount_centimes, manual.as_of,
             coverage.oldest, coverage.balance,
             coverage.complete AND (manual.as_of IS NULL OR coverage.oldest > manual.as_of) AS use_statements
        FROM cash p
        LEFT JOIN LATERAL (
          SELECT e.amount_centimes, e.as_of
            FROM public.bank_balance_entries e
           WHERE e.company_id = c AND e.as_of <= p.snapshot
           ORDER BY e.as_of DESC, e.entered_at DESC, e.id DESC LIMIT 1
        ) manual ON true
        CROSS JOIN LATERAL (
          SELECT count(*) > 0 AND count(*) = count(s.closing_centimes) AS complete,
                 min(s.period_end) AS oldest, sum(s.closing_centimes) AS balance
            FROM public.bank_accounts a
            LEFT JOIN LATERAL (
              SELECT b.period_end, b.closing_centimes
                FROM public.bank_statements b
               WHERE b.company_id = a.company_id AND b.account_id = a.id
                 AND b.status IN ('balanced', 'reconciled') AND b.period_end <= p.snapshot
               ORDER BY b.period_end DESC, b.created_at DESC, b.id DESC LIMIT 1
            ) s ON true
           WHERE a.company_id = c AND a.active
        ) coverage
    )
    SELECT jsonb_agg(jsonb_build_object(
      'asOf', snapshot,
      'cashCentimes', total::text,
      'bankCentimes', CASE WHEN use_statements THEN balance ELSE amount_centimes END::text,
      'bankAsOf', CASE WHEN use_statements THEN oldest ELSE as_of END
    ) ORDER BY snapshot)
    FROM balances
  );
END $$;
ALTER FUNCTION app.accounting_cash_history() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.accounting_cash_history() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.accounting_cash_history() TO app_user;

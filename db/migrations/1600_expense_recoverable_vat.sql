-- 1600: the recoverable VAT of each expense, for the "Dépenses" sheet of the accountant file (follow-up of PR 878).
--
-- Why. That sheet lists the VAT written on every receipt, while since 1599 the tax report counts an expense only when its
-- VAT is recoverable. Read alone, the sheet invited the accountant to claim VAT that cannot be claimed. It now names both
-- figures, and the second one must be the one of the books and of the tax report.
--
-- Why a migration. The rule, app._ledger_expense_rule (0321), is internal (granted to nobody), and a copy of it in the API
-- could one day disagree with the books. app.expense_recoverable_vat(from, to) (vat.view, the right of the tax report)
-- answers the confirmed expenses of a period whose VAT the books recover, on the two conditions of
-- app._ledger_lines_expense (1165): the company recovers VAT (cost_basis 'ht', 0727) and the rule says yes. An expense that
-- is not in the answer recovers nothing.
--
-- A read: no row is written, nothing that exists changes. Rollback: a new migration that drops the function.

CREATE FUNCTION app.expense_recoverable_vat(p_from date, p_to date)
  RETURNS TABLE (expense_id uuid, vat_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('vat.view');
    IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_company := app.current_company_id();
    RETURN QUERY
      SELECT e.id, e.vat_centimes::bigint
        FROM public.expenses e
        JOIN public.companies c ON c.id = e.company_id AND c.cost_basis = 'ht'
       CROSS JOIN LATERAL app._ledger_expense_rule(e.id) g
       WHERE e.company_id = v_company AND e.status::text = 'confirmed' AND e.vat_centimes > 0
         AND e.expense_date >= p_from AND e.expense_date <= p_to
         AND g.deductible
       ORDER BY e.expense_date, e.id;
  END
  $$;
ALTER FUNCTION app.expense_recoverable_vat(date, date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.expense_recoverable_vat(date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.expense_recoverable_vat(date, date) TO app_user;

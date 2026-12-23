-- 1607 (MONEY): a payment, an expense or a customer refund matched to a bank statement line cannot be cancelled before that match
-- is undone.
--
-- Before this file app.set_payment_status and app.cancel_expense never looked at public.bank_matches: match a transfer to its
-- statement line, cancel it, and the line stayed reconciled to a dead record while the invoice reopened and account 5141 no longer
-- agreed with the statement. Customer refunds already refuse this (1601, refund_matched).
--
-- 1. The guard is a trigger on the move to 'cancelled', so every path meets it: payments / supplier_payments.set_status, the
--    outcome "cancelled" of a handed-over cheque (app.instrument_outcome), the return of an endorsement (1485), expenses.cancel.
--    New refusal: bank_matched (409). No function is restated, no amount or row changes.
--    A customer refund keeps its own check and its own words (refund_matched, app.cancel_customer_refund_once); the same guard
--    stands behind it on the table, with the same answer whoever cancels.
-- 2. Only 'cancelled' is blocked. 'bounced' is a fact the bank reports: its credit or debit line may be matched, and the return
--    line then confirms the bounce (bank_statements.confirm). A match that was undone (undone_at) never blocks. Unlinking a
--    supplier cheque (issued.unlink_bank_line) goes back to 'recorded' / 'deposited': not concerned.
--    Nobody is locked out: what can be cancelled (a transfer, a cheque still in hand) only ever carries 'link' matches, the ones
--    bank_statements.undo accepts.
-- 3. One person matches while another cancels. Matching takes: the company's advisory lock (270), the statement, then the
--    payment (app._payment_for, FOR UPDATE). Cancelling takes the payment only, and the guard reads without locking: no cycle,
--    and the second one sees what the first one wrote. An expense was read by the matching code without a lock, so
--    a match could land on an expense being cancelled: the trigger on bank_matches now locks it, at the same place in that
--    order, and checks it is still confirmed (not_found, as the matching code answers). A refund is locked by both sides since 1601.
-- 4. bank_matches is under FORCED row security with bank.view, for the owner of the functions too: someone who may cancel but not
--    see the bank would have passed the guard. The second policy opens the read to the guard only: its own setting AND inside a
--    trigger, so setting it from a session gives nothing. It answers yes or no, never which line.
--
-- Read-only: the active matches that point at a cancelled record today, written before this file (nothing here repairs them).
-- Run as the migration login (it reads every company).
--
--   SELECT m.company_id, 'payment' AS kind, p.direction, p.year, p.number, p.amount_centimes, p.status_changed_on AS cancelled_on,
--          m.id AS match_id, m.action, m.amount_centimes AS matched_centimes, m.confirmed_at, s.id AS statement_id, s.status AS statement_status,
--          l.id AS line_id, l.line_no, l.booked_on
--     FROM public.bank_matches m
--     JOIN public.payments p ON p.company_id = m.company_id AND p.id = m.payment_id AND p.status = 'cancelled'
--     JOIN public.bank_statement_lines l ON l.company_id = m.company_id AND l.id = m.line_id
--     JOIN public.bank_statements s ON s.company_id = l.company_id AND s.id = l.statement_id
--    WHERE m.undone_at IS NULL
--   UNION ALL
--   SELECT m.company_id, 'expense', 'out', e.year, e.number, e.total_centimes, (e.cancelled_at AT TIME ZONE 'Africa/Casablanca')::date,
--          m.id, m.action, m.amount_centimes, m.confirmed_at, s.id, s.status, l.id, l.line_no, l.booked_on
--     FROM public.bank_matches m
--     JOIN public.expenses e ON e.company_id = m.company_id AND e.id = m.expense_id AND e.status = 'cancelled'
--     JOIN public.bank_statement_lines l ON l.company_id = m.company_id AND l.id = m.line_id
--     JOIN public.bank_statements s ON s.company_id = l.company_id AND s.id = l.statement_id
--    WHERE m.undone_at IS NULL
--   UNION ALL
--   SELECT m.company_id, 'customer_refund', 'out', r.year, r.number, r.amount_centimes, r.cancelled_on,
--          m.id, m.action, m.amount_centimes, m.confirmed_at, s.id, s.status, l.id, l.line_no, l.booked_on
--     FROM public.bank_matches m
--     JOIN public.customer_refunds r ON r.company_id = m.company_id AND r.id = m.customer_refund_id AND r.cancelled_at IS NOT NULL
--     JOIN public.bank_statement_lines l ON l.company_id = m.company_id AND l.id = m.line_id
--     JOIN public.bank_statements s ON s.company_id = l.company_id AND s.id = l.statement_id
--    WHERE m.undone_at IS NULL
--    ORDER BY 1, 7;

CREATE POLICY cancel_guard ON public.bank_matches FOR SELECT TO app_owner
  USING (company_id = (SELECT app.current_company_id())
         AND (SELECT current_setting('app.bank_match_guard', true) = 'on' AND pg_trigger_depth() > 0));

CREATE FUNCTION app.tg_bank_match_cancel_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_matched boolean;
  BEGIN
    PERFORM set_config('app.bank_match_guard', 'on', true);
    IF TG_TABLE_NAME = 'payments' THEN
      v_matched := EXISTS (SELECT 1 FROM public.bank_matches m
                            WHERE m.company_id = NEW.company_id AND m.payment_id = NEW.id AND m.undone_at IS NULL);
    ELSIF TG_TABLE_NAME = 'expenses' THEN
      v_matched := EXISTS (SELECT 1 FROM public.bank_matches m
                            WHERE m.company_id = NEW.company_id AND m.expense_id = NEW.id AND m.undone_at IS NULL);
    ELSE
      v_matched := EXISTS (SELECT 1 FROM public.bank_matches m
                            WHERE m.company_id = NEW.company_id AND m.customer_refund_id = NEW.id AND m.undone_at IS NULL);
    END IF;
    PERFORM set_config('app.bank_match_guard', '', true);
    -- The bank says the money moved: undo that match first.
    IF v_matched AND TG_TABLE_NAME = 'customer_refunds' THEN
      RAISE EXCEPTION 'refund_matched';
    ELSIF v_matched THEN
      RAISE EXCEPTION 'bank_matched';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER bank_match_guard BEFORE UPDATE OF status ON public.payments
  FOR EACH ROW WHEN (NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION app.tg_bank_match_cancel_guard();
CREATE TRIGGER bank_match_guard BEFORE UPDATE OF status ON public.expenses
  FOR EACH ROW WHEN (NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION app.tg_bank_match_cancel_guard();
CREATE TRIGGER bank_match_guard BEFORE UPDATE OF cancelled_at ON public.customer_refunds
  FOR EACH ROW WHEN (OLD.cancelled_at IS NULL AND NEW.cancelled_at IS NOT NULL)
  EXECUTE FUNCTION app.tg_bank_match_cancel_guard();

-- The other side of the race (3): app.cancel_expense holds the same row lock.
CREATE FUNCTION app.tg_bank_match_expense_lock() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM 1 FROM public.expenses e
      WHERE e.company_id = NEW.company_id AND e.id = NEW.expense_id AND e.status = 'confirmed' FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER expense_lock BEFORE INSERT ON public.bank_matches
  FOR EACH ROW WHEN (NEW.expense_id IS NOT NULL) EXECUTE FUNCTION app.tg_bank_match_expense_lock();

ALTER FUNCTION app.tg_bank_match_cancel_guard() OWNER TO app_owner;
ALTER FUNCTION app.tg_bank_match_expense_lock() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_bank_match_cancel_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.tg_bank_match_expense_lock() FROM PUBLIC;

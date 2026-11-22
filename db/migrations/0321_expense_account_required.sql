-- L2 DEP-02 option A. Every confirmation in an activated company's books must have a category
-- mapped to a postable CGNC account. Drafts and historical confirmations remain as recorded.
-- The original function and its idempotent wrapper share this status transition.
CREATE FUNCTION app.tg_expense_confirmation_account() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.ledger_settings s
                    WHERE s.company_id = NEW.company_id AND s.books_start IS NOT NULL) THEN
      RETURN NEW;
    END IF;

    -- A company-wide default is not an explicit mapping. Hold the selected mapping until the
    -- ledger builder posts, so a concurrent removal cannot make it fall back to the default.
    PERFORM 1
      FROM public.ledger_account_rules r
      JOIN public.ledger_accounts a ON a.company_id = r.company_id AND a.id = r.account_id
     WHERE r.company_id = NEW.company_id AND r.key = 'expense_default'
       AND r.scope_type = 'expense_category' AND r.scope_id = NEW.category_id AND r.vat_rate_bp IS NULL
       AND a.active AND NOT a.is_group
     FOR SHARE OF r, a;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'expense_category_account_required';
    END IF;
    RETURN NEW;
  END
  $$;

ALTER FUNCTION app.tg_expense_confirmation_account() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_expense_confirmation_account() FROM PUBLIC;

CREATE TRIGGER expense_confirmation_account
  BEFORE UPDATE OF status ON public.expenses
  FOR EACH ROW WHEN (NEW.status = 'confirmed' AND OLD.status <> 'confirmed')
  EXECUTE FUNCTION app.tg_expense_confirmation_account();

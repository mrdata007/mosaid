-- #509: Read-only users on Carnets (supplier_payments.view, e.g. comptable_lecture) see active
-- bank account labels (id, label, bankName only — no RIB/keys/balances), matching instrument_books_list().
-- Restated from 0991_issued_instruments.sql:49,200 (latest definitions).

ALTER POLICY cheque_book_account_lookup ON public.bank_accounts
  USING (company_id = (SELECT app.current_company_id())
         AND ((SELECT app.has_permission('supplier_payments.view')) OR (SELECT app.has_permission('cheques.issue'))));

CREATE OR REPLACE FUNCTION app.instrument_book_accounts() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
BEGIN
  PERFORM app._cheque_require('supplier_payments.view');
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'label',label,'bankName',bank_name) ORDER BY label,id),'[]')
            FROM public.bank_accounts WHERE company_id = app.current_company_id() AND active);
END $$;

ALTER FUNCTION app.instrument_book_accounts() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.instrument_book_accounts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.instrument_book_accounts() TO app_user;

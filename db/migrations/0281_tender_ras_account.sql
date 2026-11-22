-- Accounting owns the chart and its posting rules (0301/0302, L2 0319-0329).
-- Marchés can be installed first. Read the caller's effective rule when the ledger exists.
CREATE FUNCTION app.ras_receivable_rule(p_rate integer DEFAULT NULL) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE configured text;
BEGIN
  PERFORM app.require_permission('costs.view');
  IF to_regprocedure('app._ledger_rule(uuid,text,text,uuid,integer)') IS NOT NULL THEN
    EXECUTE 'SELECT a.code FROM app._ledger_rule($1,''vat_withheld'',NULL,NULL,$2) r
      JOIN public.ledger_accounts a ON (a.company_id,a.id)=(r.company_id,r.account_id)
      WHERE NOT (r.from_seed AND a.code=''34581'')'
      INTO configured USING app.current_company_id(),p_rate;
  END IF;
  RETURN configured;
END $$;
ALTER FUNCTION app.ras_receivable_rule(integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.ras_receivable_rule(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ras_receivable_rule(integer) TO app_user;

-- The close screen and unlock_period_once must consult the same VAT declaration rule.
-- Keep the two-argument helper private. The ledger reader supplies only a period id.
CREATE FUNCTION app._ledger_period_declared(p_period_id uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('ledger.view');
    RETURN app._ledger_period_declared(app.current_company_id(), p_period_id);
  END
  $$;

ALTER FUNCTION app._ledger_period_declared(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_period_declared(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._ledger_period_declared(uuid) TO app_user;

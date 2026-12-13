-- "Supprimer" may only retire a draft. "Annuler" also applies to sent quotes.
-- Check status while holding the same row lock as cancel_quote and keep its history.
CREATE FUNCTION app.cancel_quote(p_quote_id uuid, p_draft_only boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status app.quote_status;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    IF p_draft_only IS DISTINCT FROM false THEN
      SELECT q.status INTO v_status FROM public.quotes q
       WHERE q.company_id = app.current_company_id() AND q.id = p_quote_id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
      IF v_status <> 'draft' THEN RAISE EXCEPTION 'already_decided'; END IF;
    END IF;
    PERFORM app.cancel_quote(p_quote_id);
  END
  $$;

ALTER FUNCTION app.cancel_quote(uuid, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.cancel_quote(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cancel_quote(uuid, boolean) TO app_user;

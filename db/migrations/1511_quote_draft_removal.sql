-- "Supprimer" may only retire a draft. "Annuler" also applies to sent quotes.
-- Check status while holding the same row lock as cancel_quote and keep its history.
CREATE OR REPLACE FUNCTION app.cancel_quote(p_quote_id uuid, p_draft_only boolean) RETURNS void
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

-- A seller reviews the prices of a copy before creating it. Check the basis
-- actually used by the underlying write, in the same transaction as its event.
-- Replaying a successful event checks the original draft even if settings moved.
CREATE OR REPLACE FUNCTION app.create_quote_checked_once(
  p_event uuid, p_customer uuid, p_lines jsonb, p_project uuid, p_until date, p_expected_ttc boolean
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_id := app.create_quote_once(p_event, p_customer, p_lines, p_project, p_until);
    IF p_expected_ttc IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.quotes q WHERE q.company_id = app.current_company_id()
        AND q.id = v_id AND q.prices_include_vat = p_expected_ttc
    ) THEN
      RAISE EXCEPTION 'price_basis_changed';
    END IF;
    RETURN v_id;
  END
  $$;
ALTER FUNCTION app.create_quote_checked_once(uuid, uuid, jsonb, uuid, date, boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.create_quote_checked_once(uuid, uuid, jsonb, uuid, date, boolean) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.create_quote_checked_once(uuid, uuid, jsonb, uuid, date, boolean) TO app_user;

CREATE OR REPLACE FUNCTION app.create_invoice_checked_once(
  p_event uuid, p_customer uuid, p_lines jsonb, p_invoice date, p_due date, p_order uuid, p_expected_ttc boolean
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_id := app.create_invoice_once(p_event, p_customer, p_lines, p_invoice, p_due, p_order);
    IF p_expected_ttc IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.invoices i WHERE i.company_id = app.current_company_id()
        AND i.id = v_id AND i.prices_include_vat = p_expected_ttc
    ) THEN
      RAISE EXCEPTION 'price_basis_changed';
    END IF;
    RETURN v_id;
  END
  $$;
ALTER FUNCTION app.create_invoice_checked_once(uuid, uuid, jsonb, date, date, uuid, boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.create_invoice_checked_once(uuid, uuid, jsonb, date, date, uuid, boolean) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.create_invoice_checked_once(uuid, uuid, jsonb, date, date, uuid, boolean) TO app_user;

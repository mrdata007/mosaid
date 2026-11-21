-- R2-X5-001: Gate purchase-price, sale-price, and bank audit tables behind their respective
-- permissions in public.audit_read_rules, and mask plaintext bank_account RIB snapshots on
-- public.company_legal_details and public.bank_deposits.

INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES
  ('purchase_order_lines', 'purchase_prices.view'),
  ('receipt_lines', 'purchase_prices.view'),
  ('supplier_invoice_lines', 'purchase_prices.view'),
  ('item_sale_prices', 'sale_prices.view'),
  ('price_list_rules', 'sale_prices.view'),
  ('customer_item_prices', 'sale_prices.view'),
  ('quote_lines', 'sale_prices.view'),
  ('sales_order_lines', 'sale_prices.view'),
  ('invoice_lines', 'sale_prices.view'),
  ('bank_accounts', 'cash.manage'),
  ('bank_deposits', 'cash.manage')
ON CONFLICT DO NOTHING;

-- Extend app.audit_row_masked() to support company-keyed tables without an id column
-- (such as public.company_legal_details, whose primary key is company_id).
CREATE OR REPLACE FUNCTION app.audit_row_masked() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_old jsonb;
    v_new jsonb;
    v_row jsonb;
    v_company uuid;
    v_id text;
    v_column text;
    i integer;
  BEGIN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
      v_old := to_jsonb(OLD);
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      v_new := to_jsonb(NEW);
    END IF;
    IF TG_OP = 'UPDATE' AND v_old = v_new THEN
      RETURN NULL;
    END IF;

    v_row := coalesce(v_new, v_old);
    v_company := (v_row ->> 'company_id')::uuid;
    IF v_row ? 'id' THEN
      v_id := v_row ->> 'id';
    ELSE
      v_id := v_row ->> 'company_id';
    END IF;
    IF v_company IS NULL OR v_id IS NULL OR TG_NARGS = 0 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    FOR i IN 0 .. TG_NARGS - 1 LOOP
      v_column := TG_ARGV[i];
      IF NOT (v_row ? v_column) THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      v_old := jsonb_set(v_old, ARRAY[v_column], '"[masqué]"', false);
      v_new := jsonb_set(v_new, ARRAY[v_column], '"[masqué]"', false);
    END LOOP;

    INSERT INTO public.audit_log (company_id, table_name, row_id, action, old_row, new_row, user_id, device_id)
    VALUES (v_company, TG_TABLE_NAME, v_id, lower(TG_OP), v_old, v_new, app.current_user_id(), app.current_device_id());
    RETURN NULL;
  END
  $$;
ALTER FUNCTION app.audit_row_masked() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.audit_row_masked() FROM PUBLIC;

DROP TRIGGER audit_row ON public.company_legal_details;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.company_legal_details
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('bank_account');

DROP TRIGGER audit_row ON public.bank_deposits;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.bank_deposits
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('bank_account');

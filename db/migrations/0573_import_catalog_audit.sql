-- Preserve the same read permissions on catalog history as on the current values.
INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES
  ('item_catalog_costs', 'costs.view'),
  ('item_default_sale_vat', 'sale_prices.view');

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.item_catalog_costs
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('item_id');

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.item_default_sale_vat
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('item_id');

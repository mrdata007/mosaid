-- Mask private fields in new employee snapshots. Previously written audit rows
-- stay immutable and remain subject to their existing audit permissions.
DROP TRIGGER audit_row ON public.employees;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.employees
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('id_number', 'hourly_cost_centimes', 'day_rate_centimes');

-- Bank snapshots already omit private key and ciphertext fields. Require the
-- same permission as the sanitized bank-account list in addition to audit.view.
INSERT INTO public.audit_read_rules (table_name, permission_code)
VALUES ('bank_accounts', 'cash.manage');

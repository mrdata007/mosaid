-- 1153: Fix #104 — expose invoice_number and invoice_date from app.public_payments()
-- so contracts.view users without sales.view see private / non-decree contracts and
-- posted invoice numbers (matching app.holdbacks_list and app.contract_invoiced_ttc).
-- Source: app.public_payments() from db/migrations/0134_payment_clocks.sql (lines 328-347,
-- only and last-applied definition on origin/main).

DROP FUNCTION app.public_payments();
CREATE FUNCTION app.public_payments()
  RETURNS TABLE (decompte_id uuid, decompte_number integer, contract_id uuid, contract_number text, customer_id uuid, invoice_id uuid,
                 under_decree boolean, filed_on date, service_fait_on date, service_fait_deemed boolean, due_on date, suspended_days integer,
                 paid_on date, days_late integer, base_centimes bigint, interest_centimes bigint, missing_quarters text[],
                 invoice_number text, invoice_date date)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('contracts.view');
    RETURN QUERY
      SELECT d.id, d.number, k.id, k.number, k.customer_id, p.invoice_id, p.under_decree, p.filed_on, p.service_fait_on,
             p.service_fait_deemed, p.due_on, p.suspended_days, p.paid_on, p.days_late, p.base_centimes, p.interest_centimes,
             p.missing_quarters, i.display_number, i.invoice_date
        FROM public.decomptes d
        JOIN public.contracts k ON k.id = d.contract_id
        CROSS JOIN LATERAL app._payment_delay(d.id) p
        LEFT JOIN public.invoices i ON i.company_id = d.company_id AND i.id = p.invoice_id
       WHERE d.company_id = app.current_company_id() AND d.status = 'facture'
       ORDER BY p.days_late DESC NULLS LAST, k.number, d.number;
  END
  $$;

ALTER FUNCTION app.public_payments() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.public_payments() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.public_payments() TO app_user;

-- A copy omits audit_log. Preserve only the fact that a cleared certificate was
-- previously entered. This flag carries no date and is never used to assess validity.
ALTER TABLE public.companies ADD COLUMN arf_prior_entry boolean NOT NULL DEFAULT false;
ALTER TABLE public.suppliers ADD COLUMN arf_prior_entry boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION app._cgi_arf_was_recorded(p_company uuid,p_supplier uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,app,public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.companies c WHERE p_supplier IS NULL AND c.id=p_company AND c.arf_prior_entry
  ) OR EXISTS (
    SELECT 1 FROM public.suppliers s WHERE s.company_id=p_company AND s.id=p_supplier AND s.arf_prior_entry
  ) OR EXISTS (
    SELECT 1 FROM app.cgi_arf_history h
     WHERE h.company_id=p_company AND h.supplier_id IS NOT DISTINCT FROM p_supplier
  ) OR EXISTS (
    SELECT 1 FROM public.audit_log a
     WHERE a.company_id=p_company
       AND a.table_name=CASE WHEN p_supplier IS NULL THEN 'companies' ELSE 'suppliers' END
       AND a.row_id=coalesce(p_supplier,p_company)::text
       AND (a.old_row->>'tax_certificate_date' IS NOT NULL OR a.new_row->>'tax_certificate_date' IS NOT NULL)
  )
$$;

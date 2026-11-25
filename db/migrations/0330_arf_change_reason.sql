-- Only an explicitly recorded renewal can carry a displaced certificate into
-- a new assessment. Existing current dates and frozen settlement evidence stay
-- as recorded. A former date alone cannot establish why it was displaced.
ALTER TABLE app.cgi_arf_history ADD COLUMN documented_renewal boolean NOT NULL DEFAULT false;

CREATE TABLE app.cgi_arf_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  supplier_id uuid,
  prior_issued_on date,
  new_issued_on date,
  reason text NOT NULL CHECK (reason IN ('renewal','correction')),
  FOREIGN KEY (company_id,supplier_id) REFERENCES public.suppliers(company_id,id) ON DELETE CASCADE,
  CHECK (prior_issued_on IS DISTINCT FROM new_issued_on)
);
ALTER TABLE app.cgi_arf_changes OWNER TO app_owner;
REVOKE ALL ON TABLE app.cgi_arf_changes FROM PUBLIC,app_user;
CREATE TRIGGER audit_row AFTER INSERT ON app.cgi_arf_changes
FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- A legacy clear can leave neither a current certificate nor a history row.
-- Its dated owning-record audit proves prior entry, never prior validity.
CREATE FUNCTION app._cgi_arf_was_recorded(p_company uuid,p_supplier uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,app,public AS $$
  SELECT EXISTS (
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
ALTER FUNCTION app._cgi_arf_was_recorded(uuid,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_arf_was_recorded(uuid,uuid) FROM PUBLIC,app_user;

CREATE FUNCTION app.supplier_arf_was_recorded(p_supplier uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public AS $$
DECLARE company uuid:=app.current_company_id();
BEGIN
  PERFORM app.require_permission('partners.view');
  RETURN EXISTS (
    SELECT 1 FROM public.suppliers s WHERE s.company_id=company AND s.id=p_supplier
      AND (s.tax_certificate_date IS NOT NULL OR app._cgi_arf_was_recorded(company,p_supplier))
  );
END $$;
ALTER FUNCTION app.supplier_arf_was_recorded(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.supplier_arf_was_recorded(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.supplier_arf_was_recorded(uuid) TO app_user;

-- All owning-record setters invoke this function under the party row lock.
CREATE OR REPLACE FUNCTION app._cgi_record_arf_change(p_company uuid,p_supplier uuid,p_old date,p_new date,p_change text)
RETURNS void LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,app,public AS $$
BEGIN
  IF p_change IS NOT NULL AND p_change NOT IN ('renewal','correction') THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF p_old IS NOT DISTINCT FROM p_new THEN RETURN; END IF;
  IF p_change IS NULL AND (p_old IS NOT NULL OR app._cgi_arf_was_recorded(p_company,p_supplier)) THEN
    RAISE EXCEPTION 'arf_change_reason_required';
  END IF;
  IF p_change='renewal' AND (p_new IS NULL OR p_new<p_old) THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF p_change IS NOT NULL THEN
    INSERT INTO app.cgi_arf_changes(company_id,supplier_id,prior_issued_on,new_issued_on,reason)
    VALUES (p_company,p_supplier,p_old,p_new,p_change);
  END IF;
  IF p_old IS NOT NULL THEN
    INSERT INTO app.cgi_arf_history AS h(company_id,supplier_id,issued_on,retracted,documented_renewal)
    VALUES (p_company,p_supplier,p_old,p_change='correction',p_change='renewal')
    ON CONFLICT (company_id,supplier_id,issued_on) DO UPDATE
      SET retracted=EXCLUDED.retracted,documented_renewal=EXCLUDED.documented_renewal
      WHERE (h.retracted,h.documented_renewal) IS DISTINCT FROM (EXCLUDED.retracted,EXCLUDED.documented_renewal);
  END IF;
  IF p_new IS NOT NULL THEN
    UPDATE app.cgi_arf_history SET retracted=false
      WHERE company_id=p_company AND supplier_id IS NOT DISTINCT FROM p_supplier AND issued_on=p_new AND retracted;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION app._cgi_arf_as_of(p_company uuid,p_supplier uuid,p_current date,p_payment_day date)
RETURNS date LANGUAGE sql STABLE SET search_path=pg_catalog,app,public AS $$
  SELECT greatest(
    CASE WHEN p_current<=p_payment_day THEN p_current END,
    (SELECT max(h.issued_on) FROM app.cgi_arf_history h
      WHERE h.company_id=p_company AND h.supplier_id IS NOT DISTINCT FROM p_supplier AND h.issued_on<=p_payment_day
        AND h.documented_renewal AND NOT h.retracted)
  )
$$;

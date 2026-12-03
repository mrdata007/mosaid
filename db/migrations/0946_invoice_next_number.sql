-- FW1 (UX audit MOS-UX-004): the confirmation sheet before Confirmer on a draft invoice or credit note says which
-- printed number the document will get. app.invoice_next_number(uuid) is a READ: the next number of the document's
-- own counter (document_counters 'sales_invoice' / 'sales_credit_note', year of the date the posting will use:
-- the draft's date, else today in Casablanca, as app.post_invoice / app.post_credit_note), printed with the
-- company's format (app._company_display_number). It takes no lock and writes nothing, so it is only what the
-- number will be if nobody else posts first; the posting itself still takes the counter (0003, gap-free).
-- sales.post (the people who may press Confirmer). A posted / cancelled document or an opening item -> NULL.
-- New function; nothing redefined.
CREATE FUNCTION app.invoice_next_number(p_invoice_id uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    v_doc text;
    v_year integer;
    v_last integer;
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF i.status <> 'draft' OR i.kind NOT IN ('invoice', 'credit_note') THEN
      RETURN NULL;
    END IF;
    v_doc := CASE WHEN i.kind = 'invoice' THEN 'sales_invoice' ELSE 'sales_credit_note' END;
    v_year := extract(year FROM coalesce(i.invoice_date, app.today()))::integer;
    SELECT dc.last_number INTO v_last FROM public.document_counters dc
     WHERE dc.company_id = v_company AND dc.doc_type = v_doc AND dc.year = v_year;
    RETURN app._company_display_number(i.kind, v_year, coalesce(v_last, 0) + 1);
  END
  $$;
ALTER FUNCTION app.invoice_next_number(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.invoice_next_number(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.invoice_next_number(uuid) TO app_user;

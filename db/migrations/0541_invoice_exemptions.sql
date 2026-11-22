-- Art. 145: freeze each exempt line's legal basis before numbering a sales invoice.
ALTER TABLE public.invoice_lines ADD COLUMN vat_exemption_code text
  CHECK (vat_exemption_code IS NULL OR (length(btrim(vat_exemption_code)) BETWEEN 1 AND 80));
GRANT SELECT(vat_exemption_code,vat_exemption_note) ON public.invoice_lines TO app_user;

CREATE OR REPLACE FUNCTION app._write_invoice_lines(p_invoice_id uuid, p_include_vat boolean, p_order_id uuid, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_lines app.sales_line[];
    u app.sales_line;
    v_ol uuid;
  BEGIN
    v_lines := ARRAY(SELECT x FROM app._sales_lines(p_lines, p_include_vat, ARRAY['sales_order_line_id', 'vat_exemption_note', 'vat_exemption_code']) x);
    DELETE FROM public.invoice_lines WHERE company_id = v_company AND invoice_id = p_invoice_id;
    FOREACH u IN ARRAY v_lines LOOP
      v_ol := app._j_uuid(u.extra, 'sales_order_line_id');
      IF v_ol IS NOT NULL AND (p_order_id IS NULL OR NOT EXISTS (
           SELECT 1 FROM public.sales_order_lines ol
            WHERE ol.company_id = v_company AND ol.id = v_ol AND ol.sales_order_id = p_order_id
              AND ol.item_id IS NOT DISTINCT FROM u.item_id)) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        sales_order_line_id, vat_exemption_note, vat_exemption_code)
      VALUES (v_company, p_invoice_id, u.position, u.item_id, u.description, u.unit_id, u.qty, u.qty_base,
              u.unit_price_centimes, u.vat_rate_bp, u.ht_centimes, u.vat_centimes, u.ttc_centimes,
              v_ol, app._j_text(u.extra, 'vat_exemption_note'), app._j_text(u.extra, 'vat_exemption_code'));
    END LOOP;
    UPDATE public.invoices i
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
      FROM (SELECT coalesce(sum(x.ht_centimes), 0)::bigint AS ht, coalesce(sum(x.vat_centimes), 0)::bigint AS vat,
                   coalesce(sum(x.ttc_centimes), 0)::bigint AS ttc
              FROM unnest(v_lines) x) s
     WHERE i.id = p_invoice_id;
  END
  $$;

CREATE OR REPLACE FUNCTION app._invoice_text(p_invoice_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object('position', l.position, 'description', l.description,
                                                 'vat_rate_bp', l.vat_rate_bp, 'vat_exemption_note', l.vat_exemption_note, 'vat_exemption_code', l.vat_exemption_code)
                              ORDER BY l.position), '[]'::jsonb)
      FROM public.invoice_lines l WHERE l.company_id = app.current_company_id() AND l.invoice_id = p_invoice_id
  $$;


CREATE FUNCTION app.tg_exemption_credit_source() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, public, pg_temp AS $$
BEGIN
  SELECT l.vat_exemption_code, l.vat_exemption_note INTO NEW.vat_exemption_code, NEW.vat_exemption_note
    FROM public.invoice_lines l WHERE l.company_id=NEW.company_id AND l.id=NEW.corrects_line_id;
  RETURN NEW;
END $$;
CREATE TRIGGER exemption_credit_source BEFORE INSERT ON public.invoice_lines
  FOR EACH ROW WHEN (NEW.corrects_line_id IS NOT NULL) EXECUTE FUNCTION app.tg_exemption_credit_source();

CREATE FUNCTION app.tg_validate_sales_exemptions() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.invoice_lines l WHERE l.company_id=NEW.company_id AND l.invoice_id=NEW.id
    AND l.vat_rate_bp=0 AND (nullif(btrim(l.vat_exemption_code),'') IS NULL OR nullif(btrim(l.vat_exemption_note),'') IS NULL)) THEN
    RAISE EXCEPTION 'vat_exemption_required';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_exemption_on_post BEFORE UPDATE OF status ON public.invoices
  FOR EACH ROW WHEN (NEW.kind='invoice' AND NEW.status='posted' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION app.tg_validate_sales_exemptions();

ALTER FUNCTION app.tg_exemption_credit_source() OWNER TO app_owner;
ALTER FUNCTION app.tg_validate_sales_exemptions() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_exemption_credit_source(), app.tg_validate_sales_exemptions() FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.tg_decompte_invoice_locked() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_inv uuid := CASE WHEN TG_TABLE_NAME = 'invoices' THEN OLD.id WHEN TG_OP = 'INSERT' THEN NEW.invoice_id ELSE OLD.invoice_id END;
  BEGIN
    IF TG_TABLE_NAME='invoice_lines' AND TG_OP='UPDATE' THEN
      IF (to_jsonb(NEW)-'vat_exemption_code'-'vat_exemption_note') = (to_jsonb(OLD)-'vat_exemption_code'-'vat_exemption_note') THEN
        RETURN NEW;
      END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM public.decomptes d WHERE d.invoice_id = v_inv) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END
  $$;

-- Exemption-only edits also work on lines supplied by a delivery note or décompte.
-- Prices, links and quantities remain subject to the original draft update function.
CREATE FUNCTION app.update_invoice_exemptions(p_id uuid,p_header jsonb,p_lines jsonb,p_exemptions jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
DECLARE doc public.invoices; change jsonb; prior jsonb;
BEGIN
  PERFORM app.update_invoice_draft(p_id,p_header,p_lines);
  IF p_exemptions IS NULL THEN RETURN; END IF;
  IF p_lines IS NOT NULL OR jsonb_typeof(p_exemptions)<>'array' THEN RAISE EXCEPTION 'invalid_event'; END IF;
  SELECT * INTO STRICT doc FROM public.invoices WHERE id=p_id AND company_id=app.current_company_id() FOR UPDATE;
  prior := app._invoice_text(p_id);
  FOR change IN SELECT value FROM jsonb_array_elements(p_exemptions) LOOP
    UPDATE public.invoice_lines SET vat_exemption_code=nullif(btrim(change->>'code'),''),
      vat_exemption_note=nullif(btrim(change->>'reason'),'')
      WHERE company_id=doc.company_id AND invoice_id=p_id AND id=(change->>'lineId')::uuid AND vat_rate_bp=0;
    IF NOT FOUND THEN RAISE EXCEPTION 'invalid_event'; END IF;
  END LOOP;
  IF prior IS DISTINCT FROM app._invoice_text(p_id) THEN
    UPDATE public.text_checks SET status='superseded' WHERE company_id=doc.company_id AND subject_type='invoice' AND subject_id=p_id AND status='waiting';
    UPDATE public.invoices SET text_rev=text_rev+1 WHERE id=p_id;
  END IF;
END $$;
ALTER FUNCTION app.update_invoice_exemptions(uuid,jsonb,jsonb,jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.update_invoice_exemptions(uuid,jsonb,jsonb,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.update_invoice_exemptions(uuid,jsonb,jsonb,jsonb) TO app_user;

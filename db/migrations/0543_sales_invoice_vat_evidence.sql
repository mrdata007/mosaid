-- Statutory sales-document evidence. The posted line and the approved text keep the same proof.
ALTER TABLE public.invoice_lines
  ADD COLUMN IF NOT EXISTS vat_exemption_article text,
  ADD COLUMN IF NOT EXISTS vat_exemption_reference text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.invoice_lines'::regclass AND conname='invoice_line_vat_exemption_check') THEN
    ALTER TABLE public.invoice_lines ADD CONSTRAINT invoice_line_vat_exemption_check CHECK (
      (vat_exemption_article IS NULL AND vat_exemption_reference IS NULL) OR
      (vat_rate_bp=0 AND vat_exemption_article IS NOT NULL AND vat_exemption_article IN ('91','92','94')
       AND vat_exemption_reference IS NOT NULL AND length(vat_exemption_reference)<=300 AND vat_exemption_reference ~ '[^[:space:]]'));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION app._invoice_text(p_invoice_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=app,public,pg_temp AS $$
  SELECT coalesce(jsonb_agg((jsonb_build_object('position',l.position,'description',l.description,
    'vat_rate_bp',l.vat_rate_bp,'vat_exemption_note',l.vat_exemption_note) ||
    CASE WHEN l.vat_exemption_article IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
      'vat_exemption_article',l.vat_exemption_article,'vat_exemption_reference',l.vat_exemption_reference) END)
    ORDER BY l.position),'[]'::jsonb)
  FROM public.invoice_lines l WHERE l.company_id=app.current_company_id() AND l.invoice_id=p_invoice_id
$$;

CREATE OR REPLACE FUNCTION app._check_invoice_vat_exemptions(p_company uuid,p_invoice uuid,p_require_all boolean)
RETURNS void LANGUAGE plpgsql STABLE SET search_path=app,public,pg_temp AS $$
BEGIN
  IF p_require_all AND EXISTS (SELECT FROM public.invoice_lines l WHERE l.company_id=p_company
    AND l.invoice_id=p_invoice AND l.vat_rate_bp=0 AND (l.vat_exemption_article IS NULL OR l.vat_exemption_reference IS NULL))
  THEN RAISE EXCEPTION 'vat_exemption_required'; END IF;
END $$;
ALTER FUNCTION app._check_invoice_vat_exemptions(uuid,uuid,boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._check_invoice_vat_exemptions(uuid,uuid,boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.tg_require_sales_vat_exemption() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
BEGIN
  PERFORM app._check_invoice_vat_exemptions(NEW.company_id,NEW.id,true);
  RETURN NEW;
END $$;
ALTER FUNCTION app.tg_require_sales_vat_exemption() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_require_sales_vat_exemption() FROM PUBLIC;
DROP TRIGGER IF EXISTS invoice_vat_exemption_required ON public.invoices;
CREATE TRIGGER invoice_vat_exemption_required BEFORE UPDATE OF status ON public.invoices
  FOR EACH ROW WHEN (NEW.kind='invoice' AND NEW.status='posted' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION app.tg_require_sales_vat_exemption();

-- A linked credit reverses the original line's legal basis and frozen reference.
CREATE OR REPLACE FUNCTION app.tg_credit_note_copy_vat_exemption() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    SELECT l.vat_exemption_article, l.vat_exemption_reference
      INTO NEW.vat_exemption_article, NEW.vat_exemption_reference
      FROM public.invoice_lines l
     WHERE l.company_id = NEW.company_id AND l.id = NEW.corrects_line_id;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_credit_note_copy_vat_exemption() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_credit_note_copy_vat_exemption() FROM PUBLIC;

DROP TRIGGER IF EXISTS credit_note_copy_vat_exemption ON public.invoice_lines;
CREATE TRIGGER credit_note_copy_vat_exemption BEFORE INSERT ON public.invoice_lines
  FOR EACH ROW WHEN (NEW.corrects_line_id IS NOT NULL AND NEW.vat_rate_bp = 0)
  EXECUTE FUNCTION app.tg_credit_note_copy_vat_exemption();

-- A décompte's frozen commercial amounts still cannot change. An authorized draft
-- metadata save can add the VAT proof without rewriting the décompte or its figures.
CREATE OR REPLACE FUNCTION app.tg_decompte_invoice_locked() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_inv uuid := CASE WHEN TG_TABLE_NAME = 'invoices' THEN OLD.id WHEN TG_OP = 'INSERT' THEN NEW.invoice_id ELSE OLD.invoice_id END;
    v_vat_fields text[] := ARRAY['vat_exemption_article', 'vat_exemption_reference', 'vat_exemption_note'];
  BEGIN
    IF TG_TABLE_NAME = 'invoice_lines' AND TG_OP = 'UPDATE'
       AND (to_jsonb(NEW) - v_vat_fields) = (to_jsonb(OLD) - v_vat_fields)
       AND to_jsonb(NEW) ->> 'vat_exemption_article' IS NOT NULL THEN
      RETURN NEW; -- invoice_lines_immutable separately refuses updates to booked lines
    END IF;
    IF EXISTS (SELECT 1 FROM public.decomptes d WHERE d.invoice_id = v_inv) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END
  $$;

CREATE OR REPLACE FUNCTION app._invoice_vat_exemption_entries(p_exemptions jsonb)
  RETURNS TABLE (line_id uuid, article text, reference text)
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_entry jsonb;
    v_seen uuid[] := '{}';
  BEGIN
    PERFORM app._json_array(p_exemptions);
    IF jsonb_array_length(p_exemptions) = 0 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    FOR v_entry IN SELECT value FROM jsonb_array_elements(p_exemptions) LOOP
      PERFORM app._json_keys(v_entry, ARRAY['line_id', 'article', 'reference']);
      line_id := app._j_uuid(v_entry, 'line_id');
      article := app._j_text(v_entry, 'article');
      reference := nullif(regexp_replace(app._j_text(v_entry, 'reference'), '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
      IF line_id IS NULL OR line_id = ANY(v_seen) OR article IS NULL OR article NOT IN ('91', '92', '94')
         OR reference IS NULL OR length(reference) > 300 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_seen := array_append(v_seen, line_id);
      RETURN NEXT;
    END LOOP;
  END
  $$;
ALTER FUNCTION app._invoice_vat_exemption_entries(jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._invoice_vat_exemption_entries(jsonb) FROM PUBLIC;

-- Draft-only proof save through the ordinary invoices.update operation. The note forms
-- part of the existing Checker snapshot. Change the revision once per real proof change.
CREATE OR REPLACE FUNCTION app.update_invoice_draft(p_invoice_id uuid, p_header jsonb, p_lines jsonb, p_exemptions jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_entry record;
    v_before jsonb;
  BEGIN
    IF p_exemptions IS NOT NULL AND p_lines IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_event'; -- replacements receive new line ids
    END IF;
    PERFORM app.update_invoice_draft(p_invoice_id, p_header, p_lines);
    IF p_exemptions IS NULL THEN
      RETURN;
    END IF;

    -- update_invoice_draft has already checked sales.manage and locked this company draft.
    v_company := app.current_company_id();
    v_before := app._invoice_text(p_invoice_id);
    FOR v_entry IN SELECT * FROM app._invoice_vat_exemption_entries(p_exemptions) LOOP
      IF NOT EXISTS (
        SELECT 1 FROM public.invoice_lines l
         WHERE l.company_id = v_company AND l.invoice_id = p_invoice_id AND l.id = v_entry.line_id AND l.vat_rate_bp = 0
      ) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;

      UPDATE public.invoice_lines l
         SET vat_exemption_article = v_entry.article,
             vat_exemption_reference = v_entry.reference,
             vat_exemption_note = format('Art. %s CGI — %s', v_entry.article, v_entry.reference)
       WHERE l.company_id = v_company AND l.invoice_id = p_invoice_id AND l.id = v_entry.line_id
         AND (l.vat_exemption_article, l.vat_exemption_reference, l.vat_exemption_note)
             IS DISTINCT FROM (v_entry.article, v_entry.reference, format('Art. %s CGI — %s', v_entry.article, v_entry.reference));
    END LOOP;
    IF app._invoice_text(p_invoice_id) IS DISTINCT FROM v_before THEN
      UPDATE public.invoices SET text_rev = text_rev + 1 WHERE company_id = v_company AND id = p_invoice_id;
      UPDATE public.text_checks SET status = 'superseded'
       WHERE company_id = v_company AND subject_type = 'invoice' AND subject_id = p_invoice_id AND status = 'waiting';
    END IF;
  END
  $$;
ALTER FUNCTION app.update_invoice_draft(uuid, jsonb, jsonb, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.update_invoice_draft(uuid, jsonb, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.update_invoice_draft(uuid, jsonb, jsonb, jsonb) TO app_user;

-- Proof must be saved and part of the requested revision before a new check can open.
CREATE OR REPLACE FUNCTION app.request_invoice_check(p_invoice_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    v_id uuid;
    v_status app.check_status;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF i.kind <> 'invoice' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF i.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._check_invoice_vat_exemptions(v_company, i.id, true);
    SELECT c.id, c.status INTO v_id, v_status FROM public.text_checks c
     WHERE c.company_id = v_company AND c.subject_type = 'invoice' AND c.subject_id = i.id AND c.subject_rev = i.text_rev;
    IF v_id IS NOT NULL THEN
      IF v_status IN ('waiting', 'approved') THEN
        RETURN v_id;
      END IF;
      RAISE EXCEPTION 'already_decided';
    END IF;
    RETURN app._open_text_check('invoice', i.id, i.text_rev,
      jsonb_build_object('customer_id', i.customer_id, 'payment_terms_text', i.payment_terms_text, 'lines', app._invoice_text(i.id)));
  END
  $$;

-- Posting can confirm identical proof supplied by the client, but cannot alter a draft's
-- checked text. The original posting function remains the authority for the approval.
CREATE OR REPLACE FUNCTION app.post_invoice(p_invoice_id uuid, p_deliver_location_id uuid, p_vat_exemptions jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    v_entry record;
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF i.kind <> 'invoice' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF i.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._require_invoicing_live();
    PERFORM app._check_invoice_vat_exemptions(v_company, i.id, true);

    IF p_vat_exemptions IS NOT NULL THEN
      FOR v_entry IN SELECT * FROM app._invoice_vat_exemption_entries(p_vat_exemptions) LOOP
        IF NOT EXISTS (
          SELECT 1 FROM public.invoice_lines l
           WHERE l.company_id = v_company AND l.invoice_id = i.id AND l.id = v_entry.line_id AND l.vat_rate_bp = 0
             AND (l.vat_exemption_article, l.vat_exemption_reference) = (v_entry.article, v_entry.reference)
        ) THEN
          RAISE EXCEPTION 'vat_exemption_required';
        END IF;
      END LOOP;
    END IF;
    RETURN app.post_invoice(p_invoice_id, p_deliver_location_id);
  END
  $$;
ALTER FUNCTION app.post_invoice(uuid, uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.post_invoice(uuid, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_invoice(uuid, uuid, jsonb) TO app_user;

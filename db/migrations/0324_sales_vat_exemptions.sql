-- L2 VTE-01. A posted sale keeps the article and reference on each exempt line.
-- Existing lines are left intact, including lines on already posted invoices.

ALTER TABLE public.invoice_lines
  ADD COLUMN vat_exemption_article text,
  ADD COLUMN vat_exemption_reference text,
  ADD CONSTRAINT invoice_line_vat_exemption_check CHECK (
    (vat_exemption_article IS NULL AND vat_exemption_reference IS NULL)
    OR (vat_rate_bp = 0
        AND vat_exemption_article IS NOT NULL AND vat_exemption_article IN ('91', '92', '94')
        AND vat_exemption_reference IS NOT NULL AND length(vat_exemption_reference) <= 300
        AND vat_exemption_reference ~ '[^[:space:]]')
  );

CREATE FUNCTION app._sales_vat_exemption_kind(p_article text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE p_article WHEN '91' THEN 'art91_without_deduction'
                          WHEN '92' THEN 'art92_with_deduction'
                          WHEN '94' THEN 'art94_suspension' END
  $$;
ALTER FUNCTION app._sales_vat_exemption_kind(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._sales_vat_exemption_kind(text) FROM PUBLIC;

-- A linked credit reverses the original line's legal basis and frozen reference.
CREATE FUNCTION app.tg_credit_note_copy_vat_exemption() RETURNS trigger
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

CREATE TRIGGER credit_note_copy_vat_exemption BEFORE INSERT ON public.invoice_lines
  FOR EACH ROW WHEN (NEW.corrects_line_id IS NOT NULL AND NEW.vat_rate_bp = 0)
  EXECUTE FUNCTION app.tg_credit_note_copy_vat_exemption();

CREATE FUNCTION app.tg_require_sales_vat_exemption() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NEW.kind = 'invoice' AND EXISTS (
      SELECT 1 FROM public.invoice_lines l
       WHERE l.company_id = NEW.company_id AND l.invoice_id = NEW.id AND l.vat_rate_bp = 0
         AND l.vat_exemption_article IS NULL
    ) THEN
      RAISE EXCEPTION 'vat_exemption_required';
    END IF;

    INSERT INTO public.ledger_document_options
      (company_id, target_type, target_id, exemption_kind, invoice_id, line_position, line_desc)
    SELECT l.company_id, 'invoice_line', l.id, app._sales_vat_exemption_kind(l.vat_exemption_article),
           l.invoice_id, l.position, l.description
      FROM public.invoice_lines l
     WHERE l.company_id = NEW.company_id AND l.invoice_id = NEW.id AND l.vat_exemption_article IS NOT NULL
    ON CONFLICT (company_id, target_type, target_id) DO UPDATE SET
      exemption_kind = EXCLUDED.exemption_kind, invoice_id = EXCLUDED.invoice_id,
      line_position = EXCLUDED.line_position, line_desc = EXCLUDED.line_desc, created_at = now();
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_require_sales_vat_exemption() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_require_sales_vat_exemption() FROM PUBLIC;

CREATE TRIGGER invoice_vat_exemption_required BEFORE UPDATE OF status ON public.invoices
  FOR EACH ROW WHEN (OLD.status = 'draft' AND NEW.status = 'posted' AND NEW.kind IN ('invoice', 'credit_note'))
  EXECUTE FUNCTION app.tg_require_sales_vat_exemption();

-- Before posting, the sale's article can be chosen again. After posting, a ledger-only
-- retag cannot contradict the legal proof recorded on the source line. Older uncited
-- postings keep the existing option-set rules.
CREATE FUNCTION app.tg_guard_frozen_sales_vat_exemption() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF EXISTS (
      SELECT 1
        FROM public.invoice_lines l
        JOIN public.invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
       WHERE l.company_id = NEW.company_id AND l.id = NEW.target_id AND i.status = 'posted'
         AND l.vat_exemption_article IS NOT NULL
         AND NEW.exemption_kind IS DISTINCT FROM app._sales_vat_exemption_kind(l.vat_exemption_article)
    ) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_guard_frozen_sales_vat_exemption() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_guard_frozen_sales_vat_exemption() FROM PUBLIC;

CREATE TRIGGER ledger_option_frozen_sales_vat_exemption BEFORE INSERT OR UPDATE ON public.ledger_document_options
  FOR EACH ROW WHEN (NEW.target_type = 'invoice_line')
  EXECUTE FUNCTION app.tg_guard_frozen_sales_vat_exemption();

-- Keep the existing two-argument posting function as the single authority for posting.
-- Lock the draft before editing its lines, and let a refused post roll back all metadata.
CREATE FUNCTION app.post_invoice(p_invoice_id uuid, p_deliver_location_id uuid, p_vat_exemptions jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    v_entry jsonb;
    v_line uuid;
    v_article text;
    v_reference text;
    v_seen uuid[] := '{}';
  BEGIN
    IF p_vat_exemptions IS NULL THEN
      RETURN app.post_invoice(p_invoice_id, p_deliver_location_id);
    END IF;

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

    PERFORM app._json_array(p_vat_exemptions);
    IF jsonb_array_length(p_vat_exemptions) = 0 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    FOR v_entry IN SELECT value FROM jsonb_array_elements(p_vat_exemptions) LOOP
      PERFORM app._json_keys(v_entry, ARRAY['line_id', 'article', 'reference']);
      v_line := app._j_uuid(v_entry, 'line_id');
      v_article := app._j_text(v_entry, 'article');
      v_reference := nullif(regexp_replace(app._j_text(v_entry, 'reference'), '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
      IF v_line IS NULL OR v_line = ANY(v_seen) OR v_article IS NULL OR v_article NOT IN ('91', '92', '94')
         OR v_reference IS NULL OR length(v_reference) > 300 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_seen := array_append(v_seen, v_line);

      UPDATE public.invoice_lines l
         SET vat_exemption_article = v_article,
             vat_exemption_reference = v_reference,
             vat_exemption_note = format('Art. %s CGI — %s', v_article, v_reference)
       WHERE l.company_id = v_company AND l.invoice_id = p_invoice_id AND l.id = v_line AND l.vat_rate_bp = 0;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END LOOP;

    RETURN app.post_invoice(p_invoice_id, p_deliver_location_id);
  END
  $$;
ALTER FUNCTION app.post_invoice(uuid, uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.post_invoice(uuid, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_invoice(uuid, uuid, jsonb) TO app_user;

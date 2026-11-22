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

-- Historical evidence remains ledger-only. The reference and its attribution are
-- separate from the immutable invoice and its Checker snapshot.
ALTER TABLE public.ledger_document_options
  ADD COLUMN exemption_reference text,
  ADD COLUMN exemption_recorded_by uuid,
  ADD COLUMN exemption_recorded_at timestamptz,
  ADD CONSTRAINT ledger_sales_exemption_reference_check CHECK (
    (exemption_reference IS NULL AND exemption_recorded_by IS NULL AND exemption_recorded_at IS NULL)
    OR (target_type = 'invoice_line' AND exemption_kind IN ('art91_without_deduction', 'art92_with_deduction', 'art94_suspension')
        AND exemption_reference IS NOT NULL AND length(exemption_reference) <= 300
        AND exemption_reference ~ '[^[:space:]]' AND exemption_recorded_by IS NOT NULL AND exemption_recorded_at IS NOT NULL)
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

-- Keep an explicit ledger-only out-of-scope classification visible as a refusal.
-- Sales cannot turn that basis into a statutory exemption by submitting proof fields.
CREATE FUNCTION app._check_invoice_vat_exemptions(p_company uuid, p_invoice uuid, p_require_all boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_live boolean;
  BEGIN
    IF p_require_all THEN
      SELECT s.live INTO v_live FROM public.ledger_settings s WHERE s.company_id = p_company FOR SHARE;
      IF v_live IS DISTINCT FROM true THEN
        RETURN;
      END IF;
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.invoice_lines l
       WHERE l.company_id = p_company AND l.invoice_id = p_invoice AND l.vat_rate_bp = 0
         AND app._ledger_vat_exempt_kind(l.company_id, l.id, l.invoice_id, l.position, l.description) = 'out_of_scope'
    ) THEN
      RAISE EXCEPTION 'vat_exemption_out_of_scope';
    END IF;
    IF p_require_all AND EXISTS (
      SELECT 1 FROM public.invoice_lines l
       WHERE l.company_id = p_company AND l.invoice_id = p_invoice AND l.vat_rate_bp = 0
         AND l.vat_exemption_article IS NULL
    ) THEN
      RAISE EXCEPTION 'vat_exemption_required';
    END IF;
  END
  $$;
ALTER FUNCTION app._check_invoice_vat_exemptions(uuid, uuid, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._check_invoice_vat_exemptions(uuid, uuid, boolean) FROM PUBLIC;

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
  DECLARE
    v_live boolean;
  BEGIN
    IF NEW.kind = 'invoice' THEN
      PERFORM app._check_invoice_vat_exemptions(NEW.company_id, NEW.id, true);
    ELSE
      SELECT s.live INTO v_live FROM public.ledger_settings s WHERE s.company_id = NEW.company_id FOR SHARE;
      IF v_live AND EXISTS (
        SELECT 1
          FROM public.invoice_lines credit
          LEFT JOIN public.invoice_lines original ON original.company_id = credit.company_id AND original.id = credit.corrects_line_id
          LEFT JOIN public.ledger_document_options proof
            ON proof.company_id = original.company_id AND proof.target_type = 'invoice_line' AND proof.target_id = original.id
         WHERE credit.company_id = NEW.company_id AND credit.invoice_id = NEW.id AND credit.vat_rate_bp = 0
           AND original.vat_exemption_article IS NULL AND proof.exemption_reference IS NULL
      ) THEN
        RAISE EXCEPTION 'vat_exemption_credit_source_required';
      END IF;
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
    IF NEW.kind = 'credit_note' THEN
      -- A credit against a legacy line uses the original paper evidence in the
      -- ledger while its own issued text remains governed by the source document.
      INSERT INTO public.ledger_document_options
        (company_id, target_type, target_id, exemption_kind, invoice_id, line_position, line_desc,
         exemption_reference, exemption_recorded_by, exemption_recorded_at)
      SELECT l.company_id, 'invoice_line', l.id, o.exemption_kind, l.invoice_id, l.position, l.description,
             o.exemption_reference, o.exemption_recorded_by, o.exemption_recorded_at
        FROM public.invoice_lines l
        JOIN public.ledger_document_options o
          ON o.company_id = l.company_id AND o.target_type = 'invoice_line' AND o.target_id = l.corrects_line_id
       WHERE l.company_id = NEW.company_id AND l.invoice_id = NEW.id AND l.vat_rate_bp = 0
         AND l.vat_exemption_article IS NULL AND o.exemption_reference IS NOT NULL
      ON CONFLICT (company_id, target_type, target_id) DO UPDATE SET
        exemption_kind = EXCLUDED.exemption_kind, exemption_reference = EXCLUDED.exemption_reference,
        exemption_recorded_by = EXCLUDED.exemption_recorded_by, exemption_recorded_at = EXCLUDED.exemption_recorded_at;
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_require_sales_vat_exemption() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_require_sales_vat_exemption() FROM PUBLIC;

CREATE TRIGGER invoice_vat_exemption_required BEFORE UPDATE OF status ON public.invoices
  FOR EACH ROW WHEN (OLD.status = 'draft' AND NEW.status = 'posted' AND NEW.kind IN ('invoice', 'credit_note'))
  EXECUTE FUNCTION app.tg_require_sales_vat_exemption();

-- The generic option setter never overwrites a protected legal classification,
-- including a fallback option tied to the same position and description.
CREATE FUNCTION app.tg_guard_frozen_sales_vat_exemption() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_line public.invoice_lines%ROWTYPE;
    v_existing record;
  BEGIN
    SELECT l.* INTO v_line
      FROM public.invoice_lines l
      JOIN public.invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
     WHERE l.company_id = NEW.company_id AND l.id = NEW.target_id AND i.status = 'posted';
    IF NOT FOUND THEN
      RETURN NEW;
    END IF;
    IF v_line.vat_exemption_article IS NOT NULL
       AND NEW.exemption_kind IS DISTINCT FROM app._sales_vat_exemption_kind(v_line.vat_exemption_article) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;

    SELECT o.target_id, o.exemption_kind, o.exemption_reference INTO v_existing
      FROM public.ledger_document_options o
     WHERE o.company_id = NEW.company_id AND o.target_type = 'invoice_line'
       AND (o.target_id = NEW.target_id OR (o.invoice_id = v_line.invoice_id
            AND o.line_position = v_line.position AND o.line_desc = v_line.description))
     ORDER BY (o.target_id = NEW.target_id) DESC, o.created_at DESC
     LIMIT 1;
    IF FOUND AND (v_existing.exemption_kind = 'out_of_scope' OR v_existing.exemption_reference IS NOT NULL) THEN
      IF TG_OP = 'INSERT' AND v_existing.target_id <> NEW.target_id AND NEW.exemption_reference IS NULL THEN
        RAISE EXCEPTION 'immutable_row';
      END IF;
      IF TG_OP = 'UPDATE' AND (NEW.exemption_kind IS DISTINCT FROM OLD.exemption_kind
         OR NEW.exemption_reference IS DISTINCT FROM OLD.exemption_reference)
         AND (NEW.exemption_reference IS NULL OR NEW.exemption_reference IS NOT DISTINCT FROM OLD.exemption_reference) THEN
        RAISE EXCEPTION 'immutable_row';
      END IF;
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_guard_frozen_sales_vat_exemption() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_guard_frozen_sales_vat_exemption() FROM PUBLIC;

CREATE TRIGGER ledger_option_frozen_sales_vat_exemption BEFORE INSERT OR UPDATE ON public.ledger_document_options
  FOR EACH ROW WHEN (NEW.target_type = 'invoice_line')
  EXECUTE FUNCTION app.tg_guard_frozen_sales_vat_exemption();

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

CREATE FUNCTION app._invoice_vat_exemption_entries(p_exemptions jsonb)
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
      IF line_id IS NULL OR line_id = ANY(v_seen) OR app._sales_vat_exemption_kind(article) IS NULL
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
CREATE FUNCTION app.update_invoice_draft(p_invoice_id uuid, p_header jsonb, p_lines jsonb, p_exemptions jsonb) RETURNS void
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
    PERFORM app._check_invoice_vat_exemptions(v_company, p_invoice_id, false);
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
CREATE FUNCTION app.post_invoice(p_invoice_id uuid, p_deliver_location_id uuid, p_vat_exemptions jsonb) RETURNS integer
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

-- Same owner transition serves activation, dry-run and resume. Read only invoice
-- events that the ledger is about to replay, with the settings row already locked.
CREATE FUNCTION app.tg_ledger_sales_exemption_activation_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_invoice uuid;
    v_line uuid;
    v_out_of_scope boolean;
  BEGIN
    SELECT i.id, l.id, coalesce(k.kind = 'out_of_scope', false)
      INTO v_invoice, v_line, v_out_of_scope
      FROM app._ledger_pending_events(NEW.company_id) p
      JOIN public.invoices i ON i.company_id = NEW.company_id AND i.id = p.source_id
      JOIN public.invoice_lines l ON l.company_id = i.company_id AND l.invoice_id = i.id
      CROSS JOIN LATERAL (
        SELECT app._ledger_vat_exempt_kind(l.company_id, l.id, l.invoice_id, l.position, l.description) AS kind
      ) k
     WHERE p.source_type = 'invoice' AND p.source_event = 'post' AND p.event_date >= NEW.books_start
       AND i.kind IN ('invoice', 'credit_note') AND l.vat_rate_bp = 0
       AND (k.kind = 'out_of_scope' OR (l.vat_exemption_article IS NULL AND NOT EXISTS (
         SELECT 1 FROM public.ledger_document_options o
          WHERE o.company_id = l.company_id AND o.target_type = 'invoice_line' AND o.target_id = l.id
            AND o.exemption_reference IS NOT NULL
       )))
     ORDER BY (k.kind = 'out_of_scope') DESC NULLS LAST, i.invoice_date, i.id, l.position
     LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION USING
        MESSAGE = CASE WHEN v_out_of_scope THEN 'vat_exemption_activation_out_of_scope' ELSE 'vat_exemption_activation_required' END,
        DETAIL = format('invoice_id=%s invoice_line_id=%s', v_invoice, v_line);
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_ledger_sales_exemption_activation_guard() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_ledger_sales_exemption_activation_guard() FROM PUBLIC;

CREATE TRIGGER ledger_sales_exemption_activation_guard BEFORE UPDATE OF live ON public.ledger_settings
  FOR EACH ROW WHEN (NEW.live AND NOT OLD.live AND NEW.books_start IS NOT NULL)
  EXECUTE FUNCTION app.tg_ledger_sales_exemption_activation_guard();

-- Accountant-only supplementary proof or deliberate correction of an issued 0% line.
-- The ledger options audit trigger records the former classification and reference.
CREATE FUNCTION app.set_ledger_document_option_once(
  p_event uuid, p_target_type text, p_target_id uuid, p_option text, p_value text, p_reference text
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_line public.invoice_lines%ROWTYPE;
    v_invoice public.invoices%ROWTYPE;
    v_id uuid;
    v_reference text;
    v_hash text;
    v_decl date;
    v_reg text;
  BEGIN
    IF p_reference IS NULL THEN
      RETURN app.set_ledger_document_option_once(p_event, p_target_type, p_target_id, p_option, p_value);
    END IF;
    PERFORM app.require_permission('ledger.setup');
    v_company := app.current_company_id();
    v_reference := nullif(regexp_replace(p_reference, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
    IF p_target_type IS DISTINCT FROM 'invoice_line' OR p_option IS DISTINCT FROM 'exemption_kind'
       OR p_value IS NULL OR p_value NOT IN ('art91_without_deduction', 'art92_with_deduction', 'art94_suspension')
       OR v_reference IS NULL OR length(v_reference) > 300 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_hash := md5(jsonb_build_array(p_target_id, p_value, v_reference)::text);
    v_id := app._event_begin(p_event, 'ledger_sales_exemption_reference', v_hash);
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;

    -- Serialize the cutoff read and proof write with declaration (0311).
    PERFORM pg_advisory_xact_lock(hashtextextended('ledger_vat_declare:' || v_company::text, 41));
    SELECT * INTO v_line FROM public.invoice_lines l WHERE l.company_id = v_company AND l.id = p_target_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO v_invoice FROM public.invoices i WHERE i.company_id = v_company AND i.id = v_line.invoice_id FOR UPDATE;
    IF v_invoice.status <> 'posted' OR v_line.vat_rate_bp <> 0 OR v_line.vat_exemption_article IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- The same freeze as the existing invoice-line option setter (0311).
    v_decl := app._ledger_vat_declared_through(v_company);
    v_reg := (app._ledger_vat_cfg(v_company, v_invoice.invoice_date)).vat_regime;
    IF v_decl IS NOT NULL AND (
         (v_reg = 'debit' AND v_invoice.invoice_date <= v_decl)
         OR (v_reg <> 'debit' AND EXISTS (
           SELECT 1 FROM public.payment_allocations al
            WHERE al.company_id = v_company AND al.invoice_id = v_invoice.id
              AND app._ledger_vat_pay_eff(al.company_id, al.payment_id) <= v_decl
         ))) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    INSERT INTO public.ledger_document_options
      (company_id, target_type, target_id, exemption_kind, invoice_id, line_position, line_desc,
       exemption_reference, exemption_recorded_by, exemption_recorded_at)
    VALUES (v_company, 'invoice_line', p_target_id, p_value, v_line.invoice_id, v_line.position, v_line.description,
            v_reference, app.current_user_id(), now())
    ON CONFLICT (company_id, target_type, target_id) DO UPDATE SET
      exemption_kind = EXCLUDED.exemption_kind, invoice_id = EXCLUDED.invoice_id,
      line_position = EXCLUDED.line_position, line_desc = EXCLUDED.line_desc,
      exemption_reference = EXCLUDED.exemption_reference, exemption_recorded_by = EXCLUDED.exemption_recorded_by,
      exemption_recorded_at = EXCLUDED.exemption_recorded_at, created_at = now()
    RETURNING id INTO v_id;
    RETURN app._event_end(p_event, 'ledger_sales_exemption_reference', v_hash, v_id);
  END
  $$;
ALTER FUNCTION app.set_ledger_document_option_once(uuid, text, uuid, text, text, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_ledger_document_option_once(uuid, text, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_ledger_document_option_once(uuid, text, uuid, text, text, text) TO app_user;

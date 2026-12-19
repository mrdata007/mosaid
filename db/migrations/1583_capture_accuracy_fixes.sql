-- 1583: Capture accuracy counter fixes (follow-up to #843 / 1582_capture_accuracy_counter.sql).
-- Additive migration — does NOT modify 1582_capture_accuracy_counter.sql.
--
-- Fixes:
--   1. Preserve AI's originally suggested supplier in public.inbox_items.suggested_partner_id
--      so confirming the exact AI-suggested supplier via inbox_create_draft / inbox_verified_bill_once
--      (which overwrite match_basis = 'manual') counts as approvedUnchanged rather than approvedEdited.
--   2. Check ALL public.supplier_invoice_lines fields (description, qty, line_total_centimes,
--      item_id IS NULL, unit_id IS NULL, project_id IS NULL, vat_centimes, vat_rate_bp).
--      Note: app._inbox_bill_lines inserts vat_centimes = NULL and confirm_supplier_invoice requires
--      vat_centimes NOT NULL (totals_mismatch), so line vat_centimes compares coalesce(..., 0) to
--      match header vat_centimes semantics in 1582 (a 0-VAT invoice stays approvedUnchanged; entering
--      any non-zero VAT when AI extracted none counts as approvedEdited). vat_rate_bp is optional on
--      confirmation, so it uses strict IS NOT DISTINCT FROM.
--   3. Judge receipts on the FINAL Finance public.expenses row (linked_expense_id):
--      rejected -> rejected, proposed/needs_check/missing -> pendingDraft, confirmed -> compare
--      total_centimes, vat_centimes, vat_rate_bp, expense_date against capture_results.reading.
--      Window filtering uses coalesce(e.decided_at, si.decided_at, cr.decided_at, r.decided_at, r.created_at).

-- ---------------------------------------------------------------------------------------------
-- 1. Preserve originally suggested supplier on public.inbox_items
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.inbox_items ADD COLUMN suggested_partner_id uuid;

-- Backfill existing non-manual supplier matches (same frozen-trigger pattern as 1222_inbox_hr_gatekeeper.sql).
ALTER TABLE public.inbox_items DISABLE TRIGGER inbox_items_frozen;
UPDATE public.inbox_items
   SET suggested_partner_id = partner_id
 WHERE partner_type = 'supplier'
   AND partner_id IS NOT NULL
   AND coalesce(match_basis, '') <> 'manual';
ALTER TABLE public.inbox_items ENABLE TRIGGER inbox_items_frozen;

-- ---------------------------------------------------------------------------------------------
-- 2. Restate intake.apply_reading (from 1579_capture.sql) to store suggested_partner_id
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION intake.apply_reading(p_item uuid, p_payload jsonb, p_model text, p_input_tokens integer, p_output_tokens integer,
                                                p_cost_micro_usd bigint) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
    c uuid;
    f jsonb;
    conf jsonb;
    v_class text;
    v_ice text;
    v_name text;
    v_ref text;
    v_date text;
    v_due text;
    v_total bigint;
    v_vat bigint;
    v_lines jsonb;
    v_low text[] := '{}';
    v_reason text;
    v_supplier uuid;
    v_basis text;
    v_ai uuid;
    v_status text;
    x jsonb;
  BEGIN
    SELECT * INTO r FROM public.inbox_items i WHERE i.id = p_item AND i.status = 'reading' FOR UPDATE;
    IF NOT FOUND THEN
      RETURN 'stale';
    END IF;
    c := r.company_id;
    IF NOT intake._as_sender(r) THEN
      UPDATE public.inbox_items SET status = 'not_read', check_reason = 'sender_no_right', next_attempt_at = NULL WHERE id = r.id;
      RETURN 'not_read';
    END IF;
    IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' OR p_model IS NULL OR btrim(p_model) = ''
       OR p_input_tokens IS NULL OR p_input_tokens < 0 OR p_output_tokens IS NULL OR p_output_tokens < 0
       OR p_cost_micro_usd IS NULL OR p_cost_micro_usd < 0 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    INSERT INTO public.ai_proposals (company_id, kind, source_ref, model, input_tokens, output_tokens, cost_micro_usd, payload, created_by)
    VALUES (c, 'inbox_read', 'inbox:' || r.id::text, left(p_model, 100), p_input_tokens, p_output_tokens, p_cost_micro_usd,
            p_payload, r.sender_user_id)
    RETURNING id INTO v_ai;

    v_class := p_payload ->> 'class';
    IF v_class IS NULL OR v_class NOT IN ('supplier_invoice', 'delivery_slip', 'payment_proof', 'customer_order', 'other', 'unreadable') THEN
      v_class := 'unreadable';
      v_reason := 'bad_reading';
    END IF;
    f := CASE WHEN jsonb_typeof(p_payload -> 'fields') = 'object' THEN p_payload -> 'fields' ELSE '{}'::jsonb END;
    conf := CASE WHEN jsonb_typeof(p_payload -> 'confidence') = 'object' THEN p_payload -> 'confidence' ELSE '{}'::jsonb END;

    -- Each field: kept only when it has the right shape.
    v_name := CASE WHEN jsonb_typeof(f -> 'partnerName') = 'string' THEN left(btrim(f ->> 'partnerName'), 200) END;
    v_ice := CASE WHEN jsonb_typeof(f -> 'partnerIce') = 'string' AND app.is_valid_ice(regexp_replace(f ->> 'partnerIce', '\s', '', 'g'))
                  THEN regexp_replace(f ->> 'partnerIce', '\s', '', 'g') END;
    IF v_ice IS NOT NULL AND EXISTS (SELECT 1 FROM public.company_legal_details d WHERE d.company_id = c AND d.ice = v_ice) THEN
      v_ice := NULL; -- our own ICE (the buyer's block of the paper)
    END IF;
    v_ref := CASE WHEN jsonb_typeof(f -> 'reference') = 'string' THEN nullif(left(btrim(f ->> 'reference'), 60), '') END;
    v_date := CASE WHEN jsonb_typeof(f -> 'documentDate') = 'string' AND f ->> 'documentDate' ~ '^\d{4}-\d{2}-\d{2}$' THEN f ->> 'documentDate' END;
    v_due := CASE WHEN jsonb_typeof(f -> 'dueDate') = 'string' AND f ->> 'dueDate' ~ '^\d{4}-\d{2}-\d{2}$' THEN f ->> 'dueDate' END;
    BEGIN
      IF v_date IS NOT NULL AND (v_date::date > app.today() OR v_date::date < date '2000-01-01') THEN
        v_date := NULL;
        v_low := array_append(v_low, 'documentDate');
      END IF;
    EXCEPTION WHEN data_exception THEN
      v_date := NULL;
      v_low := array_append(v_low, 'documentDate');
    END;
    BEGIN
      IF v_due IS NOT NULL AND v_due::date < date '2000-01-01' THEN
        v_due := NULL;
      END IF;
    EXCEPTION WHEN data_exception THEN
      v_due := NULL;
    END;
    v_total := CASE WHEN jsonb_typeof(f -> 'totalCentimes') = 'number' AND (f ->> 'totalCentimes') ~ '^[0-9]{1,13}$' THEN (f ->> 'totalCentimes')::bigint END;
    v_vat := CASE WHEN jsonb_typeof(f -> 'vatCentimes') = 'number' AND (f ->> 'vatCentimes') ~ '^[0-9]{1,13}$' THEN (f ->> 'vatCentimes')::bigint END;
    IF v_total IS NOT NULL AND v_vat IS NOT NULL AND v_vat > v_total THEN
      v_vat := NULL;
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
             'description', CASE WHEN jsonb_typeof(l -> 'description') = 'string' THEN left(btrim(l ->> 'description'), 200) END,
             'qty', CASE WHEN jsonb_typeof(l -> 'qty') = 'number' AND (l ->> 'qty') ~ '^[0-9]{1,9}(\.[0-9]{1,3})?$' AND (l ->> 'qty')::numeric > 0
                         THEN l -> 'qty' END,
             'totalCentimes', CASE WHEN jsonb_typeof(l -> 'totalCentimes') = 'number' AND (l ->> 'totalCentimes') ~ '^[0-9]{1,13}$'
                                   THEN l -> 'totalCentimes' END)) ORDER BY n), '[]'::jsonb)
      INTO v_lines
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_payload -> 'lines') = 'array' THEN p_payload -> 'lines' ELSE '[]'::jsonb END)
           WITH ORDINALITY AS e (l, n)
     WHERE n <= 200 AND jsonb_typeof(l) = 'object';
    -- Confidence under 0.8 on the three fields that matter.
    IF jsonb_typeof(conf -> 'totalCentimes') = 'number' AND (conf ->> 'totalCentimes')::numeric < 0.8 THEN v_low := array_append(v_low, 'totalCentimes'); END IF;
    IF jsonb_typeof(conf -> 'documentDate') = 'number' AND (conf ->> 'documentDate')::numeric < 0.8 THEN v_low := array_append(v_low, 'documentDate'); END IF;
    IF jsonb_typeof(conf -> 'reference') = 'number' AND (conf ->> 'reference')::numeric < 0.8 THEN v_low := array_append(v_low, 'reference'); END IF;

    x := jsonb_strip_nulls(jsonb_build_object('partnerName', v_name, 'partnerIce', v_ice, 'reference', v_ref, 'documentDate', v_date,
                                              'dueDate', v_due, 'totalCentimes', v_total, 'vatCentimes', v_vat))
         || jsonb_build_object('lines', v_lines, 'lowConfidence', to_jsonb(ARRAY(SELECT DISTINCT u FROM unnest(v_low) AS u ORDER BY 1)));

    -- Supplier: ICE exact -> matched; else the normalised name exact -> suggested (a person ticks it).
    IF v_class IN ('supplier_invoice', 'delivery_slip') THEN
      IF v_ice IS NOT NULL THEN
        SELECT s.id INTO v_supplier FROM public.suppliers s WHERE s.company_id = c AND s.ice = v_ice;
        IF v_supplier IS NOT NULL THEN v_basis := 'ice'; END IF;
      END IF;
      IF v_supplier IS NULL AND app._norm_partner_name(v_name) IS NOT NULL THEN
        SELECT s.id INTO v_supplier FROM public.suppliers s
         WHERE s.company_id = c
           AND (app._norm_partner_name(s.legal_name) = app._norm_partner_name(v_name) OR app._norm_partner_name(s.name) = app._norm_partner_name(v_name))
         ORDER BY s.created_at LIMIT 1;
        IF v_supplier IS NOT NULL THEN v_basis := 'name'; END IF;
      END IF;
      IF v_class = 'supplier_invoice' AND v_supplier IS NOT NULL AND v_ref IS NOT NULL
         AND EXISTS (SELECT 1 FROM public.supplier_invoices s
                      WHERE s.company_id = c AND s.supplier_id = v_supplier AND lower(s.supplier_ref) = lower(v_ref)
                        AND s.status <> 'rejected') THEN
        v_reason := 'duplicate_ref';
      ELSIF v_supplier IS NULL THEN
        v_reason := 'no_supplier';
      ELSIF v_basis = 'name' THEN
        v_reason := 'partner_suggested';
      ELSIF NOT app.has_permission('purchases.draft') THEN
        v_reason := 'no_draft_right';
      END IF;
    ELSIF v_class = 'unreadable' THEN
      v_reason := coalesce(v_reason, 'unreadable');
    END IF;

    -- Spec (plan D4 checks): a field read with low confidence (or dropped) -> a person checks, no draft.
    IF v_reason IS NULL AND cardinality(v_low) > 0 AND v_class IN ('supplier_invoice', 'delivery_slip') THEN
      v_reason := 'low_confidence';
    END IF;
    -- 1579 (Capture): invoice captures never auto-draft; keep in needs_check until a human taps Approve.
    IF r.capture_mode = 'invoice' THEN
      v_reason := coalesce(v_reason, 'capture_review');
    END IF;
    v_status := CASE WHEN v_reason IS NOT NULL THEN 'needs_check'
                     WHEN v_class IN ('supplier_invoice', 'delivery_slip') THEN 'drafted'
                     ELSE 'proposed' END;
    UPDATE public.inbox_items
       SET class = v_class, extracted = x, ai_proposal_id = v_ai, next_attempt_at = NULL,
           status = CASE WHEN v_status = 'drafted' THEN 'proposed' ELSE v_status END,
           check_reason = CASE WHEN v_status = 'needs_check' THEN v_reason
                               WHEN cardinality(v_low) > 0 THEN 'low_confidence' END,
           partner_type = CASE WHEN v_supplier IS NOT NULL THEN 'supplier' END,
           partner_id = v_supplier,
           suggested_partner_id = v_supplier,
           match_basis = v_basis
     WHERE id = r.id
     RETURNING * INTO r;
    IF v_status = 'drafted' THEN
      -- Review F6: a draft maker that refuses never sends the item back to the reader (cost).
      BEGIN
        PERFORM app._inbox_make_draft(r, v_supplier);
      EXCEPTION WHEN raise_exception THEN
        UPDATE public.inbox_items SET status = 'needs_check', check_reason = 'draft_failed' WHERE id = r.id;
        v_status := 'needs_check';
      END;
    END IF;
    RETURN v_status;
  END
  $$;

ALTER FUNCTION intake.apply_reading(uuid, jsonb, text, integer, integer, bigint) OWNER TO app_owner;
REVOKE ALL ON FUNCTION intake.apply_reading(uuid, jsonb, text, integer, integer, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION intake.apply_reading(uuid, jsonb, text, integer, integer, bigint) TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- 3. Restate app.capture_accuracy_stats with fixes 1, 2, and 3
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.capture_accuracy_stats(p_days integer DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_invoice jsonb;
    v_receipt jsonb;
    v_handwritten jsonb;
    v_stock_photo jsonb;
    v_total jsonb;
  BEGIN
    PERFORM app._payroll_wall();
    IF NOT (app.has_permission('inbox.view') OR app.is_owner()) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_days IS NOT NULL AND p_days NOT BETWEEN 1 AND 3650 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    c := app.current_company_id();

    WITH classified AS (
      SELECT
        r.capture_mode AS mode,
        CASE
          -- Supplier invoices (r.capture_mode = 'invoice')
          WHEN r.capture_mode = 'invoice' AND r.status = 'rejected' THEN 'rejected'
          WHEN r.capture_mode = 'invoice' AND r.linked_type = 'supplier_invoice' AND si.id IS NOT NULL THEN
            CASE
              WHEN si.status = 'rejected' THEN 'rejected'
              WHEN si.status IN ('proposed', 'needs_check') THEN 'pendingDraft'
              WHEN si.status = 'confirmed' THEN
                CASE
                  WHEN si.supplier_id IS NOT DISTINCT FROM coalesce(
                         r.suggested_partner_id,
                         CASE WHEN coalesce(r.match_basis, '') <> 'manual' THEN r.partner_id END
                       )
                   AND nullif(btrim(si.supplier_ref), '') IS NOT DISTINCT FROM nullif(btrim(r.extracted ->> 'reference'), '')
                   AND to_char(si.invoice_date, 'YYYY-MM-DD') IS NOT DISTINCT FROM nullif(btrim(r.extracted ->> 'documentDate'), '')
                   AND to_char(si.due_date, 'YYYY-MM-DD') IS NOT DISTINCT FROM nullif(btrim(r.extracted ->> 'dueDate'), '')
                   AND si.total_centimes::numeric IS NOT DISTINCT FROM (
                         CASE WHEN jsonb_typeof(r.extracted -> 'totalCentimes') = 'number'
                              THEN (r.extracted ->> 'totalCentimes')::numeric END
                       )
                   AND coalesce(si.vat_centimes, 0)::numeric = coalesce(
                         CASE WHEN jsonb_typeof(r.extracted -> 'vatCentimes') = 'number'
                              THEN (r.extracted ->> 'vatCentimes')::numeric END,
                         0::numeric
                       )
                   AND (
                     CASE
                       WHEN jsonb_typeof(r.extracted -> 'lines') IS DISTINCT FROM 'array'
                         THEN (SELECT count(*)
                                 FROM public.supplier_invoice_lines sil
                                WHERE sil.company_id = c AND sil.supplier_invoice_id = si.id) = 0
                       WHEN jsonb_array_length(r.extracted -> 'lines') = 0
                         THEN (SELECT count(*)
                                 FROM public.supplier_invoice_lines sil
                                WHERE sil.company_id = c AND sil.supplier_invoice_id = si.id) = 0
                       ELSE (
                         (SELECT count(*)
                            FROM public.supplier_invoice_lines sil
                           WHERE sil.company_id = c AND sil.supplier_invoice_id = si.id)
                         = jsonb_array_length(r.extracted -> 'lines')
                         AND NOT EXISTS (
                           SELECT 1
                             FROM (
                               SELECT
                                 row_number() OVER (ORDER BY sil.position) AS pos,
                                 coalesce(btrim(sil.description), '') AS description,
                                 sil.qty AS qty,
                                 sil.line_total_centimes::numeric AS total_centimes,
                                 sil.item_id AS item_id,
                                 sil.unit_id AS unit_id,
                                 sil.project_id AS project_id,
                                 coalesce(sil.vat_centimes, 0)::numeric AS vat_centimes,
                                 sil.vat_rate_bp::numeric AS vat_rate_bp
                               FROM public.supplier_invoice_lines sil
                               WHERE sil.company_id = c AND sil.supplier_invoice_id = si.id
                             ) db_lines
                             FULL OUTER JOIN (
                               SELECT
                                 e.n AS pos,
                                 coalesce(btrim(e.l ->> 'description'), '') AS description,
                                 CASE WHEN jsonb_typeof(e.l -> 'qty') = 'number'
                                      THEN (e.l ->> 'qty')::numeric END AS qty,
                                 CASE WHEN jsonb_typeof(e.l -> 'totalCentimes') = 'number'
                                      THEN (e.l ->> 'totalCentimes')::numeric END AS total_centimes,
                                 coalesce(
                                   CASE WHEN jsonb_typeof(e.l -> 'vatCentimes') = 'number'
                                        THEN (e.l ->> 'vatCentimes')::numeric END,
                                   0::numeric
                                 ) AS vat_centimes,
                                 CASE WHEN jsonb_typeof(e.l -> 'vatRateBp') = 'number'
                                      THEN (e.l ->> 'vatRateBp')::numeric END AS vat_rate_bp
                               FROM jsonb_array_elements(
                                 CASE WHEN jsonb_typeof(r.extracted -> 'lines') = 'array' THEN r.extracted -> 'lines' ELSE '[]'::jsonb END
                               ) WITH ORDINALITY AS e (l, n)
                             ) ai_lines
                               ON db_lines.pos = ai_lines.pos
                            WHERE db_lines.pos IS NULL
                               OR ai_lines.pos IS NULL
                               OR db_lines.description IS DISTINCT FROM ai_lines.description
                               OR db_lines.qty IS DISTINCT FROM ai_lines.qty
                               OR db_lines.total_centimes IS DISTINCT FROM ai_lines.total_centimes
                               OR db_lines.item_id IS NOT NULL
                               OR db_lines.unit_id IS NOT NULL
                               OR db_lines.project_id IS NOT NULL
                               OR db_lines.vat_centimes IS DISTINCT FROM ai_lines.vat_centimes
                               OR db_lines.vat_rate_bp IS DISTINCT FROM ai_lines.vat_rate_bp
                         )
                       )
                     END
                   )
                  THEN 'approvedUnchanged'
                  ELSE 'approvedEdited'
                END
              ELSE NULL
            END
          WHEN r.capture_mode = 'invoice' THEN NULL

          -- Other Capture modes: receipt, handwritten, stock_photo
          WHEN cr.status = 'rejected' OR r.status = 'rejected' THEN 'rejected'
          WHEN cr.status = 'approved' AND cr.mode = 'receipt' AND cr.target = 'expense' THEN
            CASE
              WHEN e.status = 'rejected' THEN 'rejected'
              WHEN e.status IN ('proposed', 'needs_check') OR e.id IS NULL THEN 'pendingDraft'
              WHEN e.status = 'confirmed' THEN
                CASE
                  WHEN e.total_centimes::numeric
                       IS NOT DISTINCT FROM
                       (CASE WHEN jsonb_typeof(cr.reading -> 'ttcCentimes') = 'number'
                             THEN (cr.reading ->> 'ttcCentimes')::numeric END)
                   AND e.vat_centimes::numeric
                       IS NOT DISTINCT FROM
                       (CASE WHEN jsonb_typeof(cr.reading -> 'vatCentimes') = 'number'
                             THEN (cr.reading ->> 'vatCentimes')::numeric END)
                   AND e.vat_rate_bp::numeric
                       IS NOT DISTINCT FROM
                       (CASE WHEN jsonb_typeof(cr.reading -> 'vatRateBp') = 'number'
                             THEN (cr.reading ->> 'vatRateBp')::numeric END)
                   AND to_char(e.expense_date, 'YYYY-MM-DD')
                       IS NOT DISTINCT FROM
                       nullif(btrim(cr.reading ->> 'date'), '')
                  THEN 'approvedUnchanged'
                  ELSE 'approvedEdited'
                END
              ELSE NULL
            END

          WHEN cr.status = 'approved' AND r.capture_mode = 'handwritten' THEN
            CASE
              WHEN cr.target IS NOT DISTINCT FROM coalesce(nullif(btrim(cr.reading ->> 'suggestedTarget'), ''), 'note')
               AND nullif(btrim(cr.approved ->> 'title'), '') IS NOT DISTINCT FROM nullif(btrim(cr.reading ->> 'title'), '')
               AND nullif(btrim(cr.approved ->> 'date'), '') IS NOT DISTINCT FROM nullif(btrim(cr.reading ->> 'date'), '')
               AND nullif(btrim(cr.approved ->> 'note_text'), '') IS NOT DISTINCT FROM nullif(btrim(cr.reading ->> 'noteText'), '')
               AND jsonb_array_length(CASE WHEN jsonb_typeof(cr.approved -> 'lines') = 'array' THEN cr.approved -> 'lines' ELSE '[]'::jsonb END)
                   = jsonb_array_length(CASE WHEN jsonb_typeof(cr.reading -> 'lines') = 'array' THEN cr.reading -> 'lines' ELSE '[]'::jsonb END)
               AND NOT EXISTS (
                 SELECT 1
                   FROM (
                     SELECT
                       e.n AS pos,
                       coalesce(btrim(e.l ->> 'text'), '') AS text,
                       CASE WHEN jsonb_typeof(e.l -> 'qty') = 'number' THEN (e.l ->> 'qty')::numeric END AS qty,
                       nullif(btrim(e.l ->> 'unit'), '') AS unit,
                       CASE WHEN jsonb_typeof(e.l -> 'amount_centimes') = 'number' THEN (e.l ->> 'amount_centimes')::numeric END AS amount_centimes
                     FROM jsonb_array_elements(
                       CASE WHEN jsonb_typeof(cr.approved -> 'lines') = 'array' THEN cr.approved -> 'lines' ELSE '[]'::jsonb END
                     ) WITH ORDINALITY AS e (l, n)
                   ) ap_lines
                   FULL OUTER JOIN (
                     SELECT
                       e.n AS pos,
                       coalesce(btrim(e.l ->> 'text'), '') AS text,
                       CASE WHEN jsonb_typeof(e.l -> 'qty') = 'number' THEN (e.l ->> 'qty')::numeric END AS qty,
                       nullif(btrim(e.l ->> 'unit'), '') AS unit,
                       CASE WHEN jsonb_typeof(e.l -> 'amountCentimes') = 'number' THEN (e.l ->> 'amountCentimes')::numeric END AS amount_centimes
                     FROM jsonb_array_elements(
                       CASE WHEN jsonb_typeof(cr.reading -> 'lines') = 'array' THEN cr.reading -> 'lines' ELSE '[]'::jsonb END
                     ) WITH ORDINALITY AS e (l, n)
                   ) rd_lines
                     ON ap_lines.pos = rd_lines.pos
                  WHERE ap_lines.pos IS NULL
                     OR rd_lines.pos IS NULL
                     OR ap_lines.text IS DISTINCT FROM rd_lines.text
                     OR ap_lines.qty IS DISTINCT FROM rd_lines.qty
                     OR ap_lines.unit IS DISTINCT FROM rd_lines.unit
                     OR ap_lines.amount_centimes IS DISTINCT FROM rd_lines.amount_centimes
               )
              THEN 'approvedUnchanged'
              ELSE 'approvedEdited'
            END

          WHEN cr.status = 'approved' AND r.capture_mode = 'stock_photo' THEN
            CASE
              WHEN nullif(btrim(cr.approved ->> 'location_hint'), '') IS NOT DISTINCT FROM nullif(btrim(cr.reading ->> 'locationHint'), '')
               AND jsonb_array_length(CASE WHEN jsonb_typeof(cr.approved -> 'items') = 'array' THEN cr.approved -> 'items' ELSE '[]'::jsonb END)
                   = jsonb_array_length(CASE WHEN jsonb_typeof(cr.reading -> 'items') = 'array' THEN cr.reading -> 'items' ELSE '[]'::jsonb END)
               AND NOT EXISTS (
                 SELECT 1
                   FROM (
                     SELECT
                       e.n AS pos,
                       coalesce(btrim(e.l ->> 'label'), '') AS label,
                       CASE WHEN jsonb_typeof(e.l -> 'estimate') = 'number' THEN (e.l ->> 'estimate')::numeric END AS estimate,
                       CASE WHEN jsonb_typeof(e.l -> 'min') = 'number' THEN (e.l ->> 'min')::numeric END AS min_qty,
                       CASE WHEN jsonb_typeof(e.l -> 'max') = 'number' THEN (e.l ->> 'max')::numeric END AS max_qty,
                       nullif(btrim(e.l ->> 'unit'), '') AS unit
                     FROM jsonb_array_elements(
                       CASE WHEN jsonb_typeof(cr.approved -> 'items') = 'array' THEN cr.approved -> 'items' ELSE '[]'::jsonb END
                     ) WITH ORDINALITY AS e (l, n)
                   ) ap_items
                   FULL OUTER JOIN (
                     SELECT
                       e.n AS pos,
                       coalesce(btrim(e.l ->> 'label'), '') AS label,
                       CASE WHEN jsonb_typeof(e.l -> 'estimate') = 'number' THEN (e.l ->> 'estimate')::numeric END AS estimate,
                       CASE WHEN jsonb_typeof(e.l -> 'min') = 'number' THEN (e.l ->> 'min')::numeric END AS min_qty,
                       CASE WHEN jsonb_typeof(e.l -> 'max') = 'number' THEN (e.l ->> 'max')::numeric END AS max_qty,
                       nullif(btrim(e.l ->> 'unit'), '') AS unit
                     FROM jsonb_array_elements(
                       CASE WHEN jsonb_typeof(cr.reading -> 'items') = 'array' THEN cr.reading -> 'items' ELSE '[]'::jsonb END
                     ) WITH ORDINALITY AS e (l, n)
                   ) rd_items
                     ON ap_items.pos = rd_items.pos
                  WHERE ap_items.pos IS NULL
                     OR rd_items.pos IS NULL
                     OR ap_items.label IS DISTINCT FROM rd_items.label
                     OR ap_items.estimate IS DISTINCT FROM rd_items.estimate
                     OR ap_items.min_qty IS DISTINCT FROM rd_items.min_qty
                     OR ap_items.max_qty IS DISTINCT FROM rd_items.max_qty
                     OR ap_items.unit IS DISTINCT FROM rd_items.unit
               )
              THEN 'approvedUnchanged'
              ELSE 'approvedEdited'
            END

          ELSE NULL
        END AS outcome
      FROM public.inbox_items r
      LEFT JOIN public.supplier_invoices si
        ON si.company_id = c
       AND r.capture_mode = 'invoice'
       AND r.linked_type = 'supplier_invoice'
       AND si.id = r.linked_id
      LEFT JOIN public.capture_results cr
        ON cr.company_id = c
       AND cr.item_id = r.id
      LEFT JOIN public.expenses e
        ON e.company_id = c
       AND cr.mode = 'receipt'
       AND cr.target = 'expense'
       AND e.id = cr.linked_expense_id
      WHERE r.company_id = c
        AND r.capture_mode IS NOT NULL
        AND r.hr_gate = 'clear'
        AND r.binned_at IS NULL
        AND (
          p_days IS NULL
          OR coalesce(e.decided_at, si.decided_at, cr.decided_at, r.decided_at, r.created_at) >= now() - make_interval(days => p_days)
        )
    ),
    modes AS (
      SELECT unnest(ARRAY['invoice', 'receipt', 'handwritten', 'stock_photo']) AS mode
    ),
    mode_counts AS (
      SELECT
        m.mode,
        count(*) FILTER (WHERE cl.outcome = 'approvedUnchanged')::int AS approved_unchanged,
        count(*) FILTER (WHERE cl.outcome = 'approvedEdited')::int AS approved_edited,
        count(*) FILTER (WHERE cl.outcome = 'rejected')::int AS rejected,
        count(*) FILTER (WHERE cl.outcome = 'pendingDraft')::int AS pending_draft
      FROM modes m
      LEFT JOIN classified cl ON cl.mode = m.mode
      GROUP BY m.mode
    ),
    buckets AS (
      SELECT
        mc.mode,
        jsonb_build_object(
          'approvedUnchanged', mc.approved_unchanged,
          'approvedEdited', mc.approved_edited,
          'rejected', mc.rejected,
          'pendingDraft', mc.pending_draft,
          'totalDecided', mc.approved_unchanged + mc.approved_edited + mc.rejected,
          'unchangedPct', CASE
            WHEN mc.approved_unchanged + mc.approved_edited + mc.rejected = 0 THEN NULL
            ELSE round(100.0 * mc.approved_unchanged / (mc.approved_unchanged + mc.approved_edited + mc.rejected))::int
          END
        ) AS bucket
      FROM mode_counts mc
    ),
    totals AS (
      SELECT
        coalesce(sum(mc.approved_unchanged), 0)::int AS approved_unchanged,
        coalesce(sum(mc.approved_edited), 0)::int AS approved_edited,
        coalesce(sum(mc.rejected), 0)::int AS rejected,
        coalesce(sum(mc.pending_draft), 0)::int AS pending_draft
      FROM mode_counts mc
    )
    SELECT
      (SELECT b.bucket FROM buckets b WHERE b.mode = 'invoice'),
      (SELECT b.bucket FROM buckets b WHERE b.mode = 'receipt'),
      (SELECT b.bucket FROM buckets b WHERE b.mode = 'handwritten'),
      (SELECT b.bucket FROM buckets b WHERE b.mode = 'stock_photo'),
      (SELECT jsonb_build_object(
        'approvedUnchanged', t.approved_unchanged,
        'approvedEdited', t.approved_edited,
        'rejected', t.rejected,
        'pendingDraft', t.pending_draft,
        'totalDecided', t.approved_unchanged + t.approved_edited + t.rejected,
        'unchangedPct', CASE
          WHEN t.approved_unchanged + t.approved_edited + t.rejected = 0 THEN NULL
          ELSE round(100.0 * t.approved_unchanged / (t.approved_unchanged + t.approved_edited + t.rejected))::int
        END
      ) FROM totals t)
    INTO v_invoice, v_receipt, v_handwritten, v_stock_photo, v_total;

    RETURN jsonb_build_object(
      'windowDays', p_days,
      'supplierInvoices', v_invoice,
      'byMode', jsonb_build_object(
        'invoice', v_invoice,
        'receipt', v_receipt,
        'handwritten', v_handwritten,
        'stock_photo', v_stock_photo
      ),
      'total', v_total
    );
  END
  $$;

ALTER FUNCTION app.capture_accuracy_stats(integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.capture_accuracy_stats(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.capture_accuracy_stats(integer) TO app_user;

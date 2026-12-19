-- 1582: Capture accuracy counter (approved-unchanged / edited / rejected / pendingDraft).
-- Pure read-only SECURITY DEFINER function — NO new tables, NO restatement of confirm_supplier_invoice
-- or capture_approve_once.
--
-- Compares Mosaid IA's original extraction against the human-approved / confirmed record:
--   - invoice     : inbox_items.extracted (and match_basis) vs confirmed public.supplier_invoices (+ lines)
--   - receipt     : capture_results.reading vs capture_results.approved
--   - handwritten : capture_results.reading vs capture_results.target & capture_results.approved (+ lines)
--   - stock_photo : capture_results.reading vs capture_results.approved (+ items)
--
-- Strictly scoped to app.current_company_id() and ONLY capture_mode IS NOT NULL AND hr_gate = 'clear'
-- (zero HR leakage, zero cross-company leakage).

CREATE FUNCTION app.capture_accuracy_stats(p_days integer DEFAULT NULL) RETURNS jsonb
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
                  WHEN coalesce(r.match_basis, '') <> 'manual'
                   AND si.supplier_id IS NOT DISTINCT FROM r.partner_id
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
                                 sil.line_total_centimes::numeric AS total_centimes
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
                                      THEN (e.l ->> 'totalCentimes')::numeric END AS total_centimes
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
          WHEN cr.status = 'approved' AND r.capture_mode = 'receipt' THEN
            CASE
              WHEN (CASE WHEN jsonb_typeof(cr.approved -> 'total_centimes') = 'number'
                         THEN (cr.approved ->> 'total_centimes')::numeric END)
                   IS NOT DISTINCT FROM
                   (CASE WHEN jsonb_typeof(cr.reading -> 'ttcCentimes') = 'number'
                         THEN (cr.reading ->> 'ttcCentimes')::numeric END)
               AND (CASE WHEN jsonb_typeof(cr.approved -> 'vat_centimes') = 'number'
                         THEN (cr.approved ->> 'vat_centimes')::numeric END)
                   IS NOT DISTINCT FROM
                   (CASE WHEN jsonb_typeof(cr.reading -> 'vatCentimes') = 'number'
                         THEN (cr.reading ->> 'vatCentimes')::numeric END)
               AND (CASE WHEN jsonb_typeof(cr.approved -> 'vat_rate_bp') = 'number'
                         THEN (cr.approved ->> 'vat_rate_bp')::numeric END)
                   IS NOT DISTINCT FROM
                   (CASE WHEN jsonb_typeof(cr.reading -> 'vatRateBp') = 'number'
                         THEN (cr.reading ->> 'vatRateBp')::numeric END)
               AND nullif(btrim(cr.approved ->> 'expense_date'), '')
                   IS NOT DISTINCT FROM
                   nullif(btrim(cr.reading ->> 'date'), '')
              THEN 'approvedUnchanged'
              ELSE 'approvedEdited'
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
      WHERE r.company_id = c
        AND r.capture_mode IS NOT NULL
        AND r.hr_gate = 'clear'
        AND r.binned_at IS NULL
        AND (
          p_days IS NULL
          OR coalesce(si.decided_at, cr.decided_at, r.decided_at, r.created_at) >= now() - make_interval(days => p_days)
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

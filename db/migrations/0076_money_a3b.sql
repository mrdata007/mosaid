-- 0076: Step A3b (Fable verdict A3, docs/superpowers/plans/2026-11-18-web-next-ops-audit.md
-- "Brief A3b"). REVIEW STOP: money. app._aging (0035) is NOT touched; no client_events kind list.
--
-- 1. app._document_open_rows restated in ONE pass (same signature, same figures): the per-document
--    sums are grouped joins instead of one sub-select per document and per measure, and the status
--    of each payment on p_as_of is read once (DISTINCT ON over payment_status_history for the
--    payments allocated to the documents asked) instead of one lateral look-up per payment of the
--    company. Rules unchanged: allocations live that day (released_at NULL or released_on > as_of),
--    payments of the direction dated on or before as_of whose status that day is not bounced /
--    cancelled; pending = the part on 'recorded' / 'deposited' instruments; credit notes dated on or
--    before as_of. The equality test against receivables_aging / payables_aging stays as it is.
-- 2. Self-approval guard (verdict ruling 2) in app.decide_text_check, subject 'supplier_invoice'
--    only: the caller asked the check OR proposed the bill -> forbidden_role, unless the caller is
--    the owner AND app._owner_may_self_approve() (true today: Ali has not decided whether to block
--    the owner too; flip that ONE function to false to block him). The other subjects are unchanged.
--    app.supplier_invoice_check_state.self_approved = the decider asked the check or proposed the
--    bill (was: asked only).
-- 3. app.text_check_get(check_id) (text.check): one check for the Checker. For a supplier_invoice
--    check it gives the bill AS IT IS NOW (supplier, reference, dates, totals, file attached, lines)
--    plus content_changed (its content hash differs from the one asked) and self_approved. This is
--    the Checker's only read of a bill: the Checker never gets purchases.view (verdict ruling 1).
--    Another company's id / unknown id -> NULL (same answer).
-- 4. app.update_invoice_draft(invoice, header, lines) (sales.manage): app.update_invoice (0031)
--    then, when lines were given and the invoice comes from a sales order, each order line it names
--    may not end up invoiced above its basis -> over_invoiced. Invoiced = lines of invoices that are
--    not cancelled (drafts included, this one included) minus credit notes, base unit; basis =
--    delivered on posted notes for an item line, the ordered quantity for a service line. The same
--    quantities as orders.list "toInvoiceQty" (api/src/registry/sales.ts).
-- 5. app.save_unit: a code already used by another unit of the company -> duplicate_unit (was
--    code_taken), so the web can say "Cette unité existe déjà".
--
-- Error codes: forbidden_role, over_invoiced, duplicate_unit (new), and those of the functions called.

-- ---------------------------------------------------------------------------------------------
-- 1. One-pass open amounts
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._document_open_rows(p_direction text, p_ids uuid[], p_as_of date)
  RETURNS TABLE (document_id uuid, partner_id uuid, due_date date, total_centimes bigint, credited_centimes bigint,
                 paid_centimes bigint, pending_centimes bigint, open_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH co AS (SELECT app.current_company_id() AS id),
    docs AS MATERIALIZED (
      SELECT i.id, i.customer_id AS partner, i.ttc_centimes AS ttc, coalesce(i.due_date, i.invoice_date) AS due
        FROM public.invoices i, co
       WHERE p_direction = 'in' AND i.company_id = co.id AND i.kind IN ('invoice', 'opening') AND i.status = 'posted'
         AND i.invoice_date <= p_as_of AND (p_ids IS NULL OR i.id IN (SELECT unnest(p_ids)))
      UNION ALL
      SELECT s.id, s.supplier_id, s.total_centimes, coalesce(s.due_date, s.invoice_date)
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind IN ('invoice', 'opening') AND s.status = 'confirmed'
         AND s.invoice_date <= p_as_of AND (p_ids IS NULL OR s.id IN (SELECT unnest(p_ids)))
    ),
    credits AS (
      SELECT i.corrects_invoice_id AS doc, sum(i.ttc_centimes) AS amt
        FROM public.invoices i, co
       WHERE p_direction = 'in' AND i.company_id = co.id AND i.kind = 'credit_note' AND i.status = 'posted'
         AND i.invoice_date <= p_as_of AND i.corrects_invoice_id IS NOT NULL
       GROUP BY 1
      UNION ALL
      SELECT s.corrects_id, sum(s.total_centimes)
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind = 'credit_note' AND s.status = 'confirmed'
         AND s.corrects_id IS NOT NULL AND s.invoice_date <= p_as_of
       GROUP BY 1
    ),
    -- Allocations live on p_as_of, on the documents above only.
    al AS MATERIALIZED (
      SELECT d.id AS doc, a.payment_id, a.amount_centimes
        FROM public.payment_allocations a
        CROSS JOIN co
        JOIN docs d ON d.id = coalesce(a.invoice_id, a.supplier_invoice_id)
       WHERE a.company_id = co.id AND (a.released_at IS NULL OR a.released_on > p_as_of)
    ),
    -- The status of each of those payments on p_as_of: its latest history row that day.
    st AS (
      SELECT DISTINCT ON (x.payment_id) x.payment_id, x.status
        FROM public.payment_status_history x, co
       WHERE x.company_id = co.id AND x.on_day <= p_as_of AND x.payment_id IN (SELECT al.payment_id FROM al)
       ORDER BY x.payment_id, x.on_day DESC, x.seq DESC
    ),
    pays AS (
      SELECT p.id, st.status
        FROM public.payments p
        CROSS JOIN co
        JOIN st ON st.payment_id = p.id
       WHERE p.company_id = co.id AND p.direction = p_direction AND p.paid_on <= p_as_of
         AND st.status NOT IN ('bounced', 'cancelled')
    ),
    sums AS (
      SELECT al.doc, sum(al.amount_centimes) AS paid,
             coalesce(sum(al.amount_centimes) FILTER (WHERE p.status IN ('recorded', 'deposited')), 0) AS pending
        FROM al JOIN pays p ON p.id = al.payment_id
       GROUP BY al.doc
    )
    SELECT d.id, d.partner, d.due, d.ttc,
           coalesce(c.amt, 0)::bigint,
           coalesce(s.paid, 0)::bigint,
           coalesce(s.pending, 0)::bigint,
           (d.ttc - coalesce(c.amt, 0) - coalesce(s.paid, 0))::bigint
      FROM docs d
      LEFT JOIN credits c ON c.doc = d.id
      LEFT JOIN sums s ON s.doc = d.id
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Self-approval guard
-- ---------------------------------------------------------------------------------------------

-- THE switch (Ali, verdict A3 "For Ali"): may the owner approve a bill he entered or sent to the
-- Checker himself? true = allowed (flagged self_approved on screen). false = blocked like everybody.
CREATE FUNCTION app._owner_may_self_approve() RETURNS boolean
  LANGUAGE sql IMMUTABLE
  AS $$ SELECT true $$;

-- text.check. Approve or reject one waiting check (0024), plus the guard of the header (2).
CREATE OR REPLACE FUNCTION app.decide_text_check(p_check_id uuid, p_approve boolean, p_note text DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status app.check_status;
    v_type text;
    v_subject uuid;
    v_requested_by uuid;
    v_me uuid;
  BEGIN
    PERFORM app.require_permission('text.check');
    SELECT c.status, c.subject_type, c.subject_id, c.requested_by INTO v_status, v_type, v_subject, v_requested_by
      FROM public.text_checks c
     WHERE c.company_id = app.current_company_id() AND c.id = p_check_id
       FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'waiting' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_approve IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_me := app.current_user_id();
    IF v_type = 'supplier_invoice'
       AND (v_requested_by = v_me
            OR EXISTS (SELECT 1 FROM public.supplier_invoices s
                        WHERE s.company_id = app.current_company_id() AND s.id = v_subject AND s.proposed_by = v_me))
       AND NOT (app.is_owner() AND app._owner_may_self_approve()) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    UPDATE public.text_checks
       SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END::app.check_status,
           decided_by = v_me, decided_at = now(), note = nullif(btrim(p_note), '')
     WHERE id = p_check_id;
  END
  $$;

-- purchases.view. 0075's check state; self_approved = the decider asked the check or proposed the bill.
CREATE OR REPLACE FUNCTION app.supplier_invoice_check_state(p_id uuid)
  RETURNS TABLE (check_id uuid, status text, requested_by uuid, requested_by_name text, requested_at timestamptz,
                 decided_by uuid, decided_by_name text, decided_at timestamptz, self_approved boolean, matches_current boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    IF NOT app.has_permission('purchases.view') THEN
      RETURN;
    END IF;
    RETURN QUERY
      SELECT c.id, c.status::text, c.requested_by, ru.display_name, c.requested_at, c.decided_by, du.display_name, c.decided_at,
             (c.decided_by IS NOT NULL AND (c.decided_by = c.requested_by OR c.decided_by = s.proposed_by)),
             (c.snapshot ->> 'hash') = app._supplier_invoice_content_hash(p_id)
        FROM public.text_checks c
        JOIN public.supplier_invoices s ON s.company_id = c.company_id AND s.id = c.subject_id
        LEFT JOIN public.users ru ON ru.id = c.requested_by
        LEFT JOIN public.users du ON du.id = c.decided_by
       WHERE c.company_id = v_company AND c.subject_type = 'supplier_invoice' AND c.subject_id = p_id
       ORDER BY c.subject_rev DESC
       LIMIT 1;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. The Checker's read of one check
-- ---------------------------------------------------------------------------------------------

-- text.check. See the header (3). jsonb with camelCase keys (the API passes it through).
CREATE FUNCTION app.text_check_get(p_check_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    c public.text_checks%ROWTYPE;
    s public.supplier_invoices%ROWTYPE;
    v_bill jsonb;
    v_proposed_by_name text;
  BEGIN
    PERFORM app.require_permission('text.check');
    v_company := app.current_company_id();
    SELECT * INTO c FROM public.text_checks x WHERE x.company_id = v_company AND x.id = p_check_id;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    IF c.subject_type = 'supplier_invoice' THEN
      SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = c.subject_id;
      IF FOUND THEN
        SELECT u.display_name INTO v_proposed_by_name FROM public.users u WHERE u.id = s.proposed_by;
        v_bill := jsonb_build_object(
          'id', s.id, 'kind', s.kind, 'status', s.status,
          'supplierName', (SELECT x.name FROM public.suppliers x WHERE x.company_id = v_company AND x.id = s.supplier_id),
          'supplierRef', s.supplier_ref, 'invoiceDate', s.invoice_date, 'dueDate', s.due_date,
          'totalCentimes', s.total_centimes, 'vatCentimes', s.vat_centimes, 'fileAttached', s.photo_path IS NOT NULL,
          'proposedBy', s.proposed_by, 'proposedByName', v_proposed_by_name,
          'contentChanged', (c.snapshot ->> 'hash') IS DISTINCT FROM app._supplier_invoice_content_hash(s.id),
          'lines', coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                     'position', l.position, 'description', coalesce(l.description, i.name), 'qty', l.qty::text,
                     'unitPriceCentimes', CASE WHEN l.qty > 0 AND l.line_total_centimes IS NOT NULL
                                               THEN round(l.line_total_centimes / l.qty)::bigint END,
                     'vatCentimes', l.vat_centimes, 'vatRateBp', l.vat_rate_bp, 'lineTotalCentimes', l.line_total_centimes)
                   ORDER BY l.position)
              FROM public.supplier_invoice_lines l
              LEFT JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
             WHERE l.company_id = v_company AND l.supplier_invoice_id = s.id), '[]'::jsonb));
      END IF;
    END IF;
    RETURN jsonb_build_object(
      'id', c.id, 'subjectType', c.subject_type, 'subjectId', c.subject_id, 'subjectRev', c.subject_rev,
      'status', c.status, 'requestedBy', c.requested_by,
      'requestedByName', (SELECT u.display_name FROM public.users u WHERE u.id = c.requested_by),
      'requestedAt', c.requested_at, 'decidedBy', c.decided_by,
      'decidedByName', (SELECT u.display_name FROM public.users u WHERE u.id = c.decided_by),
      'decidedAt', c.decided_at,
      'selfApproved', c.decided_by IS NOT NULL
                      AND (c.decided_by = c.requested_by OR (c.subject_type = 'supplier_invoice' AND c.decided_by = s.proposed_by)),
      'bill', v_bill);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Draft invoice edit with the order's quantities as the ceiling
-- ---------------------------------------------------------------------------------------------

-- sales.manage. See the header (4). Not a draft -> already_decided (app.update_invoice).
CREATE FUNCTION app.update_invoice_draft(p_invoice_id uuid, p_header jsonb, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    PERFORM app.update_invoice(p_invoice_id, p_header, p_lines);
    IF p_lines IS NULL THEN
      RETURN;
    END IF;
    IF EXISTS (
         SELECT 1
           FROM public.sales_order_lines ol
          WHERE ol.company_id = v_company
            AND ol.id IN (SELECT l.sales_order_line_id FROM public.invoice_lines l
                           WHERE l.company_id = v_company AND l.invoice_id = p_invoice_id AND l.sales_order_line_id IS NOT NULL)
            AND (SELECT coalesce(sum(CASE WHEN i.kind = 'invoice' THEN 1 ELSE -1 END * coalesce(il.qty_base, il.qty)), 0)
                   FROM public.invoice_lines il
                   JOIN public.invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
                  WHERE il.company_id = ol.company_id AND il.sales_order_line_id = ol.id
                    AND i.status <> 'cancelled' AND i.kind IN ('invoice', 'credit_note'))
                > CASE WHEN ol.item_id IS NOT NULL THEN
                         (SELECT coalesce(sum(dl.qty_base), 0) FROM public.delivery_note_lines dl
                            JOIN public.delivery_notes d ON d.company_id = dl.company_id AND d.id = dl.delivery_note_id
                           WHERE dl.company_id = ol.company_id AND dl.sales_order_line_id = ol.id AND d.status = 'posted')
                       ELSE coalesce(ol.qty_base, ol.qty) END) THEN
      RAISE EXCEPTION 'over_invoiced';
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Units: duplicate_unit
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.save_unit(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('catalog.edit');
    v_company := app.current_company_id();
    PERFORM app._json_keys(p, ARRAY['id', 'code', 'icon']);
    v_id := app._j_uuid(p, 'id');
    BEGIN
      IF v_id IS NULL THEN
        INSERT INTO public.units (company_id, code, icon)
          VALUES (v_company, app._j_required_text(p, 'code', 40), app._j_text(p, 'icon'))
          RETURNING id INTO v_id;
      ELSE
        PERFORM 1 FROM public.units u WHERE u.company_id = v_company AND u.id = v_id FOR UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        UPDATE public.units u SET
          code = CASE WHEN p ? 'code' THEN app._j_required_text(p, 'code', 40) ELSE u.code END,
          icon = CASE WHEN p ? 'icon' THEN app._j_text(p, 'icon') ELSE u.icon END
         WHERE u.company_id = v_company AND u.id = v_id;
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'duplicate_unit';
    END;
    RETURN v_id;
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['app._owner_may_self_approve()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.text_check_get(uuid)',
    'app.update_invoice_draft(uuid,jsonb,jsonb)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;

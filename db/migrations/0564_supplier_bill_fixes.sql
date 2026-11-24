-- 0564: Supplier bill fixes (Wave 1 Group D: BUG-009, BUG-033).
--
-- 1. Restates app._po_bill_lines (0249): includes item name as 'description' so PO -> bill keeps
--    every line's Libellé instead of leaving it blank.
-- 2. Restates app.tg_supplier_invoice_file_check, app.request_supplier_invoice_check, and
--    app.attach_supplier_invoice_file (0075): attaching a PDF/file clears the without-file
--    confirmation gate for PO-generated bills. A manual bill retains its content-bound review.

CREATE OR REPLACE FUNCTION app._po_bill_lines(p_po_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_incl boolean;
    pl record;
    a record;
    i integer;
    v_ids uuid[];
    v_qtys numeric[];
    v_out jsonb := '[]'::jsonb;
    v_left numeric;
    v_billed_qty numeric;
    v_billed_ttc bigint;
    v_billed_vat bigint;
    v_total_qty numeric;
    v_target_ttc bigint;
    v_target_vat bigint;
    v_ttc bigint;
    v_vat bigint;
    v_cum numeric;
    v_prev_ttc bigint;
    v_prev_vat bigint;
    v_cum_ttc bigint;
    v_cum_vat bigint;
  BEGIN
    SELECT o.prices_include_vat INTO v_incl FROM public.purchase_orders o WHERE o.company_id = c AND o.id = p_po_id;
    FOR pl IN
      SELECT l.id, l.item_id, l.qty, l.qty_base, l.unit_price_centimes, l.vat_rate_bp, l.price_source,
             l.line_total_centimes, l.vat_centimes, i.base_unit_id, i.name AS item_name
        FROM public.purchase_order_lines l
        JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
       WHERE l.company_id = c AND l.purchase_order_id = p_po_id
       ORDER BY l.position
    LOOP
      SELECT coalesce(array_agg(x.id ORDER BY x.receipt_date, x.number, x.position, x.id) FILTER (WHERE x.received - x.billed > 0), '{}'),
             coalesce(array_agg(x.received - x.billed ORDER BY x.receipt_date, x.number, x.position, x.id) FILTER (WHERE x.received - x.billed > 0), '{}'),
             coalesce(sum(x.received - x.billed) FILTER (WHERE x.received - x.billed > 0), 0),
             coalesce(sum(x.billed), 0),
             coalesce(sum(x.billed_ttc), 0)::bigint,
             coalesce(sum(x.billed_vat), 0)::bigint
        INTO v_ids, v_qtys, v_left, v_billed_qty, v_billed_ttc, v_billed_vat
        FROM (
          SELECT rl.id, rc.receipt_date, rc.number, rl.position, m.qty_base AS received,
                 coalesce(b.qty, 0) AS billed,
                 coalesce(b.ttc, 0) AS billed_ttc,
                 coalesce(b.vat, 0) AS billed_vat
            FROM public.receipt_lines rl
            JOIN public.receipts rc ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id
            JOIN public.stock_movements m ON m.id = rl.stock_movement_id
            LEFT JOIN LATERAL (
              SELECT sum(q.qty) AS qty,
                     sum(coalesce(q.line_total_centimes,
                                  round(pl.line_total_centimes::numeric * q.qty / pl.qty_base)::bigint)) AS ttc,
                     sum(coalesce(q.vat_centimes,
                                  least(coalesce(q.line_total_centimes, pl.line_total_centimes),
                                        round(pl.vat_centimes::numeric * q.qty / pl.qty_base)::bigint))) AS vat
                FROM (
                  SELECT CASE WHEN si.status = 'confirmed' THEN coalesce(il.matched_qty_base, m.qty_base)
                              ELSE app.to_base_qty(il.item_id, coalesce(il.unit_id, pl.base_unit_id), il.qty) END AS qty,
                         il.line_total_centimes, il.vat_centimes
                    FROM public.supplier_invoice_lines il
                    JOIN public.supplier_invoices si ON si.company_id = il.company_id AND si.id = il.supplier_invoice_id
                   WHERE il.company_id = c AND il.receipt_line_id = rl.id AND si.kind = 'invoice'
                     AND (si.status = 'confirmed' OR (si.status IN ('proposed', 'needs_check') AND il.qty IS NOT NULL))
                ) q
            ) b ON true
           WHERE rl.company_id = c AND rl.po_line_id = pl.id AND rc.status = 'posted'
        ) x;
      CONTINUE WHEN v_left <= 0;

      v_total_qty := v_billed_qty + v_left;
      IF v_total_qty = pl.qty_base THEN
        v_target_ttc := pl.line_total_centimes;
        v_target_vat := pl.vat_centimes;
      ELSIF pl.price_source = 'unit_price' THEN
        SELECT * INTO a FROM app._line_amounts(v_total_qty * pl.qty / pl.qty_base, pl.unit_price_centimes, pl.vat_rate_bp, v_incl);
        v_target_ttc := a.ttc;
        v_target_vat := a.vat;
      ELSE
        v_target_ttc := round(pl.line_total_centimes::numeric * v_total_qty / pl.qty_base)::bigint;
        v_target_vat := round(pl.vat_centimes::numeric * v_total_qty / pl.qty_base)::bigint;
      END IF;

      v_ttc := greatest(0::bigint, v_target_ttc - v_billed_ttc);
      v_vat := least(v_ttc, greatest(0::bigint, v_target_vat - v_billed_vat));

      v_cum := 0;
      v_prev_ttc := 0;
      v_prev_vat := 0;
      FOR i IN 1 .. cardinality(v_ids) LOOP
        v_cum := v_cum + v_qtys[i];
        v_cum_ttc := round(v_ttc::numeric * v_cum / v_left)::bigint;
        v_cum_vat := round(v_vat::numeric * v_cum / v_left)::bigint;
        v_out := v_out || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
          'item_id', pl.item_id, 'description', pl.item_name, 'unit_id', pl.base_unit_id, 'qty', v_qtys[i],
          'line_total_centimes', v_cum_ttc - v_prev_ttc, 'vat_centimes', v_cum_vat - v_prev_vat,
          'vat_rate_bp', pl.vat_rate_bp, 'receipt_line_id', v_ids[i])));
        v_prev_ttc := v_cum_ttc;
        v_prev_vat := v_cum_vat;
      END LOOP;
    END LOOP;
    RETURN v_out;
  END
  $$;

-- Only the PO proposal path can establish this provenance. A manually linked receipt
-- line is not proof that the bill was generated from an order.
ALTER TABLE public.supplier_invoices ADD COLUMN from_purchase_order boolean NOT NULL DEFAULT false;
GRANT SELECT (from_purchase_order) ON public.supplier_invoices TO app_user;

-- Match the original creation request. Manual bills may also reference receipt lines,
-- so a receipt link alone must never lift the Checker gate. Audit retains pre-edit
-- references and dates. A PO request can supply totals or let the server fill them.
WITH candidates AS (
  SELECT DISTINCT b.id, b.company_id, b.client_event_id, po.id AS po_id, po.supplier_id
    FROM public.supplier_invoices b
    JOIN public.supplier_invoice_lines l ON l.company_id = b.company_id AND l.supplier_invoice_id = b.id
    JOIN public.receipt_lines rl ON rl.company_id = l.company_id AND rl.id = l.receipt_line_id
    JOIN public.purchase_order_lines pl ON pl.company_id = rl.company_id AND pl.id = rl.po_line_id
    JOIN public.purchase_orders po ON po.company_id = pl.company_id AND po.id = pl.purchase_order_id
   WHERE b.made_without_file AND b.status IN ('proposed', 'needs_check')
), headers AS (
  SELECT c.*, jsonb_build_object(
    'supplier_id', c.supplier_id, 'supplier_ref', a.new_row->'supplier_ref',
    'invoice_date', a.new_row->'invoice_date', 'due_date', a.new_row->'due_date',
    'total_centimes', a.new_row->'total_centimes', 'vat_centimes', a.new_row->'vat_centimes', 'corrects_id', NULL
  ) AS original
    FROM candidates c LEFT JOIN public.audit_log a ON a.company_id = c.company_id
     AND a.table_name = 'supplier_invoices' AND a.row_id = c.id::text AND a.action = 'insert'
)
UPDATE public.supplier_invoices b SET from_purchase_order = true
  FROM headers h JOIN public.client_events e ON e.company_id = h.company_id AND e.client_event_id = h.client_event_id
 WHERE b.id = h.id AND e.kind = 'bill_propose' AND e.result_id = b.id AND EXISTS (
   SELECT FROM (VALUES (h.original), (h.original || '{"total_centimes":null,"vat_centimes":null}'::jsonb)) totals(header)
   CROSS JOIN LATERAL (VALUES (totals.header), (jsonb_strip_nulls(totals.header))) request(header)
   WHERE e.request_hash = md5(jsonb_build_array(NULL, 'invoice', request.header, '[]'::jsonb, h.po_id)::text)
 );

ALTER FUNCTION app.propose_supplier_bill_once(uuid,uuid,app.payable_kind,jsonb,jsonb,uuid) RENAME TO _propose_supplier_bill_with_order;
REVOKE EXECUTE ON FUNCTION app._propose_supplier_bill_with_order(uuid,uuid,app.payable_kind,jsonb,jsonb,uuid) FROM PUBLIC, app_user;
CREATE FUNCTION app.propose_supplier_bill_once(p_event uuid,p_file_id uuid,p_kind app.payable_kind,p_header jsonb,p_lines jsonb,p_po_id uuid)
  RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
  DECLARE v uuid;
  BEGIN
    v := app._propose_supplier_bill_with_order(p_event,p_file_id,p_kind,p_header,p_lines,p_po_id);
    IF p_po_id IS NOT NULL THEN
      UPDATE public.supplier_invoices SET from_purchase_order=true
       WHERE company_id=app.current_company_id() AND id=v AND NOT from_purchase_order AND status IN ('proposed','needs_check');
    END IF;
    RETURN v;
  END $$;
ALTER FUNCTION app.propose_supplier_bill_once(uuid,uuid,app.payable_kind,jsonb,jsonb,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.propose_supplier_bill_once(uuid,uuid,app.payable_kind,jsonb,jsonb,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.propose_supplier_bill_once(uuid,uuid,app.payable_kind,jsonb,jsonb,uuid) TO app_user;

CREATE OR REPLACE FUNCTION app.attach_supplier_invoice_file(p_id uuid, p_file_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    s public.supplier_invoices%ROWTYPE;
    v_path text;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    v_company := app.current_company_id();
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_file_id IS NULL OR NOT EXISTS (
         SELECT 1 FROM public.files f WHERE f.company_id = v_company AND f.id = p_file_id AND f.kind = 'document') THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_path := 'file:' || p_file_id::text;
    IF s.kind = 'opening' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF s.photo_path = v_path THEN
      RETURN s.id;
    END IF;
    IF s.photo_path IS NOT NULL OR s.status = 'rejected' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF app._file_in_use(v_company, v_path, s.id) THEN
      RAISE EXCEPTION 'file_in_use';
    END IF;
    UPDATE public.supplier_invoices SET photo_path = v_path WHERE id = s.id;
    -- A PO supplies the verified source lines. A manual bill still needs its content checked.
    UPDATE public.text_checks
       SET status = 'superseded'
     WHERE company_id = v_company
       AND subject_type = 'supplier_invoice'
       AND subject_id = s.id
       AND s.from_purchase_order AND status = 'waiting';
    RETURN s.id;
  END
  $$;

CREATE OR REPLACE FUNCTION app.request_supplier_invoice_check(p_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    s public.supplier_invoices%ROWTYPE;
    v_hash text;
    v_id uuid;
    v_status app.check_status;
    v_rev integer;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    v_company := app.current_company_id();
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status NOT IN ('proposed', 'needs_check') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF s.kind = 'opening' OR (s.photo_path IS NOT NULL AND (s.from_purchase_order OR NOT s.made_without_file)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_hash := app._supplier_invoice_content_hash(s.id);
    SELECT c.id, c.status INTO v_id, v_status FROM public.text_checks c
     WHERE c.company_id = v_company AND c.subject_type = 'supplier_invoice' AND c.subject_id = s.id
       AND c.snapshot ->> 'hash' = v_hash
     ORDER BY c.subject_rev DESC LIMIT 1;
    IF v_id IS NOT NULL THEN
      IF v_status IN ('waiting', 'approved') THEN
        RETURN v_id;
      END IF;
      IF v_status = 'rejected' THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
    END IF;
    SELECT coalesce(max(c.subject_rev), 0) + 1 INTO v_rev FROM public.text_checks c
     WHERE c.company_id = v_company AND c.subject_type = 'supplier_invoice' AND c.subject_id = s.id;
    RETURN app._open_text_check('supplier_invoice', s.id, v_rev,
      jsonb_build_object(
        'hash', v_hash, 'kind', s.kind, 'supplier_id', s.supplier_id,
        'supplier_name', (SELECT x.name FROM public.suppliers x WHERE x.company_id = v_company AND x.id = s.supplier_id),
        'supplier_ref', s.supplier_ref, 'invoice_date', s.invoice_date, 'due_date', s.due_date,
        'total_centimes', s.total_centimes, 'vat_centimes', s.vat_centimes, 'file_attached', s.photo_path IS NOT NULL,
        'lines', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
                   'description', coalesce(l.description, i.name), 'qty', l.qty::text,
                   'unit_price_centimes', CASE WHEN l.qty > 0 AND l.line_total_centimes IS NOT NULL
                                               THEN round(l.line_total_centimes / l.qty)::bigint END,
                   'vat_centimes', l.vat_centimes, 'vat_rate_bp', l.vat_rate_bp, 'line_total_centimes', l.line_total_centimes)
                 ORDER BY l.position)
            FROM public.supplier_invoice_lines l
            LEFT JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
           WHERE l.company_id = v_company AND l.supplier_invoice_id = s.id), '[]'::jsonb)));
  END
  $$;

CREATE OR REPLACE FUNCTION app.tg_supplier_invoice_file_check() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NEW.status = 'confirmed' AND OLD.status IS DISTINCT FROM 'confirmed' AND NEW.kind <> 'opening'
       AND (NEW.photo_path IS NULL OR (NEW.made_without_file AND NOT NEW.from_purchase_order))
       AND NOT app._supplier_invoice_approved(NEW.company_id, NEW.id, app._supplier_invoice_content_hash(NEW.id)) THEN
      RAISE EXCEPTION 'check_required';
    END IF;
    RETURN NEW;
  END
  $$;

ALTER FUNCTION app._po_bill_lines(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._po_bill_lines(uuid) FROM PUBLIC;

ALTER FUNCTION app.attach_supplier_invoice_file(uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.attach_supplier_invoice_file(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.attach_supplier_invoice_file(uuid, uuid) TO app_user;

ALTER FUNCTION app.request_supplier_invoice_check(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.request_supplier_invoice_check(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.request_supplier_invoice_check(uuid) TO app_user;

ALTER FUNCTION app.tg_supplier_invoice_file_check() OWNER TO app_owner;

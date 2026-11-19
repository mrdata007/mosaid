-- 0130: review fixes, group B (purchasing, supplier bills, settled VAT). Review
-- docs/reviews/feature-plan-4b-web-2026-11-18-gemini-money-stock.md; ids as in the review.
-- REVIEW STOP: money and stock.
--
-- H3   app.update_supplier_invoice: a bill whose line matched a receipt line cannot have that link
--      dropped by an edit. When the new lines no longer name a receipt line the bill named AND hold
--      an item line of the same item without any receipt line -> invalid_event (nothing changes).
--      Refused rather than "kept": guessing which new line inherits which link could tie the wrong
--      quantity or price to a receipt line; refusing is visible and never doubles stock. A linked
--      line removed altogether (no unlinked line of that item left) is still allowed. bills.get now
--      returns receiptLineId (API), so a screen can send the link back.
--      Two edits (QA-M3): edit 1 drops the linked line, edit 2 brings the item back unlinked. The
--      bill now remembers every receipt line an edit dropped (new column
--      supplier_invoices.dropped_receipt_line_ids, additive) and app.confirm_supplier_invoice
--      refuses (invalid_event) an item line without a receipt line when a receipt line this bill
--      once named, of the same item, is posted and not yet fully billed. Narrowest rule found: a
--      direct bill (goods received on the spot) that never named a receipt line is never blocked,
--      even when the supplier has other open receipts of that item; "the bill is tied to an
--      order" was not added, as it would also catch bills that never had a link.
-- H16  app._supplier_invoice_content_hash: each line also hashes its receipt line and its project,
--      appended only when one of them is set (bills without links / projects keep their hash and
--      their approval). The link a confirmation makes itself (goods received on the spot: the bill
--      line's stock movement IS the receipt line's movement) is hashed as "no link", so an approved
--      bill of goods received now still confirms. Approved checks of bills WITH a receipt link or a
--      project no longer match: those bills need a new Checker approval.
-- H4a  app.confirm_supplier_invoice: the price difference is posted on the share of the units still
--      on hand counted ONCE per item for the whole bill: each matched line posts
--      diff x least(on hand, Q) / Q where Q = base quantity of all matched lines of that item on this
--      bill (one line: the 0030 rule unchanged). H4b (direct chantier) is the design of 0079: unchanged.
-- H5   app.vat_settled_summary: (a) an allocation counts from greatest(first clearing of its
--      payment, the document's date, the day the allocation was made), where the clearing's day is
--      greatest(its on_day, the day the 'cleared' status was recorded: payment_status_history
--      changed_at), all days Africa/Casablanca. So a month already declared never gains VAT from a
--      later allocation nor from a clearing typed in late with an earlier day (QA-M1).
--      (b) an allocation released by hand (released_on NULL) keeps the 0036 rule: it counts from
--      its (a) day and is taken back on the day it was released (QA-M2: the declared month keeps
--      it). (c) standalone supplier credit notes: unchanged (report).
-- H11  lock order. One helper app._lock_item_costs_sorted (company row FOR SHARE, then item_costs by
--      item id, creating missing rows). Called by app._post_receipt (via app._post_receipt_items),
--      app.cancel_receipt and app.confirm_supplier_invoice after their number counters and before
--      any movement. confirm locks the bill and the bill it corrects in id order, then the orders
--      (0099), then the receipts (share) and receipt lines (update) its lines name, each by id.
--      app._insert_supplier_invoice_lines locks (by id) the orders of every receipt line it is given
--      before inserting, so the per-row trigger of 0099 never takes them in line order.
-- M4a  app.draft_receipt links only an order that is sent / closed (else stored without it,
--      check_reason unknown_po); app.update_receipt_draft refuses a draft / cancelled order
--      (invalid_transition); app.update_purchase_order: an order line already named by a receipt
--      line -> document_linked (was a foreign-key 500).
-- M4b  app.update_receipt_draft: the order changed without new lines while a line points at a line
--      of another order (or none) -> invalid_event (send the lines again).
-- M4c  app._post_receipt: every line naming an order line must be on the receipt's order with the
--      same item (priced lines too) -> invalid_event.
-- M4d  app._post_receipt: the receipt's supplier must be the order's -> partner_mismatch.
-- M5b  app.confirm_supplier_invoice: over_credit also when the credited VAT passes the bill's VAT.
-- M5d  app._insert_supplier_invoice_lines: an item line whose unit has no conversion -> no_conversion
--      (manager edit) / quantity dropped with reason no_conversion (proposal); a receipt line of
--      another item -> invalid_event / dropped (unknown_receipt_line).
-- M7b  app._post_receipt: a batch number already known with another expiry date keeps the EARLIEST
--      date (a NULL date never wins). Safer than refusing: the receipt is not blocked and the
--      batch is treated as expiring at the first date anyone gave.
-- Not changed here (see the report): M5a (freeing a credited receipt line would revalue the item
-- twice: a financial credit note does not undo the price difference posted by the bill), M4e (false).

-- QA-M3: receipt lines this bill named before an edit dropped them (read at confirmation).
ALTER TABLE public.supplier_invoices ADD COLUMN dropped_receipt_line_ids uuid[] NOT NULL DEFAULT '{}';

-- ---------------------------------------------------------------------------------------------
-- 1. Lock helper (H11)
-- ---------------------------------------------------------------------------------------------

-- Internal. Company row (share), then the item_costs rows of p_items in item id order (created when
-- missing). Callers take their document locks and number counters first.
CREATE FUNCTION app._lock_item_costs_sorted(p_company uuid, p_items uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_items IS NULL OR cardinality(p_items) = 0 THEN
      RETURN;
    END IF;
    PERFORM 1 FROM public.companies c WHERE c.id = p_company FOR SHARE;
    INSERT INTO public.item_costs (company_id, item_id)
      SELECT p_company, u.x FROM (SELECT DISTINCT x FROM unnest(p_items) AS x WHERE x IS NOT NULL) u ORDER BY u.x
      ON CONFLICT (item_id) DO NOTHING;
    PERFORM 1 FROM public.item_costs ic
     WHERE ic.company_id = p_company AND ic.item_id = ANY (p_items)
     ORDER BY ic.item_id
       FOR UPDATE;
  END
  $$;
ALTER FUNCTION app._lock_item_costs_sorted(uuid, uuid[]) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._lock_item_costs_sorted(uuid, uuid[]) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 2. Checker hash (H16)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._supplier_invoice_content_hash(p_id uuid) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT md5(jsonb_build_array(
             s.kind, s.supplier_id, s.supplier_ref, s.invoice_date, s.due_date, s.total_centimes, s.vat_centimes, s.corrects_id,
             s.photo_path,
             coalesce((SELECT jsonb_agg(
                                jsonb_build_array(l.position, l.item_id, l.description, l.unit_id, l.qty, l.return_qty,
                                                  l.line_total_centimes, l.vat_centimes, l.vat_rate_bp)
                                || CASE WHEN x.rline IS NULL AND l.project_id IS NULL THEN '[]'::jsonb
                                        ELSE jsonb_build_array(x.rline, l.project_id) END
                                ORDER BY l.position)
                         FROM public.supplier_invoice_lines l
                         LEFT JOIN public.receipt_lines rl ON rl.id = l.receipt_line_id
                         CROSS JOIN LATERAL (
                           -- the link made by this bill's own confirmation is not content
                           SELECT CASE WHEN l.stock_movement_id IS NOT NULL AND l.stock_movement_id = rl.stock_movement_id THEN NULL
                                       ELSE l.receipt_line_id END AS rline) x
                        WHERE l.company_id = s.company_id AND l.supplier_invoice_id = s.id), '[]'::jsonb))::text)
      FROM public.supplier_invoices s
     WHERE s.id = p_id
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Bill lines (H11 order pre-lock, M5d)
-- ---------------------------------------------------------------------------------------------

-- 0026 body; additions marked 0130.
CREATE OR REPLACE FUNCTION app._insert_supplier_invoice_lines(p_invoice_id uuid, p_kind app.payable_kind, p_lines jsonb, p_strict boolean)
  RETURNS text
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    l jsonb;
    pos integer := 0;
    v_reason text;
    v_note text;
    v_item uuid;
    v_unit uuid;
    v_qty numeric;
    v_ret numeric;
    v_total bigint;
    v_vat bigint;
    v_rate integer;
    v_rline uuid;
    v_project uuid;
  BEGIN
    PERFORM app._json_array(p_lines);
    -- 0130 (H11): the orders behind every receipt line named, by id, before any line is inserted
    -- (the per-row trigger of 0099 then finds them held).
    PERFORM 1 FROM public.purchase_orders o
     WHERE o.id IN (
             SELECT pl.purchase_order_id
               FROM public.receipt_lines rl
               JOIN public.purchase_order_lines pl ON pl.id = rl.po_line_id
              WHERE rl.company_id = v_company
                AND rl.id IN (
                      SELECT CASE WHEN jsonb_typeof(e) = 'object' AND jsonb_typeof(e -> 'receipt_line_id') = 'string'
                                       AND (e ->> 'receipt_line_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                  THEN (e ->> 'receipt_line_id')::uuid END
                        FROM jsonb_array_elements(p_lines) AS e))
     ORDER BY o.id
       FOR UPDATE;
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      v_note := NULL;
      PERFORM app._json_keys(l, ARRAY['item_id', 'description', 'unit_id', 'qty', 'line_total_centimes', 'vat_centimes',
                                      'vat_rate_bp', 'receipt_line_id', 'return_qty', 'project_id']);
      v_item := app._j_uuid(l, 'item_id');
      v_unit := app._j_uuid(l, 'unit_id');
      v_qty := app._j_num(l, 'qty');
      v_ret := app._j_num(l, 'return_qty');
      v_total := app._j_bigint(l, 'line_total_centimes');
      v_vat := app._j_bigint(l, 'vat_centimes');
      v_rate := app._j_int(l, 'vat_rate_bp');
      v_rline := app._j_uuid(l, 'receipt_line_id');
      v_project := app._j_uuid(l, 'project_id');

      IF v_item IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = v_item) THEN
        IF p_strict THEN RAISE EXCEPTION 'not_found'; END IF;
        v_item := NULL;
        v_note := 'unknown_item';
      END IF;
      IF v_unit IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.units u WHERE u.company_id = v_company AND u.id = v_unit) THEN
        IF p_strict THEN RAISE EXCEPTION 'not_found'; END IF;
        v_unit := NULL;
        v_note := coalesce(v_note, 'unknown_unit');
      END IF;
      IF v_unit IS NULL AND v_item IS NOT NULL THEN
        SELECT i.base_unit_id INTO v_unit FROM public.items i WHERE i.company_id = v_company AND i.id = v_item;
      END IF;
      IF v_qty IS NOT NULL AND (v_qty <= 0 OR v_qty >= 100000000000) THEN
        IF p_strict THEN RAISE EXCEPTION 'invalid_quantity'; END IF;
        v_qty := NULL;
        v_note := coalesce(v_note, 'invalid_qty');
      END IF;
      -- 0130 (M5d): the unit must convert to the item's base unit.
      IF v_item IS NOT NULL AND v_unit IS NOT NULL THEN
        BEGIN
          PERFORM app.to_base_qty(v_item, v_unit, 1);
        EXCEPTION WHEN raise_exception THEN
          IF p_strict OR SQLERRM <> 'no_conversion' THEN RAISE; END IF;
          v_qty := NULL;
          v_ret := NULL;
          v_note := coalesce(v_note, 'no_conversion');
        END;
      END IF;
      IF v_ret IS NOT NULL AND (v_ret <= 0 OR v_ret >= 100000000000 OR v_item IS NULL OR p_kind <> 'credit_note') THEN
        IF p_strict THEN
          RAISE EXCEPTION '%', CASE WHEN v_ret <= 0 OR v_ret >= 100000000000 THEN 'invalid_quantity' ELSE 'invalid_event' END;
        END IF;
        v_ret := NULL;
        v_note := coalesce(v_note, 'invalid_line');
      END IF;
      IF (v_total IS NOT NULL AND v_total < 0) OR (v_vat IS NOT NULL AND v_vat < 0)
         OR (v_total IS NOT NULL AND v_vat IS NOT NULL AND v_vat > v_total) THEN
        IF p_strict THEN RAISE EXCEPTION 'invalid_amount'; END IF;
        v_total := NULL;
        v_vat := NULL;
        v_note := coalesce(v_note, 'invalid_amount');
      END IF;
      IF v_rate IS NOT NULL AND (v_rate < 0 OR v_rate > 10000) THEN
        IF p_strict THEN RAISE EXCEPTION 'invalid_rate'; END IF;
        v_rate := NULL;
        v_note := coalesce(v_note, 'invalid_rate');
      END IF;
      -- 0130 (M5d): the receipt line must be of the line's item.
      IF v_rline IS NOT NULL AND (
           p_kind <> 'invoice' OR v_item IS NULL
           OR NOT EXISTS (SELECT 1 FROM public.receipt_lines rl
                           WHERE rl.company_id = v_company AND rl.id = v_rline AND rl.item_id = v_item)) THEN
        IF p_strict THEN
          RAISE EXCEPTION '%', CASE WHEN p_kind <> 'invoice' OR v_item IS NULL
                                         OR EXISTS (SELECT 1 FROM public.receipt_lines rl WHERE rl.company_id = v_company AND rl.id = v_rline)
                                    THEN 'invalid_event' ELSE 'not_found' END;
        END IF;
        v_rline := NULL;
        v_note := coalesce(v_note, 'unknown_receipt_line');
      END IF;
      IF v_project IS NOT NULL AND (
           v_item IS NOT NULL
           OR NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.company_id = v_company AND p.id = v_project)) THEN
        IF p_strict THEN
          RAISE EXCEPTION '%', CASE WHEN v_item IS NOT NULL THEN 'invalid_event' ELSE 'not_found' END;
        END IF;
        v_project := NULL;
        v_note := coalesce(v_note, 'invalid_project');
      END IF;

      INSERT INTO public.supplier_invoice_lines (company_id, supplier_invoice_id, position, item_id, description, unit_id, qty,
                                                 line_total_centimes, vat_centimes, vat_rate_bp, receipt_line_id, return_qty, project_id)
      VALUES (v_company, p_invoice_id, pos, v_item, app._j_text(l, 'description'), v_unit, v_qty,
              v_total, v_vat, v_rate, v_rline, v_ret, v_project);
      v_reason := coalesce(v_reason, v_note);
    END LOOP;
    RETURN v_reason;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Bill edit keeps the receipt link (H3)
-- ---------------------------------------------------------------------------------------------

-- 0026 body; addition marked 0130.
CREATE OR REPLACE FUNCTION app.update_supplier_invoice(p_id uuid, p_header jsonb, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    s public.supplier_invoices%ROWTYPE;
    h jsonb;
    v_id uuid;
    v_reason text;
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
    h := coalesce(p_header, '{}'::jsonb);
    PERFORM app._json_keys(h, ARRAY['supplier_id', 'supplier_ref', 'invoice_date', 'due_date', 'total_centimes',
                                    'vat_centimes', 'corrects_id']);
    IF h ? 'supplier_id' THEN
      v_id := app._j_uuid(h, 'supplier_id');
      IF v_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.suppliers x WHERE x.company_id = v_company AND x.id = v_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      s.supplier_id := v_id;
    END IF;
    IF h ? 'corrects_id' THEN
      v_id := app._j_uuid(h, 'corrects_id');
      IF v_id IS NOT NULL THEN
        IF s.kind <> 'credit_note' THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = v_id AND x.kind = 'invoice') THEN
          RAISE EXCEPTION 'not_found';
        END IF;
      END IF;
      s.corrects_id := v_id;
    END IF;
    IF h ? 'supplier_ref' THEN s.supplier_ref := app._j_text(h, 'supplier_ref'); END IF;
    IF h ? 'invoice_date' THEN s.invoice_date := app._j_date(h, 'invoice_date'); END IF;
    IF h ? 'due_date' THEN s.due_date := app._j_date(h, 'due_date'); END IF;
    IF h ? 'total_centimes' THEN s.total_centimes := app._j_bigint(h, 'total_centimes'); END IF;
    IF h ? 'vat_centimes' THEN s.vat_centimes := app._j_bigint(h, 'vat_centimes'); END IF;
    IF s.total_centimes < 0 OR s.vat_centimes < 0 OR s.vat_centimes > s.total_centimes THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;

    IF p_lines IS NOT NULL THEN
      PERFORM app._json_array(p_lines);
      -- 0130 (H3): a receipt line this bill names may not disappear while a line of the same item
      -- without any receipt line comes in (that line would become a second receipt at confirmation).
      IF EXISTS (
           SELECT 1 FROM public.supplier_invoice_lines o
            WHERE o.company_id = v_company AND o.supplier_invoice_id = p_id AND o.receipt_line_id IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) e
                               WHERE jsonb_typeof(e) = 'object' AND lower(e ->> 'receipt_line_id') = o.receipt_line_id::text)
              AND EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) e
                           WHERE jsonb_typeof(e) = 'object' AND lower(e ->> 'item_id') = o.item_id::text
                             AND (e ->> 'receipt_line_id') IS NULL)) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      -- 0130 (QA-M3): remember the receipt lines this edit drops (checked again at confirmation).
      UPDATE public.supplier_invoices x
         SET dropped_receipt_line_ids = ARRAY(
               SELECT DISTINCT u FROM unnest(x.dropped_receipt_line_ids || ARRAY(
                 SELECT o.receipt_line_id FROM public.supplier_invoice_lines o
                  WHERE o.company_id = v_company AND o.supplier_invoice_id = p_id AND o.receipt_line_id IS NOT NULL
                    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) e
                                     WHERE jsonb_typeof(e) = 'object' AND lower(e ->> 'receipt_line_id') = o.receipt_line_id::text))) AS u
               ORDER BY u)
       WHERE x.id = p_id;
      DELETE FROM public.supplier_invoice_lines WHERE company_id = v_company AND supplier_invoice_id = p_id;
      PERFORM app._insert_supplier_invoice_lines(p_id, s.kind, p_lines, true);
    END IF;

    UPDATE public.supplier_invoices
       SET supplier_id = s.supplier_id, corrects_id = s.corrects_id, supplier_ref = s.supplier_ref,
           invoice_date = s.invoice_date, due_date = s.due_date, total_centimes = s.total_centimes,
           vat_centimes = s.vat_centimes
     WHERE id = p_id;
    v_reason := app._supplier_invoice_reason(p_id);
    UPDATE public.supplier_invoices
       SET status = CASE WHEN v_reason IS NULL THEN 'proposed' ELSE 'needs_check' END::app.proposal_doc_status,
           check_reason = v_reason
     WHERE id = p_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Receipts (H11, M4a-d, M7b)
-- ---------------------------------------------------------------------------------------------

-- Internal: 0025's app._post_receipt body plus the 0130 changes. p_more_items: items the caller will
-- move after this receipt in the same transaction (app.confirm_supplier_invoice), locked with the
-- receipt's own items in one id-ordered pass, after the receipt counter.
CREATE FUNCTION app._post_receipt_items(p_receipt_id uuid, p_more_items uuid[]) RETURNS integer
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    r public.receipts%ROWTYPE;
    l public.receipt_lines%ROWTYPE;
    pl public.purchase_order_lines%ROWTYPE;
    v_po_status app.po_status;
    v_po_supplier uuid;
    v_tracks boolean;
    v_qty_base numeric(14,3);
    v_total bigint;
    v_vat bigint;
    v_year integer;
    v_number integer;
    v_batch uuid;
    v_move uuid;
    v_n integer := 0;
  BEGIN
    SELECT * INTO r FROM public.receipts rc WHERE rc.company_id = v_company AND rc.id = p_receipt_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF r.supplier_id IS NULL OR r.location_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF r.receipt_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF r.purchase_order_id IS NOT NULL THEN
      SELECT p.status, p.supplier_id INTO v_po_status, v_po_supplier
        FROM public.purchase_orders p WHERE p.company_id = v_company AND p.id = r.purchase_order_id;
      IF v_po_status NOT IN ('sent', 'closed') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      -- 0130 (M4d)
      IF v_po_supplier IS DISTINCT FROM r.supplier_id THEN
        RAISE EXCEPTION 'partner_mismatch';
      END IF;
    END IF;

    -- Pass 1: check every line, fill in its base quantity and its price.
    FOR l IN SELECT * FROM public.receipt_lines x WHERE x.company_id = v_company AND x.receipt_id = r.id ORDER BY x.position LOOP
      v_n := v_n + 1;
      IF l.item_id IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF l.qty IS NULL OR l.qty <= 0 OR l.unit_id IS NULL THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_qty_base := app.to_base_qty(l.item_id, l.unit_id, l.qty);
      IF v_qty_base <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      -- 0130 (M4c): any line naming an order line, priced or not, is on the receipt's order, same item.
      IF l.po_line_id IS NOT NULL THEN
        SELECT * INTO pl FROM public.purchase_order_lines x WHERE x.company_id = v_company AND x.id = l.po_line_id;
        IF r.purchase_order_id IS NULL OR pl.purchase_order_id IS DISTINCT FROM r.purchase_order_id
           OR pl.item_id IS DISTINCT FROM l.item_id THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
      END IF;
      v_total := l.line_total_centimes;
      v_vat := l.vat_centimes;
      IF v_total IS NULL THEN
        IF l.po_line_id IS NULL THEN
          RAISE EXCEPTION 'price_required';
        END IF;
        v_total := round(pl.line_total_centimes * v_qty_base / pl.qty_base)::bigint;
        v_vat := round(pl.vat_centimes * v_qty_base / pl.qty_base)::bigint;
      END IF;
      SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = l.item_id;
      IF v_tracks AND l.batch_number IS NULL THEN
        RAISE EXCEPTION 'batch_required';
      END IF;
      IF NOT v_tracks AND l.batch_number IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      UPDATE public.receipt_lines
         SET qty_base = v_qty_base, line_total_centimes = v_total, vat_centimes = v_vat
       WHERE id = l.id;
    END LOOP;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;

    -- Number (lock order: document row -> counter -> item_costs).
    v_year := extract(year FROM r.receipt_date)::integer;
    v_number := app.next_document_number(v_company, 'receipt', v_year);
    -- 0130 (H11): every item_costs row this transaction will move, by item id.
    PERFORM app._lock_item_costs_sorted(v_company,
      ARRAY(SELECT x.item_id FROM public.receipt_lines x WHERE x.company_id = v_company AND x.receipt_id = r.id)
      || coalesce(p_more_items, '{}'::uuid[]));

    -- Pass 2: post.
    FOR l IN SELECT * FROM public.receipt_lines x WHERE x.company_id = v_company AND x.receipt_id = r.id ORDER BY x.position LOOP
      v_batch := NULL;
      IF l.batch_number IS NOT NULL THEN
        -- 0130 (M7b): a known batch keeps the earliest expiry date anyone gave.
        INSERT INTO public.batches AS bt (company_id, item_id, batch_number, expiry_date)
        VALUES (v_company, l.item_id, l.batch_number, l.expiry_date)
        ON CONFLICT (company_id, item_id, batch_number) DO UPDATE
          SET expiry_date = EXCLUDED.expiry_date
          WHERE EXCLUDED.expiry_date IS NOT NULL
            AND (bt.expiry_date IS NULL OR EXCLUDED.expiry_date < bt.expiry_date);
        SELECT b.id INTO v_batch FROM public.batches b
         WHERE b.company_id = v_company AND b.item_id = l.item_id AND b.batch_number = l.batch_number;
      END IF;
      v_move := app._post_stock_movement(
        l.item_id, r.location_id, v_batch, 'receipt', l.qty_base, l.line_total_centimes,
        'receipt_line', l.id, NULL, now(), l.vat_centimes);
      UPDATE public.receipt_lines SET batch_id = v_batch, stock_movement_id = v_move WHERE id = l.id;
    END LOOP;

    UPDATE public.receipts
       SET status = 'posted', number = v_number, year = v_year, posted_by = app.current_user_id(), posted_at = now(),
           needs_check = false, check_reason = NULL
     WHERE id = r.id;
    IF r.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = r.ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN v_number;
  END
  $$;
ALTER FUNCTION app._post_receipt_items(uuid, uuid[]) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._post_receipt_items(uuid, uuid[]) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app._post_receipt(p_receipt_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RETURN app._post_receipt_items(p_receipt_id, NULL);
  END
  $$;

-- 0025 body; addition marked 0130.
CREATE OR REPLACE FUNCTION app.cancel_receipt(p_receipt_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    r public.receipts%ROWTYPE;
    l record;
  BEGIN
    PERFORM app.require_permission('purchases.post');
    v_company := app.current_company_id();
    SELECT * INTO r FROM public.receipts rc WHERE rc.company_id = v_company AND rc.id = p_receipt_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_reason IS NULL OR btrim(p_reason) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF r.status = 'cancelled' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF r.status = 'posted' THEN
      IF app._receipt_linked(r.id) THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
      -- 0130 (H11): the items' cost rows by id before any mirror.
      PERFORM app._lock_item_costs_sorted(v_company,
        ARRAY(SELECT x.item_id FROM public.receipt_lines x
               WHERE x.company_id = v_company AND x.receipt_id = r.id AND x.stock_movement_id IS NOT NULL));
      FOR l IN
        SELECT x.id, x.stock_movement_id FROM public.receipt_lines x
         WHERE x.company_id = v_company AND x.receipt_id = r.id AND x.stock_movement_id IS NOT NULL
         ORDER BY x.position
      LOOP
        PERFORM app._reverse_stock_movement(l.stock_movement_id, p_reason, 'receipt_line', l.id);
      END LOOP;
    ELSIF r.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'rejected', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = r.ai_proposal_id AND status = 'proposed';
    END IF;
    UPDATE public.receipts
       SET status = 'cancelled', cancel_reason = btrim(p_reason), cancelled_by = app.current_user_id(), cancelled_at = now()
     WHERE id = r.id;
  END
  $$;

-- 0025 body; change marked 0130.
CREATE OR REPLACE FUNCTION app.draft_receipt(
  p_client_event_id uuid,
  p_supplier_id uuid,
  p_photo_path text,
  p_ai_proposal_id uuid,
  p_lines jsonb,
  p_purchase_order_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    v_supplier uuid;
    v_po uuid;
    v_po_supplier uuid;
    v_location uuid;
    v_reason text;
    v_line_reason text;
  BEGIN
    PERFORM app.require_permission('purchases.draft');
    v_company := app.current_company_id();
    IF p_client_event_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT r.id INTO v_id FROM public.receipts r WHERE r.company_id = v_company AND r.client_event_id = p_client_event_id;
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;
    PERFORM app._json_array(p_lines);
    IF p_ai_proposal_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.ai_proposals a WHERE a.company_id = v_company AND a.id = p_ai_proposal_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    SELECT s.id INTO v_supplier FROM public.suppliers s WHERE s.company_id = v_company AND s.id = p_supplier_id;
    IF p_purchase_order_id IS NOT NULL THEN
      -- 0130 (M4a): only an order that was sent (or closed) can be received against.
      SELECT p.id, p.supplier_id INTO v_po, v_po_supplier
        FROM public.purchase_orders p
       WHERE p.company_id = v_company AND p.id = p_purchase_order_id AND p.status IN ('sent', 'closed');
    END IF;
    IF v_supplier IS NULL AND p_supplier_id IS NULL AND v_po IS NOT NULL THEN
      v_supplier := v_po_supplier;
    END IF;
    IF v_supplier IS NULL THEN
      v_reason := 'no_supplier';
    ELSIF p_purchase_order_id IS NOT NULL AND v_po IS NULL THEN
      v_reason := 'unknown_po';
    ELSIF v_po IS NOT NULL AND v_po_supplier <> v_supplier THEN
      v_reason := 'partner_mismatch';
    END IF;
    SELECT l.id INTO v_location FROM public.locations l WHERE l.company_id = v_company AND l.is_default;

    INSERT INTO public.receipts (company_id, supplier_id, purchase_order_id, receipt_date, location_id, photo_path,
                                 ai_proposal_id, client_event_id, needs_check, check_reason, drafted_by)
    VALUES (v_company, v_supplier, v_po, app.today(), v_location, nullif(btrim(p_photo_path), ''),
            p_ai_proposal_id, p_client_event_id, v_reason IS NOT NULL, v_reason, app.current_user_id())
    ON CONFLICT (company_id, client_event_id) DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      SELECT r.id INTO v_id FROM public.receipts r WHERE r.company_id = v_company AND r.client_event_id = p_client_event_id;
      RETURN v_id;
    END IF;

    v_line_reason := app._insert_receipt_lines(v_id, v_po, p_lines, false);
    IF v_reason IS NULL AND v_line_reason IS NOT NULL THEN
      UPDATE public.receipts SET needs_check = true, check_reason = v_line_reason WHERE id = v_id;
    END IF;
    RETURN v_id;
  END
  $$;

-- 0025 body; changes marked 0130.
CREATE OR REPLACE FUNCTION app.update_receipt_draft(p_receipt_id uuid, p_header jsonb, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    r public.receipts%ROWTYPE;
    v_date date;
    v_id uuid;
    v_status app.po_status;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    v_company := app.current_company_id();
    SELECT * INTO r FROM public.receipts rc WHERE rc.company_id = v_company AND rc.id = p_receipt_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._json_keys(coalesce(p_header, '{}'::jsonb),
      ARRAY['supplier_id', 'receipt_date', 'location_id', 'supplier_ref', 'purchase_order_id']);
    p_header := coalesce(p_header, '{}'::jsonb);

    IF p_header ? 'supplier_id' THEN
      v_id := app._j_uuid(p_header, 'supplier_id');
      IF v_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.company_id = v_company AND s.id = v_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      r.supplier_id := v_id;
    END IF;
    IF p_header ? 'receipt_date' THEN
      v_date := app._j_date(p_header, 'receipt_date');
      IF v_date IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF v_date > app.today() THEN
        RAISE EXCEPTION 'invalid_date';
      END IF;
      r.receipt_date := v_date;
    END IF;
    IF p_header ? 'location_id' THEN
      v_id := app._j_uuid(p_header, 'location_id');
      IF v_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.locations l WHERE l.company_id = v_company AND l.id = v_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      r.location_id := v_id;
    END IF;
    IF p_header ? 'supplier_ref' THEN
      r.supplier_ref := app._j_text(p_header, 'supplier_ref');
    END IF;
    IF p_header ? 'purchase_order_id' THEN
      v_id := app._j_uuid(p_header, 'purchase_order_id');
      IF v_id IS NOT NULL THEN
        SELECT p.status INTO v_status FROM public.purchase_orders p WHERE p.company_id = v_company AND p.id = v_id;
        IF v_status IS NULL THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        -- 0130 (M4a)
        IF v_status NOT IN ('sent', 'closed') THEN
          RAISE EXCEPTION 'invalid_transition';
        END IF;
      END IF;
      r.purchase_order_id := v_id;
    END IF;

    IF p_lines IS NOT NULL THEN
      PERFORM app._json_array(p_lines);
      DELETE FROM public.receipt_lines WHERE company_id = v_company AND receipt_id = p_receipt_id;
      PERFORM app._insert_receipt_lines(p_receipt_id, r.purchase_order_id, p_lines, true);
    ELSIF EXISTS (
            -- 0130 (M4b): kept lines must still point at lines of the receipt's order.
            SELECT 1 FROM public.receipt_lines x
              LEFT JOIN public.purchase_order_lines pl ON pl.company_id = x.company_id AND pl.id = x.po_line_id
             WHERE x.company_id = v_company AND x.receipt_id = p_receipt_id AND x.po_line_id IS NOT NULL
               AND (r.purchase_order_id IS NULL OR pl.purchase_order_id IS DISTINCT FROM r.purchase_order_id)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    UPDATE public.receipts
       SET supplier_id = r.supplier_id, receipt_date = r.receipt_date, location_id = r.location_id,
           supplier_ref = r.supplier_ref, purchase_order_id = r.purchase_order_id,
           needs_check = false, check_reason = NULL
     WHERE id = p_receipt_id;
  END
  $$;

-- 0025 body; addition marked 0130.
CREATE OR REPLACE FUNCTION app.update_purchase_order(p_po_id uuid, p_lines jsonb, p_expected_date date) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_status app.po_status;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    v_company := app.current_company_id();
    SELECT p.status INTO v_status FROM public.purchase_orders p WHERE p.company_id = v_company AND p.id = p_po_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'draft' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    PERFORM app._json_array(p_lines);
    -- 0130 (M4a): a receipt line (any status) names one of its lines.
    IF EXISTS (
         SELECT 1 FROM public.receipt_lines rl
           JOIN public.purchase_order_lines pl ON pl.company_id = rl.company_id AND pl.id = rl.po_line_id
          WHERE rl.company_id = v_company AND pl.purchase_order_id = p_po_id) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    DELETE FROM public.purchase_order_lines WHERE company_id = v_company AND purchase_order_id = p_po_id;
    PERFORM app._insert_po_lines(p_po_id, p_lines);
    UPDATE public.purchase_orders SET expected_date = p_expected_date
     WHERE id = p_po_id AND expected_date IS DISTINCT FROM p_expected_date;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Bill confirmation (H4a, H11, M5b)
-- ---------------------------------------------------------------------------------------------

-- 0099 body; changes marked 0130.
CREATE OR REPLACE FUNCTION app.confirm_supplier_invoice(p_id uuid, p_receive_location_id uuid DEFAULT NULL) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_basis app.cost_basis;
    s public.supplier_invoices%ROWTYPE;
    l public.supplier_invoice_lines%ROWTYPE;
    rl public.receipt_lines%ROWTYPE;
    v_location uuid;
    v_sum bigint;
    v_vat bigint;
    v_nulls integer;
    v_n integer;
    v_corrected_total bigint;
    v_corrected_vat bigint;
    v_credited bigint;
    v_credited_vat bigint;
    v_rc_status app.receipt_status;
    v_rc_supplier uuid;
    v_tracks boolean;
    v_qty_base numeric(14,3);
    v_received numeric;
    v_this numeric;
    v_year integer;
    v_number integer;
    v_receipt uuid;
    v_rline uuid;
    v_rpos integer := 0;
    v_rvalue bigint;
    v_receipt_value bigint;
    v_invoice_value bigint;
    v_diff bigint;
    v_posted bigint;
    v_unposted bigint;
    v_unposted_reason text;
    v_onhand numeric;
    v_item_value bigint;
    v_move uuid;
    v_matched uuid[];
    v_pre_corrects uuid;
    v_items uuid[];
    v_item_q jsonb;
    v_q numeric;
  BEGIN
    PERFORM app.require_permission('purchases.post');
    v_company := app.current_company_id();
    -- 0130 (H11): this bill and the bill it corrects, in id order.
    SELECT x.corrects_id INTO v_pre_corrects FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = p_id;
    PERFORM 1 FROM public.supplier_invoices x
     WHERE x.company_id = v_company AND x.id IN (p_id, v_pre_corrects)
     ORDER BY x.id
       FOR UPDATE;
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status NOT IN ('proposed', 'needs_check') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    -- 0099: the orders behind its receipt lines, the lock app._po_bill_lines' callers take (ids in order).
    PERFORM app._lock_bill_orders(s.id, NULL);
    -- 0130 (H11): the receipts (share) and the receipt lines (update) its lines name, each by id.
    PERFORM 1 FROM public.receipts rc
     WHERE rc.company_id = v_company
       AND rc.id IN (SELECT x.receipt_id FROM public.receipt_lines x
                       JOIN public.supplier_invoice_lines il ON il.receipt_line_id = x.id
                      WHERE il.company_id = v_company AND il.supplier_invoice_id = s.id)
     ORDER BY rc.id
       FOR SHARE;
    PERFORM 1 FROM public.receipt_lines x
     WHERE x.company_id = v_company
       AND x.id IN (SELECT il.receipt_line_id FROM public.supplier_invoice_lines il
                     WHERE il.company_id = v_company AND il.supplier_invoice_id = s.id)
     ORDER BY x.id
       FOR UPDATE;
    IF p_receive_location_id IS NOT NULL THEN
      SELECT x.id INTO v_location FROM public.locations x WHERE x.company_id = v_company AND x.id = p_receive_location_id;
      IF v_location IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    ELSE
      SELECT x.id INTO v_location FROM public.locations x WHERE x.company_id = v_company AND x.is_default;
    END IF;

    -- Header checks.
    IF s.supplier_id IS NULL OR s.supplier_ref IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF s.invoice_date IS NULL OR s.invoice_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT count(*), sum(x.line_total_centimes), sum(x.vat_centimes),
           count(*) FILTER (WHERE x.line_total_centimes IS NULL OR x.vat_centimes IS NULL)
      INTO v_n, v_sum, v_vat, v_nulls
      FROM public.supplier_invoice_lines x WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF s.total_centimes IS NULL OR s.vat_centimes IS NULL OR v_nulls > 0
       OR v_sum <> s.total_centimes OR v_vat <> s.vat_centimes THEN
      RAISE EXCEPTION 'totals_mismatch';
    END IF;
    IF EXISTS (
         SELECT 1 FROM public.supplier_invoices d
          WHERE d.company_id = v_company AND d.supplier_id = s.supplier_id AND d.kind = s.kind AND d.status = 'confirmed'
            AND d.id <> s.id AND lower(btrim(d.supplier_ref)) = lower(btrim(s.supplier_ref))) THEN
      RAISE EXCEPTION 'duplicate_document';
    END IF;
    IF s.corrects_id IS NOT NULL THEN
      SELECT x.total_centimes, x.vat_centimes INTO v_corrected_total, v_corrected_vat FROM public.supplier_invoices x
       WHERE x.company_id = v_company AND x.id = s.corrects_id AND x.kind = 'invoice' AND x.status = 'confirmed'
         AND x.supplier_id = s.supplier_id
         FOR UPDATE;
      IF v_corrected_total IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT coalesce(sum(x.total_centimes), 0), coalesce(sum(x.vat_centimes), 0) INTO v_credited, v_credited_vat
        FROM public.supplier_invoices x
       WHERE x.company_id = v_company AND x.corrects_id = s.corrects_id AND x.status = 'confirmed';
      -- 0130 (M5b): the VAT given back cannot pass the bill's VAT either.
      IF v_credited + s.total_centimes > v_corrected_total OR v_credited_vat + s.vat_centimes > v_corrected_vat THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
    END IF;

    -- Line checks (no write yet).
    FOR l IN SELECT * FROM public.supplier_invoice_lines x WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id ORDER BY x.position LOOP
      PERFORM app._require_open_project(l.project_id);
      IF s.kind = 'invoice' AND l.return_qty IS NOT NULL OR s.kind = 'credit_note' AND l.receipt_line_id IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF l.item_id IS NULL THEN
        CONTINUE;
      END IF;
      SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = l.item_id;
      IF s.kind = 'invoice' AND l.receipt_line_id IS NOT NULL THEN
        SELECT * INTO rl FROM public.receipt_lines x WHERE x.company_id = v_company AND x.id = l.receipt_line_id;
        SELECT rc.status, rc.supplier_id INTO v_rc_status, v_rc_supplier
          FROM public.receipts rc WHERE rc.company_id = v_company AND rc.id = rl.receipt_id
           FOR SHARE;
        IF v_rc_status IS DISTINCT FROM 'posted' OR v_rc_supplier IS DISTINCT FROM s.supplier_id OR rl.item_id IS DISTINCT FROM l.item_id
           OR rl.stock_movement_id IS NULL THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        -- Serialises two invoices matching the same receipt line (0130: already held, taken by id above).
        PERFORM 1 FROM public.receipt_lines x WHERE x.id = rl.id FOR UPDATE;
        IF l.qty IS NULL OR l.unit_id IS NULL THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        v_qty_base := app.to_base_qty(l.item_id, l.unit_id, l.qty);
        IF v_qty_base <= 0 THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        SELECT m.qty_base INTO v_received FROM public.stock_movements m WHERE m.id = rl.stock_movement_id;
        SELECT coalesce(sum(app.to_base_qty(o.item_id, o.unit_id, o.qty)), 0) INTO v_this
          FROM public.supplier_invoice_lines o
         WHERE o.company_id = v_company AND o.supplier_invoice_id = s.id AND o.receipt_line_id = rl.id
           AND o.qty IS NOT NULL AND o.unit_id IS NOT NULL;
        IF app._receipt_line_invoiced_qty(rl.id) + v_this > v_received THEN
          RAISE EXCEPTION 'over_invoiced';
        END IF;
      ELSIF s.kind = 'invoice' OR l.return_qty IS NOT NULL THEN
        -- Received now (invoice) or sent back (credit note): needs a quantity, a conversion, no batch.
        IF coalesce(l.return_qty, l.qty) IS NULL OR l.unit_id IS NULL THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        v_qty_base := app.to_base_qty(l.item_id, l.unit_id, coalesce(l.return_qty, l.qty));
        IF v_qty_base <= 0 THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        IF v_tracks THEN
          RAISE EXCEPTION 'batch_required';
        END IF;
        IF v_location IS NULL THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        -- 0130 (QA-M3): received now, but a receipt line of this item that the bill named before an
        -- edit dropped it is posted and not fully billed: that would be a second receipt.
        IF s.kind = 'invoice' AND EXISTS (
             SELECT 1 FROM public.receipt_lines x
               JOIN public.receipts rc ON rc.company_id = x.company_id AND rc.id = x.receipt_id
               JOIN public.stock_movements m ON m.id = x.stock_movement_id
              WHERE x.company_id = v_company AND x.id = ANY (s.dropped_receipt_line_ids)
                AND x.item_id = l.item_id AND rc.status = 'posted'
                AND app._receipt_line_invoiced_qty(x.id) < m.qty_base) THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
      END IF;
    END LOOP;

    -- Our number (lock order: document rows -> counters -> item_costs).
    v_year := extract(year FROM app.today())::integer;
    v_number := app.next_document_number(v_company, 'supplier_invoice', v_year);

    -- Effects. First the goods received now (their receipt takes the 'receipt' counter before any
    -- item_costs lock), then the price differences and the returns.
    SELECT coalesce(array_agg(x.id), '{}') INTO v_matched
      FROM public.supplier_invoice_lines x
     WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.receipt_line_id IS NOT NULL;
    -- 0130 (H11): every item of the bill, locked once by id (with the spot receipt's, after its counter).
    v_items := ARRAY(SELECT DISTINCT x.item_id FROM public.supplier_invoice_lines x
                      WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.item_id IS NOT NULL);
    -- 0130 (H4a): per item, the base quantity of all the bill's matched lines.
    SELECT coalesce(jsonb_object_agg(q.item_id::text, q.qb), '{}'::jsonb) INTO v_item_q
      FROM (SELECT x.item_id, sum(app.to_base_qty(x.item_id, x.unit_id, x.qty)) AS qb
              FROM public.supplier_invoice_lines x
             WHERE x.id = ANY (v_matched) AND x.item_id IS NOT NULL AND s.kind = 'invoice'
             GROUP BY x.item_id) q;

    IF s.kind = 'invoice' THEN
      FOR l IN SELECT * FROM public.supplier_invoice_lines x
                WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.item_id IS NOT NULL
                  AND x.receipt_line_id IS NULL
                ORDER BY x.position LOOP
        IF v_receipt IS NULL THEN
          INSERT INTO public.receipts (company_id, supplier_id, receipt_date, supplier_ref, location_id, drafted_by)
          VALUES (v_company, s.supplier_id, s.invoice_date, s.supplier_ref, v_location, app.current_user_id())
          RETURNING id INTO v_receipt;
        END IF;
        v_rpos := v_rpos + 1;
        INSERT INTO public.receipt_lines (company_id, receipt_id, position, item_id, description, unit_id, qty,
                                          line_total_centimes, vat_centimes)
        VALUES (v_company, v_receipt, v_rpos, l.item_id, l.description, l.unit_id, l.qty, l.line_total_centimes, l.vat_centimes)
        RETURNING id INTO v_rline;
        UPDATE public.supplier_invoice_lines SET receipt_line_id = v_rline WHERE id = l.id;
      END LOOP;
      IF v_receipt IS NOT NULL THEN
        PERFORM app._post_receipt_items(v_receipt, v_items);
        UPDATE public.supplier_invoice_lines il
           SET stock_movement_id = x.stock_movement_id, matched_qty_base = m.qty_base
          FROM public.receipt_lines x JOIN public.stock_movements m ON m.id = x.stock_movement_id
         WHERE x.id = il.receipt_line_id AND x.receipt_id = v_receipt AND il.supplier_invoice_id = s.id;
      END IF;
    END IF;
    PERFORM app._lock_item_costs_sorted(v_company, v_items);

    SELECT c.cost_basis INTO v_basis FROM public.companies c WHERE c.id = v_company;
    FOR l IN SELECT * FROM public.supplier_invoice_lines x
              WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.item_id IS NOT NULL
              ORDER BY x.position LOOP
      IF s.kind = 'invoice' AND l.id = ANY (v_matched) THEN
        v_qty_base := app.to_base_qty(l.item_id, l.unit_id, l.qty);
        SELECT m.value_centimes, m.qty_base INTO v_rvalue, v_received
          FROM public.receipt_lines x JOIN public.stock_movements m ON m.id = x.stock_movement_id
         WHERE x.company_id = v_company AND x.id = l.receipt_line_id;
        -- The receipt's value of the quantity invoiced: receipt unit price x invoiced qty.
        v_receipt_value := round(v_rvalue::numeric * v_qty_base / v_received)::bigint;
        v_invoice_value := CASE WHEN v_basis = 'ht' THEN l.line_total_centimes - l.vat_centimes ELSE l.line_total_centimes END;
        v_diff := v_invoice_value - v_receipt_value;
        v_move := NULL;
        v_unposted := NULL;
        v_unposted_reason := NULL;
        IF v_diff <> 0 THEN
          -- Same order as app._post_revaluation: company row (share) -> item_costs.
          PERFORM 1 FROM public.companies c WHERE c.id = v_company FOR SHARE;
          SELECT o_qty, o_value INTO v_onhand, v_item_value FROM app._lock_item_costs(v_company, l.item_id);
          -- 0130 (H4a): the on-hand share of ALL this bill's matched units of the item (Q), so two
          -- lines never revalue the same units twice. One line: Q = its own quantity (0030 rule).
          v_q := (v_item_q ->> l.item_id::text)::numeric;
          v_posted := round(v_diff::numeric * least(greatest(v_onhand, 0), v_q) / v_q)::bigint;
          IF v_posted <> 0 THEN
            v_move := app._post_revaluation(l.item_id, v_posted, 'supplier_invoice_line', l.id, 'supplier_invoice');
          END IF;
          IF v_move IS NOT NULL THEN
            v_unposted := v_diff - v_posted;
            v_unposted_reason := CASE WHEN v_unposted <> 0 THEN 'consumed' END;
          ELSE
            v_unposted := v_diff;
            v_unposted_reason := CASE WHEN v_posted <> 0 THEN 'negative_value' ELSE 'consumed' END;
          END IF;
        END IF;
        UPDATE public.supplier_invoice_lines
           SET matched_qty_base = v_qty_base,
               price_diff_centimes = v_diff,
               price_diff_posted = CASE WHEN v_diff = 0 THEN NULL ELSE v_move IS NOT NULL END,
               price_diff_unposted_centimes = v_unposted,
               price_diff_unposted_reason = v_unposted_reason,
               stock_movement_id = v_move
         WHERE id = l.id;
      ELSIF s.kind = 'credit_note' AND l.return_qty IS NOT NULL THEN
        v_qty_base := app.to_base_qty(l.item_id, l.unit_id, l.return_qty);
        v_move := app._post_stock_movement(
          l.item_id, v_location, NULL, 'supplier_return', v_qty_base, NULL,
          'supplier_invoice_line', l.id, NULL, now(), 0);
        UPDATE public.supplier_invoice_lines SET stock_movement_id = v_move WHERE id = l.id;
      END IF;
    END LOOP;

    UPDATE public.supplier_invoices
       SET status = 'confirmed', check_reason = NULL, number = v_number, year = v_year,
           decided_by = app.current_user_id(), decided_at = now()
     WHERE id = s.id;
    IF s.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = s.ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN v_number;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Settled VAT (H5a, H5b)
-- ---------------------------------------------------------------------------------------------

-- 0036 body; the alloc CTE changed (0130).
CREATE OR REPLACE FUNCTION app.vat_settled_summary(p_year integer, p_month integer)
  RETURNS TABLE (side text, vat_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_from date;
    v_to date;
    v_last date;
    v_prev date;
  BEGIN
    PERFORM app.require_permission('vat.view');
    v_company := app.current_company_id();
    v_from := app._month_start(p_year, p_month);
    v_to := (v_from + interval '1 month')::date;
    v_last := v_to - 1;
    v_prev := v_from - 1;
    RETURN QUERY
      WITH alloc AS (
        -- 0130: counted from the latest of the clearing day (never before the day the clearing was
        -- recorded), the document date and the day the allocation was made (H5a). Released: 0036 rule
        -- (released_on, else the day it was released by hand) (H5b).
        SELECT a.direction AS dir, a.amount_centimes AS amt,
               coalesce(a.invoice_id, a.supplier_invoice_id) AS doc,
               CASE WHEN ck.d IS NULL THEN NULL
                    ELSE greatest(ck.d, coalesce(i.invoice_date, si.invoice_date),
                                  (a.created_at AT TIME ZONE 'Africa/Casablanca')::date)
               END AS cd,
               CASE WHEN a.released_at IS NULL THEN NULL
                    ELSE coalesce(a.released_on, (a.released_at AT TIME ZONE 'Africa/Casablanca')::date)
               END AS rd
          FROM public.payment_allocations a
          LEFT JOIN public.invoices i ON i.company_id = a.company_id AND i.id = a.invoice_id
          LEFT JOIN public.supplier_invoices si ON si.company_id = a.company_id AND si.id = a.supplier_invoice_id
         CROSS JOIN LATERAL (
           SELECT min(greatest(h.on_day, (h.changed_at AT TIME ZONE 'Africa/Casablanca')::date)) AS d
             FROM public.payment_status_history h
            WHERE h.company_id = a.company_id AND h.payment_id = a.payment_id AND h.status = 'cleared') ck
         WHERE a.company_id = v_company
      ),
      counted AS (
        SELECT al.dir, al.amt, al.doc, al.cd, al.rd
          FROM alloc al
         WHERE al.cd IS NOT NULL AND (al.rd IS NULL OR al.rd > al.cd)
      ),
      cn AS (
        SELECT i.corrects_invoice_id AS doc, 'in'::text AS dir, i.invoice_date AS day, i.ttc_centimes AS ttc, i.vat_centimes AS vat
          FROM public.invoices i
         WHERE i.company_id = v_company AND i.kind = 'credit_note' AND i.status = 'posted'
        UNION ALL
        SELECT s.corrects_id, 'out', s.invoice_date, s.total_centimes, s.vat_centimes
          FROM public.supplier_invoices s
         WHERE s.company_id = v_company AND s.kind = 'credit_note' AND s.status = 'confirmed'
      ),
      docs AS (
        SELECT i.id, 'in'::text AS dir, i.ttc_centimes AS ttc, i.vat_centimes AS vat
          FROM public.invoices i
         WHERE i.company_id = v_company AND i.kind = 'invoice' AND i.status = 'posted'
        UNION ALL
        SELECT s.id, 'out', s.total_centimes, s.vat_centimes
          FROM public.supplier_invoices s
         WHERE s.company_id = v_company AND s.kind = 'invoice' AND s.status = 'confirmed'
      ),
      -- Documents with an event in the month; by_alloc: an allocation counted or released in it.
      touched AS (
        SELECT ev.doc, ev.dir, bool_or(ev.by_alloc) AS by_alloc
          FROM (
            SELECT c.doc, c.dir, true AS by_alloc FROM counted c
             WHERE (c.cd >= v_from AND c.cd < v_to) OR (c.rd >= v_from AND c.rd < v_to)
            UNION ALL
            SELECT x.doc, x.dir, false FROM cn x WHERE x.day >= v_from AND x.day < v_to
          ) ev
         GROUP BY ev.doc, ev.dir
      ),
      net AS (
        SELECT dc.id, dc.dir, tc.by_alloc, ad.d,
               dc.ttc - coalesce((SELECT sum(x.ttc) FROM cn x WHERE x.doc = dc.id AND x.dir = dc.dir AND x.day <= ad.d), 0) AS t,
               dc.vat - coalesce((SELECT sum(x.vat) FROM cn x WHERE x.doc = dc.id AND x.dir = dc.dir AND x.day <= ad.d), 0) AS v
          FROM docs dc
          JOIN touched tc ON tc.doc = dc.id AND tc.dir = dc.dir
         CROSS JOIN unnest(ARRAY[v_prev, v_last]) AS ad (d)
      ),
      settled_at AS (
        SELECT n.id, n.dir, n.by_alloc, n.d,
               CASE WHEN coalesce(sum(c.amt), 0) = 0 THEN 0::numeric
                    WHEN sum(c.amt) >= n.t THEN n.v::numeric
                    ELSE sum(round(c.amt::numeric * n.v / nullif(n.t, 0)))
               END AS s
          FROM net n
          LEFT JOIN counted c ON c.doc = n.id AND c.dir = n.dir AND c.cd <= n.d AND (c.rd IS NULL OR c.rd > n.d)
         GROUP BY n.id, n.dir, n.by_alloc, n.d, n.t, n.v
      ),
      delta AS (
        SELECT sa.dir, sa.by_alloc, sum(CASE WHEN sa.d = v_last THEN sa.s ELSE -sa.s END) AS share
          FROM settled_at sa
         GROUP BY sa.id, sa.dir, sa.by_alloc
      ),
      final AS (
        SELECT CASE dl.dir WHEN 'in' THEN 'collected' ELSE 'deductible' END AS side, dl.share
          FROM delta dl
         WHERE dl.by_alloc OR dl.share <> 0
        UNION ALL
        SELECT 'deductible', e.vat_centimes::numeric
          FROM public.expenses e
         WHERE e.company_id = v_company AND e.status::text IN ('confirmed', 'cancelled')
           AND e.expense_date >= v_from AND e.expense_date < v_to
        UNION ALL
        SELECT 'deductible', -e.vat_centimes::numeric
          FROM public.expenses e
         WHERE e.company_id = v_company AND e.status::text = 'cancelled'
           AND (e.cancelled_at AT TIME ZONE 'Africa/Casablanca')::date >= v_from
           AND (e.cancelled_at AT TIME ZONE 'Africa/Casablanca')::date < v_to
      )
      SELECT f.side, sum(f.share)::bigint
        FROM final f
       GROUP BY f.side
       ORDER BY f.side;
  END
  $$;

-- 0593: L3 Stock, a supplier credit note linked to a posted supplier return posts NO second stock movement
-- (docs/specs/2026-11-25/L3-stock.md part B.5). REVIEW STOP: the bill confirmation (Fable review required).
--
-- app.confirm_supplier_invoice restated from its LATEST body, 0099_achats_a3d.sql (checked 2026-11-25 on main
-- after #48 / 0331: no later migration redefines it; 0316 / 0320 / 0328 / 0331 add triggers and ledger helpers
-- around it, they are unchanged). Every existing rule is kept word for word; the only changes:
--   0. Before the line checks (review fix, lead decisions a + c): an unlinked credit-note return line is AUTO-LINKED
--      when exactly one posted return line (same supplier and item, on the original invoice line's receipt line
--      when known) still has uncredited quantity; several -> supplier_return_link_required; none -> it moves stock
--      as before. Per return line, confirmed notes + this note's linked lines <= the return line's quantity
--      (partial credits; else supplier_return_link_invalid). Never a silent double exit.
--   1. Line checks: a line with supplier_return_line_id (0590) is checked again under the return line's lock
--      (posted return, same supplier and item, quantity <= the return line's -> else supplier_return_link_invalid;
--      a line without item may not carry the link) and then skips the stock checks (no batch_required for a
--      lot-tracked item: the return chose the lot).
--   4. Links survive draft edits (decision b): see the two carry triggers at the end of this file.
--   2. Effects: such a line posts no 'supplier_return' movement (stock_movement_id stays NULL).
--   3. An UNLINKED credit-note return attributed to a receipt line (through its original invoice line: explicit
--      0316 link, else the 0316 rule; ambiguous -> no check) may not take the receipt line over what was
--      received minus posted returns and earlier credit-note returns (over_returned), under the receipt line's
--      lock, the lock app.supplier_return_post_once takes. Without a receipt line nothing changes.
-- The signature, owner and grants stay as they are (CREATE OR REPLACE).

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
    v_credited bigint;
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
    v_rline_returned numeric;
    v_rline_received numeric;
    v_orig uuid;
    v_orig_rl uuid;
    v_cands uuid[];
    v_link record;
  BEGIN
    PERFORM app.require_permission('purchases.post');
    v_company := app.current_company_id();
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status NOT IN ('proposed', 'needs_check') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    -- 0099: the orders behind its receipt lines, the lock app._po_bill_lines' callers take (ids in order).
    PERFORM app._lock_bill_orders(s.id, NULL);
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
      SELECT x.total_centimes INTO v_corrected_total FROM public.supplier_invoices x
       WHERE x.company_id = v_company AND x.id = s.corrects_id AND x.kind = 'invoice' AND x.status = 'confirmed'
         AND x.supplier_id = s.supplier_id
         FOR UPDATE;
      IF v_corrected_total IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT coalesce(sum(x.total_centimes), 0) INTO v_credited FROM public.supplier_invoices x
       WHERE x.company_id = v_company AND x.corrects_id = s.corrects_id AND x.status = 'confirmed';
      IF v_credited + s.total_centimes > v_corrected_total THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
    END IF;

    -- 0593 (review fix): no double exit. A credit-note return line not linked to a supplier return is linked
    -- here when exactly ONE posted return line of the same supplier and item (on the original invoice line's
    -- receipt line when there is one) still has quantity no confirmed credit note covers; several -> refused with
    -- supplier_return_link_required (the user picks); none -> the line moves stock as before. Then per return line:
    -- what confirmed notes and this note's linked lines credit <= what the return took (partial credits allowed;
    -- else supplier_return_link_invalid). Locks: the receipt lines of the original bill, then the candidate return
    -- lines, each set in id order (as app.supplier_return_post_once and app.supplier_return_cancel_once).
    IF s.kind = 'credit_note' THEN
      PERFORM 1 FROM public.receipt_lines x
       WHERE x.company_id = v_company AND x.id IN (SELECT o.receipt_line_id FROM public.supplier_invoice_lines o
                                                    WHERE o.company_id = v_company AND o.supplier_invoice_id = s.corrects_id)
       ORDER BY x.id FOR UPDATE;
      PERFORM 1 FROM public.supplier_return_lines x
        JOIN public.supplier_returns r ON r.company_id = x.company_id AND r.id = x.supplier_return_id
       WHERE x.company_id = v_company AND r.status = 'posted' AND r.supplier_id = s.supplier_id
         AND x.item_id IN (SELECT o.item_id FROM public.supplier_invoice_lines o
                            WHERE o.company_id = v_company AND o.supplier_invoice_id = s.id AND o.return_qty IS NOT NULL)
       ORDER BY x.id FOR UPDATE OF x;
      FOR l IN SELECT * FROM public.supplier_invoice_lines x
                WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.item_id IS NOT NULL
                  AND x.return_qty IS NOT NULL AND x.supplier_return_line_id IS NULL
                ORDER BY x.position LOOP
        v_orig_rl := NULL;
        IF s.corrects_id IS NOT NULL THEN
          SELECT o.receipt_line_id INTO v_orig_rl FROM public.supplier_invoice_lines o
           WHERE o.company_id = v_company AND o.supplier_invoice_id = s.corrects_id
             AND o.id = coalesce(l.original_line_id, app._sr_original_line(s.corrects_id, l.id));
        END IF;
        SELECT coalesce(array_agg(x.id ORDER BY x.id), '{}') INTO v_cands
          FROM public.supplier_return_lines x
          JOIN public.supplier_returns r ON r.company_id = x.company_id AND r.id = x.supplier_return_id
         WHERE x.company_id = v_company AND r.status = 'posted' AND r.supplier_id = s.supplier_id AND x.item_id = l.item_id
           AND (v_orig_rl IS NULL OR x.receipt_line_id = v_orig_rl)
           AND x.qty_base > app._sr_line_credited(x.id, s.id);
        IF cardinality(v_cands) > 1 THEN
          RAISE EXCEPTION 'supplier_return_link_required' USING DETAIL = format('Line %s', l.position);
        ELSIF cardinality(v_cands) = 1 THEN
          UPDATE public.supplier_invoice_lines x SET supplier_return_line_id = v_cands[1] WHERE x.id = l.id;
        END IF;
      END LOOP;
      v_orig_rl := NULL;
      FOR v_link IN SELECT DISTINCT o.supplier_return_line_id AS id FROM public.supplier_invoice_lines o
                     WHERE o.company_id = v_company AND o.supplier_invoice_id = s.id AND o.supplier_return_line_id IS NOT NULL LOOP
        IF app._sr_line_credited(v_link.id, s.id) >
           (SELECT x.qty_base FROM public.supplier_return_lines x WHERE x.company_id = v_company AND x.id = v_link.id) THEN
          RAISE EXCEPTION 'supplier_return_link_invalid';
        END IF;
      END LOOP;
    END IF;

    -- Line checks (no write yet).
    FOR l IN SELECT * FROM public.supplier_invoice_lines x WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id ORDER BY x.position LOOP
      PERFORM app._require_open_project(l.project_id);
      IF s.kind = 'invoice' AND l.return_qty IS NOT NULL OR s.kind = 'credit_note' AND l.receipt_line_id IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF l.item_id IS NULL THEN
        IF l.supplier_return_line_id IS NOT NULL THEN
          RAISE EXCEPTION 'supplier_return_link_invalid';
        END IF;
        CONTINUE;
      END IF;
      -- 0593: a credit-note line linked to a posted supplier return (its goods already left): checked again under
      -- the return line's lock (app.supplier_return_cancel_once takes the same lock), no second movement below.
      IF l.supplier_return_line_id IS NOT NULL THEN
        PERFORM 1 FROM public.supplier_return_lines x WHERE x.company_id = v_company AND x.id = l.supplier_return_line_id FOR UPDATE;
        PERFORM app._sr_link_check(s, l, l.supplier_return_line_id);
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
        -- Serialises two invoices matching the same receipt line.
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
        -- 0593: a credit note sending back goods of a receipt line (through its original invoice line) never
        -- takes more than received minus what returns and other credit notes already took (over_returned),
        -- under the receipt line's lock (app.supplier_return_post_once takes the same lock).
        IF s.kind = 'credit_note' AND s.corrects_id IS NOT NULL THEN
          v_orig := coalesce(l.original_line_id, app._sr_original_line(s.corrects_id, l.id));
          SELECT o.receipt_line_id INTO v_orig_rl FROM public.supplier_invoice_lines o
           WHERE o.company_id = v_company AND o.id = v_orig AND o.supplier_invoice_id = s.corrects_id;
          IF v_orig_rl IS NOT NULL THEN
            PERFORM 1 FROM public.receipt_lines x WHERE x.company_id = v_company AND x.id = v_orig_rl FOR UPDATE;
            v_rline_received := app._receipt_line_received(v_orig_rl);
            v_rline_returned := app._receipt_line_returned(v_orig_rl, NULL);
            SELECT coalesce(sum(app.to_base_qty(o.item_id, o.unit_id, o.return_qty)), 0) INTO v_this
              FROM public.supplier_invoice_lines o
             WHERE o.company_id = v_company AND o.supplier_invoice_id = s.id AND o.return_qty IS NOT NULL
               AND o.supplier_return_line_id IS NULL
               AND o.item_id IS NOT NULL AND o.unit_id IS NOT NULL
               AND (SELECT p.receipt_line_id FROM public.supplier_invoice_lines p
                     WHERE p.company_id = v_company AND p.supplier_invoice_id = s.corrects_id
                       AND p.id = coalesce(o.original_line_id, app._sr_original_line(s.corrects_id, o.id))) = v_orig_rl;
            IF v_rline_received IS NOT NULL AND v_rline_returned + v_this > v_rline_received THEN
              RAISE EXCEPTION 'over_returned';
            END IF;
          END IF;
          v_orig_rl := NULL;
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
        PERFORM app._post_receipt(v_receipt);
        UPDATE public.supplier_invoice_lines il
           SET stock_movement_id = x.stock_movement_id, matched_qty_base = m.qty_base
          FROM public.receipt_lines x JOIN public.stock_movements m ON m.id = x.stock_movement_id
         WHERE x.id = il.receipt_line_id AND x.receipt_id = v_receipt AND il.supplier_invoice_id = s.id;
      END IF;
    END IF;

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
          v_posted := round(v_diff::numeric * least(greatest(v_onhand, 0), v_qty_base) / v_qty_base)::bigint;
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
      ELSIF s.kind = 'credit_note' AND l.return_qty IS NOT NULL AND l.supplier_return_line_id IS NULL THEN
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
-- Links survive draft edits (lead decision b): app.update_supplier_invoice (0026) deletes and re-inserts the
-- lines of a draft. The link of a deleted line is carried in a transaction-local setting and given back to the
-- new line at the same position with the same item (it is checked again at confirmation anyway).
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.tg_sr_link_carry_out() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM set_config('app.sr_link_carry',
      (coalesce(nullif(current_setting('app.sr_link_carry', true), ''), '[]')::jsonb
        || jsonb_build_array(jsonb_build_object('b', OLD.supplier_invoice_id, 'p', OLD.position, 'i', OLD.item_id,
                                                'r', OLD.supplier_return_line_id)))::text,
      true);
    RETURN OLD;
  END
  $$;

CREATE FUNCTION app.tg_sr_link_carry_in() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_carry text := nullif(current_setting('app.sr_link_carry', true), '');
  BEGIN
    IF v_carry IS NOT NULL THEN
      SELECT (e ->> 'r')::uuid INTO NEW.supplier_return_line_id
        FROM jsonb_array_elements(v_carry::jsonb) e
       WHERE e ->> 'b' = NEW.supplier_invoice_id::text AND (e ->> 'p')::integer = NEW.position
         AND e ->> 'i' = NEW.item_id::text
       LIMIT 1;
    END IF;
    RETURN NEW;
  END
  $$;

ALTER FUNCTION app.tg_sr_link_carry_out() OWNER TO app_owner;
ALTER FUNCTION app.tg_sr_link_carry_in() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_sr_link_carry_out() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_sr_link_carry_in() FROM PUBLIC;

CREATE TRIGGER supplier_invoice_lines_sr_link_carry_out BEFORE DELETE ON public.supplier_invoice_lines
  FOR EACH ROW WHEN (OLD.supplier_return_line_id IS NOT NULL) EXECUTE FUNCTION app.tg_sr_link_carry_out();
CREATE TRIGGER supplier_invoice_lines_sr_link_carry_in BEFORE INSERT ON public.supplier_invoice_lines
  FOR EACH ROW WHEN (NEW.supplier_return_line_id IS NULL AND NEW.return_qty IS NOT NULL AND NEW.item_id IS NOT NULL)
  EXECUTE FUNCTION app.tg_sr_link_carry_in();

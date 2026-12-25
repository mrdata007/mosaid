-- 1621 Follow-up fixes: money, bank matching, stock and workshop (REVIEW STOP: money; stock).
--
-- 1. Customer withholding after a credit note: an instalment withheld at the amount of before the credit note is recorded,
--    whichever instalment it is, under the ceiling of 1620. app._cgi_prior_withholding says which amounts those are.
-- 2. app._ledger_vat_ded_state: a rounding to take off a bill goes to the last payments that hold enough, not only the last.
--    What was declared stays as declared.
-- 3. app.bank_undo_once: a cheque, an LCN or a whole deposit slip cleared from a bank line goes back to the status and the day it
--    had before, and the entry of the clearing is reversed. Not in a locked month (period_locked) or a declared one (document_linked).
-- 4. A bounce recorded by hand is offered on the bank line of the return, and linked to it: nothing else changes.
-- 5. app.create_invoice_from_delivery_notes: a service counts for what its order still has to invoice.
-- 6. app._post_stock_movement: no opening stock on a service (no_stock_item).
-- 7. app.record_step_event, app.propose_material_usage: an archived worker is not_found, as in 1617. He can still end a step he
--    is on.
-- 8. app._delivery_note_linked: a note whose goods came back (return note, or credit note with return) is not cancelled any more.
-- 9. app.post_stock_movement is called through app.post_stock_movement_once only.
--
-- Patched in place, from: tg_cgi_allocation and _ledger_vat_ded_state 1620, bank_undo_once and _bank_apply_item 1601,
-- bank_line_choices and bank_line_matches 1601, tg_payment_status_history_ledger_post 1180, create_invoice_from_delivery_notes 1570,
-- _delivery_note_linked 0077, _post_stock_movement 1604, record_step_event and propose_material_usage 0680. The money part is guarded as 1620.

-- What a customer withholds on an instalment (gross p_gross) when he keeps the amounts of before the credit notes, to the
-- centime: his share of the invoice as it was, of what was left to pay, or the plain rate on this instalment.
CREATE FUNCTION app._cgi_prior_withholding(p_withheld bigint, p_gross bigint, p_open bigint, p_total bigint, p_credited bigint,
                                           p_whole numeric, p_done bigint, p_plain numeric)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT EXISTS (SELECT 1 FROM (VALUES
    (p_gross * p_whole / nullif(p_total - p_credited, 0)),   -- the credit note shared between the instalments
    (p_gross * (p_whole - p_done) / nullif(p_open, 0)),      -- shared between the instalments still to come
    ((p_gross + p_credited) * p_whole / nullif(p_total, 0)), -- taken off this instalment alone
    (p_plain)) v(x) WHERE abs(p_withheld - v.x) < 1)
$$;
ALTER FUNCTION app._cgi_prior_withholding(bigint,bigint,bigint,bigint,bigint,numeric,bigint,numeric) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._cgi_prior_withholding(bigint,bigint,bigint,bigint,bigint,numeric,bigint,numeric) FROM PUBLIC, app_user;

DO $patch$
DECLARE r record; body text; n int; guarded boolean;
BEGIN
  guarded := (SELECT count(*) FROM public.schema_migrations WHERE version IN ('0324', '0331', '0332')) < 3;
  FOR r IN SELECT * FROM (VALUES
    -- 1
    (true, 'app.tg_cgi_allocation()', 1,
     $o$     AND gross-NEW.amount_centimes>(app._cgi_replay(p,doc,slot,NEW.id,terms,lines,credit,app._document_open('in',doc))->>'ras')::bigint THEN
$o$,
     $n$     AND (gross-NEW.amount_centimes>(app._cgi_replay(p,doc,slot,NEW.id,terms,lines,credit,app._document_open('in',doc))->>'ras')::bigint
       -- 1621: or exactly what he withheld before the credit note, on an instalment that is not the last.
       OR (SELECT app._cgi_prior_withholding(gross-NEW.amount_centimes,gross,app._document_open('in',doc),total,
                    total-(SELECT sum((l->>'gross')::bigint) FROM jsonb_array_elements(credit) l)::bigint,tax*x.bp/10000.0,x.done,
                    tax::numeric*gross/total*x.bp/10000.0)
             FROM (SELECT greatest((result->>'ras_bp')::integer,max((a.fiscal_evidence->>'ras_bp')::integer)) AS bp,
                          coalesce(sum((a.fiscal_evidence->>'ras')::bigint),0)::bigint AS done
                     FROM public.payment_allocations a WHERE a.company_id=p.company_id AND a.invoice_id=doc AND a.released_at IS NULL
                      AND a.id<>NEW.id AND (a.fiscal_evidence->>'ras')::bigint>0) x)) THEN
$n$),
    -- 2
    (true, 'app._ledger_vat_ded_state(uuid,date,timestamptz,uuid[])', 1,
     $o$     row_number() OVER (k ORDER BY c.r_eff DESC,c.aid DESC) AS place,$o$,
     $n$     row_number() OVER (k ORDER BY c.r_eff DESC,c.aid DESC) AS place,
     -- 1621: what the later payments hold, the most a rounding can take off them.
     coalesce(sum(greatest(c.base,0)) OVER (k ORDER BY c.r_eff DESC,c.aid DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0)::bigint AS later_base,
     coalesce(sum(greatest(c.vat-c.lost,0)) OVER (k ORDER BY c.r_eff DESC,c.aid DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0)::bigint AS later_vat,$n$),
    (true, 'app._ledger_vat_ded_state(uuid,date,timestamptz,uuid[])', 1,
     $o$     SELECT x.base,x.vat FROM (
$o$,
     $n$     -- 1621: added to the last payment; taken off the last ones that hold it, never below zero.
     SELECT CASE WHEN x.base<0 THEN -least(greatest(c.base,0),greatest(-x.base-c.later_base,0)) WHEN c.place=1 THEN x.base ELSE 0 END AS base,
            CASE WHEN x.vat<0 THEN -least(greatest(c.vat-c.lost,0),greatest(-x.vat-c.later_vat,0)) WHEN c.place=1 THEN x.vat ELSE 0 END AS vat FROM (
$n$),
    (true, 'app._ledger_vat_ded_state(uuid,date,timestamptz,uuid[])', 1,
     $o$        WHERE c.plain AND c.place=1 AND c.parts>1$o$,
     $n$        WHERE c.plain AND c.parts>1 AND (c.place=1 OR c.later_base<100*c.parts OR (c.r_rate>0 AND c.later_vat<100*c.parts))$n$),
    (true, 'app._ledger_vat_ded_state(uuid,date,timestamptz,uuid[])', 1,
     $o$ AND abs(x.base)<=z.most AND abs(x.vat)<=z.most AND c.vat-c.lost+x.vat>=0 AND c.base+x.base>=0$o$,
     $n$ AND abs(x.base)<=z.most AND abs(x.vat)<=z.most$n$),
    -- 3
    (false, 'app.bank_undo_once(uuid,uuid)', 1,
     $o$  bl public.issued_instrument_bank_links;
BEGIN$o$,
     $n$  bl public.issued_instrument_bank_links;
  one record;
  p public.payments;
  v_booked date;
  v_back app.payment_status;
BEGIN$n$),
    (false, 'app.bank_undo_once(uuid,uuid)', 1,
     $o$  -- A status-changing undo needs a money decision. Never silently leave a
  -- posted clearance or a released allocation behind a successful undo.
  IF m.undone_at IS NOT NULL OR m.action<>'link' THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF m.payment_id IS NOT NULL AND EXISTS ($o$,
     $n$  -- Never leave a posted clearance or a released allocation behind a successful undo.
  IF m.undone_at IS NOT NULL OR (m.action='bounce' AND NOT 'bounced_by_hand'=ANY(m.signals)) THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  -- 1621: a cleared paper goes back to what it was before this line, a deposit slip as a whole.
  IF m.action='clear' THEN
    SELECT l.booked_on INTO STRICT v_booked FROM public.bank_statement_lines l WHERE l.company_id=c AND l.id=m.line_id;
    IF app._ledger_vat_declared_through(c)>=v_booked THEN RAISE EXCEPTION 'document_linked'; END IF;
    IF EXISTS (SELECT FROM public.fiscal_periods f WHERE f.company_id=c AND f.status='locked' AND v_booked BETWEEN f.start_date AND f.end_date) THEN
      RAISE EXCEPTION 'period_locked';
    END IF;
    FOR one IN SELECT x.id,x.payment_id FROM public.bank_matches x
                WHERE x.company_id=c AND x.line_id=m.line_id AND x.action='clear' AND x.undone_at IS NULL
                  AND (x.id=m.id OR x.deposit_id=m.deposit_id) ORDER BY x.payment_id LOOP
      p := app._payment_for(one.payment_id);
      IF p.status<>'cleared' THEN RAISE EXCEPTION 'invalid_transition'; END IF;
      IF app._refunded_live(c,NULL,p.id)>0 THEN RAISE EXCEPTION 'refund_linked'; END IF;
      SELECT hh.status INTO STRICT v_back FROM public.payment_status_history hh
       WHERE hh.company_id=c AND hh.payment_id=p.id AND hh.seq<(SELECT max(z.seq) FROM public.payment_status_history z
         WHERE z.company_id=c AND z.payment_id=p.id AND z.status='cleared')
       ORDER BY hh.seq DESC LIMIT 1;
      UPDATE public.bank_matches SET undone_at=now(),undone_by=app.current_user_id() WHERE company_id=c AND id=one.id;
      UPDATE public.issued_instrument_bank_links
         SET unlinked_at=now(), unlinked_by=app.current_user_id(), unlink_reason='Annulation rapprochement bancaire'
       WHERE company_id=c AND bank_match_id=one.id AND unlinked_at IS NULL;
      -- The history and the books say it on the day of the clearing; the payment then has its own day again.
      UPDATE public.payments SET status=v_back, status_changed_on=p.status_changed_on WHERE company_id=c AND id=p.id;
      UPDATE public.payments SET status_changed_on=(SELECT min(hh.on_day) FROM public.payment_status_history hh
          WHERE hh.company_id=c AND hh.payment_id=p.id AND hh.status=v_back) WHERE company_id=c AND id=p.id;
    END LOOP;
    UPDATE public.bank_statements s SET status='balanced' FROM public.bank_statement_lines l
      WHERE l.company_id=c AND l.id=m.line_id AND s.company_id=c AND s.id=l.statement_id AND s.status='reconciled';
    RETURN app._event_end(p_event,'bank_undo',h,p_match);
  END IF;
  IF m.action='link' AND m.payment_id IS NOT NULL AND EXISTS ($n$),
    (false, 'app.tg_payment_status_history_ledger_post()', 1,
     $o$             WHERE company_id = NEW.company_id AND id = v_link_id;
            RETURN NULL;
          END IF;
$o$,
     $n$             WHERE company_id = NEW.company_id AND id = v_link_id;
            RETURN NULL;
          END IF;
          -- 1621: the clearing undone from its bank line: its own entry is reversed, as it was posted.
          SELECT e.id INTO v_rev_entry FROM public.ledger_entries e
           WHERE e.company_id = NEW.company_id AND e.source_type = 'payment' AND e.source_id = NEW.payment_id AND e.reverses_id IS NULL
             AND e.source_event = 'status:' || (SELECT max(h.seq) FROM public.payment_status_history h
                   WHERE h.company_id = NEW.company_id AND h.payment_id = NEW.payment_id AND h.seq < NEW.seq)::text;
          IF FOUND THEN
            PERFORM app._ledger_reverse_entry(NEW.company_id, v_rev_entry, 'payment', NEW.payment_id, 'status:' || NEW.seq::text,
                                              'Annulation rapprochement bancaire', false);
            RETURN NULL;
          END IF;
$n$),
    -- 4
    (false, 'app.bank_line_choices(uuid)', 1,
     $o$    ORDER BY p.id;
END$o$,
     $n$    ORDER BY p.id;
  -- 1621: the return of a paper already recorded as bounced by hand: same line, amount and number, nothing left to change.
  RETURN QUERY SELECT 'payment'::text, p.id, p.amount_centimes, true, false, abs(p.status_changed_on - l.booked_on),
    'link'::text, p.year || '/' || p.number
    FROM public.bank_statement_lines l JOIN public.bank_statements s ON (s.company_id, s.id) = (c, l.statement_id)
    JOIN public.payments p ON p.company_id = c AND p.method IN ('cheque', 'lcn') AND p.status = 'bounced'
    WHERE l.company_id = c AND l.id = p_line AND NOT l.personal AND s.status = 'balanced'
      AND (p.direction = 'out') = (l.amount_centimes > 0) AND abs(l.amount_centimes::numeric) = p.amount_centimes
      AND l.label ~* '\m(rejet|impayé|impaye|retour)\M'
      AND lower(p.instrument_number) = ANY(regexp_split_to_array(lower(l.label), '[^[:alnum:]]+'))
      AND l.booked_on >= p.paid_on
      AND NOT EXISTS(SELECT FROM public.bank_matches bm WHERE bm.company_id = c AND bm.undone_at IS NULL
                      AND (bm.line_id = l.id OR (bm.payment_id = p.id AND bm.action = 'bounce')))
      AND NOT EXISTS(SELECT FROM public.issued_instrument_bank_links bl WHERE bl.company_id = c AND bl.line_id = l.id AND bl.unlinked_at IS NULL)
    ORDER BY abs(p.status_changed_on - l.booked_on), p.id;
END$n$),
    (false, 'app._bank_apply_item(public.bank_statement_lines,text,uuid,bigint,text,uuid,boolean)', 1,
     $o$  v_ledger_entry uuid := NULL;
BEGIN$o$,
     $n$  v_ledger_entry uuid := NULL;
  v_by_hand boolean := false;
BEGIN$n$),
    (false, 'app._bank_apply_item(public.bank_statement_lines,text,uuid,bigint,text,uuid,boolean)', 1,
     $o$    IF p.method='cash' OR p.status IN ('cancelled','bounced') THEN RAISE EXCEPTION 'invalid_transition'; END IF;$o$,
     $n$    -- 1621: the bank line of a return already recorded by hand: matched as a bounce, the payment is not touched.
    IF p.status='bounced' AND p_action='link' AND p.method IN ('cheque','lcn') AND l.booked_on>=p.paid_on THEN
      v_by_hand := true;
      p_action := 'bounce';
    END IF;
    IF p.method='cash' OR p.status='cancelled' OR (p.status='bounced' AND NOT v_by_hand) THEN RAISE EXCEPTION 'invalid_transition'; END IF;$n$),
    (false, 'app._bank_apply_item(public.bank_statement_lines,text,uuid,bigint,text,uuid,boolean)', 1,
     $o$  IF p_action IN ('clear','bounce') THEN$o$, $n$  IF p_action IN ('clear','bounce') AND NOT v_by_hand THEN$n$),
    (false, 'app._bank_apply_item(public.bank_statement_lines,text,uuid,bigint,text,uuid,boolean)', 1,
     $o$ELSE 'partial_amount' END])$o$, $n$ELSE 'partial_amount' END] || CASE WHEN v_by_hand THEN ARRAY['bounced_by_hand'] ELSE '{}' END)$n$),
    (false, 'app.bank_line_matches(uuid)', 1,
     $o$               m.action,
$o$,
     $n$               CASE WHEN 'bounced_by_hand' = ANY (m.signals) THEN 'link' ELSE m.action END AS action,
$n$),
    -- 5
    (false, 'app.create_invoice_from_delivery_notes(uuid[],date)', 1,
     $o$    v_list bigint;
  BEGIN$o$,
     $n$    v_list bigint;
    v_left numeric;
    v_base boolean;
  BEGIN$n$),
    (false, 'app.create_invoice_from_delivery_notes(uuid[],date)', 1,
     $o$      CONTINUE WHEN v_dn_base <= 0 OR v_dn_qty <= 0;
$o$,
     $n$      CONTINUE WHEN v_dn_base <= 0 OR v_dn_qty <= 0;
      v_base := r.dn_unit <> r.unit_id;
      -- 1621: a service is not delivered: written again on a note, it counts for what its order still has to invoice
      -- (the lines above of this invoice are counted).
      IF app._is_service_item(r.item_id) THEN
        SELECT f.to_invoice INTO v_left FROM app.order_line_invoicing(ARRAY[r.ol]) f;
        CONTINUE WHEN coalesce(v_left, 0) <= 0;
        IF v_left < v_dn_base THEN
          v_base := v_base OR round(v_dn_qty * v_left / v_dn_base, 3) * v_dn_base <> v_dn_qty * v_left;
          v_dn_qty := round(v_dn_qty * v_left / v_dn_base, 3);
          v_dn_base := v_left;
        END IF;
      END IF;
$n$),
    (false, 'app.create_invoice_from_delivery_notes(uuid[],date)', 1,
     $o$      IF r.dn_unit <> r.unit_id THEN$o$, $n$      IF v_base THEN$n$),
    -- 6
    (false, 'app._post_stock_movement(uuid,uuid,uuid,app.movement_type,numeric,bigint,text,uuid,uuid,timestamptz,bigint)', 1,
     $o$    PERFORM app._check_item_batch(v_company, p_item_id, p_batch_id);
$o$,
     $n$    IF p_type = 'opening' AND app._is_service_item(p_item_id) THEN   -- 1621
      RAISE EXCEPTION 'no_stock_item';
    END IF;
    PERFORM app._check_item_batch(v_company, p_item_id, p_batch_id);
$n$),
    -- 8
    (false, 'app._delivery_note_linked(uuid)', 1,
     $o$                      AND app._dn_line_invoiced(dl.id))
$o$,
     $n$                      AND app._dn_line_invoiced(dl.id))
        -- 1621: goods of the note that came back already: undoing the delivery too would count them twice.
        OR EXISTS (SELECT 1 FROM public.delivery_note_lines dl
                    JOIN public.delivery_return_lines rl ON rl.company_id = dl.company_id AND rl.delivery_note_line_id = dl.id
                    JOIN public.delivery_returns r ON r.company_id = rl.company_id AND r.id = rl.delivery_return_id AND r.status = 'posted'
                   WHERE dl.company_id = app.current_company_id() AND dl.delivery_note_id = p_delivery_note_id)
        OR EXISTS (SELECT 1
                     FROM (SELECT dl.sales_order_line_id AS ol, sum(dl.qty_base) AS q
                             FROM public.delivery_note_lines dl
                             JOIN public.delivery_notes d ON d.company_id = dl.company_id AND d.id = dl.delivery_note_id
                            WHERE dl.company_id = app.current_company_id() AND dl.delivery_note_id = p_delivery_note_id
                              AND d.status = 'posted' AND dl.sales_order_line_id IS NOT NULL
                            GROUP BY dl.sales_order_line_id) n
                    CROSS JOIN LATERAL (
                      SELECT sum(coalesce(l.qty_base, l.qty)) AS q FROM public.invoice_lines l
                        JOIN public.invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
                       WHERE l.company_id = app.current_company_id() AND l.sales_order_line_id = n.ol
                         AND i.kind = 'credit_note' AND i.status = 'posted' AND l.return_to IS NOT NULL) k
                    WHERE k.q > 0 AND k.q + app._order_line_returned(n.ol) > app._order_line_delivered(n.ol) - n.q)
$n$),
    -- 7
    (false, 'app.record_step_event(uuid,uuid,uuid,uuid,app.step_event_kind,timestamptz)', 1,
     $o$    -- A disconnected device can send a complete earlier interval in either$o$,
     $n$    -- 1621: an archived worker only ends the step he is on.
    IF NOT (p_kind = 'finish' AND v_prev IS NOT DISTINCT FROM 'start')
       AND NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.company_id = v_company AND e.id = p_employee_id AND e.active) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    -- A disconnected device can send a complete earlier interval in either$n$),
    (false, 'app.propose_material_usage(uuid,uuid,uuid,uuid,numeric,app.usage_direction,app.usage_source,uuid,text,uuid,uuid)', 1,
     $o$e.id = p_employee_id)$o$, $n$e.id = p_employee_id AND e.active)$n$)
  ) v(money,fn,times,old,new) LOOP
    CONTINUE WHEN r.money AND guarded;
    SELECT pg_get_functiondef(r.fn::regprocedure) INTO body;
    n:=(length(body)-length(replace(body,r.old,'')))/length(r.old);
    IF n<>r.times THEN RAISE EXCEPTION '1621: % is not the version expected (% for %)',r.fn,n,left(r.old,60); END IF;
    EXECUTE replace(body,r.old,r.new);
  END LOOP;
END $patch$;

REVOKE EXECUTE ON FUNCTION app.post_stock_movement(uuid,uuid,uuid,app.movement_type,numeric,bigint,text,uuid,uuid,timestamptz,bigint) FROM PUBLIC, app_user;
-- Its callers run as app_owner (checked, as in 1593).
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT x.oid::regprocedure AS f, x.prosecdef, pg_get_userbyid(x.proowner) AS owner FROM pg_proc x JOIN pg_namespace s ON s.oid = x.pronamespace
            WHERE s.nspname IN ('app', 'public', 'finance') AND x.prokind = 'f' AND x.prosrc ~ 'app\.post_stock_movement\(' LOOP
    IF NOT r.prosecdef OR r.owner <> 'app_owner' THEN
      RAISE EXCEPTION '1621: % must be SECURITY DEFINER and owned by app_owner', r.f;
    END IF;
  END LOOP;
END $$;

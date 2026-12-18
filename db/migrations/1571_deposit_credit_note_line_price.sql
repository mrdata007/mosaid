-- 1571 Deposit invoices, tryout fixes (REVIEW STOP: money).
--
-- Bug: a credit note on a deposit invoice credits each deposit line by money (what is left of it, 1570), but its line
-- kept the deposit line's unit price and the requested share as quantity. After a final invoice had deducted part of
-- the deposit, the note read "1 x 1 800,00" for a line of HT 500 / TTC 600 (screen and PDF). Totals, VAT and ledger
-- postings were right: they read the line amounts, never the unit price.
-- Fix: a credit-note line on a deposit line (not a deduction line) is stored as qty 1 x the amount credited, in the
-- deposit's pricing mode (a deposit is always priced TTC, app._create_deposit_invoice: unit price = TTC; the HT branch
-- is kept for completeness). The amounts (HT / VAT / TTC), the checks, the ledger and every other path are unchanged.
-- The quantity sent by the caller stays the share of the line used to work out the amount (1 = all that is left).
--
-- New read: app.deposit_credit_left(invoice) (sales.view): per line of a posted deposit invoice, what a credit note
-- may still take now (app._deposit_line_left, never below 0): the "Avoir" dialog states this amount instead of the
-- deposit line's own TTC. Empty for any other document.
--
-- Ledger wording (tryout): a payment status entry read "Règlement client 2026/1 (cleared)", the status in English
-- (all payments, not only deposits). Only that word changes: the status in French, the words of the screens
-- (Enregistré, Déposé, Encaissé, Rejeté, Annulé, Endossé, lower case). Lines, amounts, accounts, dates unchanged;
-- entries already posted keep their label. "Facture 2026/1" (year/number, not the printed number) is the label of
-- every invoice entry since 0303: left as is here (reported).
--
-- Restated from their installed definitions (pg_get_functiondef after all migrations), the only changes marked "1571":
--   - app.create_credit_note(uuid, jsonb, date)           1570_deposit_invoices.sql:1285
--   - app._ledger_lines_payment_status_base(bigint)       1165_ledger_per_bank_account.sql:1371 (renamed by 1485)
-- Neither is pinned by api/test/ai-ledger-payroll-scan.test.ts.
-- Existing rows: credit notes on deposits made before this migration keep their stored unit price; nothing here
-- rewrites issued documents.

CREATE OR REPLACE FUNCTION app.create_credit_note(p_invoice_id uuid, p_lines jsonb, p_date date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    il public.invoice_lines%ROWTYPE;
    l jsonb;
    pos integer := 0;
    v_line uuid;
    v_qty numeric;
    v_ret text;
    v_seen uuid[] := '{}';
    cr record;
    a record;
    v_ht bigint;
    v_vat bigint;
    v_ttc bigint;
    v_id uuid;
    lf record; -- 1570
    v_lo bigint; -- 1570
    v_hi bigint; -- 1570
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF i.kind <> 'invoice' OR i.status <> 'posted' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    -- 1570: a deposit, or an invoice with deduction lines: the orders of those deposits, locked (deposit lock).
    PERFORM app._lock_deposit_orders(ARRAY(
      SELECT d.sales_order_id FROM public.invoices d
       WHERE d.company_id = v_company AND d.is_deposit
         AND (d.id = i.id OR d.id IN (SELECT x.deducts_invoice_id FROM public.invoice_lines x
                                       WHERE x.company_id = v_company AND x.invoice_id = i.id))));
    PERFORM app._json_array(p_lines);
    IF jsonb_array_length(p_lines) = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    INSERT INTO public.invoices (company_id, kind, customer_id, project_id, sales_order_id, corrects_invoice_id, invoice_date,
                                 prices_include_vat, vat_rounding, created_by)
    VALUES (v_company, 'credit_note', i.customer_id, i.project_id, i.sales_order_id, i.id, p_date, i.prices_include_vat,
            i.vat_rounding, app.current_user_id()) -- 0737: follow the corrected invoice's vat_rounding
    RETURNING id INTO v_id;

    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      PERFORM app._json_keys(l, ARRAY['invoice_line_id', 'qty', 'return_to']);
      v_line := app._j_uuid(l, 'invoice_line_id');
      v_qty := app._j_num(l, 'qty');
      v_ret := app._j_text(l, 'return_to');
      SELECT * INTO il FROM public.invoice_lines x WHERE x.company_id = v_company AND x.id = v_line AND x.invoice_id = i.id;
      IF NOT FOUND OR v_line = ANY (v_seen) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_seen := v_seen || v_line;
      IF v_ret IS NOT NULL AND (v_ret NOT IN ('stock', 'damaged') OR il.item_id IS NULL) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF v_qty IS NULL OR v_qty <= 0 OR v_qty::numeric(14,3) <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_qty := v_qty::numeric(14,3);
      SELECT * INTO cr FROM app._credited(il.id, ARRAY['draft', 'posted']::app.invoice_status[]);
      IF NOT i.is_deposit AND cr.qty + v_qty > il.qty THEN -- 1570: deposit lines: by money, below
        RAISE EXCEPTION 'over_credit';
      END IF;
      IF il.deducts_invoice_id IS NOT NULL THEN
        -- 1570: a deduction line is credited whole, at its own (negative) figures; posted, the deposit opens again.
        IF v_qty <> il.qty THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        v_ht := il.ht_centimes;
        v_vat := il.vat_centimes;
        v_ttc := il.ttc_centimes;
      ELSIF i.is_deposit THEN
        -- 1570: a deposit line is credited by money, within what is left of it (not credited, not deducted), never by
        -- the quantity already credited (a deduction credited back opens the deposit again). qty = the share of the
        -- line: the whole line quantity = all that is left, exactly; a part = round(line TTC x qty / line qty), VAT
        -- re-split inside what is left (equal to what is left = its exact HT / VAT).
        IF v_qty > il.qty THEN
          RAISE EXCEPTION 'over_credit';
        END IF;
        SELECT * INTO lf FROM app._deposit_line_left(v_company, il.id, NULL);
        v_ttc := CASE WHEN v_qty = il.qty THEN lf.ttc ELSE round(il.ttc_centimes::numeric * v_qty / il.qty)::bigint END;
        IF v_ttc IS NULL OR v_ttc <= 0 OR v_ttc > lf.ttc THEN
          RAISE EXCEPTION 'over_credit';
        END IF;
        IF v_ttc = lf.ttc THEN
          v_ht := lf.ht;
          v_vat := lf.vat;
        ELSE
          v_lo := greatest(0, v_ttc - lf.ht);
          v_hi := least(v_ttc, lf.vat);
          v_vat := greatest(v_lo, least(v_hi, round(v_ttc::numeric * il.vat_rate_bp / (10000 + il.vat_rate_bp))::bigint));
          v_ht := v_ttc - v_vat;
        END IF;
        IF v_ht < 0 OR v_vat < 0 OR v_ht > lf.ht OR v_vat > lf.vat THEN
          RAISE EXCEPTION 'over_credit';
        END IF;
      ELSIF i.vat_rounding = 'rate' THEN
        -- 0737: cumulative primary amount per line; per-rate VAT is allocated right after the loop.
        IF cr.qty + v_qty = il.qty THEN
          IF i.prices_include_vat THEN
            v_ttc := il.ttc_centimes - cr.ttc;
            v_vat := round(v_ttc::numeric * il.vat_rate_bp / (10000 + il.vat_rate_bp))::bigint;
            v_ht := v_ttc - v_vat;
          ELSE
            v_ht := il.ht_centimes - cr.ht;
            v_vat := round(v_ht::numeric * il.vat_rate_bp / 10000)::bigint;
            v_ttc := v_ht + v_vat;
          END IF;
        ELSE
          SELECT * INTO a FROM app._line_amounts(cr.qty + v_qty, il.unit_price_centimes, il.vat_rate_bp, i.prices_include_vat,
                                                 il.list_price_centimes, il.discount_bp);
          IF i.prices_include_vat THEN
            v_ttc := a.ttc - cr.ttc;
            v_vat := round(v_ttc::numeric * il.vat_rate_bp / (10000 + il.vat_rate_bp))::bigint;
            v_ht := v_ttc - v_vat;
          ELSE
            v_ht := a.ht - cr.ht;
            v_vat := round(v_ht::numeric * il.vat_rate_bp / 10000)::bigint;
            v_ttc := v_ht + v_vat;
          END IF;
        END IF;
      ELSE
        IF cr.qty + v_qty = il.qty THEN
          v_ht := il.ht_centimes - cr.ht;
          v_vat := il.vat_centimes - cr.vat;
          v_ttc := il.ttc_centimes - cr.ttc;
        ELSE
          -- Cumulative: what (credited + this) is worth, minus what was already credited.
          -- 0717: with the corrected line's own list price / discount (NULL on an old line = the old rule).
          SELECT * INTO a FROM app._line_amounts(cr.qty + v_qty, il.unit_price_centimes, il.vat_rate_bp, i.prices_include_vat,
                                                 il.list_price_centimes, il.discount_bp);
          v_ht := a.ht - cr.ht;
          v_vat := a.vat - cr.vat;
          v_ttc := a.ttc - cr.ttc;
        END IF;
      END IF;
      IF il.deducts_invoice_id IS NULL AND (v_ht < 0 OR v_vat < 0 OR v_ttc < 0) THEN -- 1570: deduction lines are negative
        RAISE EXCEPTION 'over_credit';
      END IF;
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        sales_order_line_id, corrects_line_id, return_to, vat_exemption_note,
                                        list_price_centimes, discount_bp, deducts_invoice_id)
      VALUES (v_company, v_id, pos, il.item_id, il.description, il.unit_id,
              CASE WHEN i.is_deposit AND il.deducts_invoice_id IS NULL THEN 1 ELSE v_qty END, -- 1571
              CASE WHEN il.item_id IS NOT NULL THEN app.to_base_qty(il.item_id, il.unit_id, v_qty) END,
              -- 1571: a deposit line is credited by money: the note line reads 1 x the amount credited (TTC, as the
              -- deposit is priced), so qty x unit price = the line amount; before, it kept the deposit line's price.
              CASE WHEN i.is_deposit AND il.deducts_invoice_id IS NULL
                   THEN CASE WHEN i.prices_include_vat THEN v_ttc ELSE v_ht END
                   ELSE il.unit_price_centimes END,
              il.vat_rate_bp, v_ht, v_vat, v_ttc,
              il.sales_order_line_id, il.id, v_ret, il.vat_exemption_note,
              il.list_price_centimes, il.discount_bp, il.deducts_invoice_id); -- 0717, 1570
    END LOOP;
    IF i.vat_rounding = 'rate' THEN
      PERFORM app._credit_note_vat_allocate(v_company, v_id, i.id, i.prices_include_vat, NULL, NULL);
    END IF;
    -- 1570: on an invoice with deduction lines, the note stays >= 0 at every rate, and all its notes (draft and posted,
    -- this one included) stay within the invoice's net HT, VAT and TTC at every rate.
    IF EXISTS (SELECT 1 FROM public.invoice_lines x
                WHERE x.company_id = v_company AND x.invoice_id = i.id AND x.deducts_invoice_id IS NOT NULL) THEN
      IF EXISTS (SELECT 1 FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = v_id
                  GROUP BY x.vat_rate_bp
                 HAVING sum(x.ht_centimes) < 0 OR sum(x.vat_centimes) < 0 OR sum(x.ttc_centimes) < 0)
         OR app._credit_notes_over_rate(v_company, i.id, v_id, true) THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
    END IF;
    UPDATE public.invoices x
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
      FROM (SELECT sum(l2.ht_centimes)::bigint AS ht, sum(l2.vat_centimes)::bigint AS vat, sum(l2.ttc_centimes)::bigint AS ttc
              FROM public.invoice_lines l2 WHERE l2.invoice_id = v_id) s
     WHERE x.id = v_id;
    RETURN v_id;
  END
  $function$;

-- Payment status entries: the status word in French (installed body, label only).
CREATE OR REPLACE FUNCTION app._ledger_lines_payment_status_base(p_history_seq bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    h              public.payment_status_history;
    p              public.payments;
    v_prev         app.payment_status;
    v_from         uuid;
    v_to           uuid;
    v_label        text;
    v_box          uuid;
    v_fline        jsonb;
    v_found        boolean := false;
    v_prev_journal text;
    v_journal      text;
    v_bank         uuid;
    v_target       record;
  BEGIN
    SELECT * INTO h FROM public.payment_status_history x WHERE x.seq = p_history_seq;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO p FROM public.payments x WHERE x.company_id = h.company_id AND x.id = h.payment_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT x.status INTO v_prev FROM public.payment_status_history x
     WHERE x.company_id = h.company_id AND x.payment_id = h.payment_id AND x.seq < h.seq
     ORDER BY x.seq DESC LIMIT 1;
    v_from := app._ledger_holding_account(p, v_prev);   -- fallback: today's rule (first row = the partner account)
    -- The account that ACTUALLY holds the money is the one the last previous entry of this payment put it on
    -- (its debit line for money in, its credit line for money out), with its cash-box tag: re-pointing a rule
    -- later never credits an account that never held it.
    IF v_prev IS NOT NULL THEN
      SELECT l.account_id, l.cash_register_id, j.code, true
        INTO v_from, v_box, v_prev_journal, v_found
        FROM public.ledger_entries e
        JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
        JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
                                  AND ((p.direction = 'in' AND l.debit_centimes > 0) OR (p.direction = 'out' AND l.credit_centimes > 0))
       WHERE e.company_id = h.company_id AND e.source_type = 'payment' AND e.source_id = h.payment_id
         AND e.source_event LIKE 'status:%' AND substr(e.source_event, 8)::bigint < h.seq
       ORDER BY substr(e.source_event, 8)::bigint DESC, l.line_no LIMIT 1;
      IF NOT FOUND THEN
        v_from := app._ledger_holding_account(p, v_prev);
        v_prev_journal := NULL;
        v_found := false;
      END IF;
    END IF;

    IF p.method = 'cash' THEN
      v_to := app._ledger_holding_account(p, h.status);
      v_journal := 'CS';
    ELSE
      v_bank := app._payment_bank_account(p);
      IF h.status = 'cleared' THEN
        SELECT * INTO v_target FROM app._ledger_bank_target(h.company_id, v_bank);
        v_to := v_target.account_id;
        v_journal := v_target.journal_code;
      ELSIF h.status IN ('bounced', 'cancelled') THEN
        v_to := app._ledger_holding_account(p, h.status);
        IF v_prev_journal IS NOT NULL THEN
          v_journal := v_prev_journal;
        ELSIF v_bank IS NOT NULL THEN
          SELECT * INTO v_target FROM app._ledger_bank_target(h.company_id, v_bank);
          v_journal := v_target.journal_code;
        ELSE
          v_journal := 'BQ';
        END IF;
      ELSE
        v_to := app._ledger_holding_account(p, h.status);
        IF h.status = 'deposited' AND v_bank IS NOT NULL THEN
          SELECT * INTO v_target FROM app._ledger_bank_target(h.company_id, v_bank);
          v_journal := v_target.journal_code;
        ELSIF p.bank_account_id IS NOT NULL THEN
          SELECT * INTO v_target FROM app._ledger_bank_target(h.company_id, p.bank_account_id);
          v_journal := v_target.journal_code;
        ELSE
          v_journal := 'BQ';
        END IF;
      END IF;
    END IF;

    v_label := CASE p.direction WHEN 'in' THEN 'Règlement client ' ELSE 'Règlement fournisseur ' END
               || p.year::text || '/' || p.number::text || ' (' -- 1571: the status in French, the words of the screens
               || CASE h.status::text WHEN 'recorded' THEN 'enregistré' WHEN 'deposited' THEN 'déposé' WHEN 'cleared' THEN 'encaissé'
                                      WHEN 'bounced' THEN 'rejeté' WHEN 'cancelled' THEN 'annulé' WHEN 'endorsed' THEN 'endossé'
                                      ELSE h.status::text END || ')';
    v_fline := app._ledger_pay_line(p, v_from, CASE p.direction WHEN 'in' THEN 'credit' ELSE 'debit' END, v_label);
    IF v_found THEN
      v_fline := (v_fline - 'cash_register_id') || CASE WHEN v_box IS NOT NULL THEN jsonb_build_object('cash_register_id', v_box) ELSE '{}'::jsonb END;
    END IF;
    RETURN jsonb_build_object(
      'journal', v_journal,
      'date', h.on_day, 'doc_date', h.on_day, 'origin', 'auto', 'late', 'refuse', 'label', v_label,
      'lines', CASE p.direction
                 WHEN 'in'  THEN jsonb_build_array(app._ledger_pay_line(p, v_to, 'debit', v_label), v_fline)
                 ELSE            jsonb_build_array(v_fline, app._ledger_pay_line(p, v_to, 'credit', v_label))
               END);
  END
  $function$;

-- sales.view. Per line of a deposit invoice (kind 'invoice', is_deposit) of the caller's company: what is left of it
-- for a credit note now (its amounts - credit notes on it, draft and posted - deductions on live invoices + credited
-- deductions; app._deposit_line_left), never below 0. A draft deposit, a cancelled one, or any other document: no row.
-- not_found when the invoice is not the company's; NULL: no row (invoices.get passes NULL for any other document).
CREATE FUNCTION app.deposit_credit_left(p_invoice uuid)
  RETURNS TABLE (invoice_line_id uuid, ht_centimes bigint, vat_centimes bigint, ttc_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('sales.view');
    IF p_invoice IS NULL THEN
      RETURN;
    END IF;
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.invoices i WHERE i.company_id = v_company AND i.id = p_invoice) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY
      SELECT l.id, greatest(lf.ht, 0)::bigint, greatest(lf.vat, 0)::bigint, greatest(lf.ttc, 0)::bigint
        FROM public.invoices i
        JOIN public.invoice_lines l ON l.company_id = i.company_id AND l.invoice_id = i.id
        CROSS JOIN LATERAL app._deposit_line_left(v_company, l.id, NULL) lf
       WHERE i.company_id = v_company AND i.id = p_invoice AND i.kind = 'invoice' AND i.is_deposit AND i.status = 'posted'
       ORDER BY l.position;
  END
  $$;
ALTER FUNCTION app.deposit_credit_left(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.deposit_credit_left(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.deposit_credit_left(uuid) TO app_user;

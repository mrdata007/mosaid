-- 1569 Deposit invoices (facture d'acompte), work package A (REVIEW STOP: money).
-- Design: deposit-invoice-design.md (lead, 2026-12-17), sections 3-4 and "A: database". Owner approved the feature.
--
-- Model: a header flag and negative deduction lines; no new table, no new receivable kind.
--   - invoices.is_deposit (kind 'invoice', always with a sales order): same series, numbering, date guard, mentions,
--     payments, aging and statement as any invoice.
--   - invoice_lines.deducts_invoice_id: a deduction line on a later invoice of the same order (qty 1, every amount <= 0,
--     TTC < 0, no item / order line / delivery line). A credit note that credits a deduction line carries it too.
--     Lines without it keep the old >= 0 rules (the four inline 0029 checks are replaced by one named check).
--
-- Deposit: app.create_deposit_invoice_once(event, order, mode, percent_bp, amount_ttc_centimes, invoice_date) -> draft.
--   The order must be open (else invalid_transition); a locked order takes deposits (it is still invoiced, 0059).
--   D = round(order TTC x bp / 10000) or the typed TTC; D must stay STRICTLY under the order TTC minus what is invoiced
--   on the order and minus what live deposits still hold beyond their deductions (app._order_deposit_room; else
--   deposit_over_order). D is split over the order's VAT rates pro rata to
--   what is left to invoice per rate (app._order_deposit_room_rates; nothing invoiced yet = the order TTC per rate;
--   largest remainder: the parts sum to D exactly). TTC mode, vat_rounding 'rate': one line per
--   rate, qty 1, unit price D_r, VAT_r = round(D_r x r / (10000 + r)), HT_r = D_r - VAT_r. Posting = app.post_invoice.
--   A deposit's lines are never rewritten (app._write_invoice_lines -> document_linked); its 0 % lines take their
--   exemption evidence through app.update_invoice_draft like any invoice.
--
-- Deductions: every later invoice of the order (app._write_invoice_lines: create_invoice, update_invoice_draft with lines;
--   app.create_invoice_from_delivery_notes; app.update_invoice_draft without lines refreshes them) gets, under the order
--   row lock, one deduction line per POSTED deposit line with something left, oldest deposit first, capped per order and
--   rate by the invoice's own lines. Taking a deposit line's whole remainder takes its exact remaining HT / VAT; a part
--   is re-split with the TTC formula, kept inside what is left of the deposit and of the invoice at that rate.
--   Left of a deposit line = its amounts - credit notes on it (draft + posted) - deduction lines on live invoices
--   (draft + posted) + credited deduction lines (posted credit notes).
--   app.post_invoice: arithmetic checks run on ordinary lines only; the deduction lines must still be exactly what the
--   deposits give now (else deposit_changed: save the draft again to refresh them).
--
-- Credit notes: a deposit is credited like any invoice but only within what is left of it (a deducted part cannot be
--   credited, over_credit); a deduction line is credited whole at its own figures (the deposit opens again when the note
--   is posted); a note on an invoice with deduction lines stays >= 0 per rate and, with the other notes (draft and
--   posted), within the invoice's net HT, VAT and TTC at every rate (over_credit, at creation and at posting).
--   Deposit lines are credited by money (what is left), not by quantity, so a deposit opened again can be refunded. The per-rate VAT allocator and the cancel re-pricing skip deposits and deduction
--   lines.
-- Orders: a deposit fully credited by posted notes no longer blocks app.cancel_sales_order (any other live deposit
--   does). Closing an order with a deposit left over stays allowed (lead decision 1, no change).
-- Ledger: deposit lines and deduction lines go to customer advances (rule customer_advances = 4421, with the customer):
--   deposit Dr 3421 TTC / Cr 4421 HT / Cr 4455 VAT; final Dr 3421 net / Dr 4421 deducted HT / Cr 7 full HT / Cr 4455 net
--   VAT; credit notes swap sides. app._ledger_post refuses negative amounts (verified: invalid_amount), so a negative
--   line amount is written on the other side. The receivables checks (app._ledger_checks_sales,
--   app.ledger_checks_by_partner) and the sales HT check leave those advance lines out of the document side.
-- Credit exposure (app._credit_rows): per order, the posted deposits not yet taken by a posted invoice are already in the
--   receivable, so they come off that order's open (then delivered-not-invoiced) amount.
-- Reads: invoices.is_deposit, invoice_lines.deducts_invoice_id (table grants), app.order_deposit_totals(order)
--   (max_new_deposit_ttc_centimes = the largest deposit accepted now).
-- Unchanged: order_line_invoicing / over_invoiced, VAT returns (both regimes read line and header sums, which net),
--   aging, payments, CA facturé (keeps the deposit HT, lead decision 4). With no deposit on an order nothing above runs:
--   no lock, no line, no check changes.
--
-- Verified on the installed schema (pg_constraint, 2026-12-17): the 0029 inline checks on invoice_lines are
-- invoice_lines_unit_price_centimes_check, invoice_lines_ht_centimes_check, invoice_lines_vat_centimes_check,
-- invoice_lines_ttc_centimes_check (qty stays invoice_lines_qty_check, qty > 0).
--
-- Every restated function below is copied from its installed definition (pg_get_functiondef after all migrations,
-- which is its latest migration body plus any in-place patch), changes marked "1569":
--   - app._write_invoice_lines               0735_vat_rounding_per_rate.sql:525
--   - app.create_invoice_from_delivery_notes  1499_delivery_invoice_allocation.sql:33
--   - app.post_invoice(uuid, uuid)            1499_delivery_invoice_allocation.sql:194
--   - app.update_invoice_draft(uuid, jsonb, jsonb)  0077_invoice_policy.sql:316
--   - app.create_credit_note                  0737_credit_note_per_rate.sql:164
--   - app.post_credit_note                    0901_multi_line_stock_lock_order.sql:45
--   - app._credit_note_vat_allocate           0737_credit_note_per_rate.sql:20
--   - app.tg_credit_note_cancel_reprice       0737_credit_note_per_rate.sql:295
--   - app._sales_order_linked                 0029_invoices.sql:1136
--   - app._credit_rows                        0169_wholesale_fixes.sql:29
--   - app._ledger_lines_invoice               0315_ledger_rereview_fixes.sql:135
--   - app._ledger_checks_sales                0313_ledger_checks_union.sql:53 + 1485 in-place patch ('endorsed')
--   - app.ledger_checks_by_partner            0329_settlement_journals_and_vat.sql:685 + 1485 in-place patch
--   - app._cgi_document_lines                 0328_locked_payment_settlement.sql:320
--   - app._cgi_credit_lines                   0328_locked_payment_settlement.sql:343
-- client_events kind: deposit_invoice (db/README.md).

-- ---------------------------------------------------------------------------------------------
-- 1. Columns and checks
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.invoices ADD COLUMN is_deposit boolean NOT NULL DEFAULT false;
ALTER TABLE public.invoices ADD CONSTRAINT invoices_deposit_check
  CHECK (NOT is_deposit OR (kind = 'invoice' AND sales_order_id IS NOT NULL));
CREATE INDEX invoices_deposit_order_idx ON public.invoices (company_id, sales_order_id) WHERE is_deposit;

ALTER TABLE public.invoice_lines ADD COLUMN deducts_invoice_id uuid;
ALTER TABLE public.invoice_lines ADD CONSTRAINT invoice_lines_deducts_fk
  FOREIGN KEY (company_id, deducts_invoice_id) REFERENCES public.invoices (company_id, id);
CREATE INDEX invoice_lines_deducts_idx ON public.invoice_lines (company_id, deducts_invoice_id) WHERE deducts_invoice_id IS NOT NULL;

ALTER TABLE public.invoice_lines
  DROP CONSTRAINT invoice_lines_unit_price_centimes_check,
  DROP CONSTRAINT invoice_lines_ht_centimes_check,
  DROP CONSTRAINT invoice_lines_vat_centimes_check,
  DROP CONSTRAINT invoice_lines_ttc_centimes_check,
  ADD CONSTRAINT invoice_lines_amounts_check CHECK (
    CASE WHEN deducts_invoice_id IS NULL
         THEN unit_price_centimes >= 0 AND ht_centimes >= 0 AND vat_centimes >= 0 AND ttc_centimes >= 0
         ELSE item_id IS NULL AND sales_order_line_id IS NULL AND delivery_note_line_id IS NULL AND return_to IS NULL
              AND list_price_centimes IS NULL AND discount_bp IS NULL AND qty = 1
              AND unit_price_centimes <= 0 AND ht_centimes <= 0 AND vat_centimes <= 0 AND ttc_centimes < 0
    END);

-- ---------------------------------------------------------------------------------------------
-- 2. Helpers (internal, granted to nobody)
-- ---------------------------------------------------------------------------------------------

-- The orders an invoice draws on: its header order and the orders of its order lines (sorted, no NULL).
CREATE FUNCTION app._invoice_orders(p_invoice uuid) RETURNS uuid[]
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(DISTINCT z.o ORDER BY z.o), '{}'::uuid[])
      FROM (SELECT i.sales_order_id AS o FROM public.invoices i
             WHERE i.company_id = app.current_company_id() AND i.id = p_invoice
            UNION ALL
            SELECT ol.sales_order_id FROM public.invoice_lines x
              JOIN public.sales_order_lines ol ON ol.company_id = x.company_id AND ol.id = x.sales_order_line_id
             WHERE x.company_id = app.current_company_id() AND x.invoice_id = p_invoice) z
     WHERE z.o IS NOT NULL
  $$;

-- Locks (FOR NO KEY UPDATE, id order) those of p_orders that have a deposit invoice of any status; true when one has.
-- Every deposit read-then-write runs under this lock: deposit creation, deductions, posting, credit notes. Lock order:
-- document row -> order row -> order lines (as app._post_delivery_note); NO KEY so that foreign-key inserts never wait.
CREATE FUNCTION app._lock_deposit_orders(p_orders uuid[]) RETURNS boolean
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    n integer;
  BEGIN
    IF coalesce(cardinality(p_orders), 0) = 0 THEN
      RETURN false;
    END IF;
    PERFORM 1 FROM public.sales_orders o
     WHERE o.company_id = app.current_company_id() AND o.id = ANY (p_orders)
       AND EXISTS (SELECT 1 FROM public.invoices d WHERE d.company_id = o.company_id AND d.sales_order_id = o.id AND d.is_deposit)
     ORDER BY o.id FOR NO KEY UPDATE;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n > 0;
  END
  $$;

-- What is left of one deposit line: its amounts - credit notes on it (draft + posted) - deduction lines on live
-- invoices (draft + posted; p_exclude aside) + credited deduction lines (posted credit notes). Deduction lines are
-- stored negative. A deposit has one line per rate, so (deposit, rate) names the line.
CREATE FUNCTION app._deposit_line_left(p_company uuid, p_line uuid, p_exclude uuid,
                                       OUT ht bigint, OUT vat bigint, OUT ttc bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH d AS (
      SELECT l.invoice_id, l.vat_rate_bp, l.ht_centimes, l.vat_centimes, l.ttc_centimes
        FROM public.invoice_lines l WHERE l.company_id = p_company AND l.id = p_line
    ),
    m AS (
      SELECT -c.ht_centimes AS ht, -c.vat_centimes AS vat, -c.ttc_centimes AS ttc
        FROM public.invoice_lines c
        JOIN public.invoices k ON k.company_id = c.company_id AND k.id = c.invoice_id
       WHERE c.company_id = p_company AND c.corrects_line_id = p_line
         AND k.kind = 'credit_note' AND k.status IN ('draft', 'posted')
      UNION ALL
      SELECT CASE WHEN k.kind = 'credit_note' THEN -x.ht_centimes ELSE x.ht_centimes END,
             CASE WHEN k.kind = 'credit_note' THEN -x.vat_centimes ELSE x.vat_centimes END,
             CASE WHEN k.kind = 'credit_note' THEN -x.ttc_centimes ELSE x.ttc_centimes END
        FROM d
        JOIN public.invoice_lines x ON x.company_id = p_company AND x.deducts_invoice_id = d.invoice_id AND x.vat_rate_bp = d.vat_rate_bp
        JOIN public.invoices k ON k.company_id = x.company_id AND k.id = x.invoice_id
       WHERE (k.kind = 'invoice' AND k.status IN ('draft', 'posted') AND k.id IS DISTINCT FROM p_exclude)
          OR (k.kind = 'credit_note' AND k.status = 'posted')
    )
    SELECT (d.ht_centimes + coalesce((SELECT sum(m.ht) FROM m), 0))::bigint,
           (d.vat_centimes + coalesce((SELECT sum(m.vat) FROM m), 0))::bigint,
           (d.ttc_centimes + coalesce((SELECT sum(m.ttc) FROM m), 0))::bigint
      FROM d
  $$;

-- '20', '5,5' (Western digits, French decimal comma) for a rate in basis points.
CREATE FUNCTION app._bp_text(p_bp integer) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT replace(trim_scale(p_bp::numeric / 100)::text, '.', ',') $$;

-- The deduction lines invoice p_invoice should carry now (negative amounts), in order. Empty for a deposit, a credit
-- note, or an invoice whose orders have no posted deposit with something left. Room per (order, rate) = the TTC, HT and
-- VAT of the invoice's own ordinary lines of that order (a line's order = its order line's, else the header's).
-- Deposits oldest first (date, number). A take of the whole remainder takes its exact HT / VAT; a part is re-split with
-- the TTC formula and kept inside what is left of both the deposit line and the room, so neither ever goes negative
-- (when no split fits, the take goes down a centime at a time).
CREATE FUNCTION app._invoice_deposit_plan(p_invoice uuid)
  RETURNS TABLE (d_pos integer, d_invoice uuid, d_rate integer, d_ht bigint, d_vat bigint, d_ttc bigint, d_text text,
                 d_article text, d_reference text, d_out_of_scope boolean, d_note text)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    i public.invoices%ROWTYPE;
    v_room jsonb;
    v_key text;
    r_ttc bigint;
    r_ht bigint;
    r_vat bigint;
    d record;
    lf record;
    v_take bigint;
    v_lo bigint;
    v_hi bigint;
    v_vat bigint;
    k integer := 0;
  BEGIN
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice;
    IF NOT FOUND OR i.kind <> 'invoice' OR i.is_deposit THEN
      RETURN;
    END IF;
    SELECT coalesce(jsonb_object_agg(z.key, jsonb_build_array(z.t, z.h, z.v)), '{}'::jsonb) INTO v_room
      FROM (SELECT coalesce(ol.sales_order_id, i.sales_order_id)::text || ':' || x.vat_rate_bp::text AS key,
                   sum(x.ttc_centimes)::bigint AS t, sum(x.ht_centimes)::bigint AS h, sum(x.vat_centimes)::bigint AS v
              FROM public.invoice_lines x
              LEFT JOIN public.sales_order_lines ol ON ol.company_id = x.company_id AND ol.id = x.sales_order_line_id
             WHERE x.company_id = v_company AND x.invoice_id = i.id AND x.deducts_invoice_id IS NULL
               AND coalesce(ol.sales_order_id, i.sales_order_id) IS NOT NULL
             GROUP BY 1) z;
    IF v_room = '{}'::jsonb THEN
      RETURN;
    END IF;
    FOR d IN
      SELECT l.id AS line_id, l.vat_rate_bp, l.vat_exemption_article, l.vat_exemption_reference, l.vat_out_of_scope,
             l.vat_exemption_note, dep.id AS dep_id, dep.sales_order_id, dep.display_number, dep.invoice_date
        FROM public.invoices dep
        JOIN public.invoice_lines l ON l.company_id = dep.company_id AND l.invoice_id = dep.id
       WHERE dep.company_id = v_company AND dep.is_deposit AND dep.kind = 'invoice' AND dep.status = 'posted'
         AND v_room ? (dep.sales_order_id::text || ':' || l.vat_rate_bp::text)
       ORDER BY dep.invoice_date, dep.year, dep.number, dep.id, l.position
    LOOP
      v_key := d.sales_order_id::text || ':' || d.vat_rate_bp::text;
      r_ttc := (v_room -> v_key ->> 0)::bigint;
      r_ht := (v_room -> v_key ->> 1)::bigint;
      r_vat := (v_room -> v_key ->> 2)::bigint;
      CONTINUE WHEN r_ttc <= 0;
      SELECT * INTO lf FROM app._deposit_line_left(v_company, d.line_id, i.id);
      CONTINUE WHEN lf.ttc IS NULL OR lf.ttc <= 0 OR lf.ht < 0 OR lf.vat < 0;
      v_take := least(r_ttc, lf.ttc);
      LOOP
        -- VAT of the take: within [take - HT left, VAT left] for the deposit and the room alike.
        v_lo := greatest(0, v_take - lf.ht, v_take - r_ht);
        v_hi := least(v_take, lf.vat, r_vat);
        EXIT WHEN v_lo <= v_hi OR v_take <= 0;
        v_take := v_take - 1;
      END LOOP;
      CONTINUE WHEN v_take <= 0;
      v_vat := greatest(v_lo, least(v_hi, round(v_take::numeric * d.vat_rate_bp / (10000 + d.vat_rate_bp))::bigint));
      v_room := jsonb_set(v_room, ARRAY[v_key], jsonb_build_array(r_ttc - v_take, r_ht - (v_take - v_vat), r_vat - v_vat));
      k := k + 1;
      d_pos := k;
      d_invoice := d.dep_id;
      d_rate := d.vat_rate_bp;
      d_ht := -(v_take - v_vat);
      d_vat := -v_vat;
      d_ttc := -v_take;
      d_text := format('Acompte %s du %s (TVA %s %%)', coalesce(d.display_number, '-'), to_char(d.invoice_date, 'DD/MM/YYYY'),
                       app._bp_text(d.vat_rate_bp));
      d_article := d.vat_exemption_article;
      d_reference := d.vat_exemption_reference;
      d_out_of_scope := d.vat_out_of_scope;
      d_note := d.vat_exemption_note;
      RETURN NEXT;
    END LOOP;
  END
  $$;

-- True when the deduction lines of p_invoice are exactly what app._invoice_deposit_plan gives now.
CREATE FUNCTION app._invoice_deposits_match(p_invoice uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH p AS (
      SELECT p.d_invoice AS dep, p.d_rate AS rate, p.d_ht AS ht, p.d_vat AS vat, p.d_ttc AS ttc, p.d_text AS txt
        FROM app._invoice_deposit_plan(p_invoice) p
    ),
    s AS (
      SELECT x.deducts_invoice_id AS dep, x.vat_rate_bp AS rate, x.ht_centimes AS ht, x.vat_centimes AS vat,
             x.ttc_centimes AS ttc, x.description AS txt
        FROM public.invoice_lines x
       WHERE x.company_id = app.current_company_id() AND x.invoice_id = p_invoice AND x.deducts_invoice_id IS NOT NULL
    )
    SELECT NOT EXISTS (SELECT * FROM p EXCEPT ALL SELECT * FROM s)
       AND NOT EXISTS (SELECT * FROM s EXCEPT ALL SELECT * FROM p)
  $$;

-- Rewrites the deduction lines of draft invoice p_invoice to the plan, after its ordinary lines, and its header totals.
-- Locks the invoice's orders that have a deposit first. No deposit on those orders and no deduction line: nothing at
-- all (returns false). Returns true when lines changed.
CREATE FUNCTION app._invoice_apply_deposits(p_invoice uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    i public.invoices%ROWTYPE;
    v_pos integer;
  BEGIN
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice;
    IF NOT FOUND OR i.kind <> 'invoice' OR i.is_deposit OR i.status <> 'draft' THEN
      RETURN false;
    END IF;
    IF NOT app._lock_deposit_orders(app._invoice_orders(i.id))
       AND NOT EXISTS (SELECT 1 FROM public.invoice_lines x
                        WHERE x.company_id = v_company AND x.invoice_id = i.id AND x.deducts_invoice_id IS NOT NULL) THEN
      RETURN false;
    END IF;
    SELECT coalesce(max(x.position), 0) INTO v_pos
      FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id AND x.deducts_invoice_id IS NULL;
    IF app._invoice_deposits_match(i.id)
       AND NOT EXISTS (SELECT 1 FROM public.invoice_lines x
                        WHERE x.company_id = v_company AND x.invoice_id = i.id AND x.deducts_invoice_id IS NOT NULL
                          AND x.position <= v_pos) THEN
      RETURN false;
    END IF;
    DELETE FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id AND x.deducts_invoice_id IS NOT NULL;
    INSERT INTO public.invoice_lines (company_id, invoice_id, position, description, qty, unit_price_centimes, vat_rate_bp,
                                      ht_centimes, vat_centimes, ttc_centimes, deducts_invoice_id, vat_exemption_note,
                                      vat_exemption_article, vat_exemption_reference, vat_out_of_scope)
    SELECT v_company, i.id, v_pos + p.d_pos, p.d_text, 1, CASE WHEN i.prices_include_vat THEN p.d_ttc ELSE p.d_ht END, p.d_rate,
           p.d_ht, p.d_vat, p.d_ttc, p.d_invoice, p.d_note, p.d_article, p.d_reference, coalesce(p.d_out_of_scope, false)
      FROM app._invoice_deposit_plan(i.id) p
     ORDER BY p.d_pos;
    UPDATE public.invoices x
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
      FROM (SELECT coalesce(sum(l.ht_centimes), 0)::bigint AS ht, coalesce(sum(l.vat_centimes), 0)::bigint AS vat,
                   coalesce(sum(l.ttc_centimes), 0)::bigint AS ttc
              FROM public.invoice_lines l WHERE l.company_id = v_company AND l.invoice_id = i.id) s
     WHERE x.company_id = v_company AND x.id = i.id
       AND (x.ht_centimes, x.vat_centimes, x.ttc_centimes) IS DISTINCT FROM (s.ht, s.vat, s.ttc);
    RETURN true;
  END
  $$;

-- Per posted invoice / credit note of p_company: the HT of its lines on customer advances (deposit lines, lines of a
-- credit note on a deposit, deduction lines; signed as stored). The ledger checks take them off the document side.
-- Nothing is read when the company has no deposit (the partial index answers); else three indexed branches.
CREATE FUNCTION app._advance_line_ht(p_company uuid) RETURNS TABLE (invoice_id uuid, ht bigint)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.invoices d WHERE d.company_id = p_company AND d.is_deposit) THEN
      RETURN;
    END IF;
    RETURN QUERY
      SELECT z.inv, sum(z.ht)::bigint
        FROM (SELECT x.invoice_id AS inv, x.ht_centimes AS ht                          -- deduction lines
                FROM public.invoice_lines x
                JOIN public.invoices k ON k.company_id = x.company_id AND k.id = x.invoice_id
               WHERE x.company_id = p_company AND x.deducts_invoice_id IS NOT NULL AND k.status = 'posted'
              UNION ALL
              SELECT x.invoice_id, x.ht_centimes                                       -- deposit lines
                FROM public.invoices d
                JOIN public.invoice_lines x ON x.company_id = d.company_id AND x.invoice_id = d.id
               WHERE d.company_id = p_company AND d.is_deposit AND d.status = 'posted'
              UNION ALL
              SELECT x.invoice_id, x.ht_centimes                                       -- credit notes on a deposit
                FROM public.invoices d
                JOIN public.invoices k ON k.company_id = d.company_id AND k.corrects_invoice_id = d.id
                JOIN public.invoice_lines x ON x.company_id = k.company_id AND x.invoice_id = k.id
               WHERE d.company_id = p_company AND d.is_deposit AND k.kind = 'credit_note' AND k.status = 'posted'
                 AND x.deducts_invoice_id IS NULL) z
       GROUP BY z.inv;
  END
  $$;

-- True when, at some VAT rate, the credit notes on invoice p_invoice (posted, drafts too when p_drafts, and p_note in
-- any case) together credit more HT, VAT or TTC than the invoice carries at that rate (deduction lines included, so
-- the invoice's net). The per-rate ceiling of an invoice with deduction lines.
CREATE FUNCTION app._credit_notes_over_rate(p_company uuid, p_invoice uuid, p_note uuid, p_drafts boolean) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1
        FROM (SELECT x.vat_rate_bp AS rate, sum(x.ht_centimes) AS ht, sum(x.vat_centimes) AS vat, sum(x.ttc_centimes) AS ttc
                FROM public.invoices k
                JOIN public.invoice_lines x ON x.company_id = k.company_id AND x.invoice_id = k.id
               WHERE k.company_id = p_company AND k.corrects_invoice_id = p_invoice AND k.kind = 'credit_note'
                 AND (k.id = p_note OR k.status = 'posted' OR (p_drafts AND k.status = 'draft'))
               GROUP BY x.vat_rate_bp) c
        LEFT JOIN (SELECT x.vat_rate_bp AS rate, sum(x.ht_centimes) AS ht, sum(x.vat_centimes) AS vat, sum(x.ttc_centimes) AS ttc
                     FROM public.invoice_lines x WHERE x.company_id = p_company AND x.invoice_id = p_invoice
                    GROUP BY x.vat_rate_bp) iv ON iv.rate = c.rate
       WHERE c.ht > coalesce(iv.ht, 0) OR c.vat > coalesce(iv.vat, 0) OR c.ttc > coalesce(iv.ttc, 0))
  $$;

-- What a new deposit on order p_order must stay strictly under (TTC): the order TTC - what is invoiced on it (ordinary
-- lines of draft and posted invoices, minus posted credit notes on them) - what its live deposits (draft and posted,
-- minus posted credit notes on them) still hold beyond their deductions (deduction lines of draft and posted invoices,
-- minus credited deductions). A deducted part is already inside "invoiced", so it is not counted twice.
-- A line's order = its order line's, else its document's header order.
CREATE FUNCTION app._order_deposit_room(p_company uuid, p_order uuid) RETURNS bigint
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH o AS (
      SELECT o.id, o.customer_id, o.ttc_centimes FROM public.sales_orders o WHERE o.company_id = p_company AND o.id = p_order
    ),
    docs AS (   -- invoices and credit notes of the order's customer (index invoices_customer_idx), with the corrected invoice
      SELECT k.id, k.kind, k.status, k.is_deposit, k.sales_order_id, c.is_deposit AS corrects_deposit, c.status AS c_status
        FROM o
        JOIN public.invoices k ON k.company_id = p_company AND k.customer_id = o.customer_id
                              AND k.kind IN ('invoice', 'credit_note') AND k.status IN ('draft', 'posted')
        LEFT JOIN public.invoices c ON c.company_id = k.company_id AND c.id = k.corrects_invoice_id
    ),
    ln AS (
      SELECT d.kind, d.status, d.is_deposit, d.corrects_deposit, x.deducts_invoice_id, x.ttc_centimes AS ttc,
             coalesce(ol.sales_order_id, d.sales_order_id) AS order_id
        FROM docs d
        JOIN public.invoice_lines x ON x.company_id = p_company AND x.invoice_id = d.id
        LEFT JOIN public.sales_order_lines ol ON ol.company_id = x.company_id AND ol.id = x.sales_order_line_id
    )
    SELECT (SELECT o.ttc_centimes FROM o)
           - coalesce(sum(CASE
               -- ordinary lines: invoiced (draft + posted), credited back (posted notes)
               WHEN l.deducts_invoice_id IS NULL AND l.kind = 'invoice' AND NOT l.is_deposit THEN l.ttc
               WHEN l.deducts_invoice_id IS NULL AND l.kind = 'credit_note' AND l.status = 'posted'
                    AND NOT coalesce(l.corrects_deposit, false) THEN -l.ttc
               -- deposits (draft + posted), credited back (posted notes)
               WHEN l.kind = 'invoice' AND l.is_deposit THEN l.ttc
               WHEN l.kind = 'credit_note' AND l.status = 'posted' AND coalesce(l.corrects_deposit, false) THEN -l.ttc
               -- deduction lines (stored negative): deducted on live invoices, given back by posted notes
               WHEN l.deducts_invoice_id IS NOT NULL AND l.kind = 'invoice' THEN l.ttc
               WHEN l.deducts_invoice_id IS NOT NULL AND l.kind = 'credit_note' AND l.status = 'posted' THEN -l.ttc
               ELSE 0 END), 0)::bigint
      FROM ln l
     WHERE l.order_id = p_order
  $$;

-- Per VAT rate of order p_order: what is left to invoice there (TTC) and not held by a live deposit, as
-- app._order_deposit_room counts it, with the order side = the order lines' TTC at that rate. A new deposit is split
-- over the rates in proportion to these (review of #790), so no rate holds more deposit than it can still deduct.
CREATE FUNCTION app._order_deposit_room_rates(p_company uuid, p_order uuid) RETURNS TABLE (rate integer, room bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH o AS (
      SELECT o.id, o.customer_id FROM public.sales_orders o WHERE o.company_id = p_company AND o.id = p_order
    ),
    ord AS (
      SELECT l.vat_rate_bp AS rate, sum(l.ttc_centimes)::bigint AS t
        FROM public.sales_order_lines l WHERE l.company_id = p_company AND l.sales_order_id = p_order
       GROUP BY l.vat_rate_bp
    ),
    docs AS (
      SELECT k.id, k.kind, k.status, k.is_deposit, k.sales_order_id, c.is_deposit AS corrects_deposit
        FROM o
        JOIN public.invoices k ON k.company_id = p_company AND k.customer_id = o.customer_id
                              AND k.kind IN ('invoice', 'credit_note') AND k.status IN ('draft', 'posted')
        LEFT JOIN public.invoices c ON c.company_id = k.company_id AND c.id = k.corrects_invoice_id
    ),
    used AS (
      SELECT x.vat_rate_bp AS rate,
             sum(CASE
               WHEN x.deducts_invoice_id IS NULL AND d.kind = 'invoice' AND NOT d.is_deposit THEN x.ttc_centimes
               WHEN x.deducts_invoice_id IS NULL AND d.kind = 'credit_note' AND d.status = 'posted'
                    AND NOT coalesce(d.corrects_deposit, false) THEN -x.ttc_centimes
               WHEN d.kind = 'invoice' AND d.is_deposit THEN x.ttc_centimes
               WHEN d.kind = 'credit_note' AND d.status = 'posted' AND coalesce(d.corrects_deposit, false) THEN -x.ttc_centimes
               WHEN x.deducts_invoice_id IS NOT NULL AND d.kind = 'invoice' THEN x.ttc_centimes
               WHEN x.deducts_invoice_id IS NOT NULL AND d.kind = 'credit_note' AND d.status = 'posted' THEN -x.ttc_centimes
               ELSE 0 END)::bigint AS u
        FROM docs d
        JOIN public.invoice_lines x ON x.company_id = p_company AND x.invoice_id = d.id
        LEFT JOIN public.sales_order_lines ol ON ol.company_id = x.company_id AND ol.id = x.sales_order_line_id
       WHERE coalesce(ol.sales_order_id, d.sales_order_id) = p_order
       GROUP BY x.vat_rate_bp
    )
    SELECT ord.rate, (ord.t - coalesce(used.u, 0))::bigint FROM ord LEFT JOIN used ON used.rate = ord.rate
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Deposit creation
-- ---------------------------------------------------------------------------------------------

-- Body of app.create_deposit_invoice_once (sales.manage checked there). See the header.
CREATE FUNCTION app._create_deposit_invoice(p_order uuid, p_mode text, p_percent_bp integer, p_amount_ttc_centimes bigint,
                                            p_invoice_date date) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    o public.sales_orders%ROWTYPE;
    v_d bigint;
    v_live bigint;
    v_sum bigint;
    v_order_no text;
    v_head text;
    v_id uuid;
    r record;
    pos integer := 0;
    v_vat bigint;
  BEGIN
    IF p_mode IS NULL OR p_mode NOT IN ('percent', 'amount')
       OR (p_mode = 'percent' AND (p_percent_bp IS NULL OR p_amount_ttc_centimes IS NOT NULL))
       OR (p_mode = 'amount' AND (p_amount_ttc_centimes IS NULL OR p_percent_bp IS NOT NULL)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF (p_mode = 'percent' AND (p_percent_bp < 1 OR p_percent_bp > 9999))
       OR (p_mode = 'amount' AND p_amount_ttc_centimes <= 0) THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.sales_orders x WHERE x.company_id = v_company AND x.id = p_order) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- The order row: the deposit lock (app._lock_deposit_orders takes the same row once a deposit exists).
    SELECT * INTO o FROM public.sales_orders x WHERE x.company_id = v_company AND x.id = p_order FOR NO KEY UPDATE;
    -- A locked order is still invoiced (0059), so it takes deposits too (lead decision, review of #790).
    IF o.status <> 'open' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    PERFORM app._require_open_project(o.project_id);
    SELECT coalesce(sum(l.ttc_centimes), 0)::bigint INTO v_sum
      FROM public.sales_order_lines l WHERE l.company_id = v_company AND l.sales_order_id = o.id;
    IF o.ttc_centimes <= 0 OR v_sum <= 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    v_d := CASE WHEN p_mode = 'percent' THEN round(o.ttc_centimes::numeric * p_percent_bp / 10000)::bigint
                ELSE p_amount_ttc_centimes END;
    IF v_d <= 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    -- Strictly under what is neither invoiced nor held by a live deposit (app._order_deposit_room).
    v_live := app._order_deposit_room(v_company, o.id);
    IF v_d >= v_live THEN
      RAISE EXCEPTION 'deposit_over_order';
    END IF;
    -- The split follows what is left per rate (app._order_deposit_room_rates); no part may pass its rate's room.
    SELECT coalesce(sum(z.room), 0)::bigint INTO v_sum FROM app._order_deposit_room_rates(v_company, o.id) z WHERE z.room > 0;
    IF v_d > v_sum THEN
      RAISE EXCEPTION 'deposit_over_order';
    END IF;

    INSERT INTO public.invoices (company_id, kind, is_deposit, customer_id, project_id, sales_order_id, invoice_date,
                                 prices_include_vat, vat_rounding, created_by)
    VALUES (v_company, 'invoice', true, o.customer_id, o.project_id, o.id, p_invoice_date, true, 'rate', app.current_user_id())
    RETURNING id INTO v_id;

    v_order_no := coalesce(app._doc_display_number('sales_order', o.year, o.number), '-');
    v_head := CASE WHEN p_mode = 'percent'
                   THEN format('Acompte de %s %% sur le bon de commande %s du %s', app._bp_text(p_percent_bp), v_order_no,
                               to_char(o.order_date, 'DD/MM/YYYY'))
                   ELSE format('Acompte sur le bon de commande %s du %s', v_order_no, to_char(o.order_date, 'DD/MM/YYYY')) END;
    -- D over the order's rates pro rata to what is left to invoice at each rate (nothing invoiced yet: the order TTC
    -- per rate); largest remainder (ties: higher rate first) so the parts sum to D. D <= the sum, so no part passes
    -- its rate's room.
    FOR r IN
      WITH s AS (
        SELECT z.rate, z.room::numeric AS t FROM app._order_deposit_room_rates(v_company, o.id) z WHERE z.room > 0
      ),
      b AS (
        SELECT s.rate, floor(v_d * s.t / v_sum)::bigint AS base, v_d * s.t - floor(v_d * s.t / v_sum) * v_sum AS rem FROM s
      ),
      n AS (
        SELECT b.rate, b.base, row_number() OVER (ORDER BY b.rem DESC, b.rate DESC) AS rn,
               v_d - sum(b.base) OVER () AS spare
          FROM b
      )
      SELECT n.rate, (n.base + CASE WHEN n.rn <= n.spare THEN 1 ELSE 0 END)::bigint AS amount
        FROM n ORDER BY n.rate DESC
    LOOP
      CONTINUE WHEN r.amount <= 0;
      pos := pos + 1;
      v_vat := round(r.amount::numeric * r.rate / (10000 + r.rate))::bigint;
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, description, qty, unit_price_centimes, vat_rate_bp,
                                        ht_centimes, vat_centimes, ttc_centimes)
      VALUES (v_company, v_id, pos, format('%s (TVA %s %%)', v_head, app._bp_text(r.rate)), 1, r.amount, r.rate,
              r.amount - v_vat, v_vat, r.amount);
    END LOOP;
    IF pos = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    -- Header totals from the stored lines (one line per rate: the per-rate allocation changes nothing).
    PERFORM app._doc_vat_allocate('invoice', v_id);
    RETURN v_id;
  END
  $$;

-- sales.manage. Replay-safe (client_events kind deposit_invoice; same event + same content = the same draft; other
-- content -> invalid_event). Errors: not_found, invalid_transition (order not open, or locked), invalid_event /
-- invalid_amount (mode and value), deposit_over_order, closed project errors as app.create_invoice.
CREATE FUNCTION app.create_deposit_invoice_once(p_event uuid, p_order uuid, p_mode text, p_percent_bp integer,
                                                p_amount_ttc_centimes bigint, p_invoice_date date) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    h := md5(jsonb_build_array(p_order, p_mode, p_percent_bp, p_amount_ttc_centimes, p_invoice_date)::text);
    v := app._event_begin(p_event, 'deposit_invoice', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app._create_deposit_invoice(p_order, p_mode, p_percent_bp, p_amount_ttc_centimes, p_invoice_date);
    RETURN app._event_end(p_event, 'deposit_invoice', h, v);
  END
  $$;

-- sales.view. One order: its TTC, its live deposits (draft + posted, minus posted credit notes), what its posted
-- deposits still have to deduct (minus draft and posted deductions), and the largest deposit (TTC) accepted now
-- (app._order_deposit_room - 1, never below 0; deposit_over_order above it).
CREATE FUNCTION app.order_deposit_totals(p_order uuid)
  RETURNS TABLE (order_ttc_centimes bigint, deposits_ttc_centimes bigint, available_ttc_centimes bigint,
                 max_new_deposit_ttc_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('sales.view');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.sales_orders o WHERE o.company_id = v_company AND o.id = p_order) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY
      SELECT o.ttc_centimes,
             (coalesce((SELECT sum(d.ttc_centimes) FROM public.invoices d
                         WHERE d.company_id = v_company AND d.sales_order_id = o.id AND d.is_deposit
                           AND d.status IN ('draft', 'posted')), 0)
              - coalesce((SELECT sum(k.ttc_centimes) FROM public.invoices k
                           JOIN public.invoices d ON d.company_id = k.company_id AND d.id = k.corrects_invoice_id
                          WHERE k.company_id = v_company AND k.kind = 'credit_note' AND k.status = 'posted'
                            AND d.sales_order_id = o.id AND d.is_deposit), 0))::bigint,
             coalesce((SELECT sum(greatest(lf.ttc, 0)) FROM public.invoices d
                         JOIN public.invoice_lines l ON l.company_id = d.company_id AND l.invoice_id = d.id
                         CROSS JOIN LATERAL app._deposit_line_left(v_company, l.id, NULL) lf
                        WHERE d.company_id = v_company AND d.sales_order_id = o.id AND d.is_deposit
                          AND d.status = 'posted'), 0)::bigint,
             greatest(app._order_deposit_room(v_company, o.id) - 1, 0)::bigint
        FROM public.sales_orders o
       WHERE o.company_id = v_company AND o.id = p_order;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Invoice writers and posting (restated)
-- ---------------------------------------------------------------------------------------------

-- Restated from 0735:525. 1569: a deposit's lines are never rewritten; deposits are deducted after the lines.
CREATE OR REPLACE FUNCTION app._write_invoice_lines(p_invoice_id uuid, p_include_vat boolean, p_order_id uuid, p_lines jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_company uuid := app.current_company_id();
    v_lines app.sales_line[];
    u app.sales_line;
    v_ol uuid;
    v_list bigint; -- 0717
    v_discount integer; -- 0717
    a record; -- 0717
  BEGIN
    -- 1569: a deposit invoice's lines are made by app.create_deposit_invoice_once only.
    IF EXISTS (SELECT 1 FROM public.invoices i WHERE i.company_id = v_company AND i.id = p_invoice_id AND i.is_deposit) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    v_lines := ARRAY(SELECT x FROM app._sales_lines(p_lines, p_include_vat, ARRAY['sales_order_line_id', 'vat_exemption_note']) x);
    DELETE FROM public.invoice_lines WHERE company_id = v_company AND invoice_id = p_invoice_id;
    FOREACH u IN ARRAY v_lines LOOP
      v_ol := app._j_uuid(u.extra, 'sales_order_line_id');
      IF v_ol IS NOT NULL AND (p_order_id IS NULL OR NOT EXISTS (
           SELECT 1 FROM public.sales_order_lines ol
            WHERE ol.company_id = v_company AND ol.id = v_ol AND ol.sales_order_id = p_order_id
              AND ol.item_id IS NOT DISTINCT FROM u.item_id)) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      -- 0717: the order line's discount when the invoice keeps its price and unit; otherwise a plain price.
      v_list := NULL;
      v_discount := NULL;
      IF v_ol IS NOT NULL THEN
        SELECT ol.list_price_centimes, ol.discount_bp INTO v_list, v_discount
          FROM public.sales_order_lines ol
         WHERE ol.company_id = v_company AND ol.id = v_ol AND ol.discount_bp IS NOT NULL
           AND ol.unit_price_centimes = u.unit_price_centimes AND ol.unit_id IS NOT DISTINCT FROM u.unit_id;
        IF v_discount IS NOT NULL THEN
          SELECT * INTO a FROM app._line_amounts(u.qty, u.unit_price_centimes, u.vat_rate_bp, p_include_vat, v_list, v_discount);
          u.ht_centimes := a.ht;
          u.vat_centimes := a.vat;
          u.ttc_centimes := a.ttc;
        END IF;
      END IF;
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        sales_order_line_id, vat_exemption_note, list_price_centimes, discount_bp)
      VALUES (v_company, p_invoice_id, u.position, u.item_id, u.description, u.unit_id, u.qty, u.qty_base,
              u.unit_price_centimes, u.vat_rate_bp, u.ht_centimes, u.vat_centimes, u.ttc_centimes,
              v_ol, app._j_text(u.extra, 'vat_exemption_note'), v_list, v_discount);
    END LOOP;
    -- 0735: allocate per-rate VAT (no-op on 'line' drafts) and update header totals from stored lines.
    PERFORM app._doc_vat_allocate('invoice', p_invoice_id);
    -- 1569: the order's posted deposits, deducted after the lines (nothing without a deposit).
    PERFORM app._invoice_apply_deposits(p_invoice_id);
  END
  $function$;

-- Restated from 1499:33. 1569: orders with a deposit locked before their lines; deposits deducted after the lines.
CREATE OR REPLACE FUNCTION app.create_invoice_from_delivery_notes(p_delivery_note_ids uuid[], p_invoice_date date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_company uuid;
    v_customer uuid;
    v_n integer;
    v_found integer;
    v_modes integer;
    v_incl boolean;
    v_roundings integer; -- 0735
    v_rounding text; -- 0735
    v_orders integer;
    v_order uuid;
    v_projects integer;
    v_project uuid;
    v_delivery date;
    v_id uuid;
    r record;
    a record;
    pos integer := 0;
    v_qty numeric(14,3);
    v_dn_qty numeric(14,3);
    v_dn_base numeric(14,3);
    v_offset numeric;
    v_prior bigint;
    v_unit uuid;
    v_price bigint;
    v_list bigint;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    v_n := coalesce(cardinality(p_delivery_note_ids), 0);
    IF v_n = 0 OR EXISTS (SELECT 1 FROM unnest(p_delivery_note_ids) x WHERE x IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM 1 FROM public.delivery_notes d
     WHERE d.company_id = v_company AND d.id = ANY (p_delivery_note_ids)
     ORDER BY d.id FOR NO KEY UPDATE;
    SELECT count(*), count(DISTINCT d.customer_id), min(d.customer_id::text)::uuid,
           count(DISTINCT d.sales_order_id), min(d.sales_order_id::text)::uuid,
           count(DISTINCT coalesce(d.project_id::text, '-')), min(d.project_id::text)::uuid, max(d.delivery_date)
      INTO v_found, v_n, v_customer, v_orders, v_order, v_projects, v_project, v_delivery
      FROM public.delivery_notes d
     WHERE d.company_id = v_company AND d.id = ANY (p_delivery_note_ids);
    IF v_found <> (SELECT count(DISTINCT x) FROM unnest(p_delivery_note_ids) x) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF EXISTS (SELECT 1 FROM public.delivery_notes d
                WHERE d.company_id = v_company AND d.id = ANY (p_delivery_note_ids) AND d.status <> 'posted') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'partner_mismatch';
    END IF;
    IF EXISTS (SELECT 1 FROM public.delivery_note_lines l
                WHERE l.company_id = v_company AND l.delivery_note_id = ANY (p_delivery_note_ids) AND l.sales_order_line_id IS NULL) THEN
      RAISE EXCEPTION 'price_required';
    END IF;
    IF EXISTS (SELECT 1 FROM public.delivery_note_lines l
                WHERE l.company_id = v_company AND l.delivery_note_id = ANY (p_delivery_note_ids)
                  AND app._dn_line_invoiced(l.id)) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    -- 1569: orders that have a deposit: their rows before their lines (the order of app._invoice_apply_deposits and
    -- app.post_invoice).
    PERFORM app._lock_deposit_orders(ARRAY(
      SELECT ol.sales_order_id FROM public.delivery_note_lines dl
        JOIN public.sales_order_lines ol ON ol.company_id = dl.company_id AND ol.id = dl.sales_order_line_id
       WHERE dl.company_id = v_company AND dl.delivery_note_id = ANY (p_delivery_note_ids)));
    -- Serialize under the same sorted locks as _invoice_over_order, before
    -- taking the allocation snapshot. Delivery rows are locked first as for returns.
    PERFORM 1 FROM public.sales_order_lines ol
     WHERE ol.company_id = v_company AND ol.id IN (
       SELECT dl.sales_order_line_id FROM public.delivery_note_lines dl
        WHERE dl.company_id = v_company AND dl.delivery_note_id = ANY (p_delivery_note_ids))
     ORDER BY ol.id FOR NO KEY UPDATE;
    IF EXISTS (
      SELECT 1 FROM public.delivery_note_lines dl
      JOIN public.delivery_notes dn ON dn.company_id = dl.company_id AND dn.id = dl.delivery_note_id
      JOIN public.sales_order_lines ol ON ol.company_id = dl.company_id AND ol.id = dl.sales_order_line_id
      JOIN public.sales_orders so ON so.company_id = ol.company_id AND so.id = ol.sales_order_id
      WHERE dl.company_id = v_company AND dl.delivery_note_id = ANY (p_delivery_note_ids)
        AND (ol.item_id IS DISTINCT FROM dl.item_id OR so.customer_id IS DISTINCT FROM dn.customer_id
          OR (dn.sales_order_id IS NOT NULL AND so.id <> dn.sales_order_id))
    ) THEN RAISE EXCEPTION 'invalid_event'; END IF;
    SELECT count(DISTINCT o.prices_include_vat), bool_and(o.prices_include_vat),
           count(DISTINCT o.vat_rounding), min(o.vat_rounding)
      INTO v_modes, v_incl, v_roundings, v_rounding
      FROM public.delivery_note_lines l
      JOIN public.sales_order_lines ol ON ol.id = l.sales_order_line_id
      JOIN public.sales_orders o ON o.id = ol.sales_order_id
     WHERE l.company_id = v_company AND l.delivery_note_id = ANY (p_delivery_note_ids);
    IF v_modes <> 1 OR v_roundings <> 1 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._require_open_project(CASE WHEN v_projects = 1 THEN v_project END);

    INSERT INTO public.invoices (company_id, kind, customer_id, project_id, sales_order_id, invoice_date, delivery_date,
                                 prices_include_vat, vat_rounding, created_by)
    VALUES (v_company, 'invoice', v_customer, CASE WHEN v_projects = 1 THEN v_project END,
            CASE WHEN v_orders = 1 THEN v_order END, p_invoice_date, v_delivery, v_incl, v_rounding, app.current_user_id()) -- 0735
    RETURNING id INTO v_id;

    FOR r IN
      SELECT l.id AS dnl, l.item_id, l.unit_id AS dn_unit, l.qty AS dn_qty, l.qty_base AS dn_qty_base,
             ol.id AS ol, ol.description, ol.unit_id, ol.qty AS ol_qty, ol.qty_base AS ol_qty_base,
             ol.unit_price_centimes, ol.vat_rate_bp,
             ol.list_price_centimes, ol.discount_bp, -- 0717
             coalesce(rt.qty, 0) AS ret_qty, coalesce(rt.qty_base, 0) AS ret_base
        FROM public.delivery_note_lines l
        JOIN public.delivery_notes d ON d.id = l.delivery_note_id
        JOIN public.sales_order_lines ol ON ol.id = l.sales_order_line_id
        LEFT JOIN LATERAL (
          SELECT sum(rl.qty) AS qty, sum(rl.qty_base) AS qty_base
            FROM public.delivery_return_lines rl
            JOIN public.delivery_returns dr ON dr.company_id = rl.company_id AND dr.id = rl.delivery_return_id
           WHERE rl.company_id = l.company_id AND rl.delivery_note_line_id = l.id AND dr.status = 'posted') rt ON true
       WHERE l.company_id = v_company AND l.delivery_note_id = ANY (p_delivery_note_ids)
       ORDER BY d.delivery_date, d.number, d.id, l.position
    LOOP
      v_dn_qty := r.dn_qty - r.ret_qty;
      v_dn_base := r.dn_qty_base - r.ret_base;
      CONTINUE WHEN v_dn_base <= 0 OR v_dn_qty <= 0;
      pos := pos + 1;
      -- Show actual pieces when a fraction of a selling unit cannot be
      -- represented at scale 3. Credits then also return the exact stock quantity.
      v_qty := v_dn_qty;
      v_unit := r.unit_id;
      v_price := r.unit_price_centimes;
      v_list := r.list_price_centimes;
      v_offset := NULL;
      v_prior := NULL;
      IF r.dn_unit <> r.unit_id THEN
        SELECT it.base_unit_id INTO v_unit FROM public.items it
         WHERE it.company_id = v_company AND it.id = r.item_id;
        v_qty := v_dn_base;
        v_price := round(v_price * r.ol_qty / r.ol_qty_base);
        v_list := round(v_list * r.ol_qty / r.ol_qty_base);
        SELECT coalesce(sum(x.qty_base), 0),
               CASE WHEN bool_and(x.delivery_offset_base IS NOT NULL)
                    THEN sum(CASE WHEN v_incl THEN x.ttc_centimes ELSE x.ht_centimes END) END
          INTO v_offset, v_prior
          FROM public.invoice_lines x JOIN public.invoices inv ON inv.company_id = x.company_id AND inv.id = x.invoice_id
         WHERE x.company_id = v_company AND x.sales_order_line_id = r.ol
           AND inv.kind = 'invoice' AND inv.status IN ('draft','posted');
        SELECT * INTO a FROM app._delivery_amounts(r.ol, v_offset, v_dn_base, v_incl, v_prior);
      ELSE
        SELECT * INTO a FROM app._line_amounts(v_qty, v_price, r.vat_rate_bp, v_incl, v_list, r.discount_bp);
      END IF;
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        delivery_note_line_id, sales_order_line_id, list_price_centimes, discount_bp, delivery_offset_base, delivery_prior_centimes)
      VALUES (v_company, v_id, pos, r.item_id, r.description, v_unit, v_qty, v_dn_base,
              v_price, r.vat_rate_bp, a.ht, a.vat, a.ttc, r.dnl, r.ol, v_list, r.discount_bp, v_offset, v_prior);
    END LOOP;
    IF pos = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    -- 0735: allocate per-rate VAT and update header totals from stored lines.
    PERFORM app._doc_vat_allocate('invoice', v_id);
    PERFORM app._invoice_apply_deposits(v_id); -- 1569
    PERFORM app._invoice_over_order(v_id);
    RETURN v_id;
  END
  $function$;

-- Restated from 1499:194. 1569: orders with a deposit locked first; line arithmetic on ordinary lines only; the
-- deduction lines must match the deposits (deposit_changed).
CREATE OR REPLACE FUNCTION app.post_invoice(p_invoice_id uuid, p_deliver_location_id uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    l public.invoice_lines%ROWTYPE;
    a record;
    v_dec_rates jsonb;
    v_line_vat bigint;
    v_n integer;
    v_date date;
    v_due date;
    v_seller jsonb;
    v_buyer jsonb;
    v_rev integer;
    v_missing_checks text[] := '{}';
    v_location uuid;
    v_spot jsonb := '[]'::jsonb;
    v_spot_ids uuid[] := '{}';
    v_dn uuid;
    v_year integer;
    v_number integer;
    v_delivery date;
    k integer;
    v_deposits boolean; -- 1569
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
    -- 1569: the invoice's orders that have a deposit, locked before their lines (app._invoice_over_order below).
    v_deposits := app._lock_deposit_orders(app._invoice_orders(i.id));

    -- Lines and arithmetic.
    SELECT app._decompte_compute(d.id, 'buyer') -> 'period' -> 'rates' INTO v_dec_rates
      FROM public.decomptes d WHERE d.company_id = v_company AND d.invoice_id = i.id;
    SELECT count(*) INTO v_n FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;

    IF i.vat_rounding = 'rate' AND v_dec_rates IS NULL THEN
      -- 0736: per-rate VAT rounding. Each line keeps its primary amount (HT or TTC) and a VAT
      -- allocation within 1 centime of its own rounded VAT; per rate, line VATs sum to the rule.
      FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id
                  AND x.deducts_invoice_id IS NULL ORDER BY x.position LOOP -- 1569: ordinary lines
        IF l.delivery_offset_base IS NOT NULL THEN
          SELECT * INTO a FROM app._delivery_amounts(l.sales_order_line_id, l.delivery_offset_base, l.qty_base, i.prices_include_vat, l.delivery_prior_centimes);
        ELSE
          SELECT * INTO a FROM app._line_amounts(l.qty, l.unit_price_centimes, l.vat_rate_bp, i.prices_include_vat,
                                               l.list_price_centimes, l.discount_bp);
        END IF;
        IF l.ht_centimes + l.vat_centimes IS DISTINCT FROM l.ttc_centimes
           OR abs(l.vat_centimes - a.vat) > 1
           OR (NOT i.prices_include_vat AND l.ht_centimes IS DISTINCT FROM a.ht)
           OR (i.prices_include_vat AND l.ttc_centimes IS DISTINCT FROM a.ttc) THEN
          RAISE EXCEPTION 'totals_mismatch';
        END IF;
      END LOOP;
      IF EXISTS (
           SELECT 1
             FROM (SELECT x.vat_rate_bp,
                          sum(x.ht_centimes)::bigint AS ht,
                          sum(x.vat_centimes)::bigint AS vat,
                          sum(x.ttc_centimes)::bigint AS ttc
                     FROM public.invoice_lines x
                    WHERE x.company_id = v_company AND x.invoice_id = i.id AND x.deducts_invoice_id IS NULL -- 1569
                    GROUP BY x.vat_rate_bp) r
            WHERE r.vat IS DISTINCT FROM (
              CASE WHEN i.prices_include_vat
                   THEN round(r.ttc::numeric * r.vat_rate_bp / (10000 + r.vat_rate_bp))::bigint
                   ELSE round(r.ht::numeric * r.vat_rate_bp / 10000)::bigint END)) THEN
        RAISE EXCEPTION 'totals_mismatch';
      END IF;
    ELSE
      FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id
                  AND x.deducts_invoice_id IS NULL ORDER BY x.position LOOP -- 1569: ordinary lines
        -- 0717: a discounted line is checked on the 0716 rule (its own list price / discount; NULL = the old rule).
        IF l.delivery_offset_base IS NOT NULL THEN
          SELECT * INTO a FROM app._delivery_amounts(l.sales_order_line_id, l.delivery_offset_base, l.qty_base, i.prices_include_vat, l.delivery_prior_centimes);
        ELSE
          SELECT * INTO a FROM app._line_amounts(l.qty, l.unit_price_centimes, l.vat_rate_bp, i.prices_include_vat,
                                               l.list_price_centimes, l.discount_bp);
        END IF;
        -- MP3 (0133): a line of an invoice made from a décompte carries the décompte's period VAT of its
        -- rate (VAT on the running total), which may differ by a centime from round(HT x rate).
        v_line_vat := a.vat;
        IF v_dec_rates IS NOT NULL THEN
          v_line_vat := coalesce((SELECT (e ->> 'vat')::bigint FROM jsonb_array_elements(v_dec_rates) e
                                   WHERE (e ->> 'rate_bp')::int = l.vat_rate_bp), a.vat);
        END IF;
        IF (a.ht, v_line_vat, a.ht + v_line_vat) IS DISTINCT FROM (l.ht_centimes, l.vat_centimes, l.ttc_centimes)
           OR (v_dec_rates IS NULL AND a.ttc IS DISTINCT FROM l.ttc_centimes) THEN
          RAISE EXCEPTION 'totals_mismatch';
        END IF;
      END LOOP;
    END IF;
    IF EXISTS (
         SELECT 1 FROM (SELECT sum(x.ht_centimes) AS ht, sum(x.vat_centimes) AS vat, sum(x.ttc_centimes) AS ttc
                          FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id) s
          WHERE (s.ht, s.vat, s.ttc) IS DISTINCT FROM (i.ht_centimes::numeric, i.vat_centimes::numeric, i.ttc_centimes::numeric)) THEN
      RAISE EXCEPTION 'totals_mismatch';
    END IF;
    -- 1569: the deduction lines must be exactly what the order's posted deposits give now (save the draft again).
    IF (v_deposits OR EXISTS (SELECT 1 FROM public.invoice_lines x
                               WHERE x.company_id = v_company AND x.invoice_id = i.id AND x.deducts_invoice_id IS NOT NULL))
       AND NOT app._invoice_deposits_match(i.id) THEN
      RAISE EXCEPTION 'deposit_changed';
    END IF;
    IF EXISTS (SELECT 1 FROM public.invoice_lines x
                WHERE x.company_id = v_company AND x.invoice_id = i.id AND NOT app._rate_active(x.vat_rate_bp)) THEN
      RAISE EXCEPTION 'invalid_rate';
    END IF;

    -- Date, project, mentions, Checker.
    v_date := coalesce(i.invoice_date, app.today());
    IF v_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    v_due := app._resolved_due(i.due_date, v_date, i.customer_id);
    IF v_due IS NOT NULL AND v_due < v_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    PERFORM app._require_open_project(i.project_id);
    v_seller := app._seller_legal();
    v_buyer := app._buyer_legal(i.customer_id);
    IF cardinality(app._missing_mentions('invoice', v_seller, v_buyer, jsonb_build_object('due_date', v_due))) > 0 THEN
      RAISE EXCEPTION 'missing_mentions';
    END IF;

    -- 0773: collect all missing checks (company_legal, customer, first invoice) and report them in DETAIL.
    SELECT d.legal_rev INTO v_rev FROM public.company_legal_details d WHERE d.company_id = v_company;
    IF v_rev IS NULL OR v_rev < 1 OR NOT app._text_approved('company_legal', v_company, v_rev) THEN
      v_missing_checks := array_append(v_missing_checks, 'company_legal');
    END IF;
    SELECT c.legal_rev INTO v_rev FROM public.customers c WHERE c.company_id = v_company AND c.id = i.customer_id;
    IF v_rev IS NULL OR NOT app._text_approved('customer', i.customer_id, v_rev) THEN
      v_missing_checks := array_append(v_missing_checks, 'customer');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.invoices x
                    WHERE x.company_id = v_company AND x.customer_id = i.customer_id AND x.kind = 'invoice'
                      AND x.status = 'posted') THEN
      IF NOT app._text_approved('invoice', i.id, i.text_rev) THEN
        v_missing_checks := array_append(v_missing_checks, 'invoice');
      END IF;
    END IF;
    IF cardinality(v_missing_checks) > 0 THEN
      RAISE EXCEPTION 'check_required' USING DETAIL = array_to_string(v_missing_checks, ',');
    END IF;

    -- 0077: the order lines' ceiling (by item invoice policy), lines locked.
    PERFORM app._invoice_over_order(i.id);

    -- Stock: lines already delivered must still be on posted notes and on no other live invoice;
    -- item lines not delivered yet need a location. 0077 (Verdict 0077, FIX FIRST 1): only a counter
    -- sale line (item, no delivery note line AND no order line) is delivered with the invoice; a line
    -- that names an order line never moves stock here (order goods leave by a delivery note only).
    IF EXISTS (
         SELECT 1 FROM public.invoice_lines x
           JOIN public.delivery_note_lines dl ON dl.id = x.delivery_note_line_id
           JOIN public.delivery_notes d ON d.id = dl.delivery_note_id
          WHERE x.company_id = v_company AND x.invoice_id = i.id
            AND (d.status <> 'posted' OR app._dn_line_invoiced(dl.id, i.id))) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    FOR l IN SELECT * FROM public.invoice_lines x
              WHERE x.company_id = v_company AND x.invoice_id = i.id AND x.item_id IS NOT NULL AND x.delivery_note_line_id IS NULL
                AND x.sales_order_line_id IS NULL
              ORDER BY x.position LOOP
      v_spot := v_spot || jsonb_build_array(jsonb_build_object(
        'item_id', l.item_id, 'description', l.description, 'unit_id', l.unit_id, 'qty', l.qty,
        'sales_order_line_id', l.sales_order_line_id));
      v_spot_ids := v_spot_ids || l.id;
    END LOOP;
    IF cardinality(v_spot_ids) > 0 THEN
      IF p_deliver_location_id IS NULL THEN
        RAISE EXCEPTION 'delivery_required';
      END IF;
      SELECT x.id INTO v_location FROM public.locations x WHERE x.company_id = v_company AND x.id = p_deliver_location_id;
      IF v_location IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;

    -- Date guard, then the number (year of the invoice date).
    PERFORM app._date_guard('sales_invoice', v_date);
    v_year := extract(year FROM v_date)::integer;
    v_number := app.next_document_number(v_company, 'sales_invoice', v_year);

    -- Goods delivered with the invoice: a delivery note, posted now (stock locks come last).
    IF cardinality(v_spot_ids) > 0 THEN
      v_dn := app._create_delivery_note(i.customer_id, v_spot, i.sales_order_id, i.project_id, v_location);
      PERFORM app._post_delivery_note(v_dn);
      FOR k IN 1 .. cardinality(v_spot_ids) LOOP
        UPDATE public.invoice_lines x
           SET delivery_note_line_id = (SELECT dl.id FROM public.delivery_note_lines dl
                                         WHERE dl.delivery_note_id = v_dn AND dl.position = k)
         WHERE x.id = v_spot_ids[k];
      END LOOP;
    END IF;
    SELECT max(d.delivery_date) INTO v_delivery
      FROM public.invoice_lines x
      JOIN public.delivery_note_lines dl ON dl.id = x.delivery_note_line_id
      JOIN public.delivery_notes d ON d.id = dl.delivery_note_id
     WHERE x.company_id = v_company AND x.invoice_id = i.id;

    UPDATE public.invoices
       SET status = 'posted', number = v_number, year = v_year,
           display_number = app._company_display_number('invoice', v_year, v_number), invoice_date = v_date, due_date = v_due,
           delivery_date = coalesce(v_delivery, delivery_date), seller_legal = v_seller, buyer_legal = v_buyer,
           posted_by = app.current_user_id(), posted_at = now()
     WHERE id = i.id;
    RETURN v_number;
  END
  $function$;

-- Restated from 0077:316. 1569: without lines, the deduction lines are refreshed (a change bumps text_rev and
-- supersedes the waiting invoice check, as a line change does in app.update_invoice).
CREATE OR REPLACE FUNCTION app.update_invoice_draft(p_invoice_id uuid, p_header jsonb, p_lines jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_before jsonb; -- 1569
    v_changed boolean; -- 1569
  BEGIN
    PERFORM app.require_permission('sales.manage');
    PERFORM app.update_invoice(p_invoice_id, p_header, p_lines);
    IF p_lines IS NULL THEN
      -- 1569: refresh the deposit deductions (nothing at all without a deposit on the invoice's orders). Separate
      -- statements: app._invoice_text is STABLE and must read the lines after the rewrite.
      v_before := app._invoice_text(p_invoice_id);
      v_changed := app._invoice_apply_deposits(p_invoice_id);
      IF v_changed AND app._invoice_text(p_invoice_id) IS DISTINCT FROM v_before THEN
        UPDATE public.invoices SET text_rev = text_rev + 1
         WHERE company_id = app.current_company_id() AND id = p_invoice_id;
        UPDATE public.text_checks SET status = 'superseded'
         WHERE company_id = app.current_company_id() AND subject_type = 'invoice' AND subject_id = p_invoice_id
           AND status = 'waiting';
      END IF;
      RETURN;
    END IF;
    PERFORM app._invoice_over_order(p_invoice_id);
  END
  $function$;

-- ---------------------------------------------------------------------------------------------
-- 5. Credit notes (restated)
-- ---------------------------------------------------------------------------------------------

-- Restated from 0737:20. 1569: deposits are not re-allocated (their notes are priced on what is left); deduction lines
-- and lines crediting them stay out of the per-rate sums.
CREATE OR REPLACE FUNCTION app._credit_note_vat_allocate(p_company uuid, p_cn_id uuid, p_inv_id uuid, p_include_vat boolean, p_before_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before_id uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_changed boolean := false;
    v_rate integer;
    v_inv_ht bigint;
    v_inv_vat bigint;
    v_inv_ttc bigint;
    v_prev_ht bigint;
    v_prev_vat bigint;
    v_prev_ttc bigint;
    v_this_ht bigint;
    v_this_ttc bigint;
    v_init_sum bigint;
    v_target_vat bigint;
    v_diff bigint;
    v_step bigint;
    v_rem bigint;
    v_ids uuid[];
    v_prim bigint[];
    v_vats bigint[];
    v_old_ht bigint[];
    v_old_vat bigint[];
    v_old_ttc bigint[];
    v_n integer;
    v_k integer;
    v_new_ht bigint;
    v_new_ttc bigint;
  BEGIN
    -- 1569: a deposit's credit notes are priced on what is left of it (app.create_credit_note): not re-allocated.
    IF EXISTS (SELECT 1 FROM public.invoices d WHERE d.company_id = p_company AND d.id = p_inv_id AND d.is_deposit) THEN
      RETURN false;
    END IF;
    FOR v_rate IN
      SELECT DISTINCT l.vat_rate_bp
        FROM public.invoice_lines l
       WHERE l.company_id = p_company AND l.invoice_id = p_cn_id AND l.deducts_invoice_id IS NULL -- 1569
       ORDER BY l.vat_rate_bp
    LOOP
      SELECT coalesce(sum(l.ht_centimes), 0)::bigint,
             coalesce(sum(l.vat_centimes), 0)::bigint,
             coalesce(sum(l.ttc_centimes), 0)::bigint
        INTO v_inv_ht, v_inv_vat, v_inv_ttc
        FROM public.invoice_lines l
       WHERE l.company_id = p_company AND l.invoice_id = p_inv_id AND l.vat_rate_bp = v_rate AND l.deducts_invoice_id IS NULL; -- 1569

      SELECT coalesce(sum(l.ht_centimes), 0)::bigint,
             coalesce(sum(l.vat_centimes), 0)::bigint,
             coalesce(sum(l.ttc_centimes), 0)::bigint
        INTO v_prev_ht, v_prev_vat, v_prev_ttc
        FROM public.invoice_lines l
        JOIN public.invoices c ON c.company_id = l.company_id AND c.id = l.invoice_id
       WHERE l.company_id = p_company AND c.corrects_invoice_id = p_inv_id
         AND c.kind = 'credit_note' AND c.id <> p_cn_id AND l.vat_rate_bp = v_rate AND l.deducts_invoice_id IS NULL -- 1569
         AND (CASE WHEN p_before_at IS NULL
                   THEN c.status IN ('draft', 'posted')
                   ELSE c.status = 'posted'
                        OR (c.status = 'draft' AND (c.created_at, c.id) < (p_before_at, p_before_id))
              END);

      -- Load lines of this credit note for this rate, ordered by largest primary amount, ties by position.
      SELECT array_agg(x.id ORDER BY x.prim DESC, x.position ASC),
             array_agg(x.prim ORDER BY x.prim DESC, x.position ASC),
             array_agg(x.init_vat ORDER BY x.prim DESC, x.position ASC),
             array_agg(x.ht_centimes ORDER BY x.prim DESC, x.position ASC),
             array_agg(x.vat_centimes ORDER BY x.prim DESC, x.position ASC),
             array_agg(x.ttc_centimes ORDER BY x.prim DESC, x.position ASC),
             coalesce(sum(x.ht_centimes), 0)::bigint,
             coalesce(sum(x.ttc_centimes), 0)::bigint,
             coalesce(sum(x.init_vat), 0)::bigint
        INTO v_ids, v_prim, v_vats, v_old_ht, v_old_vat, v_old_ttc, v_this_ht, v_this_ttc, v_init_sum
        FROM (
          SELECT l.id, l.position, l.ht_centimes, l.vat_centimes, l.ttc_centimes,
                 CASE WHEN p_include_vat THEN l.ttc_centimes ELSE l.ht_centimes END AS prim,
                 CASE WHEN p_include_vat
                      THEN round(l.ttc_centimes::numeric * v_rate / (10000 + v_rate))::bigint
                      ELSE round(l.ht_centimes::numeric * v_rate / 10000)::bigint END AS init_vat
            FROM public.invoice_lines l
           WHERE l.company_id = p_company AND l.invoice_id = p_cn_id AND l.vat_rate_bp = v_rate AND l.deducts_invoice_id IS NULL -- 1569
        ) x;

      v_n := coalesce(cardinality(v_ids), 0);
      CONTINUE WHEN v_n = 0;

      IF p_include_vat THEN
        v_target_vat := round((v_prev_ttc + v_this_ttc)::numeric * v_rate / (10000 + v_rate))::bigint - v_prev_vat;
        v_target_vat := greatest(0::bigint, least(v_target_vat, v_inv_vat - v_prev_vat, v_this_ttc));
      ELSE
        v_target_vat := round((v_prev_ht + v_this_ht)::numeric * v_rate / 10000)::bigint - v_prev_vat;
        v_target_vat := greatest(0::bigint, least(v_target_vat, v_inv_vat - v_prev_vat));
      END IF;

      v_diff := v_target_vat - v_init_sum;
      IF v_diff <> 0 THEN
        v_step := CASE WHEN v_diff > 0 THEN 1 ELSE -1 END;
        v_rem := abs(v_diff);
        -- Single pass: move at most 1 centime per line; never silently drop unplaced centimes.
        FOR v_k IN 1 .. v_n LOOP
          EXIT WHEN v_rem = 0;
          IF v_step < 0 AND v_vats[v_k] <= 0 THEN
            CONTINUE;
          END IF;
          IF v_step > 0 AND p_include_vat AND v_prim[v_k] - v_vats[v_k] <= 0 THEN
            CONTINUE;
          END IF;
          v_vats[v_k] := v_vats[v_k] + v_step;
          v_rem := v_rem - 1;
        END LOOP;
        IF v_rem > 0 THEN
          RAISE EXCEPTION 'totals_mismatch';
        END IF;
      END IF;

      FOR v_k IN 1 .. v_n LOOP
        IF p_include_vat THEN
          v_new_ttc := v_prim[v_k];
          v_new_ht := v_new_ttc - v_vats[v_k];
        ELSE
          v_new_ht := v_prim[v_k];
          v_new_ttc := v_new_ht + v_vats[v_k];
        END IF;
        IF (v_new_ht, v_vats[v_k], v_new_ttc) IS DISTINCT FROM (v_old_ht[v_k], v_old_vat[v_k], v_old_ttc[v_k]) THEN
          UPDATE public.invoice_lines
             SET ht_centimes = v_new_ht, vat_centimes = v_vats[v_k], ttc_centimes = v_new_ttc
           WHERE company_id = p_company AND id = v_ids[v_k];
          v_changed := true;
        END IF;
      END LOOP;
    END LOOP;
    RETURN v_changed;
  END
  $function$;

-- Restated from 0737:164. 1569: deposit lines within what is left; deduction lines whole; net and per-rate ceilings.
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
    lf record; -- 1569
    v_lo bigint; -- 1569
    v_hi bigint; -- 1569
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
    -- 1569: a deposit, or an invoice with deduction lines: the orders of those deposits, locked (deposit lock).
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
      IF NOT i.is_deposit AND cr.qty + v_qty > il.qty THEN -- 1569: deposit lines: by money, below
        RAISE EXCEPTION 'over_credit';
      END IF;
      IF il.deducts_invoice_id IS NOT NULL THEN
        -- 1569: a deduction line is credited whole, at its own (negative) figures; posted, the deposit opens again.
        IF v_qty <> il.qty THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        v_ht := il.ht_centimes;
        v_vat := il.vat_centimes;
        v_ttc := il.ttc_centimes;
      ELSIF i.is_deposit THEN
        -- 1569: a deposit line is credited by money, within what is left of it (not credited, not deducted), never by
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
      IF il.deducts_invoice_id IS NULL AND (v_ht < 0 OR v_vat < 0 OR v_ttc < 0) THEN -- 1569: deduction lines are negative
        RAISE EXCEPTION 'over_credit';
      END IF;
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        sales_order_line_id, corrects_line_id, return_to, vat_exemption_note,
                                        list_price_centimes, discount_bp, deducts_invoice_id)
      VALUES (v_company, v_id, pos, il.item_id, il.description, il.unit_id, v_qty,
              CASE WHEN il.item_id IS NOT NULL THEN app.to_base_qty(il.item_id, il.unit_id, v_qty) END,
              il.unit_price_centimes, il.vat_rate_bp, v_ht, v_vat, v_ttc,
              il.sales_order_line_id, il.id, v_ret, il.vat_exemption_note,
              il.list_price_centimes, il.discount_bp, il.deducts_invoice_id); -- 0717, 1569
    END LOOP;
    IF i.vat_rounding = 'rate' THEN
      PERFORM app._credit_note_vat_allocate(v_company, v_id, i.id, i.prices_include_vat, NULL, NULL);
    END IF;
    -- 1569: on an invoice with deduction lines, the note stays >= 0 at every rate, and all its notes (draft and posted,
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

-- Restated from 0901:45. 1569: deposit lines are checked by money (what is left of them), not by quantity; on an
-- invoice with deduction lines the per-rate ceiling against the net applies in both rounding modes.
CREATE OR REPLACE FUNCTION app.post_credit_note(p_credit_note_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_company uuid;
    cn public.invoices%ROWTYPE;
    inv public.invoices%ROWTYPE;
    l public.invoice_lines%ROWTYPE;
    il public.invoice_lines%ROWTYPE;
    cr record;
    ol_ret record;
    v_posted_ret numeric;
    v_n integer;
    v_date date;
    v_seller jsonb;
    v_buyer jsonb;
    v_stock uuid;
    v_damaged uuid;
    v_loc uuid;
    v_year integer;
    v_number integer;
    v_tracks boolean;
    v_left numeric(14,3);
    v_take numeric(14,3);
    db record;
    v_ded boolean; -- 1569
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    SELECT * INTO cn FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_credit_note_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF cn.kind <> 'credit_note' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF cn.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._require_invoicing_live();
    SELECT count(*) INTO v_n FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF EXISTS (
         SELECT 1 FROM (SELECT sum(x.ht_centimes) AS ht, sum(x.vat_centimes) AS vat, sum(x.ttc_centimes) AS ttc
                          FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id) s
          WHERE (s.ht, s.vat, s.ttc) IS DISTINCT FROM (cn.ht_centimes::numeric, cn.vat_centimes::numeric, cn.ttc_centimes::numeric)) THEN
      RAISE EXCEPTION 'totals_mismatch';
    END IF;

    -- The corrected invoice, locked: credit notes on one invoice post one at a time.
    SELECT * INTO inv FROM public.invoices x WHERE x.company_id = v_company AND x.id = cn.corrects_invoice_id FOR UPDATE;
    -- 1569: a deposit, or an invoice with deduction lines: the orders of those deposits, locked (deposit lock; same
    -- order as app.create_credit_note: document rows, then order rows).
    v_ded := EXISTS (SELECT 1 FROM public.invoice_lines x
                      WHERE x.company_id = v_company AND x.invoice_id = inv.id AND x.deducts_invoice_id IS NOT NULL);
    IF inv.is_deposit OR v_ded THEN
      PERFORM app._lock_deposit_orders(ARRAY(
        SELECT d.sales_order_id FROM public.invoices d
         WHERE d.company_id = v_company AND d.is_deposit
           AND (d.id = inv.id OR d.id IN (SELECT x.deducts_invoice_id FROM public.invoice_lines x
                                           WHERE x.company_id = v_company AND x.invoice_id = inv.id))));
    END IF;
    IF inv.vat_rounding = 'rate' THEN
      -- 0737: per-line qty + primary amount (HT in HT mode, TTC in TTC mode).
      FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id ORDER BY x.position LOOP
        SELECT * INTO il FROM public.invoice_lines x WHERE x.id = l.corrects_line_id;
        SELECT * INTO cr FROM app._credited(il.id, ARRAY['posted']::app.invoice_status[]);
        IF (NOT inv.is_deposit AND cr.qty + l.qty > il.qty) -- 1569: deposit lines: by money, below
           OR (NOT inv.prices_include_vat AND cr.ht + l.ht_centimes > il.ht_centimes)
           OR (inv.prices_include_vat AND cr.ttc + l.ttc_centimes > il.ttc_centimes) THEN
          RAISE EXCEPTION 'over_credit';
        END IF;
      END LOOP;
      -- 0737: per-rate ceiling across all posted credit notes + this note against the invoice.
      IF EXISTS (
           SELECT 1
             FROM (SELECT x.vat_rate_bp, sum(x.ht_centimes)::bigint AS ht, sum(x.vat_centimes)::bigint AS vat,
                          sum(x.ttc_centimes)::bigint AS ttc
                     FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id
                    GROUP BY x.vat_rate_bp) c
             JOIN (SELECT x.vat_rate_bp, sum(x.ht_centimes)::bigint AS ht, sum(x.vat_centimes)::bigint AS vat,
                          sum(x.ttc_centimes)::bigint AS ttc
                     FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = inv.id
                    GROUP BY x.vat_rate_bp) iv ON iv.vat_rate_bp = c.vat_rate_bp
             LEFT JOIN (SELECT x.vat_rate_bp, sum(x.ht_centimes)::bigint AS ht, sum(x.vat_centimes)::bigint AS vat,
                               sum(x.ttc_centimes)::bigint AS ttc
                          FROM public.invoice_lines x
                          JOIN public.invoices p ON p.company_id = x.company_id AND p.id = x.invoice_id
                         WHERE x.company_id = v_company AND p.corrects_invoice_id = inv.id
                           AND p.kind = 'credit_note' AND p.status = 'posted'
                         GROUP BY x.vat_rate_bp) pr ON pr.vat_rate_bp = c.vat_rate_bp
            WHERE coalesce(pr.ht, 0) + c.ht > iv.ht
               OR coalesce(pr.vat, 0) + c.vat > iv.vat
               OR coalesce(pr.ttc, 0) + c.ttc > iv.ttc) THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
    ELSE
      FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id ORDER BY x.position LOOP
        SELECT * INTO il FROM public.invoice_lines x WHERE x.id = l.corrects_line_id;
        SELECT * INTO cr FROM app._credited(il.id, ARRAY['posted']::app.invoice_status[]);
        IF (NOT inv.is_deposit AND cr.qty + l.qty > il.qty) OR cr.ht -- 1569: deposit lines: by money, below
            + l.ht_centimes > il.ht_centimes OR cr.vat + l.vat_centimes > il.vat_centimes
           OR cr.ttc + l.ttc_centimes > il.ttc_centimes THEN
          RAISE EXCEPTION 'over_credit';
        END IF;
      END LOOP;
    END IF;

    -- 1569: a deposit: nothing of a line credited beyond what is left of it (this draft counted in). An invoice with
    -- deduction lines: this note >= 0 at every rate, and the posted notes + this one within the net at every rate (both
    -- rounding modes).
    IF inv.is_deposit AND EXISTS (
         SELECT 1 FROM public.invoice_lines x CROSS JOIN LATERAL app._deposit_line_left(v_company, x.id, NULL) lf
          WHERE x.company_id = v_company AND x.invoice_id = inv.id AND (lf.ht < 0 OR lf.vat < 0 OR lf.ttc < 0)) THEN
      RAISE EXCEPTION 'over_credit';
    END IF;
    IF v_ded AND (
         EXISTS (SELECT 1 FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id
                  GROUP BY x.vat_rate_bp
                 HAVING sum(x.ht_centimes) < 0 OR sum(x.vat_centimes) < 0 OR sum(x.ttc_centimes) < 0)
         OR app._credit_notes_over_rate(v_company, inv.id, cn.id, false)) THEN
      RAISE EXCEPTION 'over_credit';
    END IF;

    -- Lock order lines touched by stock-returning lines and enforce delivered ceiling at post time.
    PERFORM 1 FROM public.sales_order_lines ol
     WHERE ol.company_id = v_company
       AND ol.id IN (SELECT x.sales_order_line_id
                       FROM public.invoice_lines x
                      WHERE x.company_id = v_company AND x.invoice_id = cn.id
                        AND x.sales_order_line_id IS NOT NULL AND x.return_to IN ('stock', 'damaged'))
     ORDER BY ol.id FOR NO KEY UPDATE;
    FOR ol_ret IN
      SELECT x.sales_order_line_id AS ol_id, sum(coalesce(x.qty_base, x.qty)) AS q
        FROM public.invoice_lines x
       WHERE x.company_id = v_company AND x.invoice_id = cn.id
         AND x.sales_order_line_id IS NOT NULL AND x.return_to IN ('stock', 'damaged')
       GROUP BY x.sales_order_line_id
       ORDER BY x.sales_order_line_id
    LOOP
      SELECT coalesce(sum(coalesce(x.qty_base, x.qty)), 0) INTO v_posted_ret
        FROM public.invoice_lines x
        JOIN public.invoices i ON i.company_id = x.company_id AND i.id = x.invoice_id
       WHERE x.company_id = v_company AND x.sales_order_line_id = ol_ret.ol_id
         AND i.kind = 'credit_note' AND i.status = 'posted' AND x.return_to IN ('stock', 'damaged');
      IF app._order_line_returned(ol_ret.ol_id) + v_posted_ret + ol_ret.q
         > app._order_line_delivered(ol_ret.ol_id) THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
    END LOOP;

    v_date := coalesce(cn.invoice_date, app.today());
    IF v_date > app.today() OR v_date < inv.invoice_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    v_seller := app._seller_legal();
    v_buyer := app._buyer_legal(cn.customer_id);
    IF cardinality(app._missing_mentions('credit_note', v_seller, v_buyer, '{}'::jsonb)) > 0 THEN
      RAISE EXCEPTION 'missing_mentions';
    END IF;
    PERFORM app._require_legal_approved(cn.customer_id);

    IF EXISTS (SELECT 1 FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL) THEN
      SELECT x.id INTO v_stock FROM public.locations x WHERE x.company_id = v_company AND x.is_default;
      SELECT x.id INTO v_damaged FROM public.locations x WHERE x.company_id = v_company AND x.kind = 'damaged' AND x.active
       ORDER BY x.created_at LIMIT 1;
      IF EXISTS (SELECT 1 FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id
                    AND ((x.return_to = 'stock'
                          AND coalesce(app._credit_return_location(v_company, x.corrects_line_id, x.sales_order_line_id, x.item_id, x.return_batch_id),
                                       app._credit_return_location(v_company, x.corrects_line_id, x.sales_order_line_id, x.item_id, NULL),
                                       v_stock) IS NULL)
                         OR (x.return_to = 'damaged' AND v_damaged IS NULL))) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      -- 0666: a lot-tracked line goes back into its chosen lot (return_batch_id), else into the lots this
      -- invoice line delivered (what is left of them after earlier returns); nothing to cover it -> batch_required.
      IF EXISTS (SELECT 1 FROM public.invoice_lines x JOIN public.items it ON it.company_id = x.company_id AND it.id = x.item_id
                  WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL AND it.tracks_batches
                    AND x.return_batch_id IS NULL
                    AND coalesce((SELECT sum(d.qty_base) FROM app._credit_delivered_batches(x.corrects_line_id) d), 0) < x.qty_base) THEN
        RAISE EXCEPTION 'batch_required';
      END IF;
    END IF;

    PERFORM app._date_guard('sales_credit_note', v_date);
    v_year := extract(year FROM v_date)::integer;
    v_number := app.next_document_number(v_company, 'sales_credit_note', v_year);

    -- 0901: company row (share), then the item_costs row of every returned item in item_id order, before any
    -- stock write (the 0756 order of app._post_delivery_note / app.transfer_stock_batch_once).
    PERFORM app._lock_stock_items(v_company, ARRAY(
      SELECT x.item_id FROM public.invoice_lines x
       WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL));

    FOR l IN SELECT * FROM public.invoice_lines x
              WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL ORDER BY x.position LOOP
      v_loc := CASE l.return_to
        WHEN 'stock' THEN coalesce(
          app._credit_return_location(v_company, l.corrects_line_id, l.sales_order_line_id, l.item_id, l.return_batch_id),
          app._credit_return_location(v_company, l.corrects_line_id, l.sales_order_line_id, l.item_id, NULL),
          v_stock)
        ELSE v_damaged END;
      SELECT it.tracks_batches INTO v_tracks FROM public.items it WHERE it.company_id = v_company AND it.id = l.item_id;
      IF NOT v_tracks THEN
        PERFORM app._post_stock_movement(
          l.item_id, v_loc, NULL, 'customer_return', l.qty_base, NULL, 'invoice_line', l.id,
          CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE cn.project_id END, now(), 0);
      ELSIF l.return_batch_id IS NOT NULL THEN
        PERFORM app._post_stock_movement(
          l.item_id, v_loc, l.return_batch_id, 'customer_return', l.qty_base, NULL, 'invoice_line', l.id,
          CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE cn.project_id END, now(), 0);
      ELSE
        v_left := l.qty_base;
        FOR db IN SELECT * FROM app._credit_delivered_batches(l.corrects_line_id) d
                   ORDER BY d.expiry_date DESC NULLS FIRST, d.batch_number, d.batch_id LOOP
          EXIT WHEN v_left <= 0;
          v_take := least(v_left, db.qty_base);
          v_loc := CASE l.return_to
            WHEN 'stock' THEN coalesce(
              app._credit_return_location(v_company, l.corrects_line_id, l.sales_order_line_id, l.item_id, db.batch_id),
              app._credit_return_location(v_company, l.corrects_line_id, l.sales_order_line_id, l.item_id, NULL),
              v_stock)
            ELSE v_damaged END;
          PERFORM app._post_stock_movement(
            l.item_id, v_loc, db.batch_id, 'customer_return', v_take, NULL, 'invoice_line', l.id,
            CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE cn.project_id END, now(), 0);
          v_left := v_left - v_take;
        END LOOP;
        IF v_left > 0 THEN
          RAISE EXCEPTION 'batch_required';
        END IF;
      END IF;
    END LOOP;

    UPDATE public.invoices
       SET status = 'posted', number = v_number, year = v_year,
           display_number = app._company_display_number('credit_note', v_year, v_number), invoice_date = v_date,
           seller_legal = v_seller, buyer_legal = v_buyer, posted_by = app.current_user_id(), posted_at = now()
     WHERE id = cn.id;
    RETURN v_number;
  END
  $function$;

-- Restated from 0737:295. 1569: drafts on a deposit keep the amounts they were given (each within what was left).
CREATE OR REPLACE FUNCTION app.tg_credit_note_cancel_reprice()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    inv public.invoices%ROWTYPE;
    cn record;
    d record;
    il public.invoice_lines%ROWTYPE;
    prev record;
    a record;
    v_incl boolean;
    v_ht bigint;
    v_vat bigint;
    v_ttc bigint;
    v_touched uuid[] := '{}';
    v_cn_changed boolean;
  BEGIN
    SELECT * INTO inv FROM public.invoices x
     WHERE x.company_id = NEW.company_id AND x.id = NEW.corrects_invoice_id;
    IF inv.is_deposit THEN
      RETURN NULL; -- 1569: drafts on a deposit were priced within what was left; a cancelled one only frees more
    END IF;
    IF FOUND AND inv.vat_rounding = 'rate' THEN
      -- 0737: for a 'rate' invoice, cancelling a draft affects per-rate cumulative VAT on every
      -- remaining draft credit note of that invoice (even on different lines of the same rate).
      FOR cn IN
        SELECT i.id, i.created_at, i.ht_centimes, i.vat_centimes, i.ttc_centimes
          FROM public.invoices i
         WHERE i.company_id = NEW.company_id AND i.corrects_invoice_id = inv.id
           AND i.kind = 'credit_note' AND i.status = 'draft' AND i.id <> NEW.id
         ORDER BY i.created_at, i.id
      LOOP
        v_cn_changed := false;
        FOR d IN
          SELECT l.id, l.corrects_line_id, l.qty, l.ht_centimes, l.vat_centimes, l.ttc_centimes
            FROM public.invoice_lines l
           WHERE l.company_id = NEW.company_id AND l.invoice_id = cn.id AND l.corrects_line_id IS NOT NULL
           ORDER BY l.position
        LOOP
          SELECT * INTO il FROM public.invoice_lines x WHERE x.company_id = NEW.company_id AND x.id = d.corrects_line_id;
          SELECT coalesce(sum(l.qty), 0) AS qty, coalesce(sum(l.ht_centimes), 0)::bigint AS ht,
                 coalesce(sum(l.vat_centimes), 0)::bigint AS vat, coalesce(sum(l.ttc_centimes), 0)::bigint AS ttc
            INTO prev
            FROM public.invoice_lines l
            JOIN public.invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
           WHERE l.company_id = NEW.company_id AND l.corrects_line_id = d.corrects_line_id
             AND i.kind = 'credit_note' AND i.id <> cn.id
             AND (i.status = 'posted' OR (i.status = 'draft' AND (i.created_at, i.id) < (cn.created_at, cn.id)));
          IF prev.qty + d.qty = il.qty THEN
            IF inv.prices_include_vat THEN
              v_ttc := il.ttc_centimes - prev.ttc;
              v_vat := round(v_ttc::numeric * il.vat_rate_bp / (10000 + il.vat_rate_bp))::bigint;
              v_ht := v_ttc - v_vat;
            ELSE
              v_ht := il.ht_centimes - prev.ht;
              v_vat := round(v_ht::numeric * il.vat_rate_bp / 10000)::bigint;
              v_ttc := v_ht + v_vat;
            END IF;
          ELSE
            SELECT * INTO a FROM app._line_amounts(prev.qty + d.qty, il.unit_price_centimes, il.vat_rate_bp, inv.prices_include_vat,
                                                   il.list_price_centimes, il.discount_bp);
            IF inv.prices_include_vat THEN
              v_ttc := a.ttc - prev.ttc;
              v_vat := round(v_ttc::numeric * il.vat_rate_bp / (10000 + il.vat_rate_bp))::bigint;
              v_ht := v_ttc - v_vat;
            ELSE
              v_ht := a.ht - prev.ht;
              v_vat := round(v_ht::numeric * il.vat_rate_bp / 10000)::bigint;
              v_ttc := v_ht + v_vat;
            END IF;
          END IF;
          IF v_ht >= 0 AND v_vat >= 0 AND v_ttc >= 0
             AND ((NOT inv.prices_include_vat AND v_ht IS DISTINCT FROM d.ht_centimes)
                  OR (inv.prices_include_vat AND v_ttc IS DISTINCT FROM d.ttc_centimes)) THEN
            UPDATE public.invoice_lines SET ht_centimes = v_ht, vat_centimes = v_vat, ttc_centimes = v_ttc
             WHERE company_id = NEW.company_id AND id = d.id;
            v_cn_changed := true;
          END IF;
        END LOOP;
        IF app._credit_note_vat_allocate(NEW.company_id, cn.id, inv.id, inv.prices_include_vat, cn.created_at, cn.id) THEN
          v_cn_changed := true;
        END IF;
        IF v_cn_changed THEN
          v_touched := v_touched || cn.id;
        END IF;
      END LOOP;
      IF cardinality(v_touched) > 0 THEN
        UPDATE public.invoices x
           SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
          FROM (SELECT l.invoice_id, sum(l.ht_centimes)::bigint AS ht, sum(l.vat_centimes)::bigint AS vat, sum(l.ttc_centimes)::bigint AS ttc
                  FROM public.invoice_lines l
                 WHERE l.company_id = NEW.company_id AND l.invoice_id = ANY (v_touched)
                 GROUP BY l.invoice_id) s
         WHERE x.company_id = NEW.company_id AND x.id = s.invoice_id
           AND (x.ht_centimes, x.vat_centimes, x.ttc_centimes) IS DISTINCT FROM (s.ht, s.vat, s.ttc);
      END IF;
      RETURN NULL;
    END IF;

    -- Existing 0717 path for 'line' invoices (unchanged).
    FOR d IN
      SELECT l.id, l.invoice_id, l.corrects_line_id, l.qty, l.ht_centimes, l.vat_centimes, l.ttc_centimes, i.created_at
        FROM public.invoice_lines l
        JOIN public.invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
       WHERE l.company_id = NEW.company_id AND i.kind = 'credit_note' AND i.status = 'draft' AND i.id <> NEW.id
         AND l.corrects_line_id IN (SELECT x.corrects_line_id FROM public.invoice_lines x
                                     WHERE x.company_id = NEW.company_id AND x.invoice_id = NEW.id AND x.corrects_line_id IS NOT NULL)
       ORDER BY i.created_at, i.id, l.position
    LOOP
      SELECT * INTO il FROM public.invoice_lines x WHERE x.company_id = NEW.company_id AND x.id = d.corrects_line_id;
      SELECT x.prices_include_vat INTO v_incl FROM public.invoices x WHERE x.company_id = NEW.company_id AND x.id = il.invoice_id;
      -- What create_credit_note counted for this draft, without the cancelled ones (values already re-priced above).
      SELECT coalesce(sum(l.qty), 0) AS qty, coalesce(sum(l.ht_centimes), 0)::bigint AS ht,
             coalesce(sum(l.vat_centimes), 0)::bigint AS vat, coalesce(sum(l.ttc_centimes), 0)::bigint AS ttc
        INTO prev
        FROM public.invoice_lines l
        JOIN public.invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
       WHERE l.company_id = NEW.company_id AND l.corrects_line_id = d.corrects_line_id
         AND i.kind = 'credit_note' AND i.status IN ('draft', 'posted')
         AND (i.created_at, i.id) < (d.created_at, d.invoice_id);
      IF prev.qty + d.qty = il.qty THEN
        v_ht := il.ht_centimes - prev.ht;
        v_vat := il.vat_centimes - prev.vat;
        v_ttc := il.ttc_centimes - prev.ttc;
      ELSE
        -- 0717: with the corrected line's own list price / discount (NULL = the old rule).
        SELECT * INTO a FROM app._line_amounts(prev.qty + d.qty, il.unit_price_centimes, il.vat_rate_bp, v_incl,
                                               il.list_price_centimes, il.discount_bp);
        v_ht := a.ht - prev.ht;
        v_vat := a.vat - prev.vat;
        v_ttc := a.ttc - prev.ttc;
      END IF;
      -- Never below zero (cannot happen: the amounts grow with the quantity); then the draft is kept as it was.
      IF v_ht >= 0 AND v_vat >= 0 AND v_ttc >= 0
         AND (v_ht, v_vat, v_ttc) IS DISTINCT FROM (d.ht_centimes, d.vat_centimes, d.ttc_centimes) THEN
        UPDATE public.invoice_lines SET ht_centimes = v_ht, vat_centimes = v_vat, ttc_centimes = v_ttc
         WHERE company_id = NEW.company_id AND id = d.id;
        v_touched := v_touched || d.invoice_id;
      END IF;
    END LOOP;
    IF cardinality(v_touched) > 0 THEN
      UPDATE public.invoices x
         SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
        FROM (SELECT l.invoice_id, sum(l.ht_centimes)::bigint AS ht, sum(l.vat_centimes)::bigint AS vat, sum(l.ttc_centimes)::bigint AS ttc
                FROM public.invoice_lines l
               WHERE l.company_id = NEW.company_id AND l.invoice_id = ANY (v_touched)
               GROUP BY l.invoice_id) s
       WHERE x.company_id = NEW.company_id AND x.id = s.invoice_id;
    END IF;
    RETURN NULL;
  END
  $function$;

-- ---------------------------------------------------------------------------------------------
-- 6. Orders and credit exposure (restated)
-- ---------------------------------------------------------------------------------------------

-- Restated from 0029:1136. 1569: a posted deposit fully covered by posted credit notes (and those notes) no longer
-- links the order; every other live invoice or credit note still does (a fully credited ordinary invoice included).
CREATE OR REPLACE FUNCTION app._sales_order_linked(p_order_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
    SELECT EXISTS (SELECT 1 FROM public.delivery_notes d
                    WHERE d.company_id = app.current_company_id() AND d.sales_order_id = p_order_id AND d.status = 'posted')
        OR EXISTS (SELECT 1 FROM public.invoices i
                    WHERE i.company_id = app.current_company_id() AND i.sales_order_id = p_order_id
                      AND i.status IN ('draft', 'posted')
                      AND NOT EXISTS (SELECT 1 FROM public.invoices dep -- 1569
                                       WHERE dep.company_id = i.company_id AND dep.id = coalesce(i.corrects_invoice_id, i.id)
                                         AND dep.is_deposit AND dep.status = 'posted'
                                         AND dep.ttc_centimes <= (SELECT coalesce(sum(k.ttc_centimes), 0) FROM public.invoices k
                                                                   WHERE k.company_id = dep.company_id AND k.corrects_invoice_id = dep.id
                                                                     AND k.kind = 'credit_note' AND k.status = 'posted')))
  $function$;

-- Restated from 0169:29. 1569: per order, posted deposits not yet taken by a posted invoice come off the order's open
-- amount, then its delivered-not-invoiced amount (they are already in the receivable).
CREATE OR REPLACE FUNCTION app._credit_rows(p_customers uuid[], p_exclude_order uuid)
 RETURNS TABLE(customer_id uuid, credit_limit_centimes bigint, max_overdue_days integer, warn_pct integer, invoices_open_centimes bigint, pending_instruments_centimes bigint, on_account_centimes bigint, receivable_centimes bigint, delivered_not_invoiced_centimes bigint, open_orders_centimes bigint, exposure_centimes bigint, oldest_overdue_days integer, bounced_count integer, bounced_centimes bigint, bounced_unsettled boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
    WITH co AS (SELECT app.current_company_id() AS id, app.today() AS d),
    cu AS MATERIALIZED (
      SELECT c.id, c.credit_limit_centimes, c.max_overdue_days FROM public.customers c, co
       WHERE c.company_id = co.id AND c.id = ANY (p_customers)
    ),
    -- Posted invoices / openings of these customers with their open amount today (0074 / 0076).
    docs AS MATERIALIZED (
      SELECT r.document_id, r.partner_id, r.open_centimes, (SELECT co.d FROM co) - r.due_date AS late
        FROM app._document_open_rows('in',
               ARRAY(SELECT i.id FROM public.invoices i, co
                      WHERE i.company_id = co.id AND i.customer_id IN (SELECT cu.id FROM cu)
                        AND i.kind IN ('invoice', 'opening') AND i.status = 'posted'),
               (SELECT co.d FROM co)) r
    ),
    inv AS (
      SELECT docs.partner_id AS cid, sum(greatest(docs.open_centimes, 0)) AS open_amt,
             sum(greatest(-docs.open_centimes, 0)) AS credit_amt,
             max(docs.late) FILTER (WHERE docs.open_centimes > 0 AND docs.late > 0) AS oldest
        FROM docs GROUP BY docs.partner_id
    ),
    pay AS MATERIALIZED (
      SELECT p.id, p.customer_id AS cid, p.amount_centimes, p.status FROM public.payments p, co
       WHERE p.company_id = co.id AND p.direction = 'in' AND p.customer_id IN (SELECT cu.id FROM cu) AND p.paid_on <= co.d
    ),
    -- Live allocations of those payments on the documents above (as app._aging).
    al AS (
      SELECT a.payment_id, sum(a.amount_centimes) AS amt FROM public.payment_allocations a, co
       WHERE a.company_id = co.id AND a.released_at IS NULL AND a.payment_id IN (SELECT pay.id FROM pay)
         AND a.invoice_id IN (SELECT docs.document_id FROM docs)
       GROUP BY a.payment_id
    ),
    -- A bounced instrument and whether it is settled: an invoice it was ever allocated to is still open.
    bo AS (
      SELECT pay.id, pay.cid,
             EXISTS (SELECT 1 FROM public.payment_allocations a WHERE a.company_id = (SELECT co.id FROM co) AND a.payment_id = pay.id) AS was_allocated,
             EXISTS (SELECT 1 FROM public.payment_allocations a JOIN docs ON docs.document_id = a.invoice_id
                      WHERE a.company_id = (SELECT co.id FROM co) AND a.payment_id = pay.id AND docs.open_centimes > 0) AS invoice_open
        FROM pay WHERE pay.status = 'bounced'
    ),
    bt AS (
      SELECT bo.cid, bool_or(bo.invoice_open) AS any_open, bool_or(NOT bo.was_allocated) AS any_free
        FROM bo GROUP BY bo.cid
    ),
    pt AS (
      SELECT pay.cid,
             coalesce(sum(pay.amount_centimes) FILTER (WHERE pay.status IN ('recorded', 'deposited')), 0) AS pending,
             coalesce(sum(pay.amount_centimes - coalesce(al.amt, 0)) FILTER (WHERE pay.status NOT IN ('bounced', 'cancelled')), 0) AS unalloc,
             count(*) FILTER (WHERE pay.status = 'bounced') AS bounced_n,
             coalesce(sum(pay.amount_centimes) FILTER (WHERE pay.status = 'bounced'), 0) AS bounced_amt
        FROM pay LEFT JOIN al ON al.payment_id = pay.id
       GROUP BY pay.cid
    ),
    ol AS MATERIALIZED (
      SELECT o.customer_id AS cid, o.id AS oid /* 1569 */, o.status = 'closed' AS closed, l.id, l.item_id, coalesce(l.qty_base, l.qty) AS ordered, l.ttc_centimes
        FROM public.sales_orders o CROSS JOIN co
        JOIN public.sales_order_lines l ON l.company_id = o.company_id AND l.sales_order_id = o.id
       WHERE o.company_id = co.id AND o.customer_id IN (SELECT cu.id FROM cu) AND o.status <> 'cancelled'
         AND o.id IS DISTINCT FROM p_exclude_order
    ),
    dl AS (
      SELECT x.sales_order_line_id AS id, sum(x.qty_base) AS q FROM public.delivery_note_lines x CROSS JOIN co
        JOIN public.delivery_notes d ON d.company_id = x.company_id AND d.id = x.delivery_note_id
       WHERE x.company_id = co.id AND x.sales_order_line_id IN (SELECT ol.id FROM ol) AND d.status = 'posted'
       GROUP BY x.sales_order_line_id
    ),
    -- 0169: posted bons de retour per order line (the rt of app.order_line_invoicing, 0168).
    rt AS (
      SELECT x.sales_order_line_id AS id, sum(rl.qty_base) AS q FROM public.delivery_return_lines rl CROSS JOIN co
        JOIN public.delivery_returns r ON r.company_id = rl.company_id AND r.id = rl.delivery_return_id
        JOIN public.delivery_note_lines x ON x.company_id = rl.company_id AND x.id = rl.delivery_note_line_id
       WHERE rl.company_id = co.id AND x.sales_order_line_id IN (SELECT ol.id FROM ol) AND r.status = 'posted'
       GROUP BY x.sales_order_line_id
    ),
    il AS (
      SELECT x.sales_order_line_id AS id, sum(coalesce(x.qty_base, x.qty)) AS q FROM public.invoice_lines x CROSS JOIN co
        JOIN public.invoices i ON i.company_id = x.company_id AND i.id = x.invoice_id
       WHERE x.company_id = co.id AND x.sales_order_line_id IN (SELECT ol.id FROM ol) AND i.kind = 'invoice' AND i.status = 'posted'
       GROUP BY x.sales_order_line_id
    ),
    lq AS (
      SELECT ol.cid, ol.oid /* 1569 */, ol.ordered, ol.ttc_centimes,
             CASE WHEN ol.item_id IS NULL THEN 0
                  ELSE greatest(coalesce(dl.q, 0) - coalesce(rt.q, 0) - coalesce(il.q, 0), 0) END AS dni_q,
             CASE WHEN ol.item_id IS NULL THEN greatest(ol.ordered - coalesce(il.q, 0), 0)
                  WHEN ol.closed THEN 0
                  ELSE greatest(ol.ordered - coalesce(rt.q, 0)
                                - greatest(coalesce(dl.q, 0) - coalesce(rt.q, 0), coalesce(il.q, 0)), 0) END AS open_q
        FROM ol LEFT JOIN dl ON dl.id = ol.id LEFT JOIN rt ON rt.id = ol.id LEFT JOIN il ON il.id = ol.id
    ),
    -- 1569: per order first, then the order's posted deposits not yet taken by a posted invoice come off its open
    -- amount, then its delivered-not-invoiced amount (they are already in the receivable above).
    oa_o AS (
      SELECT lq.cid, lq.oid, sum(round(lq.ttc_centimes::numeric * least(lq.dni_q, lq.ordered) / lq.ordered)) AS dni,
             sum(round(lq.ttc_centimes::numeric * least(lq.open_q, lq.ordered) / lq.ordered)) AS oo
        FROM lq GROUP BY lq.cid, lq.oid
    ),
    dep_rows AS (
      SELECT d.id, d.sales_order_id AS oid FROM public.invoices d CROSS JOIN co
       WHERE d.company_id = co.id AND d.is_deposit AND d.status = 'posted' AND d.sales_order_id IN (SELECT oa_o.oid FROM oa_o)
    ),
    dep AS (
      SELECT z.oid, greatest(sum(z.t), 0) AS left_ttc
        FROM (SELECT r.oid, k.ttc_centimes AS t FROM dep_rows r JOIN public.invoices k ON k.id = r.id
              UNION ALL
              SELECT r.oid, -k.ttc_centimes FROM dep_rows r CROSS JOIN co
                JOIN public.invoices k ON k.company_id = co.id AND k.corrects_invoice_id = r.id
               WHERE k.kind = 'credit_note' AND k.status = 'posted'
              UNION ALL
              SELECT r.oid, CASE WHEN k.kind = 'credit_note' THEN -x.ttc_centimes ELSE x.ttc_centimes END
                FROM dep_rows r CROSS JOIN co
                JOIN public.invoice_lines x ON x.company_id = co.id AND x.deducts_invoice_id = r.id
                JOIN public.invoices k ON k.company_id = x.company_id AND k.id = x.invoice_id
               WHERE k.status = 'posted') z
       GROUP BY z.oid
    ),
    oa AS (
      SELECT o.cid,
             sum(o.dni - least(greatest(coalesce(dep.left_ttc, 0) - o.oo, 0), o.dni)) AS dni,
             sum(o.oo - least(coalesce(dep.left_ttc, 0), o.oo)) AS oo
        FROM oa_o o LEFT JOIN dep ON dep.oid = o.oid
       GROUP BY o.cid
    ),
    f AS (
      SELECT cu.id, cu.credit_limit_centimes, cu.max_overdue_days,
             coalesce(inv.open_amt, 0)::bigint AS open_amt, coalesce(pt.pending, 0)::bigint AS pending,
             (coalesce(pt.unalloc, 0) + coalesce(inv.credit_amt, 0))::bigint AS on_account,
             coalesce(oa.dni, 0)::bigint AS dni, coalesce(oa.oo, 0)::bigint AS oo, inv.oldest::integer AS oldest,
             coalesce(pt.bounced_n, 0)::integer AS bounced_n, coalesce(pt.bounced_amt, 0)::bigint AS bounced_amt,
             coalesce(bt.any_open, false) AS bounced_open, coalesce(bt.any_free, false) AS bounced_free
        FROM cu LEFT JOIN inv ON inv.cid = cu.id LEFT JOIN pt ON pt.cid = cu.id LEFT JOIN oa ON oa.cid = cu.id
        LEFT JOIN bt ON bt.cid = cu.id
    )
    SELECT f.id, f.credit_limit_centimes, f.max_overdue_days,
           (SELECT c.credit_warn_pct FROM public.companies c, co WHERE c.id = co.id),
           f.open_amt, f.pending, f.on_account, (f.open_amt + f.pending - f.on_account)::bigint, f.dni, f.oo,
           (f.open_amt + f.pending - f.on_account + f.dni + f.oo)::bigint,
           f.oldest, f.bounced_n, f.bounced_amt,
           f.bounced_open OR (f.bounced_free AND f.open_amt + f.pending - f.on_account > 0)
      FROM f
  $function$;

-- ---------------------------------------------------------------------------------------------
-- 7. Ledger (restated)
-- ---------------------------------------------------------------------------------------------

-- Restated from 0315:135. 1569: deposit lines, lines of a credit note on a deposit and deduction lines go to customer
-- advances (4421) with the customer; a negative amount goes on the other side.
CREATE OR REPLACE FUNCTION app._ledger_lines_invoice(p_invoice_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    i            public.invoices;
    v_cust       uuid;
    v_open       uuid;
    v_swap       boolean;
    v_dr         text;
    v_cr         text;
    v_reason     text;
    v_lines      jsonb := '[]'::jsonb;
    v_src        jsonb := '[]'::jsonb;
    v_vatmap     jsonb := '{}'::jsonb;
    l            record;
    h            record;
    p            record;
    v_nature     text;
    v_key        text;
    v_acc        uuid;
    v_proj       uuid;
    v_hacc       uuid;
    v_label      text;
    v_orig_entry uuid;
    v_orig_rec   boolean := false;
    v_orig_acc   uuid;
    v_cands      jsonb;
    v_dep        boolean; -- 1569
    v_adv        uuid; -- 1569
  BEGIN
    SELECT * INTO i FROM public.invoices x WHERE x.id = p_invoice_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_cust := (app._ledger_rule(i.company_id, 'customers')).account_id;

    IF i.kind = 'opening' THEN
      v_open := (app._ledger_rule(i.company_id, 'opening_balance')).account_id;
      RETURN jsonb_build_object(
        'journal', 'AN', 'date', i.invoice_date, 'doc_date', i.invoice_date, 'origin', 'opening', 'late', 'refuse',
        'label', 'Solde client d''ouverture',
        'lines', jsonb_build_array(
          jsonb_build_object('account_id', v_cust, 'debit', i.ttc_centimes, 'customer_id', i.customer_id, 'label', 'Solde d''ouverture'),
          jsonb_build_object('account_id', v_open, 'credit', i.ttc_centimes, 'label', 'Solde d''ouverture')));
    END IF;

    v_swap := i.kind = 'credit_note';
    v_dr := CASE WHEN v_swap THEN 'credit' ELSE 'debit' END;   -- side of the customer line
    v_cr := CASE WHEN v_swap THEN 'debit' ELSE 'credit' END;   -- side of revenue and VAT lines
    v_reason := 'return';
    IF v_swap THEN
      SELECT o.credit_note_reason INTO v_reason FROM public.ledger_document_options o
       WHERE o.company_id = i.company_id AND o.target_type = 'invoice' AND o.target_id = i.id;
      v_reason := coalesce(v_reason, 'return');
    END IF;
    v_label := CASE WHEN v_swap THEN 'Avoir' ELSE 'Facture' END
               || CASE WHEN i.number IS NOT NULL THEN ' ' || i.year::text || '/' || i.number::text ELSE '' END;

    -- 1569: a deposit, a credit note on a deposit, or deduction lines: customer advances (4421).
    v_dep := i.is_deposit OR (i.kind = 'credit_note' AND EXISTS (SELECT 1 FROM public.invoices d
                                                                  WHERE d.id = i.corrects_invoice_id AND d.is_deposit));
    IF v_dep OR EXISTS (SELECT 1 FROM public.invoice_lines x WHERE x.invoice_id = i.id AND x.deducts_invoice_id IS NOT NULL) THEN
      v_adv := (app._ledger_rule(i.company_id, 'customer_advances')).account_id;
    END IF;

    -- Linked sales return (not a commercial discount): the original invoice's posted entry and its recorded lines.
    IF v_swap AND v_reason <> 'discount' AND i.corrects_invoice_id IS NOT NULL THEN
      SELECT e.id INTO v_orig_entry
        FROM public.ledger_entries e
       WHERE e.company_id = i.company_id AND e.origin = 'auto'
         AND e.source_type = 'invoice' AND e.source_id = i.corrects_invoice_id AND e.source_event = 'post'
       ORDER BY e.created_at, e.id LIMIT 1;
      IF v_orig_entry IS NOT NULL THEN
        v_orig_rec := EXISTS (SELECT 1 FROM public.ledger_source_line_postings r
                               WHERE r.company_id = i.company_id AND r.source_type = 'invoice' AND r.source_id = i.corrects_invoice_id);
        -- The customer account the original debited.
        SELECT ll.account_id INTO v_orig_acc
          FROM public.ledger_lines ll
         WHERE ll.company_id = i.company_id AND ll.entry_id = v_orig_entry AND ll.customer_id IS NOT NULL AND ll.debit_centimes > 0
         ORDER BY ll.line_no LIMIT 1;
        IF v_orig_acc IS NOT NULL THEN
          v_cust := v_orig_acc;
        END IF;
      END IF;
    END IF;

    v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_cust, v_dr, i.ttc_centimes, 'customer_id', i.customer_id, 'label', v_label));

    FOR l IN SELECT x.id, x.position, x.item_id, x.description, x.vat_rate_bp, x.ht_centimes, x.vat_centimes, x.corrects_line_id,
                    x.deducts_invoice_id -- 1569
               FROM public.invoice_lines x WHERE x.invoice_id = i.id ORDER BY x.position LOOP
      v_acc := NULL;
      v_proj := i.project_id;
      v_cands := NULL;

      -- 1569: HT on customer advances with the customer; a negative amount (deduction line) on the other side.
      IF v_dep OR l.deducts_invoice_id IS NOT NULL THEN
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_adv,
                     CASE WHEN l.ht_centimes >= 0 THEN v_cr ELSE v_dr END, abs(l.ht_centimes),
                     'customer_id', i.customer_id, 'label', v_label));
        IF i.kind = 'invoice' AND l.deducts_invoice_id IS NULL THEN
          v_src := v_src || jsonb_build_array(jsonb_build_object(
            'line_id', l.id, 'position', l.position, 'item_id', l.item_id, 'description', l.description, 'vat_rate_bp', l.vat_rate_bp,
            'account_id', v_adv, 'project_id', NULL, 'amount', l.ht_centimes, 'vat', l.vat_centimes));
        END IF;
        CONTINUE;
      END IF;

      IF v_orig_entry IS NOT NULL AND l.corrects_line_id IS NOT NULL THEN
        IF v_orig_rec THEN
          -- The returned line's own original posting.
          SELECT jsonb_agg(jsonb_build_object('account_id', r.account_id, 'project_id', r.project_id, 'w', 1)) INTO v_cands
            FROM public.ledger_source_line_postings r
           WHERE r.company_id = i.company_id AND r.source_type = 'invoice' AND r.source_line_id = l.corrects_line_id;
        END IF;
        IF v_cands IS NULL THEN
          -- Posted before 0315: the original entry's revenue lines at the returned line's rate, in proportion.
          SELECT jsonb_agg(jsonb_build_object('account_id', ll.account_id, 'project_id', ll.project_id,
                                              'w', ll.credit_centimes - ll.debit_centimes) ORDER BY ll.line_no) INTO v_cands
            FROM public.ledger_lines ll
            JOIN public.invoice_lines ol ON ol.company_id = i.company_id AND ol.id = l.corrects_line_id
           WHERE ll.company_id = i.company_id AND ll.entry_id = v_orig_entry AND ll.customer_id IS NULL
             AND ll.vat_base_centimes IS NULL AND ll.vat_rate_bp = ol.vat_rate_bp AND ll.credit_centimes > ll.debit_centimes;
        END IF;
      END IF;

      IF v_cands IS NOT NULL THEN
        FOR p IN SELECT * FROM jsonb_to_recordset(app._ledger_return_pieces(v_cands, l.ht_centimes, 0))
                              AS y (account_id uuid, project_id uuid, ht bigint) LOOP
          v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', p.account_id, v_cr, p.ht, 'project_id', p.project_id,
                                                                      'vat_rate_bp', l.vat_rate_bp, 'label', v_label));
        END LOOP;
        CONTINUE;
      END IF;

      v_nature := NULL;
      IF l.item_id IS NOT NULL THEN
        v_nature := (app._item_nature(l.item_id)).nature;
      END IF;
      IF v_swap AND v_reason = 'discount' THEN
        v_key := CASE WHEN l.item_id IS NOT NULL AND v_nature <> 'finished' THEN 'sales_discount_goods' ELSE 'sales_discount_other' END;
      ELSIF l.item_id IS NULL THEN
        v_key := 'sales_no_item';
      ELSIF v_nature = 'finished' THEN
        v_key := 'sales_finished';
      ELSE
        v_key := 'sales_goods';
      END IF;
      v_acc := (CASE WHEN l.item_id IS NULL OR v_key LIKE 'sales\_discount%' THEN app._ledger_rule(i.company_id, v_key, NULL, NULL, l.vat_rate_bp)
                     ELSE app._ledger_rule(i.company_id, v_key, 'item', l.item_id, l.vat_rate_bp) END).account_id;

      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_acc, v_cr, l.ht_centimes, 'project_id', v_proj,
                                                                  'vat_rate_bp', l.vat_rate_bp, 'label', v_label));
      IF i.kind = 'invoice' THEN
        v_src := v_src || jsonb_build_array(jsonb_build_object(
          'line_id', l.id, 'position', l.position, 'item_id', l.item_id, 'description', l.description, 'vat_rate_bp', l.vat_rate_bp,
          'account_id', v_acc, 'project_id', v_proj, 'amount', l.ht_centimes, 'vat', l.vat_centimes));
      END IF;
    END LOOP;

    FOR l IN SELECT x.vat_rate_bp, sum(x.ht_centimes)::bigint AS base, sum(x.vat_centimes)::bigint AS vat
               FROM public.invoice_lines x WHERE x.invoice_id = i.id GROUP BY x.vat_rate_bp HAVING sum(x.vat_centimes) > 0 ORDER BY x.vat_rate_bp LOOP
      v_acc := NULL;
      IF v_orig_entry IS NOT NULL THEN
        -- The VAT account the original used at this rate: its recorded lines, else its VAT line at the rate.
        SELECT r.vat_account_id INTO v_acc
          FROM public.ledger_source_line_postings r
         WHERE r.company_id = i.company_id AND r.source_type = 'invoice' AND r.source_id = i.corrects_invoice_id
           AND r.vat_rate_bp = l.vat_rate_bp AND r.vat_account_id IS NOT NULL
         ORDER BY r.position LIMIT 1;
        IF v_acc IS NULL THEN
          SELECT ll.account_id INTO v_acc
            FROM public.ledger_lines ll
           WHERE ll.company_id = i.company_id AND ll.entry_id = v_orig_entry
             AND ll.vat_base_centimes IS NOT NULL AND ll.vat_rate_bp = l.vat_rate_bp
           ORDER BY ll.line_no LIMIT 1;
        END IF;
      END IF;
      IF v_acc IS NULL THEN
        v_acc := (app._ledger_rule(i.company_id, 'vat_collected', NULL, NULL, l.vat_rate_bp)).account_id;
      END IF;
      v_vatmap := v_vatmap || jsonb_build_object(l.vat_rate_bp::text, v_acc);
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_acc, v_cr, l.vat, 'vat_rate_bp', l.vat_rate_bp,
                                                                  'vat_base', l.base, 'label', 'TVA facturée'));
    END LOOP;

    IF i.kind = 'invoice' THEN
      FOR h IN SELECT x.kind, x.amount_centimes FROM public.invoice_holdbacks x
                WHERE x.invoice_id = i.id AND x.kind IN ('retenue_garantie', 'penalite', 'autre') ORDER BY x.kind LOOP
        v_hacc := (app._ledger_rule(i.company_id,
                                    CASE h.kind WHEN 'retenue_garantie' THEN 'customer_holdbacks' WHEN 'penalite' THEN 'contract_penalties' ELSE 'holdback_other' END)).account_id;
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object('account_id', v_hacc, 'debit', greatest(h.amount_centimes, 0), 'credit', greatest(-h.amount_centimes, 0),
                             'customer_id', CASE WHEN h.kind = 'retenue_garantie' THEN i.customer_id END, 'label', v_label),
          jsonb_build_object('account_id', v_cust, 'credit', greatest(h.amount_centimes, 0), 'debit', greatest(-h.amount_centimes, 0),
                             'customer_id', i.customer_id, 'label', v_label));
      END LOOP;
      -- Each line's VAT account (lines with VAT only).
      SELECT coalesce(jsonb_agg(CASE WHEN (s ->> 'vat')::bigint > 0
                                     THEN s || jsonb_build_object('vat_account_id', v_vatmap -> (s ->> 'vat_rate_bp'))
                                     ELSE s || jsonb_build_object('vat', 0) END ORDER BY o), '[]'::jsonb)
        INTO v_src FROM jsonb_array_elements(v_src) WITH ORDINALITY AS t(s, o);
    END IF;

    RETURN jsonb_build_object('journal', 'VT', 'date', i.invoice_date, 'doc_date', i.invoice_date, 'origin', 'auto', 'late', 'refuse',
                              'label', v_label, 'lines', v_lines, 'source_lines', v_src);
  END
  $function$;

-- Restated from the installed body (0313:53 + 1485). 1569: advance lines out of the receivables and sales HT document
-- sides.
CREATE OR REPLACE FUNCTION app._ledger_checks_sales(p_as_of date DEFAULT NULL::date)
 RETURNS TABLE(code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_zero    uuid[] := app._ledger_zeroing_ids(app.current_company_id(), p_as_of);
    v_set     public.ledger_settings;
    v_start   date;
    v_exp     bigint;
    v_act     bigint;
    v_manual  bigint;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR NOT v_set.live THEN
      RETURN;
    END IF;
    v_start := coalesce(v_set.books_start, date '0001-01-01');

    -- Receivables: every customer partner account together (3421, 3423, 3425, 4421 ...).
    SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
      FROM public.ledger_lines l
      JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'customer'
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)));
    SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_manual
      FROM public.ledger_lines l
      JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin = 'manual'
      JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'customer'
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of);
    SELECT
      coalesce((SELECT sum(CASE WHEN i.kind = 'credit_note' THEN -i.ttc_centimes ELSE i.ttc_centimes END)
                  FROM public.invoices i
                 WHERE i.company_id = v_company AND i.status = 'posted' AND (p_as_of IS NULL OR i.invoice_date <= p_as_of)), 0)
      - coalesce((SELECT sum(h.amount_centimes)
                    FROM public.invoice_holdbacks h
                    JOIN public.invoices i ON i.company_id = h.company_id AND i.id = h.invoice_id
                   WHERE h.company_id = v_company AND h.kind IN ('penalite', 'autre') AND i.status = 'posted' AND i.kind = 'invoice'
                     AND (p_as_of IS NULL OR i.invoice_date <= p_as_of)), 0)
      -- 1569: deposit HT sits on customer advances (4421, a customer account), off the document side.
      - coalesce((SELECT sum(CASE WHEN i.kind = 'credit_note' THEN -av.ht ELSE av.ht END)
                    FROM app._advance_line_ht(v_company) av
                    JOIN public.invoices i ON i.company_id = v_company AND i.id = av.invoice_id
                   WHERE p_as_of IS NULL OR i.invoice_date <= p_as_of), 0)
      -- Customer payments that have LEFT the customer accounts on p_as_of: status on that day = the last history row with
      -- on_day <= p_as_of (highest seq; no row = not counted). Counted when cleared, deposited, or recorded and not an LCN.
      -- Not counted: bounced, cancelled, and an LCN still recorded (it sits on 3425, a customer account, already in "actual";
      -- it has its own `notes` row). A cheque bounced next month therefore does not change an earlier month.
      - coalesce((SELECT sum(p.amount_centimes)
                    FROM public.payments p
                    JOIN LATERAL (SELECT h.status FROM public.payment_status_history h
                                   WHERE h.company_id = p.company_id AND h.payment_id = p.id AND (p_as_of IS NULL OR h.on_day <= p_as_of)
                                   ORDER BY h.seq DESC LIMIT 1) st ON true
                   WHERE p.company_id = v_company AND p.direction = 'in'
                     AND (st.status::text IN ('cleared', 'deposited', 'endorsed') OR (st.status::text = 'recorded' AND p.method::text <> 'lcn'))), 0)
      -- VAT withheld at source: minus those withheld on or before p_as_of, plus back those cancelled on or before it
      -- (the mirror entry is dated cancelled_on).
      - coalesce((SELECT sum(w.amount_centimes) FROM public.ledger_vat_withholdings w
                   WHERE w.company_id = v_company AND (p_as_of IS NULL OR w.withheld_on <= p_as_of)), 0)
      + coalesce((SELECT sum(w.amount_centimes) FROM public.ledger_vat_withholdings w
                   WHERE w.company_id = v_company AND w.cancelled_on IS NOT NULL AND (p_as_of IS NULL OR w.cancelled_on <= p_as_of)), 0)
      + v_manual
      INTO v_exp;
    RETURN QUERY SELECT 'receivables'::text, 'Clients : écritures = factures, avoirs, règlements'::text, v_exp, v_act, v_act - v_exp, true;

    -- Sales HT per month (class 7 lines of invoice entries) and collected VAT per month and rate (VAT lines carry a base).
    RETURN QUERY
      WITH docs AS (
        SELECT to_char(i.invoice_date, 'YYYY-MM') AS m,
               sum(CASE WHEN i.kind = 'credit_note' THEN -1 ELSE 1 END * (i.ht_centimes - coalesce(av.ht, 0)))::bigint AS v -- 1569
          FROM public.invoices i
          LEFT JOIN app._advance_line_ht(v_company) av ON av.invoice_id = i.id -- 1569
         WHERE i.company_id = v_company AND i.status = 'posted' AND i.kind IN ('invoice', 'credit_note')
           AND i.invoice_date >= v_start AND (p_as_of IS NULL OR i.invoice_date <= p_as_of)
         GROUP BY 1),
      booked AS (
        SELECT to_char(l.entry_date, 'YYYY-MM') AS m, sum(l.credit_centimes - l.debit_centimes)::bigint AS v
          FROM public.ledger_lines l
          JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin = 'auto' AND e.source_type = 'invoice'
          JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.code LIKE '7%'
         WHERE l.company_id = v_company AND l.entry_date >= v_start AND (p_as_of IS NULL OR l.entry_date <= p_as_of)
         GROUP BY 1)
      SELECT ('sales_ht:' || coalesce(d.m, b.m))::text, ('Ventes HT ' || coalesce(d.m, b.m))::text,
             coalesce(d.v, 0)::bigint, coalesce(b.v, 0)::bigint, (coalesce(b.v, 0) - coalesce(d.v, 0))::bigint, true
        FROM docs d FULL JOIN booked b ON b.m = d.m
       ORDER BY 1;
    RETURN QUERY
      WITH docs AS (
        SELECT to_char(i.invoice_date, 'YYYY-MM') AS m, x.vat_rate_bp AS r,
               sum(CASE WHEN i.kind = 'credit_note' THEN -x.vat_centimes ELSE x.vat_centimes END)::bigint AS v
          FROM public.invoices i
          JOIN public.invoice_lines x ON x.company_id = i.company_id AND x.invoice_id = i.id
         WHERE i.company_id = v_company AND i.status = 'posted' AND i.kind IN ('invoice', 'credit_note')
           AND i.invoice_date >= v_start AND (p_as_of IS NULL OR i.invoice_date <= p_as_of)
         GROUP BY 1, 2
        HAVING sum(x.vat_centimes) > 0),
      booked AS (
        SELECT to_char(l.entry_date, 'YYYY-MM') AS m, l.vat_rate_bp AS r, sum(l.credit_centimes - l.debit_centimes)::bigint AS v
          FROM public.ledger_lines l
          JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin = 'auto' AND e.source_type = 'invoice'
         WHERE l.company_id = v_company AND l.vat_base_centimes IS NOT NULL AND l.entry_date >= v_start
           AND (p_as_of IS NULL OR l.entry_date <= p_as_of)
         GROUP BY 1, 2)
      SELECT ('vat_collected:' || coalesce(d.m, b.m) || ':' || coalesce(d.r, b.r)::text)::text,
             ('TVA facturée ' || coalesce(d.m, b.m) || ' taux ' || coalesce(d.r, b.r)::text)::text,
             coalesce(d.v, 0)::bigint, coalesce(b.v, 0)::bigint, (coalesce(b.v, 0) - coalesce(d.v, 0))::bigint, true
        FROM docs d FULL JOIN booked b ON b.m = d.m AND b.r = d.r
       ORDER BY 1;
  END
  $function$;

-- Restated from the installed body (0329:685 + 1485). 1569: advance lines out of the per-customer document side.
CREATE OR REPLACE FUNCTION app.ledger_checks_by_partner(p_kind text, p_as_of date DEFAULT NULL::date)
 RETURNS TABLE(partner_id uuid, partner_name text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_zero    uuid[] := app._ledger_zeroing_ids(app.current_company_id(), p_as_of);
  BEGIN
    PERFORM app.require_permission('ledger.view');
    IF p_kind IS NULL OR p_kind NOT IN ('customer', 'supplier') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_kind = 'customer' THEN
      RETURN QUERY
        WITH docs AS (
          SELECT i.customer_id AS pid, sum(CASE WHEN i.kind = 'credit_note' THEN -i.ttc_centimes ELSE i.ttc_centimes END)::bigint AS v
            FROM public.invoices i
           WHERE i.company_id = v_company AND i.status = 'posted' AND (p_as_of IS NULL OR i.invoice_date <= p_as_of)
           GROUP BY 1
          UNION ALL
          -- 1569: deposit HT on customer advances, off the document side.
          SELECT i.customer_id, -sum(CASE WHEN i.kind = 'credit_note' THEN -av.ht ELSE av.ht END)::bigint
            FROM app._advance_line_ht(v_company) av
            JOIN public.invoices i ON i.company_id = v_company AND i.id = av.invoice_id
           WHERE p_as_of IS NULL OR i.invoice_date <= p_as_of
           GROUP BY 1
          UNION ALL
          SELECT i.customer_id, -sum(h.amount_centimes)::bigint
            FROM public.invoice_holdbacks h
            JOIN public.invoices i ON i.company_id = h.company_id AND i.id = h.invoice_id
           WHERE h.company_id = v_company AND h.kind IN ('penalite', 'autre') AND i.status = 'posted' AND i.kind = 'invoice'
             AND (p_as_of IS NULL OR i.invoice_date <= p_as_of)
           GROUP BY 1
          UNION ALL
          SELECT p.customer_id, -sum(p.amount_centimes)::bigint
            FROM public.payments p
            JOIN LATERAL (SELECT hh.status FROM public.payment_status_history hh
                           WHERE hh.company_id = p.company_id AND hh.payment_id = p.id AND (p_as_of IS NULL OR hh.on_day <= p_as_of)
                           ORDER BY hh.seq DESC LIMIT 1) st ON true
           WHERE p.company_id = v_company AND p.direction = 'in'
             AND (st.status::text IN ('cleared', 'deposited', 'endorsed') OR (st.status::text = 'recorded' AND p.method::text <> 'lcn'))
           GROUP BY 1
          UNION ALL
          SELECT i.customer_id, -sum(w.amount_centimes)::bigint
            FROM public.ledger_vat_withholdings w
            JOIN public.invoices i ON i.company_id = w.company_id AND i.id = w.invoice_id
           WHERE w.company_id = v_company AND (p_as_of IS NULL OR w.withheld_on <= p_as_of)
           GROUP BY 1
          UNION ALL
          SELECT i.customer_id, sum(w.amount_centimes)::bigint
            FROM public.ledger_vat_withholdings w
            JOIN public.invoices i ON i.company_id = w.company_id AND i.id = w.invoice_id
           WHERE w.company_id = v_company AND w.cancelled_on IS NOT NULL AND (p_as_of IS NULL OR w.cancelled_on <= p_as_of)
           GROUP BY 1
          UNION ALL
          SELECT l.customer_id, sum(l.debit_centimes - l.credit_centimes)::bigint
            FROM public.ledger_lines l
            JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin = 'manual'
            JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'customer'
           WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of)
           GROUP BY 1
        ), exp AS (
          SELECT d.pid, sum(d.v)::bigint AS v FROM docs d GROUP BY d.pid
        ), act AS (
          SELECT l.customer_id AS pid, sum(l.debit_centimes - l.credit_centimes)::bigint AS v
            FROM public.ledger_lines l
            JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'customer'
           WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)))
           GROUP BY 1
        )
        SELECT coalesce(e.pid, a.pid), c.name, coalesce(e.v, 0)::bigint, coalesce(a.v, 0)::bigint, (coalesce(a.v, 0) - coalesce(e.v, 0))::bigint
          FROM exp e
          FULL JOIN act a ON a.pid = e.pid
          LEFT JOIN public.customers c ON c.company_id = v_company AND c.id = coalesce(e.pid, a.pid)
         WHERE coalesce(e.v, 0) <> 0 OR coalesce(a.v, 0) <> 0
         ORDER BY abs(coalesce(a.v, 0) - coalesce(e.v, 0)) DESC, c.name;
    ELSE
      RETURN QUERY
        WITH docs AS (
          SELECT f.supplier AS pid,-f.amount AS v FROM app._cgi_supplier_ras(v_company,p_as_of) f
          UNION ALL
          SELECT s.supplier_id AS pid, sum(CASE WHEN s.kind = 'credit_note' THEN -s.total_centimes ELSE s.total_centimes END)::bigint AS v
            FROM public.supplier_invoices s
           WHERE s.company_id = v_company AND s.status = 'confirmed' AND (p_as_of IS NULL OR s.invoice_date <= p_as_of)
           GROUP BY 1
          UNION ALL
          SELECT p.supplier_id, -sum(p.amount_centimes)::bigint
            FROM public.payments p
            JOIN LATERAL (SELECT hh.status FROM public.payment_status_history hh
                           WHERE hh.company_id = p.company_id AND hh.payment_id = p.id AND (p_as_of IS NULL OR hh.on_day <= p_as_of)
                           ORDER BY hh.seq DESC LIMIT 1) st ON true
           WHERE p.company_id = v_company AND p.direction = 'out'
             AND (st.status::text IN ('cleared', 'endorsed') OR (p.method::text = 'cheque' AND st.status::text IN ('recorded', 'deposited')))
           GROUP BY 1
          UNION ALL
          SELECT l.supplier_id, sum(l.credit_centimes - l.debit_centimes)::bigint
            FROM public.ledger_lines l
            JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin IN ('manual', 'accrual')
            JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'supplier'
           WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of)
           GROUP BY 1
        ), exp AS (
          SELECT d.pid, sum(d.v)::bigint AS v FROM docs d GROUP BY d.pid
        ), act AS (
          SELECT l.supplier_id AS pid, sum(l.credit_centimes - l.debit_centimes)::bigint AS v
            FROM public.ledger_lines l
            JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'supplier'
           WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)))
           GROUP BY 1
        )
        SELECT coalesce(e.pid, a.pid), c.name, coalesce(e.v, 0)::bigint, coalesce(a.v, 0)::bigint, (coalesce(a.v, 0) - coalesce(e.v, 0))::bigint
          FROM exp e
          FULL JOIN act a ON a.pid = e.pid
          LEFT JOIN public.suppliers c ON c.company_id = v_company AND c.id = coalesce(e.pid, a.pid)
         WHERE coalesce(e.v, 0) <> 0 OR coalesce(a.v, 0) <> 0
         ORDER BY abs(coalesce(a.v, 0) - coalesce(e.v, 0)) DESC, c.name;
    END IF;
  END
  $function$;

-- ---------------------------------------------------------------------------------------------
-- 8. CGI payment evidence (restated)
-- ---------------------------------------------------------------------------------------------

-- Restated from 0328:320. 1569: an invoice with deduction lines is weighted per rate on its net (a negative weight is
-- refused by app._cgi_apportion).
CREATE OR REPLACE FUNCTION app._cgi_document_lines(p_company uuid, p_direction text, p_doc uuid, p_total bigint, p_tax bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'app', 'public'
AS $function$
DECLARE lines jsonb;
BEGIN
  IF p_direction='out' THEN
    SELECT jsonb_agg(jsonb_build_object('id',l.id,'gross',l.line_total_centimes,'vat',coalesce(l.vat_centimes,0),'rate_bp',l.vat_rate_bp,
      'assets',coalesce(ac.code LIKE '2%',false),'excluded',NOT g.deductible) ORDER BY l.position)
      INTO lines FROM public.supplier_invoice_lines l
      LEFT JOIN LATERAL app._ledger_bill_line_rule(l.id) g ON true
      LEFT JOIN public.ledger_accounts ac ON (ac.company_id,ac.id)=(l.company_id,g.acc_id)
      WHERE l.company_id=p_company AND l.supplier_invoice_id=p_doc;
  ELSIF EXISTS (SELECT 1 FROM public.invoice_lines d
                 WHERE d.company_id=p_company AND d.invoice_id=p_doc AND d.deducts_invoice_id IS NOT NULL) THEN
    -- 1569: deposit deductions net per rate: one entry per rate (net TTC and VAT, both >= 0), under the id of the
    -- rate's first ordinary line (app._cgi_credit_lines maps credit lines onto the same id).
    SELECT jsonb_agg(jsonb_build_object('id',r.id,'gross',r.gross,'vat',r.vat,'rate_bp',r.rate) ORDER BY r.pos)
      INTO lines
      FROM (SELECT l.vat_rate_bp AS rate,sum(l.ttc_centimes)::bigint AS gross,sum(l.vat_centimes)::bigint AS vat,
                   (array_agg(l.id ORDER BY l.position) FILTER (WHERE l.deducts_invoice_id IS NULL))[1] AS id,
                   min(l.position) FILTER (WHERE l.deducts_invoice_id IS NULL) AS pos
              FROM public.invoice_lines l WHERE l.company_id=p_company AND l.invoice_id=p_doc
             GROUP BY l.vat_rate_bp) r;
  ELSE
    SELECT jsonb_agg(jsonb_build_object('id',l.id,'gross',l.ttc_centimes,'vat',l.vat_centimes,'rate_bp',l.vat_rate_bp) ORDER BY l.position)
      INTO lines FROM public.invoice_lines l WHERE l.company_id=p_company AND l.invoice_id=p_doc;
  END IF;
  IF NOT EXISTS (SELECT FROM jsonb_array_elements(lines) l WHERE l->>'gross' IS NOT NULL) THEN
    RETURN jsonb_build_array(jsonb_build_object('id',p_doc,'gross',p_total,'vat',p_tax,'rate_bp',NULL));
  END IF;
  RETURN lines;
END $function$;

-- Restated from 0328:343. 1569: credit lines of such an invoice count on their rate's entry.
CREATE OR REPLACE FUNCTION app._cgi_credit_lines(p_company uuid, p_direction text, p_doc uuid, p_lines jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'app', 'public'
AS $function$
DECLARE result jsonb;
BEGIN
 IF NOT EXISTS (SELECT 1 FROM public.invoices c WHERE p_direction='in' AND c.company_id=p_company AND c.corrects_invoice_id=p_doc
     AND c.kind='credit_note' AND c.status='posted')
    AND NOT EXISTS (SELECT 1 FROM public.supplier_invoices c WHERE p_direction='out' AND c.company_id=p_company
     AND c.corrects_id=p_doc AND c.kind='credit_note' AND c.status='confirmed')
    AND NOT EXISTS (SELECT 1 FROM public.payment_allocations a WHERE a.company_id=p_company AND a.released_at IS NOT NULL AND
     ((p_direction='in' AND a.invoice_id=p_doc) OR (p_direction='out' AND a.supplier_invoice_id=p_doc))) THEN RETURN NULL; END IF;
 WITH original AS (SELECT l AS body,(l->>'id')::uuid AS id,n::int FROM jsonb_array_elements(p_lines) WITH ORDINALITY x(l,n)),
 credits AS (
   -- 1569: on an invoice with deduction lines, a credit line counts on its rate's entry (app._cgi_document_lines).
   SELECT CASE WHEN EXISTS (SELECT 1 FROM public.invoice_lines d
                             WHERE d.company_id=p_company AND d.invoice_id=p_doc AND d.deducts_invoice_id IS NOT NULL)
               THEN (SELECT (array_agg(o.id ORDER BY o.position))[1] FROM public.invoice_lines o
                      WHERE o.company_id=p_company AND o.invoice_id=p_doc AND o.vat_rate_bp=l.vat_rate_bp AND o.deducts_invoice_id IS NULL)
               ELSE l.corrects_line_id END AS id,l.ttc_centimes AS gross,l.vat_centimes AS vat
   FROM public.invoices c JOIN public.invoice_lines l ON (l.company_id,l.invoice_id)=(c.company_id,c.id)
   WHERE p_direction='in' AND c.company_id=p_company AND c.corrects_invoice_id=p_doc AND c.kind='credit_note' AND c.status='posted'
   UNION ALL
   SELECT coalesce(l.original_line_id,matched.id),l.line_total_centimes,coalesce(l.vat_centimes,0)
   FROM public.supplier_invoices c JOIN public.supplier_invoice_lines l ON (l.company_id,l.supplier_invoice_id)=(c.company_id,c.id)
   LEFT JOIN LATERAL (
      SELECT (array_agg(o.id))[1] AS id FROM public.supplier_invoice_lines o
      WHERE o.company_id=p_company AND o.supplier_invoice_id=p_doc AND o.vat_rate_bp IS NOT DISTINCT FROM l.vat_rate_bp
      AND o.item_id IS NOT DISTINCT FROM l.item_id HAVING count(*)=1
   ) matched ON l.original_line_id IS NULL
   WHERE p_direction='out' AND c.company_id=p_company AND c.corrects_id=p_doc AND c.kind='credit_note' AND c.status='confirmed'
 ), revised AS (
   SELECT o.n,o.body,(o.body->>'gross')::bigint-coalesce(sum(c.gross),0) AS gross,(o.body->>'vat')::bigint-coalesce(sum(c.vat),0) AS vat
   FROM original o LEFT JOIN credits c ON c.id=o.id GROUP BY o.n,o.body
 )
 SELECT CASE WHEN EXISTS(SELECT FROM credits WHERE id IS NULL) THEN NULL ELSE
   jsonb_agg(body||jsonb_build_object('vat',vat,'gross',gross) ORDER BY n) END INTO result FROM revised;
 IF result IS NULL THEN RAISE EXCEPTION 'supplier_return_link_required'; END IF;
 RETURN result;
END $function$;

-- ---------------------------------------------------------------------------------------------
-- 9. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._invoice_orders(uuid) OWNER TO app_owner;
ALTER FUNCTION app._lock_deposit_orders(uuid[]) OWNER TO app_owner;
ALTER FUNCTION app._deposit_line_left(uuid, uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._bp_text(integer) OWNER TO app_owner;
ALTER FUNCTION app._invoice_deposit_plan(uuid) OWNER TO app_owner;
ALTER FUNCTION app._invoice_deposits_match(uuid) OWNER TO app_owner;
ALTER FUNCTION app._invoice_apply_deposits(uuid) OWNER TO app_owner;
ALTER FUNCTION app._advance_line_ht(uuid) OWNER TO app_owner;
ALTER FUNCTION app._credit_notes_over_rate(uuid, uuid, uuid, boolean) OWNER TO app_owner;
ALTER FUNCTION app._order_deposit_room(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._order_deposit_room_rates(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._create_deposit_invoice(uuid, text, integer, bigint, date) OWNER TO app_owner;
ALTER FUNCTION app.create_deposit_invoice_once(uuid, uuid, text, integer, bigint, date) OWNER TO app_owner;
ALTER FUNCTION app.order_deposit_totals(uuid) OWNER TO app_owner;

REVOKE ALL ON FUNCTION app._invoice_orders(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._lock_deposit_orders(uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._deposit_line_left(uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._bp_text(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._invoice_deposit_plan(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._invoice_deposits_match(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._invoice_apply_deposits(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._advance_line_ht(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._credit_notes_over_rate(uuid, uuid, uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._order_deposit_room(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._order_deposit_room_rates(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._create_deposit_invoice(uuid, text, integer, bigint, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.create_deposit_invoice_once(uuid, uuid, text, integer, bigint, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.order_deposit_totals(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_deposit_invoice_once(uuid, uuid, text, integer, bigint, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.order_deposit_totals(uuid) TO app_user;

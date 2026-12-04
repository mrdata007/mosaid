-- W4-7a (B2, MONEY - Fable review): Loi 69-21 effective supplier payment date = effective bank debit date.
--
-- Convention on origin/main:
--   bank_statement_lines has a single bank date column `booked_on` (0268_bank_statements.sql:42), which
--   is also stored on issued_instrument_bank_links.effective_debit_date (1180) and passed to
--   app.set_payment_status(..., 'cleared', l.booked_on) (0270 / 1165).
--
-- Loi 69-21 payment date rules in app.late_supplier_bills(p_as_of, p_from):
--   - Cash / bank transfer: effective date = payments.paid_on (cleared immediately at recording).
--   - Credit note: effective date = supplier_invoices.invoice_date (unchanged).
--   - Supplier cheque / LCN:
--       1. If actively linked to a bank statement line (via issued_instrument_bank_links or bank_matches)
--          and cleared on/before p_as_of with effective_debit_date <= p_as_of -> effective_debit_date
--          (bank_statement_lines.booked_on).
--       2. Else if cleared manually (no bank statement link) on/before p_as_of -> cleared status date
--          (payment_status_history.on_day).
--       3. Else (recorded / deposited — still uncashed as of p_as_of, or bounced/cancelled) -> NOT yet
--          effectively paid for Loi 69-21: remains open for delay counting (settled_on = NULL,
--          days_to_pay = p_as_of - invoice_date).
--   - Operational bill open balance (app._document_open_rows, bills.get, payables_aging) is UNCHANGED
--     so a bill covered by a handed-over cheque still blocks double payment.
--   - Preserves 1050 (#188) rel/held CTEs so a released+reallocated payment never leaks onto an earlier date.
--
-- Restated functions (APPLIED LAST sources):
--   * app.late_supplier_bills(date, date) <- 1050_vat_reallocation_release_date.sql:586

CREATE FUNCTION app._payment_loi_69_21_date(p_company uuid, p_payment_id uuid, p_as_of date) RETURNS date
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    p           public.payments;
    v_status    app.payment_status;
    v_status_on date;
    v_bank_day  date;
  BEGIN
    SELECT * INTO p FROM public.payments x WHERE x.company_id = p_company AND x.id = p_payment_id;
    IF NOT FOUND OR p.paid_on > p_as_of THEN
      RETURN NULL;
    END IF;

    SELECT y.status, y.on_day INTO v_status, v_status_on
      FROM public.payment_status_history y
     WHERE y.company_id = p_company AND y.payment_id = p_payment_id AND y.on_day <= p_as_of
     ORDER BY y.on_day DESC, y.seq DESC LIMIT 1;
    IF v_status IS NULL OR v_status IN ('bounced', 'cancelled') THEN
      RETURN NULL;
    END IF;

    IF p.method NOT IN ('cheque', 'lcn') THEN
      RETURN p.paid_on;
    END IF;

    -- Cheque / LCN: authoritative effective debit date from active issued_instrument_bank_links,
    -- falling back to active non-bounce bank_matches on a bank statement line.
    SELECT bl.effective_debit_date INTO v_bank_day
      FROM public.issued_instruments ii
      JOIN public.issued_instrument_bank_links bl
        ON bl.company_id = ii.company_id AND bl.issued_instrument_id = ii.id AND bl.unlinked_at IS NULL
     WHERE ii.company_id = p_company AND ii.payment_id = p_payment_id
     LIMIT 1;

    IF v_bank_day IS NULL THEN
      SELECT max(sl.booked_on) INTO v_bank_day
        FROM public.bank_matches m
        JOIN public.bank_statement_lines sl ON sl.company_id = m.company_id AND sl.id = m.line_id
       WHERE m.company_id = p_company AND m.payment_id = p_payment_id
         AND m.undone_at IS NULL AND m.action <> 'bounce';
    END IF;

    IF v_bank_day IS NOT NULL THEN
      IF v_bank_day <= p_as_of AND (v_status = 'cleared' OR p.status = 'cleared') THEN
        RETURN v_bank_day;
      END IF;
      RETURN NULL;
    END IF;

    -- No bank statement link: cleared manually -> cleared status day; uncashed (recorded/deposited) -> NULL.
    IF v_status = 'cleared' THEN
      RETURN v_status_on;
    END IF;
    RETURN NULL;
  END
  $$;

-- Restated from 1050_vat_reallocation_release_date.sql:586 (applies Loi 69-21 effective bank debit date
-- for cheques & LCNs while preserving 1050 rel/held reallocation guards and transfer/cash/credit-note behavior).
CREATE OR REPLACE FUNCTION app.late_supplier_bills(p_as_of date, p_from date DEFAULT NULL)
  RETURNS TABLE (bill_id uuid, kind text, supplier_id uuid, supplier_name text, supplier_ref text, year integer, number integer,
                 invoice_date date, due_date date, total_centimes bigint, open_centimes bigint, settled_on date,
                 days_to_pay integer, band text, first_days integer, second_days integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_first integer;
    v_second integer;
  BEGIN
    PERFORM app.require_permission('supplier_payments.view');
    IF p_as_of IS NULL OR (p_from IS NOT NULL AND p_from > p_as_of) THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT c.late_bill_days_first, c.late_bill_days_second INTO v_first, v_second FROM public.companies c WHERE c.id = v_company;
    RETURN QUERY
      WITH docs AS MATERIALIZED (
        SELECT s.id, s.kind::text AS kind, s.supplier_id, s.supplier_ref, s.year, s.number,
               s.invoice_date, s.due_date, s.total_centimes
          FROM public.supplier_invoices s
         WHERE s.company_id = v_company AND s.kind IN ('invoice', 'opening') AND s.status = 'confirmed'
           AND s.invoice_date <= p_as_of
           AND (p_from IS NULL OR s.invoice_date >= p_from)
      ),
      credits AS (
        SELECT cn.corrects_id AS doc, sum(cn.total_centimes)::bigint AS amt, max(cn.invoice_date) AS max_day
          FROM public.supplier_invoices cn
         WHERE cn.company_id = v_company AND cn.kind = 'credit_note' AND cn.status = 'confirmed'
           AND cn.corrects_id IS NOT NULL AND cn.invoice_date <= p_as_of
         GROUP BY cn.corrects_id
      ),
      -- 1050 (#188): mirror 0906 rel/held so settled_on never takes the payment date of a held allocation.
      rel AS MATERIALIZED (
        SELECT b.company_id, b.id, b.payment_id, b.supplier_invoice_id AS doc, b.released_at
          FROM public.payment_allocations b
          JOIN public.payments q ON q.company_id = b.company_id AND q.id = b.payment_id
          JOIN public.supplier_invoices si ON si.company_id = b.company_id AND si.id = b.supplier_invoice_id
         WHERE b.company_id = v_company AND b.direction = 'out' AND b.released_on > p_as_of
           AND q.paid_on <= p_as_of AND si.invoice_date <= p_as_of
      ),
      held AS MATERIALIZED (
        SELECT a.id FROM rel r JOIN public.payment_allocations a ON a.company_id = r.company_id AND a.payment_id = r.payment_id
         WHERE a.id <> r.id AND a.created_at >= r.released_at
        UNION
        SELECT a.id FROM rel r JOIN public.payment_allocations a ON a.company_id = r.company_id AND a.supplier_invoice_id = r.doc
         WHERE a.id <> r.id AND a.created_at >= r.released_at
      ),
      eff_allocs AS (
        SELECT a.supplier_invoice_id AS doc,
               coalesce((a.fiscal_evidence ->> 'gross')::bigint, a.amount_centimes) AS gross_centimes,
               app._payment_loi_69_21_date(v_company, a.payment_id, p_as_of) AS eff_day
          FROM public.payment_allocations a
          JOIN docs d ON d.id = a.supplier_invoice_id
         WHERE a.company_id = v_company AND a.direction = 'out'
           AND (a.released_at IS NULL OR a.released_on > p_as_of)
           AND a.id NOT IN (SELECT h.id FROM held h)
      ),
      eff_paid AS (
        SELECT ea.doc,
               coalesce(sum(ea.gross_centimes), 0)::bigint AS paid_centimes,
               max(ea.eff_day) AS max_pay_day
          FROM eff_allocs ea
         WHERE ea.eff_day IS NOT NULL
         GROUP BY ea.doc
      ),
      b AS (
        SELECT d.id, d.kind, d.supplier_id, d.supplier_ref, d.year, d.number, d.invoice_date, d.due_date,
               d.total_centimes,
               (d.total_centimes - coalesce(cr.amt, 0) - coalesce(ep.paid_centimes, 0))::bigint AS eff_open_centimes,
               CASE WHEN (d.total_centimes - coalesce(cr.amt, 0) - coalesce(ep.paid_centimes, 0)) <= 0
                    THEN coalesce(greatest(ep.max_pay_day, cr.max_day), d.invoice_date)
               END AS settled_on
          FROM docs d
          LEFT JOIN credits cr ON cr.doc = d.id
          LEFT JOIN eff_paid ep ON ep.doc = d.id
      )
      SELECT b.id, b.kind, b.supplier_id, sp.name, b.supplier_ref, b.year, b.number, b.invoice_date, b.due_date,
             b.total_centimes, greatest(b.eff_open_centimes, 0)::bigint, b.settled_on,
             (coalesce(b.settled_on, p_as_of) - b.invoice_date)::integer,
             CASE WHEN coalesce(b.settled_on, p_as_of) - b.invoice_date > v_second THEN 'over_second' ELSE 'over_first' END,
             v_first, v_second
        FROM b
        JOIN public.suppliers sp ON sp.company_id = v_company AND sp.id = b.supplier_id
       WHERE coalesce(b.settled_on, p_as_of) - b.invoice_date > v_first
       ORDER BY coalesce(b.settled_on, p_as_of) - b.invoice_date DESC, b.invoice_date, b.id;
  END
  $$;

ALTER FUNCTION app._payment_loi_69_21_date(uuid, uuid, date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payment_loi_69_21_date(uuid, uuid, date) FROM PUBLIC, app_user;

ALTER FUNCTION app.late_supplier_bills(date, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.late_supplier_bills(date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.late_supplier_bills(date, date) TO app_user;

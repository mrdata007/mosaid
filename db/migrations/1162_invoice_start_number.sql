-- 1162 (Gate 2, MONEY - Fable review): set a company's starting invoice or credit note number for a year
-- so Mosaid's first official invoice continues seamlessly from a prior system (e.g. Odoo) with no gap.
--
-- Convention: p_next_number is the exact number the NEXT posted invoice/credit note of (company, p_kind, p_year)
-- will receive. Example: Odoo's last 2026 invoice was FA-2026-0412 -> call with p_year = 2026, p_next_number = 413
-- -> document_counters.last_number is set to 412 -> invoices.next_number previews FA-2026-0413 and the first posted
-- 2026 invoice gets number 413 (FA-2026-0413), the second gets 414 (FA-2026-0414).
-- Setting p_next_number = 1 before any numbered invoice exists removes any pre-seeded counter row (since
-- document_counters has CHECK (last_number >= 1)), restoring the default start at 1.
--
-- Security and CGI gap-free invariants:
--   - Owner only (app.is_owner() in plpgsql -> forbidden_role); API op requires step-up PIN.
--   - p_kind must be 'invoice' or 'credit_note' ('opening' / NULL -> invalid_event); p_year 2000..2100;
--     p_next_number 1..999999999 (prevents integer overflow on increment).
--   - Lock order matches app.post_invoice / app.post_credit_note: document_date_guards (FOR SHARE) then
--     document_counters (FOR UPDATE), serializing against concurrent postings in the same series.
--   - Refused (already_decided) as soon as ANY numbered invoice/credit note (number IS NOT NULL) exists for
--     (company_id, p_kind, p_year). Imported opening items (kind = 'opening', number IS NULL) and draft /
--     cancelled drafts (number IS NULL) never block setting the start number.
--   - Audited automatically by the existing audit_row trigger on public.document_counters (0010_audit.sql).
--
-- New function only; no existing function or table is modified.
CREATE FUNCTION app.set_invoice_start_number(
  p_year integer,
  p_next_number integer,
  p_kind app.receivable_kind DEFAULT 'invoice'
) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_doc text;
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    v_company := app.current_company_id();
    IF p_kind IS NULL OR p_kind NOT IN ('invoice', 'credit_note')
       OR p_year IS NULL OR p_year < 2000 OR p_year > 2100
       OR p_next_number IS NULL OR p_next_number < 1 OR p_next_number > 999999999 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    v_doc := CASE WHEN p_kind = 'invoice' THEN 'sales_invoice' ELSE 'sales_credit_note' END;

    -- Lock order matches app.post_invoice / app.post_credit_note (date guard -> counter).
    PERFORM 1 FROM public.document_date_guards g
     WHERE g.company_id = v_company AND g.doc_type = v_doc
     FOR SHARE;
    PERFORM 1 FROM public.document_counters dc
     WHERE dc.company_id = v_company AND dc.doc_type = v_doc AND dc.year = p_year
     FOR UPDATE;

    -- Once any numbered document of this kind and year has been posted, the series is locked forever.
    IF EXISTS (
      SELECT 1
        FROM public.invoices i
       WHERE i.company_id = v_company
         AND i.kind = p_kind
         AND i.year = p_year
         AND i.number IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'already_decided';
    END IF;

    IF p_next_number = 1 THEN
      DELETE FROM public.document_counters dc
       WHERE dc.company_id = v_company AND dc.doc_type = v_doc AND dc.year = p_year;
    ELSE
      INSERT INTO public.document_counters (company_id, doc_type, year, last_number)
      VALUES (v_company, v_doc, p_year, p_next_number - 1)
      ON CONFLICT (company_id, doc_type, year)
      DO UPDATE SET last_number = excluded.last_number;
    END IF;

    RETURN app._company_display_number(p_kind, p_year, p_next_number);
  END
  $$;

ALTER FUNCTION app.set_invoice_start_number(integer, integer, app.receivable_kind) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.set_invoice_start_number(integer, integer, app.receivable_kind) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_invoice_start_number(integer, integer, app.receivable_kind) TO app_user;

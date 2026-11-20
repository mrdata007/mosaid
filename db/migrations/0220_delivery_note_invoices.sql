-- 0220: which invoice(s) a delivery note was invoiced on (audit 2026-11-20 web connections, row L5).
-- Read-only: no table, column, posting, money or stock change. The link already exists
-- (invoice_lines.delivery_note_line_id, 0029; set by app.create_invoice_from_delivery_notes); this
-- names it once so deliveries.list / deliveries.get show the same rule as "à facturer" (0077 / 0168):
-- a live invoice is one not cancelled (drafts included). Credit notes carry no delivery note line.
--
-- 1. app.delivery_note_invoices(ids): of the notes given, one row per (note, live invoice) holding at
--    least one of its lines, with the invoice's printed number (null for a draft) and status.
--    Invoker (RLS applies), own company only, like app.delivery_notes_to_invoice.

-- ---------------------------------------------------------------------------------------------
-- 1. The note -> live invoices read
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.delivery_note_invoices(p_ids uuid[])
  RETURNS TABLE (note_id uuid, invoice_id uuid, invoice_display_number text, invoice_status text, invoice_created_at timestamptz)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT DISTINCT dl.delivery_note_id, i.id, i.display_number, i.status::text, i.created_at
      FROM public.delivery_note_lines dl
      JOIN public.invoice_lines il ON il.company_id = dl.company_id AND il.delivery_note_line_id = dl.id
      JOIN public.invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
     WHERE dl.company_id = app.current_company_id()
       AND dl.delivery_note_id = ANY (p_ids)
       AND i.status <> 'cancelled'
  $$;

-- ---------------------------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app.delivery_note_invoices(uuid[]) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.delivery_note_invoices(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.delivery_note_invoices(uuid[]) TO app_user;

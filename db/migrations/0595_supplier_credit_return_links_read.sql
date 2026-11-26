-- 0595: L3 Stock review fix (lead decision d): the read behind the supplier-bill screen's return-link picker.
--
-- app.supplier_return_credit_links(credit note) -> jsonb                                   purchases.view
--   One entry per credit-note line that sends goods back (item + return_qty): its base quantity, the return line it
--   is linked to (or null), and the candidate POSTED return lines of the same supplier and item, each with what is
--   still open on it (its quantity minus what confirmed credit notes other than this one already credit; 0592
--   app._sr_line_credited without this note's own lines). A candidate with nothing open is listed only when it is
--   the current link. null: not found, another company, or not a credit note.
--   At confirmation (0593) an unlinked line is linked by itself when exactly one candidate is open; several ->
--   supplier_return_link_required: this read is what the person picks from.

CREATE FUNCTION app.supplier_return_credit_links(p_bill uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    s public.supplier_invoices;
  BEGIN
    PERFORM app.require_permission('purchases.view');
    c := app.current_company_id();
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = c AND x.id = p_bill;
    IF NOT FOUND OR s.kind <> 'credit_note' THEN
      RETURN NULL;
    END IF;
    RETURN coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'lineId', l.id, 'position', l.position, 'itemId', l.item_id, 'itemCode', i.code, 'itemName', i.name,
               'unitCode', u.code,
               'returnQtyBase', CASE WHEN l.unit_id IS NULL THEN NULL
                                     ELSE app.to_base_qty(l.item_id, l.unit_id, l.return_qty)::numeric(14,3)::text END,
               'supplierReturnLineId', l.supplier_return_line_id,
               'candidates', coalesce((
                 SELECT jsonb_agg(jsonb_build_object(
                          'returnLineId', q.id, 'returnId', q.return_id, 'displayNumber', app._sr_display_number(q.year, q.number),
                          'returnDate', q.return_date, 'receiptDisplayNumber', app._doc_display_number('receipt', q.rc_year, q.rc_number),
                          'qtyBase', q.qty_base::text, 'openQtyBase', greatest(q.qty_base - q.credited, 0)::numeric(14,3)::text)
                          ORDER BY q.return_date, q.number, q.id)
                   FROM (SELECT x.id, r.id AS return_id, r.year, r.number, r.return_date, rc.year AS rc_year, rc.number AS rc_number,
                                x.qty_base,
                                coalesce((SELECT sum(app.to_base_qty(o.item_id, o.unit_id, o.return_qty))
                                            FROM public.supplier_invoice_lines o
                                            JOIN public.supplier_invoices d ON d.company_id = o.company_id AND d.id = o.supplier_invoice_id
                                           WHERE o.company_id = c AND o.supplier_return_line_id = x.id AND d.status = 'confirmed'
                                             AND d.id <> s.id AND o.return_qty IS NOT NULL AND o.unit_id IS NOT NULL), 0) AS credited
                           FROM public.supplier_return_lines x
                           JOIN public.supplier_returns r ON r.company_id = x.company_id AND r.id = x.supplier_return_id
                           JOIN public.receipts rc ON rc.company_id = r.company_id AND rc.id = r.receipt_id
                          WHERE x.company_id = c AND r.status = 'posted' AND r.supplier_id = s.supplier_id
                            AND x.item_id = l.item_id) q
                  WHERE q.qty_base > q.credited OR q.id = l.supplier_return_line_id), '[]'::jsonb))
             ORDER BY l.position)
        FROM public.supplier_invoice_lines l
        JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
        JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
       WHERE l.company_id = c AND l.supplier_invoice_id = s.id AND l.return_qty IS NOT NULL), '[]'::jsonb);
  END
  $$;

ALTER FUNCTION app.supplier_return_credit_links(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.supplier_return_credit_links(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.supplier_return_credit_links(uuid) TO app_user;

-- Exemption evidence belongs to L2 0324. Before L2 is installed these keys are NULL.
-- Snapshot read for the local UBL export. Access and all document values come from the native invoice.
CREATE FUNCTION app.ubl_has_holdback(p_invoice uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app,public,pg_temp AS $$
BEGIN
  PERFORM app.require_permission('sales.view');
  RETURN EXISTS (SELECT 1
    FROM public.invoice_holdbacks h WHERE h.company_id=app.current_company_id() AND h.invoice_id=p_invoice);
END $$;
ALTER FUNCTION app.ubl_has_holdback(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.ubl_has_holdback(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ubl_has_holdback(uuid) TO app_user;

CREATE FUNCTION app.invoice_ubl_source(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path=pg_catalog,app,public,pg_temp AS $$
BEGIN
  PERFORM app.require_permission('sales.view');
  RETURN (
    SELECT jsonb_build_object(
      'kind',i.kind,'status',i.status,'number',i.number,'year',i.year,'displayNumber',i.display_number,
      'invoiceDate',i.invoice_date,'dueDate',i.due_date,'deliveryDate',i.delivery_date,'currency',i.currency,
      'paymentTermsText',i.payment_terms_text,'sellerLegal',i.seller_legal,'buyerLegal',i.buyer_legal,
      'htCentimes',i.ht_centimes,'vatCentimes',i.vat_centimes,'ttcCentimes',i.ttc_centimes,
      'correctsInvoiceId',i.corrects_invoice_id,'correctedInvoiceDisplayNumber',original.display_number,'correctedInvoiceDate',original.invoice_date,
      'lines',coalesce((SELECT jsonb_agg(jsonb_build_object(
        'lineId',l.id,'position',l.position,'description',l.description,'qty',l.qty::text,'unitUblCode',u.ubl_code,
        'unitPriceCentimes',l.unit_price_centimes,'vatRateBp',l.vat_rate_bp,'htCentimes',l.ht_centimes,'vatCentimes',l.vat_centimes,
        'ttcCentimes',l.ttc_centimes,'vatExemptionCode','CGI-' || (to_jsonb(l)->>'vat_exemption_article'),
        'vatExemptionNote',to_jsonb(l)->>'vat_exemption_reference') ORDER BY l.position)
        FROM public.invoice_lines l LEFT JOIN public.units u ON u.company_id=l.company_id AND u.id=l.unit_id
        WHERE l.company_id=i.company_id AND l.invoice_id=i.id),'[]'),
      'vatTotals',coalesce((SELECT jsonb_agg(jsonb_build_object('vatRateBp',t.vat_rate_bp,'htCentimes',t.ht_centimes,'vatCentimes',t.vat_centimes) ORDER BY t.vat_rate_bp)
        FROM public.invoice_vat_totals t WHERE t.invoice_id=i.id),'[]'),
      'hasUnmappedHoldback',app.ubl_has_holdback(i.id))
    FROM public.invoices i LEFT JOIN public.invoices original ON original.company_id=i.company_id AND original.id=i.corrects_invoice_id
    WHERE i.company_id=app.current_company_id() AND i.id=p_id
  );
END $$;
ALTER FUNCTION app.invoice_ubl_source(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.invoice_ubl_source(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.invoice_ubl_source(uuid) TO app_user;
